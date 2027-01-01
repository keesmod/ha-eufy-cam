"""#353, #372: recordings get detection types and recognized names from recorded
Eufy notifications."""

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


def state(when: str, kind: str, occurred: str | None = None, **extra) -> State:
    return State(
        "event.front_door",
        when,
        {"event_type": kind, "occurred_at": occurred, **extra},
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
        (utc("2026-12-03T03:45:22"), "pet", None, False),
        (utc("2026-12-03T07:00:00"), "ring", None, False),
        (utc("2026-12-03T07:11:18.820"), "person", None, False),
    ]


def test_occurrences_keep_only_the_name_of_a_recognized_person():
    """A recognized person stays recognized when the coordinator would refuse
    the name (#502)."""
    known = {"recognition": "known"}
    found = occurrences(
        [
            state("2026-12-03T07:00:00+00:00", "person", person_name="Peter", **known),
            # The same notification written first without and then with its name.
            state("2026-12-03T07:01:00+00:00", "person", **known),
            state("2026-12-03T07:01:00+00:00", "person", person_name="Anna", **known),
            # Not a recognized person, or a name the coordinator would refuse.
            state(
                "2026-12-03T07:02:00+00:00",
                "person",
                person_name="Bob",
                recognition="unidentified",
            ),
            state("2026-12-03T07:03:00+00:00", "stranger", person_name="Bob", **known),
            state("2026-12-03T07:04:00+00:00", "person", person_name="", **known),
            state(
                "2026-12-03T07:05:00+00:00", "person", person_name="x" * 129, **known
            ),
            state("2026-12-03T07:06:00+00:00", "person", person_name="Bo\nb", **known),
            state("2026-12-03T07:07:00+00:00", "person", person_name=7, **known),
            state(
                "2026-12-03T07:07:10+00:00", "person", person_name="Bo\x7fb", **known
            ),
            state(
                "2026-12-03T07:07:20+00:00", "person", person_name="y" * 128, **known
            ),
            # Two notifications at one moment sort without comparing their names.
            state(
                "2026-12-03T07:08:00+00:00",
                "person",
                "2026-12-03T07:09:00+00:00",
                person_name="Zoe",
                **known,
            ),
            state("2026-12-03T07:09:00+00:00", "person", **known),
        ]
    )
    assert found == [
        (utc("2026-12-03T07:00:00"), "person", "Peter", True),
        (utc("2026-12-03T07:01:00"), "person", "Anna", True),
        (utc("2026-12-03T07:02:00"), "person", None, False),
        (utc("2026-12-03T07:03:00"), "stranger", None, False),
        (utc("2026-12-03T07:04:00"), "person", None, True),
        (utc("2026-12-03T07:05:00"), "person", None, True),
        (utc("2026-12-03T07:06:00"), "person", None, True),
        (utc("2026-12-03T07:07:00"), "person", None, True),
        (utc("2026-12-03T07:07:10"), "person", None, True),
        (utc("2026-12-03T07:07:20"), "person", "y" * 128, True),
        (utc("2026-12-03T07:09:00"), "person", "Zoe", True),
        (utc("2026-12-03T07:09:00"), "person", None, True),
    ]


