"""Recording labels from HomeBase markers and Eufy notifications recorded in HA.

The bridge marks doorbell presses (#400) and recordings started by an Eufy
automation (#583). The camera's event entity history supplies detected types
(#353), recognized names (#372) and recognition status (#502).
"""

from __future__ import annotations

import asyncio
import bisect
import logging
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta, tzinfo
from functools import partial
from typing import Any

from homeassistant.auth.models import User
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.core import HomeAssistant, State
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
TYPES_SET = frozenset(TYPES)
GENERIC_SET = frozenset(GENERIC)
# A notification belongs to the newest clip of its camera that started at most
# EARLY after it, if it came no later than LATE after that clip ended. On the
# maintainer's HomeBase 3 each notification came 3 to 10 s after its clip began.
EARLY = timedelta(seconds=2)
LATE = timedelta(seconds=30)
# Recorder indexes arrival, Eufy reports occurrence. Allow delayed notifications
# across local midnight without widening the match interval of a recording.
RECORDER_PADDING = timedelta(minutes=15)
QUERY_TIMEOUT = 10


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str) or len(value) > 64:
        return None
    moment = dt_util.parse_datetime(value)
    return moment if moment is not None and moment.tzinfo is not None else None


def _known(attributes: Mapping[str, Any]) -> bool:
    """Whether Eufy recognized the person of a notification, with or without a
    name (#502)."""
    return (
        attributes.get("event_type") == "person"
        and attributes.get("recognition") == "known"
    )


def _name(attributes: Mapping[str, Any]) -> str | None:
    """The name of a person Eufy recognized, as the coordinator admits it."""
    name = attributes.get("person_name")
    if (
        not _known(attributes)
        or not isinstance(name, str)
        or not 1 <= len(name) <= 128
        or any(ord(char) < 32 or ord(char) == 127 for char in name)
    ):
        return None
    return name


Notice = tuple[datetime, str, str | None, bool]


def _kind(attributes: Mapping[str, Any]) -> Any:
    """The type of a notification. Eufy reports a stranger as a person with the
    recognition unknown, which is the stranger type here (#502)."""
    kind = attributes.get("event_type")
    if kind == "person" and attributes.get("recognition") == "unknown":
        return "stranger"
    return kind


def occurrences(states: Iterable[State]) -> list[Notice]:
    """Distinct notifications of one event entity, oldest first, with the name of
    a recognized person and whether Eufy recognized the person (#502)."""
    found: dict[tuple[str, str], tuple[datetime, str | None, bool]] = {}
    for state in states:
        kind = _kind(state.attributes)
        if kind not in TYPES_SET:
            continue
        moment = _moment(state.attributes.get("occurred_at")) or _moment(state.state)
        if moment is None:
            continue
        key = (state.state, kind)
        first = found.get(key)
        found[key] = (
            (moment, _name(state.attributes), _known(state.attributes))
            if first is None
            else (
                first[0],
                first[1] or _name(state.attributes),
                first[2] or _known(state.attributes),
            )
        )
    return sorted(
        (
            (moment, kind, name, known)
            for (_, kind), (moment, name, known) in found.items()
        ),
        key=lambda notice: (notice[0], notice[1]),
    )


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
    notifications: Mapping[str, list[Notice]],
    zone: tzinfo,
) -> None:
    """Set `detections`, `persons` and `known` on every recording, from its
    camera's notifications. `persons` lists the recognized names in order of
    notification. `known` is true when Eufy recognized a person in it, also
    without a name. A stranger is a person too, so its recording also gets
    `person` (#502).
    A recording whose `ring` is true, a doorbell press in the HomeBase row, gets
    `ring` without a notification. `ring` itself is removed (#400). A ring
    notification followed within EARLY to LATE by such a recording of its camera
    belongs to that recording and labels no other, because it would otherwise
    label the clip before it.

    Recording times are HomeBase local time without an offset. They are read in
    `zone`, Home Assistant's time zone, which must match the HomeBase's.
    """
    clips: dict[str, list[tuple[datetime, datetime, dict[str, Any]]]] = {}
    # Handles are random per row. Match duplicate windows once while keeping
    # each media handle and respecting the station's own doorbell marks.
    windows: dict[tuple[str, datetime, datetime, bool], dict[str, Any]] = {}
    copies: list[tuple[dict[str, Any], dict[str, Any]]] = []
    rung: set[int] = set()
    for recording in recordings:
        recording["detections"] = []
        recording["persons"] = []
        recording["known"] = False
        start = _local(recording.get("start"), zone)
        end = _local(recording.get("end"), zone)
        ring = recording.pop("ring", False) is True
        original = recording
        if start is not None and end is not None:
            entity = recording["entity_id"]
            # Equal wall times can represent different clips at a clock change.
            if start.utcoffset() == start.replace(fold=1).utcoffset():
                original = windows.setdefault((entity, start, end, ring), recording)
            if recording is original:
                clips.setdefault(entity, []).append((start, end, recording))
            else:
                copies.append((recording, original))
        if ring:
            rung.add(id(original))
    found: dict[int, set[str]] = {}
    for entity_id, camera_clips in clips.items():
        # bisect_right picks the last row of the newest start. At that start,
        # prefer the longest window and then an unmarked clip. Bridge order
        # breaks ties by random media handle and can change on each read.
        camera_clips.sort(key=lambda c: (c[0], c[1], id(c[2]) not in rung))
        starts = [clip[0] for clip in camera_clips]
        ring_ends = {
            start: max(start, end)
            for start, end, clip in camera_clips
            if id(clip) in rung
        }
        rings = list(ring_ends)
        for moment, kind, name, known in notifications.get(entity_id, []):
            if kind == "ring" and rings:
                ring_idx = bisect.bisect_right(rings, moment + EARLY)
                if ring_idx < len(rings) and rings[ring_idx] <= moment + LATE:
                    continue
            index = bisect.bisect_right(starts, moment + EARLY) - 1
            if index < 0:
                continue
            start, end, recording = camera_clips[index]
            # A matching marked clip at the same start already has this ring.
            if (
                kind == "ring"
                and start in ring_ends
                and moment <= ring_ends[start] + LATE
            ):
                continue
            if moment <= max(start, end) + LATE:
                found.setdefault(id(recording), set()).add(kind)
                if kind == "stranger":
                    found[id(recording)].add("person")
                if name is not None and name not in recording["persons"]:
                    recording["persons"].append(name)
                if known:
                    recording["known"] = True
    for recording in recordings:
        rec_id = id(recording)
        kinds = found.get(rec_id)
        is_rung = rec_id in rung
        if not kinds and not is_rung:
            continue
        merged = set(kinds) if kinds else set()
        if is_rung:
            merged.add("ring")
        if merged - GENERIC_SET:
            merged -= GENERIC_SET
        recording["detections"] = [kind for kind in TYPES if kind in merged]
    for duplicate, original in copies:
        duplicate["detections"] = original["detections"].copy()
        duplicate["persons"] = original["persons"].copy()
        duplicate["known"] = original["known"]
    # #583: an automation explains why this individual clip started. Apply it
    # after matching so it neither replaces motion nor spreads to equal windows.
    for recording in recordings:
        if recording.pop("linked", False) is True:
            recording["detections"].append("linked")


