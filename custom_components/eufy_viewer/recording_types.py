"""Detection types of listed recordings, from Eufy notifications recorded in HA.

A HomeBase 3 does not store the detection type in the recording rows that the
bridge lists, so the type comes from the camera's event entity history (#353).
"""

from __future__ import annotations

import asyncio
import bisect
import logging
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta, tzinfo
from functools import partial
from typing import Any

from aiohttp import web
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http.const import KEY_HASS, KEY_HASS_USER
from homeassistant.core import State
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)

# Most specific first. Motion only shows when nothing more specific matched.
TYPES = (
    "person",
    "stranger",
    "pet",
    "dog",
    "dog_lick",
    "dog_poop",
    "vehicle",
    "ring",
    "package_delivered",
    "package_taken",
    "package_stranded",
    "loitering",
    "crying",
    "sound",
    "radar_motion",
    "motion",
)
GENERIC = ("radar_motion", "motion")
# A notification belongs to the newest clip of its camera that started at most
# EARLY after it, if it came no later than LATE after that clip ended. On the
# maintainer's HomeBase 3 each notification came 3 to 10 s after its clip began.
EARLY = timedelta(seconds=2)
LATE = timedelta(seconds=30)
QUERY_TIMEOUT = 10


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str) or len(value) > 64:
        return None
    moment = dt_util.parse_datetime(value)
    return moment if moment is not None and moment.tzinfo is not None else None


def occurrences(states: Iterable[State]) -> list[tuple[datetime, str]]:
    """Distinct notifications of one event entity, oldest first."""
    found: dict[tuple[str, str], datetime] = {}
    for state in states:
        kind = state.attributes.get("event_type")
        if kind not in TYPES:
            continue
        moment = _moment(state.attributes.get("occurred_at")) or _moment(state.state)
        if moment is not None:
            found.setdefault((state.state, kind), moment)
    return sorted((moment, kind) for (_, kind), moment in found.items())


def _local(value: Any, zone: tzinfo) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    return moment.replace(tzinfo=zone) if moment.tzinfo is None else None


def assign(
    recordings: list[dict[str, Any]],
    notifications: Mapping[str, list[tuple[datetime, str]]],
    zone: tzinfo,
) -> None:
    """Set `detections` on every recording, from its camera's notifications.

    Recording times are HomeBase local time without an offset. They are read in
    `zone`, Home Assistant's time zone, which must match the HomeBase's.
    """
    clips: dict[str, list[tuple[datetime, datetime, dict[str, Any]]]] = {}
    for recording in recordings:
        recording["detections"] = []
        start, end = (_local(recording.get(k), zone) for k in ("start", "end"))
        if start is not None and end is not None:
            clips.setdefault(recording["entity_id"], []).append((start, end, recording))
    found: dict[int, set[str]] = {}
    for entity_id, camera_clips in clips.items():
        camera_clips.sort(key=lambda clip: clip[0])
        starts = [clip[0] for clip in camera_clips]
        for moment, kind in notifications.get(entity_id, []):
            index = bisect.bisect_right(starts, moment + EARLY) - 1
            if index < 0:
                continue
            start, end, recording = camera_clips[index]
            if moment <= max(start, end) + LATE:
                found.setdefault(id(recording), set()).add(kind)
    for recording in recordings:
        kinds = found.get(id(recording), set())
        if kinds - set(GENERIC):
            kinds -= set(GENERIC)
        recording["detections"] = [kind for kind in TYPES if kind in kinds]


async def notifications_for(
    request: web.Request, cameras: Mapping[str, str], day: str
) -> dict[str, list[tuple[datetime, str]]]:
    """Recorded notifications per camera entity for one HomeBase day.

    `cameras` maps a camera serial to its authorized camera entity. A camera
    whose event entity the user may not read, or no recorder, gives none. A
    failing or slow query gives none instead of failing the list.
    """
    hass = request.app[KEY_HASS]
    if "recorder" not in hass.config.components:
        return {}
    registry = er.async_get(hass)
    permissions = request[KEY_HASS_USER].permissions
    events: dict[str, str] = {}
    for serial, camera in cameras.items():
        event = registry.async_get_entity_id("event", DOMAIN, f"{serial}_event")
        if event and permissions.check_entity(event, POLICY_READ):
            events[event] = camera
    if not events:
        return {}
    zone = dt_util.get_default_time_zone()
    try:
        first = datetime.fromisoformat(day).replace(tzinfo=zone)
        start = first - timedelta(minutes=1)
        end = first + timedelta(days=1) + LATE + timedelta(minutes=1)
    except ValueError, OverflowError:
        # The date pattern admits 2026-02-30, 0001-01-01 and 9999-12-31.
        return {}
    from homeassistant.components.recorder import get_instance, history

    try:
        async with asyncio.timeout(QUERY_TIMEOUT):
            states = await get_instance(hass).async_add_executor_job(
                partial(
                    history.get_significant_states,
                    hass,
                    dt_util.as_utc(start),
                    dt_util.as_utc(end),
                    list(events),
                    include_start_time_state=False,
                    significant_changes_only=False,
                    minimal_response=False,
                    no_attributes=False,
                )
            )
    except Exception:  # Labels are optional, the list is not.
        _LOGGER.debug("Recorded Eufy notifications unavailable", exc_info=True)
        return {}
    return {
        camera: occurrences(
            state for state in states.get(event, []) if isinstance(state, State)
        )
        for event, camera in events.items()
    }