def test_occurrences_mark_a_person_whom_eufy_recognized_without_a_name():
    """#502: Eufy codes 3111 and 3303 report a recognized person, also without a
    name. A notification written first unrecognized and then recognized counts as
    recognized. Eufy reports a stranger, code 3112, as a person with the
    recognition unknown, which is the stranger type."""
    found = occurrences(
        [
            state("2026-12-03T07:00:00+00:00", "person", recognition="known"),
            state("2026-12-03T07:01:00+00:00", "person", recognition="unidentified"),
            state("2026-12-03T07:01:00+00:00", "person", recognition="known"),
            state("2026-12-03T07:02:00+00:00", "person", recognition="unknown"),
            state("2026-12-03T07:03:00+00:00", "person", recognition="unidentified"),
            state("2026-12-03T07:04:00+00:00", "stranger", recognition="known"),
            state("2026-12-03T07:05:00+00:00", "pet", recognition="known"),
            state("2026-12-03T07:06:00+00:00", "person", recognition="KNOWN"),
            state("2026-12-03T07:07:00+00:00", "person"),
        ]
    )
    assert found == [
        (utc("2026-12-03T07:00:00"), "person", None, True),
        (utc("2026-12-03T07:01:00"), "person", None, True),
        (utc("2026-12-03T07:02:00"), "stranger", None, False),
        (utc("2026-12-03T07:03:00"), "person", None, False),
        (utc("2026-12-03T07:04:00"), "stranger", None, False),
        (utc("2026-12-03T07:05:00"), "pet", None, False),
        (utc("2026-12-03T07:06:00"), "person", None, False),
        (utc("2026-12-03T07:07:00"), "person", None, False),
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
                (utc("2026-12-03T05:00:00"), "person", None, False),
                (utc("2026-12-03T06:16:25"), "person", None, False),
                # Within two seconds before a clip starts: that clip.
                (utc("2026-12-03T06:16:33.500"), "pet", None, False),
                (utc("2026-12-03T06:16:39"), "motion", None, False),
                # 30 s after the end of the newest earlier clip: still that clip.
                (utc("2026-12-03T08:00:40"), "ring", None, False),
                # Later than 30 s after it ended: no clip.
                (utc("2026-12-03T09:00:41"), "vehicle", None, False),
                (utc("2026-12-03T09:00:01"), "motion", None, False),
            ],
            "camera.other": [(utc("2026-12-03T06:16:25"), "vehicle", None, False)],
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
                (utc("2026-12-03T07:00:05"), "motion", None, False),
                (utc("2026-12-03T07:00:10"), "pet", None, False),
                (utc("2026-12-03T07:00:20"), "person", None, False),
                (utc("2026-12-03T07:00:30"), "person", None, False),
                (utc("2026-12-03T08:00:05"), "radar_motion", None, False),
                (utc("2026-12-03T08:00:06"), "motion", None, False),
            ]
        },
        ZONE,
    )
    assert recordings[0]["detections"] == ["person", "pet"]
    assert recordings[1]["detections"] == ["radar_motion", "motion"]


def test_recognized_names_label_their_clip_once_in_order():
    recordings = [
        clip("2026-12-03T08:00:00", "2026-12-03T08:01:00"),
        clip("2026-12-03T09:00:00", "2026-12-03T09:00:20"),
        clip("2026-12-03T10:00:00", "2026-12-03T10:00:20"),
        clip("not a time", "2026-12-03T10:00:20"),
    ]
    assign(
        recordings,
        {
            "camera.front_door": [
                (utc("2026-12-03T07:00:05"), "person", "Peter", True),
                (utc("2026-12-03T07:00:10"), "person", None, False),
                (utc("2026-12-03T07:00:20"), "person", "Anna", True),
                (utc("2026-12-03T07:00:30"), "person", "Peter", True),
                (utc("2026-12-03T08:00:05"), "pet", None, False),
                # Later than 30 s after the last clip ended: no clip, so no name.
                (utc("2026-12-03T09:01:00"), "person", "Peter", True),
            ]
        },
        ZONE,
    )
    assert [r["persons"] for r in recordings] == [["Peter", "Anna"], [], [], []]
    assert [r["detections"] for r in recordings] == [["person"], ["pet"], [], []]
    assert [r["known"] for r in recordings] == [True, False, False, False]