def notification_sources(
    hass: HomeAssistant, user: User | None, cameras: Mapping[str, str]
) -> dict[str, str]:
    """Resolve currently readable event entities to their camera entities."""
    if "recorder" not in hass.config.components:
        return {}
    registry = er.async_get(hass)
    events: dict[str, str] = {}
    for serial, camera in cameras.items():
        event = registry.async_get_entity_id("event", DOMAIN, f"{serial}_event")
        if event and (
            user is None or user.permissions.check_entity(event, POLICY_READ)
        ):
            events[event] = camera
    return events


async def notifications_for(
    hass: HomeAssistant, events: Mapping[str, str], day: str
) -> dict[str, list[Notice]]:
    """Read labels for authorized event entities. Missing labels never block video."""
    if not events:
        return {}
    zone = dt_util.get_default_time_zone()
    try:
        first = datetime.fromisoformat(day).replace(tzinfo=zone)
        start = first - RECORDER_PADDING
        end = first + timedelta(days=1) + RECORDER_PADDING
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


def detection_history(
    day: str,
    entities: list[str],
    recordings: list[dict[str, Any]],
    notifications: Mapping[str, list[Notice]],
    partial: set[str],
) -> dict[str, Any]:
    """Summarize observations without manufacturing events from recording times."""
    zone = dt_util.get_default_time_zone()
    latest: dict[str, dict[str, datetime]] = {entity: {} for entity in entities}

    def remember(entity: str, kind: str, moment: datetime) -> None:
        # The recorder window includes padding to match clips around midnight.
        if moment.astimezone(zone).date().isoformat() != day:
            return
        utc = dt_util.as_utc(moment)
        previous = latest[entity].get(kind)
        if previous is None or utc > previous:
            latest[entity][kind] = utc

    for entity, notices in notifications.items():
        for moment, kind, _, _ in notices:
            if kind in ("motion", "person", "stranger", "vehicle"):
                remember(entity, "person" if kind == "stranger" else kind, moment)

    for row in recordings:
        start = _local(row["start"], zone)
        # A local timestamp has no offset. Never guess which occurrence of a
        # repeated clock hour was recorded, or map a missing hour to another one.
        if (
            start is None
            or start.date().isoformat() != day
            or start.utcoffset() != start.replace(fold=1).utcoffset()
        ):
            partial.add(row["entity_id"])
            continue
        remember(row["entity_id"], "recording", start)
        if not row["detections"]:
            remember(row["entity_id"], "unclassified", start)

    fields = ("motion", "person", "vehicle", "recording", "unclassified")
    cameras = {}
    for entity, times in latest.items():
        cameras[entity] = {
            "recordings_complete": entity not in partial,
            "recorder_read": entity in notifications,
            **{
                f"last_{kind}": times[kind].isoformat() if kind in times else None
                for kind in fields
            },
        }
    return {"source": "history", "date": day, "cameras": cameras}
