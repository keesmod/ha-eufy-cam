"""Authenticated, entity-authorized access to existing HomeBase recordings."""

from __future__ import annotations

import asyncio
import re
from typing import Any

import aiohttp
from aiohttp import web
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.const import KEY_HASS, KEY_HASS_USER
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .api import BridgeError, BridgeRecordingError
from .const import DOMAIN
from .coordinator import EufyCoordinator
from .recording_types import assign, notifications_for

RECORDING_ID_RE = re.compile(r"[a-f0-9]{32}")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
MONTH_RE = re.compile(r"\d{4}-\d{2}")
ENTITY_ID_RE = re.compile(r"camera\.[a-z0-9_]+")
# #499: the most recordings one delete request takes, the bridge's own bound.
DELETE_LIMIT = 100


def camera_access(
    request: web.Request, entity_id: str, *, require_recordings: bool = True
) -> tuple[EufyCoordinator, str]:
    """Resolve the current owner only after checking the caller permission."""
    hass = request.app[KEY_HASS]
    if not request[KEY_HASS_USER].permissions.check_entity(entity_id, POLICY_READ):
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
    if require_recordings and not coordinator.data.cameras[serial].permits(
        "recordings"
    ):
        raise web.HTTPServiceUnavailable(
            text='{"error":"capability_unavailable"}', content_type="application/json"
        )
    return coordinator, serial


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
        coordinator, serial = camera_access(request, entity_id)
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
                async with playback.reserve() as body:

                    async def download() -> dict[str, bool]:
                        await coordinator.api.recording_media(
                            serial, recording_id, target=body
                        )
                        return {"ok": True}

                    prepared = await serve(request, download())
                    if prepared.status != 200:
                        return prepared
                    camera_access(request, entity_id)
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
                return await coordinator.api.recording_thumbnail(serial, recording_id)
            return await coordinator.api.request(
                "GET", f"/v1/recordings/{serial}?date={date}"
            )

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
        groups: dict[EufyCoordinator, dict[str, str]] = {}
        for entity_id in entities:
            coordinator, serial = camera_access(request, entity_id)
            groups.setdefault(coordinator, {})[serial] = entity_id
        # The firmware's calendar is HomeBase-wide. Never expose the presence of
        # other cameras' events to a user without access to the full inventory.
        if month:
            hass = request.app[KEY_HASS]
            registry = er.async_get(hass)
            for coordinator in groups:
                for serial in coordinator.data.cameras:
                    calendar_entity = registry.async_get_entity_id(
                        "camera", DOMAIN, f"{serial}_camera"
                    )
                    if calendar_entity is None:
                        raise web.HTTPForbidden
                    camera_access(request, calendar_entity, require_recordings=False)

        async def fetch() -> dict[str, Any]:
            days: set[str] = set()
            recordings: list[dict[str, Any]] = []
            # #353: the HomeBase rows carry no detection type. Recorded Eufy
            # notifications of the same cameras supply it. The recorder is read
            # while the HomeBase answers, so the labels add no time to the list.
            labels = (
                asyncio.create_task(
                    notifications_for(
                        request,
                        {
                            serial: entity_id
                            for serial_map in groups.values()
                            for serial, entity_id in serial_map.items()
                        },
                        date,
                    )
                )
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
                    return path + "&summary=types" if summary else path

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
                for (_coordinator, serial_map), data in zip(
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
                        values = data.get("recordings")
                        if (
                            data.get("complete") is not True
                            or not isinstance(values, list)
                            or len(values) > 10000
                        ):
                            raise BridgeError("Incomplete history")
                        for row in values:
                            if not isinstance(row, dict):
                                raise BridgeError("Invalid event")
                            row_serial = row.get("serial")
                            row_id = row.get("id")
                            row_start = row.get("start")
                            row_end = row.get("end")
                            if (
                                row_serial not in serial_map
                                or not isinstance(row_id, str)
                                or not RECORDING_ID_RE.fullmatch(row_id)
                                or not isinstance(row_start, str)
                                or not isinstance(row_end, str)
                            ):
                                raise BridgeError("Invalid event")
                            recordings.append(
                                {
                                    "entity_id": serial_map[row_serial],
                                    "id": row_id,
                                    "start": row_start,
                                    "end": row_end,
                                    "thumbnail": row.get("thumbnail") is True,
                                    # #400: a doorbell press, from the HomeBase row.
                                    "ring": row.get("ring") is True,
                                }
                            )
                if len(recordings) > 10000:
                    raise BridgeError("Too many events")
                if labels:
                    assign(recordings, await labels, dt_util.get_default_time_zone())
            finally:
                for task in bridge_tasks:
                    task.cancel()
                if bridge_tasks:
                    await asyncio.gather(*bridge_tasks, return_exceptions=True)
                # A finished task ignores the cancel, and gather collects its outcome.
                if labels:
                    labels.cancel()
                    await asyncio.gather(labels, return_exceptions=True)
            if summary:
                # #532: only return the types of actual recordings. Use the same
                # permission checks, matching and Motion fallback as the tiles.
                by_camera: dict[str, set[str]] = {}
                for recording in recordings:
                    by_camera.setdefault(recording["entity_id"], set()).update(
                        recording["detections"] or ["motion"]
                    )
                return {
                    "types": {key: sorted(types) for key, types in by_camera.items()},
                    "complete": True,
                }
            return (
                {"days": sorted(days), "scope": "homebase"}
                if month
                else {
                    "recordings": sorted(
                        recordings, key=lambda r: r["start"], reverse=True
                    ),
                    "complete": True,
                }
            )

        return await serve(request, fetch())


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
            coordinator, serial = camera_access(request, item["entity_id"])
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