def test_a_recognized_person_without_a_name_marks_its_clip_known():
    """#502: `known` marks a clip with a person whom Eufy recognized, named or
    not. An unrecognized person in the same clip does not undo it, and a stranger
    in it keeps its own type. A stranger is a person too."""
    recordings = [
        clip("2026-12-03T08:00:00", "2026-12-03T08:01:00"),
        clip("2026-12-03T09:00:00", "2026-12-03T09:01:00"),
        clip("2026-12-03T10:00:00", "2026-12-03T10:01:00"),
        clip("2026-12-03T11:00:00", "2026-12-03T11:01:00"),
        clip("2026-12-03T11:00:00", "2026-12-03T11:01:00", "camera.garden"),
        clip("2026-12-03T12:00:00", "2026-12-03T12:01:00", "camera.garden"),
    ]
    assign(
        recordings,
        {
            "camera.front_door": [
                (utc("2026-12-03T07:00:05"), "person", None, True),
                (utc("2026-12-03T07:00:10"), "person", None, False),
                (utc("2026-12-03T08:00:05"), "person", None, False),
                (utc("2026-12-03T08:00:10"), "stranger", None, False),
                (utc("2026-12-03T09:00:05"), "pet", None, False),
                # Later than 30 s after the last clip ended: no clip.
                (utc("2026-12-03T10:02:00"), "person", None, True),
            ],
            "camera.garden": [
                (utc("2026-12-03T10:00:05"), "person", "Anna", True),
                (utc("2026-12-03T10:00:20"), "stranger", None, False),
                (utc("2026-12-03T11:00:05"), "stranger", None, False),
            ],
        },
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [
        ["person"],
        ["person", "stranger"],
        ["pet"],
        [],
        ["person", "stranger"],
        ["person", "stranger"],
    ]
    assert [r["persons"] for r in recordings] == [[], [], [], [], ["Anna"], []]
    assert [r["known"] for r in recordings] == [True, False, False, False, True, False]


def test_a_homebase_ring_labels_its_clip_without_a_notification():
    """#400: a doorbell press marked in the HomeBase row is a ring, whatever the
    notifications say, and the row's own flag leaves the list."""
    recordings = [
        {**clip("2026-12-03T08:00:00", "2026-12-03T08:01:00"), "ring": True},
        {**clip("2026-12-03T09:00:00", "2026-12-03T09:01:00"), "ring": True},
        {**clip("2026-12-03T10:00:00", "2026-12-03T10:01:00"), "ring": True},
        {**clip("2026-12-03T11:00:00", "2026-12-03T11:01:00"), "ring": False},
        {**clip("2026-12-03T12:00:00", "2026-12-03T12:01:00"), "ring": "true"},
        {**clip("not a time", "2026-12-03T13:01:00"), "ring": True},
    ]
    assign(
        recordings,
        {
            "camera.front_door": [
                (utc("2026-12-03T07:00:05"), "person", None, False),
                (utc("2026-12-03T08:00:05"), "motion", None, False),
                # The notification of this ring came too late for any clip.
                (utc("2026-12-03T08:05:00"), "ring", None, False),
            ]
        },
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [
        ["person", "ring"],
        ["ring"],
        ["ring"],
        [],
        [],
        ["ring"],
    ]
    assert not any("ring" in r for r in recordings)


def test_linked_is_per_recording_and_keeps_real_detections():
    """#583: matching windows share detections but never automation marks."""
    window = clip("2026-12-03T08:00:00", "2026-12-03T08:00:20")
    recordings = [
        {**window, "linked": True},
        window,
        {**clip("2026-12-03T09:00:00", "2026-12-03T09:00:20"), "linked": True},
        {
            **clip("2026-12-03T10:00:00", "2026-12-03T10:00:20"),
            "ring": True,
            "linked": True,
        },
    ]
    assign(
        recordings,
        {
            "camera.front_door": [
                (utc("2026-12-03T07:00:04"), "person", "Sample", True),
                (utc("2026-12-03T08:00:04"), "motion", None, False),
            ]
        },
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [
        ["person", "linked"],
        ["person"],
        ["motion", "linked"],
        ["ring", "linked"],
    ]
    assert recordings[0]["known"] and recordings[0]["persons"] == ["Sample"]
    assert all("linked" not in r for r in recordings)
    assert occurrences([state("2026-12-03T07:00:04+00:00", "linked")]) == []


def test_a_ring_notification_before_a_homebase_ring_labels_no_earlier_clip():
    """#400: a ring notification 5 s before its clip would label the clip before
    it. A HomeBase ring that follows within 2 to 30 s takes the notification."""
    recordings = [
        clip("2026-12-03T08:00:00", "2026-12-03T08:00:50"),
        {**clip("2026-12-03T08:01:05", "2026-12-03T08:01:40"), "ring": True},
        # A press during a running clip that the HomeBase did not mark.
        clip("2026-12-03T09:00:00", "2026-12-03T09:01:00"),
        # A marked clip 40 s after a notification is too late to take it.
        clip("2026-12-03T10:00:00", "2026-12-03T10:00:30"),
        {**clip("2026-12-03T10:01:00", "2026-12-03T10:01:30"), "ring": True},
        # A marked clip that began before the notification does not take it.
        {**clip("2026-12-03T11:00:00", "2026-12-03T11:00:10"), "ring": True},
        clip("2026-12-03T11:00:15", "2026-12-03T11:00:40"),
        # A marked clip exactly 30 s after the notification still takes it.
        clip("2026-12-03T12:00:00", "2026-12-03T12:00:20"),
        {**clip("2026-12-03T12:00:55", "2026-12-03T12:01:20"), "ring": True},
        clip("2026-12-03T08:00:00", "2026-12-03T08:00:50", "camera.back_door"),
        clip("2026-12-03T08:01:05", "2026-12-03T08:01:40", "camera.back_door"),
    ]
    notice = [
        (utc("2026-12-03T07:00:10"), "person", None, False),
        (utc("2026-12-03T07:01:00"), "ring", None, False),
        (utc("2026-12-03T08:00:30"), "ring", None, False),
        (utc("2026-12-03T09:00:20"), "ring", None, False),
        (utc("2026-12-03T10:00:20"), "ring", None, False),
        (utc("2026-12-03T11:00:25"), "ring", None, False),
    ]
    assign(
        recordings,
        {"camera.front_door": notice, "camera.back_door": notice},
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [
        ["person"],
        ["ring"],
        ["ring"],
        ["ring"],
        ["ring"],
        ["ring"],
        ["ring"],
        [],
        ["ring"],
        # Without a HomeBase ring the notifications label the clips as before.
        ["person", "ring"],
        [],
    ]


def record(hass, entity_id: str, when: str, kind: str, **extra) -> None:
    """Write a notification as recorded at its own time, not at the test's time."""
    moment = datetime.fromisoformat(when)
    hass.states.async_set(
        entity_id,
        when,
        {"event_type": kind, "occurred_at": None, **extra},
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
    record(
        hass,
        event,
        "2026-12-03T07:11:18.820+00:00",
        "person",
        recognition="known",
        person_name="Peter",
    )
    record(hass, event, "2026-12-03T07:11:21+00:00", "motion")
    # #502: a person whom Eufy recognized without a name, and a stranger.
    record(hass, event, "2026-12-03T08:00:03+00:00", "person", recognition="known")
    record(hass, event, "2026-12-03T08:00:06+00:00", "person", recognition="unknown")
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
            "2026-12-03T09:00:00": ["person", "stranger"],
        }
        # #372: the recorder keeps the name of a recognized person.
        assert [r["persons"] for r in data["recordings"]] == [[], ["Peter"], []]
        # The list is newest first.
        assert [r["known"] for r in data["recordings"]] == [True, True, False]

        # #532: a calendar lookup has the same types, without names or handles.
        assert await (await client.get(URL + "&summary=types")).json() == {
            "complete": True,
            "types": {"camera.front_door": ["person", "pet", "stranger"]},
        }
        api.request.assert_awaited_with(
            "GET", "/v1/recordings?cameras=CAM123&date=2026-12-03&summary=types"
        )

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
            assert [r["persons"] for r in data["recordings"]] == [[], [], []]
            assert [r["known"] for r in data["recordings"]] == [False, False, False]

            assert await (await client.get(URL + "&summary=types")).json() == {
                "complete": True,
                "types": {"camera.front_door": ["unclassified"]},
            }

        # A failing recorder query leaves the list intact, without types.
        with patch(
            "homeassistant.components.recorder.history.get_significant_states",
            side_effect=RuntimeError("database locked"),
        ):
            response = await client.get(URL)
            assert response.status == 200
            data = await response.json()
            assert [r["detections"] for r in data["recordings"]] == [[], [], []]
            assert [r["known"] for r in data["recordings"]] == [False, False, False]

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


async def test_events_view_labels_a_homebase_ring_without_the_recorder(
    hass, hass_client, viewer_setup
):
    """#400: without a recorder the HomeBase row still marks a doorbell press."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    bridge = bridge_rows(
        ("2026-12-03T08:11:14", "2026-12-03T08:11:44"),
        ("2026-12-03T09:00:00", "2026-12-03T09:00:10"),
        ("2026-12-03T10:00:00", "2026-12-03T10:00:10"),
    )
    for row, ring in zip(bridge["recordings"], (True, False, "true"), strict=True):
        row["ring"] = ring
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    with patch.object(api, "request", AsyncMock(return_value=bridge)):
        response = await client.get(URL)
        assert response.status == 200
        data = await response.json()
        assert await (await client.get(URL + "&summary=types")).json() == {
            "complete": True,
            "types": {"camera.front_door": ["ring", "unclassified"]},
        }
    assert {r["start"]: r["detections"] for r in data["recordings"]} == {
        "2026-12-03T08:11:14": ["ring"],
        "2026-12-03T09:00:00": [],
        "2026-12-03T10:00:00": [],
    }
    assert not any("ring" in r for r in data["recordings"])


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


async def test_event_permission_revoked_after_recorder_read_removes_names_and_types(
    recorder_mock, hass, hass_client, viewer_setup
):
    """Keep the camera recording, redact labels even when the station answers last."""
    from custom_components.eufy_viewer.recording_types import notifications_for

    await hass.config.async_set_time_zone("Europe/Amsterdam")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    assert event
    record(
        hass,
        event,
        "2026-12-03T07:11:18+00:00",
        "person",
        recognition="known",
        person_name="Sample",
    )
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    completed = asyncio.Event()
    revoked = set()
    permissions = Mock()
    permissions.check_entity.side_effect = lambda entity, _policy: entity not in revoked

    async def labels(*args):
        data = await notifications_for(*args)
        assert any(data.values())
        completed.set()
        return data

    async def response(*args):
        await asyncio.wait_for(completed.wait(), 3)
        revoked.add(event)
        return bridge_rows(("2026-12-03T08:11:14", "2026-12-03T08:11:44"))

    client = await hass_client()
    with (
        patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ),
        patch(
            "custom_components.eufy_viewer.recordings.notifications_for",
            side_effect=labels,
        ),
        patch.object(viewer_setup.runtime_data.api, "request", side_effect=response),
    ):
        result = await (await client.get(URL)).json()
        row = result["recordings"][0]
        assert row["persons"] == [] and not row["known"] and row["detections"] == []
        completed.clear()
        revoked.clear()
        summary = await (await client.get(URL + "&summary=types")).json()
        assert summary == {
            "complete": True,
            "types": {"camera.front_door": ["unclassified"]},
        }


def test_duplicate_matching_keeps_doorbell_marks_and_repeated_hours_distinct():
    window = clip("2026-12-03T08:00:00", "2026-12-03T08:00:20")
    repeated = clip("2026-10-25T02:05:00", "2026-10-25T02:05:20")
    recordings = [{**window, "ring": True}, window, repeated, repeated.copy()]
    assign(
        recordings,
        {"camera.front_door": [(utc("2026-10-25T00:05:02"), "person", "Sample", True)]},
        ZONE,
    )
    assert [r["detections"] for r in recordings] == [["ring"], [], [], ["person"]]
    assert [r["persons"] for r in recordings] == [[], [], [], ["Sample"]]
