"""#353: recordings get detection types from recorded Eufy notifications."""

import asyncio
import threading
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock, PropertyMock, patch
from zoneinfo import ZoneInfo

from homeassistant.core import State
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant.components.recorder.common import async_wait_recording_done

from custom_components.eufy_viewer.api import BridgeError
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.recording_types import assign, occurrences

from .test_viewers import viewer_setup as _viewer_setup

viewer_setup = _viewer_setup

ZONE = ZoneInfo("Europe/Amsterdam")
URL = "/api/eufy_viewer/events?entities=camera.front_door&date=2026-12-03"


def state(when: str, kind: str, occurred: str | None = None) -> State:
    return State(
        "event.front_door", when, {"event_type": kind, "occurred_at": occurred}
    )


def utc(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def clip(start: str, end: str, entity: str = "camera.front_door") -> dict:
    return {"entity_id": entity, "start": start, "end": end}


def test_occurrences_are_distinct_typed_and_prefer_the_reported_time():
    found = occurrences(
        [
            state("2026-12-03T07:11:18.820+00:00", "person"),
            # The same notification written again with other attributes.
            state("2026-12-03T07:11:18.820+00:00", "person"),
            state("2026-12-03T03:45:24+00:00", "pet", "2026-12-03T03:45:22+00:00"),
            state("2026-12-03T05:00:00+00:00", "notification"),
            state("2026-12-03T06:00:00+00:00", "unknown_type"),
            state("not a time", "person"),
            state("2026-12-03T06:30:00", "person"),
            state("2026-12-03T07:00:00+00:00", "ring", "x" * 65),
        ]
    )
    assert found == [
        (utc("2026-12-03T03:45:22"), "pet"),
        (utc("2026-12-03T07:00:00"), "ring"),
        (utc("2026-12-03T07:11:18.820"), "person"),
    ]


def test_each_notification_labels_the_newest_clip_that_started_before_it():
    front = [
        clip("2026-12-03T07:16:20", "2026-12-03T07:16:30"),
        clip("2026-12-03T07:16:35", "2026-12-03T07:16:50"),
        clip("2026-12-03T09:00:00", "2026-12-03T09:00:10"),
        clip("2026-12-03T10:00:00", "2026-12-03T10:00:05"),
        clip("not a time", "2026-12-03T10:00:05"),
    ]
    garden = clip("2026-12-03T07:16:20", "2026-12-03T07:16:30", "camera.garden")
    recordings = [*front, garden]
    assign(
        recordings,
        {
            "camera.front_door": [
                # Before the first clip of the day: no clip to label.
                (utc("2026-12-03T05:00:00"), "person"),
                (utc("2026-12-03T06:16:25"), "person"),
                # Within two seconds before a clip starts: that clip.
                (utc("2026-12-03T06:16:33.500"), "pet"),
                (utc("2026-12-03T06:16:39"), "motion"),
                # 30 s after the end of the newest earlier clip: still that clip.
                (utc("2026-12-03T08:00:40"), "ring"),
                # Later than 30 s after it ended: no clip.
                (utc("2026-12-03T09:00:41"), "vehicle"),
                (utc("2026-12-03T09:00:01"), "motion"),
            ],
            "camera.other": [(utc("2026-12-03T06:16:25"), "vehicle")],
        },
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [
        ["person"],
        ["pet"],
        ["ring"],
        ["motion"],
        [],
        [],
    ]


def test_generic_motion_shows_only_without_a_specific_type_and_order_is_stable():
    recordings = [
        clip("2026-12-03T08:00:00", "2026-12-03T08:01:00"),
        clip("2026-12-03T09:00:00", "2026-12-03T09:00:20"),
    ]
    assign(
        recordings,
        {
            "camera.front_door": [
                (utc("2026-12-03T07:00:05"), "motion"),
                (utc("2026-12-03T07:00:10"), "pet"),
                (utc("2026-12-03T07:00:20"), "person"),
                (utc("2026-12-03T07:00:30"), "person"),
                (utc("2026-12-03T08:00:05"), "radar_motion"),
                (utc("2026-12-03T08:00:06"), "motion"),
            ]
        },
        ZONE,
    )
    assert recordings[0]["detections"] == ["person", "pet"]
    assert recordings[1]["detections"] == ["radar_motion", "motion"]


def record(hass, entity_id: str, when: str, kind: str) -> None:
    """Write a notification as recorded at its own time, not at the test's time."""
    moment = datetime.fromisoformat(when)
    hass.states.async_set(
        entity_id,
        when,
        {"event_type": kind, "occurred_at": None},
        timestamp=moment.timestamp(),
    )
    assert hass.states.get(entity_id).last_updated == moment


async def test_events_view_labels_recordings_from_recorded_notifications(
    recorder_mock, hass, hass_client, viewer_setup
):
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    assert event
    record(hass, event, "2026-12-03T03:45:23.980+00:00", "pet")
    record(hass, event, "2026-12-03T07:11:18.820+00:00", "person")
    record(hass, event, "2026-12-03T07:11:21+00:00", "motion")
    record(hass, event, "2026-12-03T12:00:00+00:00", "ring")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    rows = [
        ("2026-12-03T04:45:19", "2026-12-03T04:45:26"),
        ("2026-12-03T08:11:14", "2026-12-03T08:11:44"),
        ("2026-12-03T09:00:00", "2026-12-03T09:00:10"),
    ]
    bridge = {
        "complete": True,
        "recordings": [
            {"serial": "CAM123", "id": f"{n:032x}", "start": s, "end": e}
            for n, (s, e) in enumerate(rows, 1)
        ],
    }
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    with patch.object(api, "request", AsyncMock(return_value=bridge)):
        data = await (await client.get(URL)).json()
        labels = {r["start"]: r["detections"] for r in data["recordings"]}
        assert labels == {
            "2026-12-03T04:45:19": ["pet"],
            "2026-12-03T08:11:14": ["person"],
            "2026-12-03T09:00:00": [],
        }

        # A user who may read the camera but not its event entity gets no types.
        permissions = Mock()
        permissions.check_entity.side_effect = lambda entity_id, _: entity_id != event
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            response = await client.get(URL)
            assert response.status == 200
            data = await response.json()
            assert [r["detections"] for r in data["recordings"]] == [[], [], []]

        # A failing recorder query leaves the list intact, without types.
        with patch(
            "homeassistant.components.recorder.history.get_significant_states",
            side_effect=RuntimeError("database locked"),
        ):
            response = await client.get(URL)
            assert response.status == 200
            data = await response.json()
            assert [r["detections"] for r in data["recordings"]] == [[], [], []]

        # The calendar is unchanged and asks the recorder nothing.
        api.request.return_value = {"days": ["2026-12-03"]}
        with patch(
            "homeassistant.components.recorder.history.get_significant_states"
        ) as history:
            month = URL.replace("&date=2026-12-03", "&month=2026-12")
            assert await (await client.get(month)).json() == {
                "days": ["2026-12-03"],
                "scope": "homebase",
            }
            history.assert_not_called()


def bridge_rows(*rows: tuple[str, str]) -> dict:
    return {
        "complete": True,
        "recordings": [
            {"serial": "CAM123", "id": f"{n:032x}", "start": s, "end": e}
            for n, (s, e) in enumerate(rows, 1)
        ],
    }


async def test_a_daylight_saving_day_covers_both_ends_of_the_local_day(
    recorder_mock, hass, hass_client, viewer_setup
):
    """2026-10-25 lasts 25 hours in Amsterdam. Its window ends at local midnight."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    # 00:05:03 CEST and 23:55:03 CET on 2026-10-25.
    record(hass, event, "2026-10-24T22:05:03+00:00", "person")
    record(hass, event, "2026-10-25T22:55:03+00:00", "pet")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    bridge = bridge_rows(
        ("2026-10-25T00:05:00", "2026-10-25T00:05:20"),
        ("2026-10-25T23:55:00", "2026-10-25T23:55:20"),
    )
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    with patch.object(api, "request", AsyncMock(return_value=bridge)):
        url = URL.replace("2026-12-03", "2026-10-25")
        data = await (await client.get(url)).json()
    assert {r["start"]: r["detections"] for r in data["recordings"]} == {
        "2026-10-25T00:05:00": ["person"],
        "2026-10-25T23:55:00": ["pet"],
    }


async def test_a_slow_recorder_or_an_impossible_date_leaves_the_list_without_types(
    recorder_mock, hass, hass_client, viewer_setup
):
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    bridge = bridge_rows(("2026-12-03T08:11:14", "2026-12-03T08:11:44"))
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    release = threading.Event()

    def slow(*_args, **_kwargs):
        # This answer would label the clip, so only the timeout keeps it out.
        release.wait(5)
        return {
            event: [State(event, "2026-12-03T07:11:18+00:00", {"event_type": "person"})]
        }

    with (
        patch.object(api, "request", AsyncMock(return_value=bridge)),
        patch("custom_components.eufy_viewer.recording_types.QUERY_TIMEOUT", 0.05),
        patch(
            "homeassistant.components.recorder.history.get_significant_states",
            side_effect=slow,
        ),
    ):
        try:
            response = await client.get(URL)
            assert response.status == 200
            assert (await response.json())["recordings"][0]["detections"] == []
        finally:
            release.set()
    # The date pattern admits these. The recorder is not asked.
    with (
        patch.object(api, "request", AsyncMock(return_value=bridge)),
        patch(
            "homeassistant.components.recorder.history.get_significant_states"
        ) as history,
    ):
        for day in ("2026-02-30", "9999-12-31", "0001-01-01"):
            response = await client.get(URL.replace("2026-12-03", day))
            assert response.status == 200
            assert (await response.json())["recordings"][0]["detections"] == []
        history.assert_not_called()


async def test_the_recorder_is_read_while_the_homebase_answers(
    recorder_mock, hass, hass_client, viewer_setup
):
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    asked = asyncio.Event()

    async def bridge_waits_for_the_recorder(*_args, **_kwargs):
        await asyncio.wait_for(asked.wait(), 5)
        return bridge_rows(("2026-12-03T08:11:14", "2026-12-03T08:11:44"))

    def history(*_args, **_kwargs):
        hass.loop.call_soon_threadsafe(asked.set)
        return {}

    with (
        patch.object(api, "request", side_effect=bridge_waits_for_the_recorder),
        patch(
            "homeassistant.components.recorder.history.get_significant_states",
            side_effect=history,
        ),
    ):
        response = await client.get(URL)
        assert response.status == 200

    # A failing HomeBase request ends the list and cancels a recorder read in progress.
    started, cancelled = asyncio.Event(), asyncio.Event()

    async def labels_never_finish(*_args, **_kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    async def bridge_fails(*_args, **_kwargs):
        await asyncio.wait_for(started.wait(), 5)
        raise BridgeError("failed")

    with (
        patch.object(api, "request", side_effect=bridge_fails),
        patch(
            "custom_components.eufy_viewer.recordings.notifications_for",
            side_effect=labels_never_finish,
        ),
    ):
        assert (await client.get(URL)).status == 502
        await asyncio.wait_for(cancelled.wait(), 2)
