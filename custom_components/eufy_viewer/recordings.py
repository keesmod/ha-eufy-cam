"""Authenticated, entity-authorized access to existing HomeBase recordings."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Coroutine
from dataclasses import dataclass
from typing import Any, Literal, NamedTuple

import aiohttp
from aiohttp import web
from homeassistant.auth.models import User
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.const import KEY_HASS, KEY_HASS_USER
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .api import BridgeError, BridgeRecordingError, CameraInfo
from .const import DOMAIN
from .coordinator import EufyCoordinator
from .recording_types import (
    assign,
    detection_history,
    notification_sources,
    notifications_for,
)

RECORDING_ID_RE = re.compile(r"[a-f0-9]{32}")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
MONTH_RE = re.compile(r"\d{4}-\d{2}")
ENTITY_ID_RE = re.compile(r"camera\.[a-z0-9_]+")
# #499: the most recordings one delete request takes, the bridge's own bound.
DELETE_LIMIT = 100
type CameraOperation = Literal["access", "read", "playback", "delete"]


def camera_access(
    request: web.Request,
    entity_id: str,
    *,
    operation: CameraOperation = "playback",
) -> tuple[EufyCoordinator, str]:
    """Resolve the current owner only after checking the caller permission."""
    return resolve_camera(
        request.app[KEY_HASS], request[KEY_HASS_USER], entity_id, operation
    )


def resolve_camera(
    hass: HomeAssistant,
    user: User | None,
    entity_id: str,
    operation: CameraOperation,
) -> tuple[EufyCoordinator, str]:
    """Only HA-internal service calls can run without a user."""
    if user is not None and (
        not user.is_active or not user.permissions.check_entity(entity_id, POLICY_READ)
    ):
        raise web.HTTPForbidden
    entity = er.async_get(hass).async_get(entity_id)
    entry = (
        hass.config_entries.async_get_entry(entity.config_entry_id)
        if entity and entity.config_entry_id
        else None
    )
    if (
        not entity
        or entity.platform != DOMAIN
        or entity.domain != "camera"
        or entity.disabled
        or not entry
        or not hasattr(entry, "runtime_data")
    ):
        raise web.HTTPNotFound
    coordinator: EufyCoordinator = entry.runtime_data
    serial = entity.unique_id.removesuffix("_camera")
    if (
        serial not in coordinator.data.cameras
        or not coordinator.last_update_success
        or coordinator.data.auth != "connected"
    ):
        raise web.HTTPServiceUnavailable
    camera = coordinator.data.cameras[serial]
    if operation != "access" and not (
        (operation == "read" and camera.bounded_recordings)
        or (operation == "playback" and camera.can_play_recordings)
        or (not camera.bounded_recordings and camera.permits("recordings"))
    ):
        raise web.HTTPServiceUnavailable(
            text='{"error":"capability_unavailable"}', content_type="application/json"
        )
    return coordinator, serial


class RecordingAccess(NamedTuple):
    """Owner and permissions at the start of a request."""

    bounded: bool
    context: str | None
    playable: bool
    station: str | None

    @classmethod
    def of(cls, camera: CameraInfo) -> RecordingAccess:
        return cls(
            camera.bounded_recordings,
            camera.recording_context,
            camera.can_play_recordings,
            camera.station_serial,
        )


def check_preview_page(data: dict[str, Any], bounded: set[str]) -> None:
    """Only explicitly bounded cameras can return an incomplete list."""
    listed = data.get("preview_cameras")
    if (
        data.get("complete") is not False
        or not isinstance(listed, list)
        or not all(isinstance(s, str) for s in listed)
        or len(listed) != len(bounded)
        or set(listed) != bounded
        or type(data.get("truncated")) is not bool
    ):
        raise BridgeError("Invalid preview response")


def preview_fields(row: dict[str, Any], playable: bool) -> dict[str, Any]:
    """Never use a preview ID to authorize playback."""
    if not isinstance(row.get("id"), str) or not RECORDING_ID_RE.fullmatch(row["id"]):
        raise BridgeError("Invalid preview ID")
    handle = row.get("playback_id")
    if (
        playable
        and isinstance(handle, str)
        and RECORDING_ID_RE.fullmatch(handle)
        and handle != row["id"]
    ):
        return {"preview": True, "playback_id": handle}
    return {"preview": True}


class RecordingsView(HomeAssistantView):
    """No anonymous media URLs, tokens in URLs, or camera control through paths."""

    url = "/api/eufy_viewer/recordings/{entity_id}"
    extra_urls = [
        "/api/eufy_viewer/recordings/{entity_id}/{recording_id}",
        "/api/eufy_viewer/recordings/{entity_id}/{recording_id}/{media}",
    ]
    name = "api:eufy_viewer:recordings"
    requires_auth = True

    async def get(
        self,
        request: web.Request,
        entity_id: str,
        recording_id: str | None = None,
        media: str | None = None,
    ) -> web.StreamResponse:
        """Cancel the bridge request if the browser leaves during preparation."""
        if media not in {None, "thumbnail"}:
            raise web.HTTPBadRequest
        coordinator, serial = camera_access(
            request,
            entity_id,
            operation="playback" if recording_id and media is None else "read",
        )
        camera = coordinator.data.cameras[serial]
        bounded = camera.bounded_recordings
        date = request.query.get("date", "")
        if recording_id is not None:
            if not RECORDING_ID_RE.fullmatch(recording_id):
                raise web.HTTPBadRequest
        elif not DATE_RE.fullmatch(date):
            raise web.HTTPBadRequest

        if recording_id and media is None:
            playback = request.app[KEY_HASS].data[DOMAIN]["playback"]
            sending = False
            try:
                async with (
                    playback.reserve(context=camera.recording_context)
                    if bounded
                    else playback.reserve()
                ) as body:

                    async def download() -> dict[str, bool]:
                        await coordinator.api.recording_media(
                            serial, recording_id, target=body
                        )
                        return {"ok": True}

                    prepared = await serve(request, download())
                    if prepared.status != 200:
                        return prepared
                    current, current_serial = camera_access(request, entity_id)
                    if (
                        current is not coordinator
                        or current_serial != serial
                        or current.data.cameras[serial].bounded_recordings != bounded
                        or (
                            bounded
                            and current.data.cameras[serial].recording_context
                            != body.context
                        )
                    ):
                        raise web.HTTPServiceUnavailable
                    sending = True
                    return await playback.send(request, body)
            except BridgeRecordingError as err:
                if sending:
                    raise
                return web.json_response(
                    {"error": err.code},
                    status=err.status,
                    headers={"Cache-Control": "no-store"},
                )

        async def fetch() -> Any:
            if recording_id:
                result = await coordinator.api.recording_thumbnail(serial, recording_id)
            else:
                result = await coordinator.api.request(
                    "GET", f"/v1/recordings/{serial}?date={date}"
                )
            current, current_serial = camera_access(
                request, entity_id, operation="read"
            )
            if (
                current is not coordinator
                or current_serial != serial
                or current.data.cameras[serial].bounded_recordings != bounded
                or current.data.cameras[serial].recording_context
                != camera.recording_context
            ):
                raise web.HTTPServiceUnavailable
            if recording_id:
                return result
            if not isinstance(result, dict):
                raise BridgeError("Invalid recording list")
            if not bounded:
                # The original single-camera route predates the complete flag.
                if (
                    result.get("complete", True) is not True
                    or "preview_cameras" in result
                    or "truncated" in result
                ):
                    raise BridgeError("Unexpected preview response")
                return result
            check_preview_page(result, {serial})
            # The station limit applies before filtering. Do not expose the
            # station's count or truncation flag to a single-camera reader.
            rows = result.get("recordings")
            if not isinstance(rows, list) or len(rows) > 1280:
                raise BridgeError("Invalid preview response")
            visible = []
            for row in rows:
                if not isinstance(row, dict) or row.get("serial") != serial:
                    raise BridgeError("Invalid preview camera")
                item = {
                    key: row[key]
                    for key in ("id", "start", "end", "bytes", "thumbnail", "ring")
                    if key in row
                }
                item.update(
                    preview_fields(
                        row, current.data.cameras[serial].can_play_recordings
                    )
                )
                visible.append(item)
            return {"complete": False, "recordings": visible, "returned": len(visible)}

        return await serve(
            request,
            fetch(),
            "image/jpeg" if media == "thumbnail" else None,
        )


async def serve(
    request: web.Request, operation: Any, content_type: str | None = None
) -> web.StreamResponse:
    """A disconnected viewer always cancels the one bounded upstream operation."""
    task = asyncio.create_task(operation)
    try:
        async with asyncio.timeout(65):
            while not task.done():
                await asyncio.wait({task}, timeout=0.5)
                if request.transport is None or request.transport.is_closing():
                    raise asyncio.CancelledError
            result = task.result()
        if content_type:
            return web.Response(
                body=result,
                content_type=content_type,
                headers={"Cache-Control": "no-store"},
            )
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except BridgeRecordingError as err:
        return web.json_response(
            {"error": err.code},
            status=err.status,
            headers={"Cache-Control": "no-store"},
        )
    except (BridgeError, aiohttp.ClientError, TimeoutError) as err:
        raise web.HTTPBadGateway(text="HomeBase recording request failed") from err
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def _track_links(
    clips: list[dict[str, Any]],
    values: list[dict[str, Any]],
    day: str,
    scope: dict[str, RecordingAccess],
) -> None:
    """Keep only forward links within this authorized bridge response."""
    by_id = {clip["id"]: clip for clip in clips}
    if len(by_id) != len(clips):
        return
    for clip, row in zip(clips, values, strict=True):
        target = row.get("track_next_id")
        if not isinstance(target, str) or not (other := by_id.get(target)):
            continue
        if (
            scope[clip["entity_id"]].station
            and scope[clip["entity_id"]].station == scope[other["entity_id"]].station
            and not clip.get("preview")
            and not other.get("preview")
            and clip["start"].startswith(day + "T")
            and other["start"].startswith(day + "T")
            and clip["start"] < other["start"]
        ):
            clip["track_next_id"] = target


class EventsView(HomeAssistantView):
    """One history query per bridge, with camera permissions before any request."""

    url = "/api/eufy_viewer/events"
    name = "api:eufy_viewer:events"
    requires_auth = True

    async def get(self, request: web.Request) -> web.StreamResponse:
        """Return authorized event handles or HomeBase-wide calendar markers."""
        entities = list(dict.fromkeys(request.query.get("entities", "").split(",")))
        if (
            not entities
            or len(entities) > 100
            or any(not ENTITY_ID_RE.fullmatch(e) for e in entities)
        ):
            raise web.HTTPBadRequest
        month, date = request.query.get("month"), request.query.get("date")
        if bool(month) == bool(date) or not (
            MONTH_RE.fullmatch(month) if month else DATE_RE.fullmatch(date or "")
        ):
            raise web.HTTPBadRequest
        summary = request.query.get("summary") == "types"
        if summary and not date:
            raise web.HTTPBadRequest
        reader = RecordingReader(request.app[KEY_HASS], request[KEY_HASS_USER])
        return await serve(
            request,
            reader.prepare(
                entities,
                date=date,
                month=month,
                summary="types" if summary else None,
                tracking=request.query.get("tracking") == "1",
            ),
        )


@dataclass(frozen=True)
class RecordingReader:
    """Share camera and event authorization across the card and the HA action."""

    hass: HomeAssistant
    user: User | None

    def prepare(
        self,
        entities: list[str],
        *,
        date: str | None,
        month: str | None = None,
        summary: Literal["types", "history"] | None = None,
        tracking: bool = False,
    ) -> Coroutine[Any, Any, dict[str, Any]]:
        """Authorize a day or month query and recheck access after all I/O."""
        groups: dict[EufyCoordinator, dict[str, str]] = {}
        for entity_id in entities:
            coordinator, serial = resolve_camera(
                self.hass, self.user, entity_id, "read"
            )
            groups.setdefault(coordinator, {})[serial] = entity_id
        # A camera may move during a slow station or recorder query.
        scope = {
            entity_id: RecordingAccess.of(source.data.cameras[serial])
            for source, serial_map in groups.items()
            for serial, entity_id in serial_map.items()
        }

        calendar_inventory = (
            {source: set(source.data.cameras) for source in groups} if month else {}
        )

        def check_access() -> None:
            for source, serial_map in groups.items():
                for serial, entity_id in serial_map.items():
                    current, current_serial = resolve_camera(
                        self.hass, self.user, entity_id, "read"
                    )
                    if current is not source or current_serial != serial:
                        raise web.HTTPServiceUnavailable
                    camera = current.data.cameras[serial]
                    if scope[entity_id] != RecordingAccess.of(camera):
                        raise web.HTTPServiceUnavailable
                if month:
                    # Calendar markers reveal activity of unselected siblings too.
                    if calendar_inventory[source] != set(source.data.cameras):
                        raise web.HTTPServiceUnavailable
                    registry = er.async_get(self.hass)
                    for serial in source.data.cameras:
                        sibling = registry.async_get_entity_id(
                            "camera", DOMAIN, f"{serial}_camera"
                        )
                        if sibling is None:
                            raise web.HTTPForbidden
                        owner, owner_serial = resolve_camera(
                            self.hass, self.user, sibling, "access"
                        )
                        if owner is not source or owner_serial != serial:
                            raise web.HTTPForbidden

        if month:
            check_access()
        if summary == "history":
            # Reserve all involved bridges before the first await. Repeated calls,
            # including failed ones, must not keep a HomeBase busy.
            now = self.hass.loop.time()
            if any(now < source.next_history_query for source in groups):
                raise web.HTTPTooManyRequests
            for source in groups:
                source.next_history_query = now + 60

        async def fetch() -> dict[str, Any]:
            days: set[str] = set()
            preview_entities: list[str] = []
            previews_ended = True
            recordings: list[dict[str, Any]] = []
            # #353: read recorded notifications alongside the HomeBase query
            # to supplement the markers in the recording rows.
            cameras = {
                serial: entity_id
                for serial_map in groups.values()
                for serial, entity_id in serial_map.items()
            }
            sources = (
                notification_sources(self.hass, self.user, cameras) if date else {}
            )
            labels = (
                asyncio.create_task(notifications_for(self.hass, sources, date))
                if date
                else None
            )
            bridge_tasks: list[asyncio.Task[Any]] = []
            try:
                day_re = re.compile(re.escape(month) + r"-\d{2}") if month else None

                def path_for(serial_map: dict[str, str]) -> str:
                    cameras = ",".join(serial_map)
                    if month:
                        return f"/v1/recording-days?cameras={cameras}&month={month}"
                    path = f"/v1/recordings?cameras={cameras}&date={date}"
                    if summary:
                        return path + "&summary=types"
                    return (
                        path + "&tracking=1"
                        if tracking and len(serial_map) > 1
                        else path
                    )

                group_items = list(groups.items())
                if len(group_items) > 1:
                    bridge_tasks = [
                        asyncio.create_task(
                            coordinator.api.request("GET", path_for(serial_map))
                        )
                        for coordinator, serial_map in group_items
                    ]
                    responses = await asyncio.gather(*bridge_tasks)
                else:
                    coordinator, serial_map = group_items[0]
                    responses = [
                        await coordinator.api.request("GET", path_for(serial_map))
                    ]
                for (_source, serial_map), data in zip(
                    group_items, responses, strict=True
                ):
                    if not isinstance(data, dict):
                        raise BridgeError("Invalid event response")
                    if month:
                        assert day_re is not None
                        values = data.get("days")
                        if (
                            not isinstance(values, list)
                            or len(values) > 31
                            or any(
                                not isinstance(day, str) or not day_re.fullmatch(day)
                                for day in values
                            )
                        ):
                            raise BridgeError("Invalid calendar")
                        days.update(values)
                    else:
                        # Only an explicitly bounded station page may be incomplete.
                        # Full history still needs a complete response.
                        bounded = {
                            s for s in serial_map if scope[serial_map[s]].bounded
                        }
                        if bounded:
                            check_preview_page(data, bounded)
                            preview_entities.extend(serial_map[s] for s in bounded)
                            # Bridges before this field cannot confirm the end.
                            if data.get("previews_ended") is not True:
                                previews_ended = False
                        elif (
                            data.get("complete") is not True
                            or "preview_cameras" in data
                        ):
                            raise BridgeError("Incomplete history")
                        values = data.get("recordings")
                        if not isinstance(values, list) or len(values) > 10000:
                            raise BridgeError("Incomplete history")
                        first = len(recordings)
                        for row in values:
                            if not isinstance(row, dict):
                                raise BridgeError("Invalid event")
                            row_serial = row.get("serial")
                            row_id = row.get("id")
                            row_start = row.get("start")
                            row_end = row.get("end")
                            if (
                                not isinstance(row_serial, str)
                                or row_serial not in serial_map
                                or not isinstance(row_id, str)
                                or not RECORDING_ID_RE.fullmatch(row_id)
                                or not isinstance(row_start, str)
                                or not isinstance(row_end, str)
                            ):
                                raise BridgeError("Invalid event")
                            extra: dict[str, Any] = {}
                            if row_serial in bounded:
                                extra = preview_fields(
                                    row,
                                    not summary
                                    and scope[serial_map[row_serial]].playable,
                                )
                                deletion = row.get("deletion_id")
                                if (
                                    not summary
                                    and self.user is not None
                                    and self.user.is_admin
                                    and _source.data.recording_delete
                                    and isinstance(deletion, str)
                                    and RECORDING_ID_RE.fullmatch(deletion)
                                    and deletion not in (row_id, row.get("playback_id"))
                                ):
                                    extra["deletion_id"] = deletion
                            elif row.get("linked") is True:
                                extra["linked"] = True
                            recordings.append(
                                {
                                    **extra,
                                    "entity_id": serial_map[row_serial],
                                    "id": row_id,
                                    "start": row_start,
                                    "end": row_end,
                                    "thumbnail": row.get("thumbnail") is True,
                                    # #400: a doorbell press, from the HomeBase row.
                                    "ring": row.get("ring") is True,
                                }
                            )
                        if tracking and not summary and date and len(serial_map) > 1:
                            _track_links(recordings[first:], values, date, scope)
                if len(recordings) > 10000:
                    raise BridgeError("Too many events")
                if labels:
                    notices = await labels
            finally:
                for task in bridge_tasks:
                    task.cancel()
                if bridge_tasks:
                    await asyncio.gather(*bridge_tasks, return_exceptions=True)
                # A finished task ignores the cancel, and gather collects its outcome.
                if labels:
                    labels.cancel()
                    await asyncio.gather(labels, return_exceptions=True)
            check_access()
            if labels:
                # The recorder or station may have taken longer than the event
                # permission. Keep the camera rows, drop any revoked names and types.
                current_sources = notification_sources(self.hass, self.user, cameras)
                visible = {
                    camera: notices[camera]
                    for event, camera in sources.items()
                    if current_sources.get(event) == camera and camera in notices
                }
                assign(recordings, visible, dt_util.get_default_time_zone())
                if summary == "history":
                    assert date
                    return detection_history(
                        date, entities, recordings, visible, set(preview_entities)
                    )
            coverage: dict[str, Any] = {"complete": not preview_entities}
            if preview_entities:
                coverage["preview_entities"] = sorted(preview_entities)
                if previews_ended and not summary:
                    coverage["previews_ended"] = True
            if summary:
                # #532: only return the types of actual recordings. Use the same
                # permission checks, matching and unclassified label as the tiles.
                by_camera: dict[str, set[str]] = {}
                for recording in recordings:
                    by_camera.setdefault(recording["entity_id"], set()).update(
                        recording["detections"] or ["unclassified"]
                    )
                return {
                    "types": {key: sorted(types) for key, types in by_camera.items()},
                    **coverage,
                }
            return (
                {"days": sorted(days), "scope": "homebase"}
                if month
                else {
                    "recordings": sorted(
                        recordings, key=lambda r: r["start"], reverse=True
                    ),
                    **coverage,
                }
            )

        return fetch()


class EventsDeleteView(HomeAssistantView):
    """#499: delete listed recordings of readable cameras, for administrators only.

    The body is {"recordings": [{"entity_id", "id"}]}, 1 to DELETE_LIMIT
    recordings of the events list. Each bridge receives its recordings once,
    one bridge after the other, and nothing is retried. A browser that leaves
    ends this view. A bridge that already received its recordings still deletes
    them, because the bridge never cancels a delete, and later bridges receive
    nothing.
    """

    url = "/api/eufy_viewer/events/delete"
    name = "api:eufy_viewer:events:delete"
    requires_auth = True

    async def post(self, request: web.Request) -> web.StreamResponse:
        """Answer {"deleted": n} once every bridge confirmed its recordings."""
        if not request[KEY_HASS_USER].is_admin:
            raise web.HTTPForbidden
        try:
            data = await request.json()
        except ValueError as err:
            raise web.HTTPBadRequest from err
        if isinstance(data, dict) and "deletion_id" in data:
            entity_id, handle = data.get("entity_id"), data["deletion_id"]
            if (
                len(data) != 2
                or not isinstance(entity_id, str)
                or not ENTITY_ID_RE.fullmatch(entity_id)
                or not isinstance(handle, str)
                or not RECORDING_ID_RE.fullmatch(handle)
            ):
                raise web.HTTPBadRequest
            coordinator, serial = camera_access(request, entity_id, operation="read")
            if (
                not coordinator.data.recording_delete
                or not coordinator.data.cameras[serial].bounded_recordings
            ):
                return _no_store({"outcome": "rejected"}, 200)
            try:
                reply = await coordinator.api.request(
                    "POST",
                    "/v1/recordings/delete-selected",
                    {"serial": serial, "id": handle},
                )
                outcome = reply.get("outcome") if isinstance(reply, dict) else None
                reason = reply.get("reason") if isinstance(reply, dict) else None
                if outcome == "rejected" and reason in (
                    "busy",
                    "expired",
                    "changed",
                    "station",
                    "disconnected",
                ):
                    return _no_store({"outcome": outcome, "reason": reason}, 200)
            except BridgeError:
                outcome = None
            return _no_store(
                {
                    "outcome": outcome
                    if outcome in ("confirmed", "rejected")
                    else "unknown"
                },
                200,
            )
        items = data.get("recordings") if isinstance(data, dict) else None
        if (
            not isinstance(items, list)
            or not 1 <= len(items) <= DELETE_LIMIT
            or any(
                not isinstance(item, dict)
                or not isinstance(item.get("entity_id"), str)
                or not ENTITY_ID_RE.fullmatch(item["entity_id"])
                or not isinstance(item.get("id"), str)
                or not RECORDING_ID_RE.fullmatch(item["id"])
                for item in items
            )
            or len({item["id"] for item in items}) != len(items)
        ):
            raise web.HTTPBadRequest
        groups: dict[EufyCoordinator, list[dict[str, str]]] = {}
        for item in items:
            coordinator, serial = camera_access(
                request, item["entity_id"], operation="delete"
            )
            if not coordinator.data.recording_delete:
                return _no_store({"error": "capability_unavailable"}, 503)
            groups.setdefault(coordinator, []).append(
                {"serial": serial, "id": item["id"]}
            )
        deleted = 0
        sent = False
        for coordinator, recordings in groups.items():
            try:
                deleted += await coordinator.api.delete_recordings(recordings)
            except BridgeRecordingError as err:
                # After an earlier bridge deleted, any failure is a partial delete.
                if sent or err.code == "recording_delete_failed":
                    return _no_store({"error": "recording_delete_failed"}, 503)
                return _no_store({"error": err.code}, err.status)
            except BridgeError, aiohttp.ClientError, TimeoutError:
                # The bridge may have received the delete. Its answer is unknown.
                return _no_store({"error": "recording_delete_failed"}, 503)
            sent = True
        return _no_store({"deleted": deleted}, 200)


def _no_store(value: dict[str, Any], status: int) -> web.Response:
    return web.json_response(
        value, status=status, headers={"Cache-Control": "no-store"}
    )
