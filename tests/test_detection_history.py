"""Historical queries must never publish detections or infer them from clips."""

from dataclasses import replace
from unittest.mock import AsyncMock, Mock, patch

import probatio as vol
import pytest
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant.components.recorder.common import async_wait_recording_done

from custom_components.eufy_viewer.api import BridgeError
from custom_components.eufy_viewer.const import DOMAIN

from .test_recording_types import bridge_rows, record
from .test_viewers import viewer_setup as _viewer_setup

viewer_setup = _viewer_setup
CAMERA = "camera.front_door"
DAY = "2026-12-03"


async def get_history(hass, cameras=CAMERA, day=DAY, context=None):
    data = {"entity_id": cameras}
    if day is not None:
        data["date"] = day
    return await hass.services.async_call(
        DOMAIN,
        "get_detection_history",
        data,
        blocking=True,
        return_response=True,
        context=context,
    )


async def test_history_separates_recording_starts_from_detections_without_replay(
    recorder_mock, hass, viewer_setup
):
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    registry = er.async_get(hass)
    event = registry.async_get_entity_id("event", DOMAIN, "CAM123_event")
    record(hass, event, "2026-12-03T07:00:06+00:00", "motion")
    record(
        hass,
        event,
        "2026-12-03T07:00:08+00:00",
        "person",
        recognition="known",
        person_name="Sample",
    )
    # An unknown person still counts. A vehicle need not have a recording.
    record(
        hass,
        event,
        "2026-12-03T08:00:06+00:00",
        "person",
        recognition="unknown",
        occurred_at="2026-12-03T08:00:02Z",
    )
    record(hass, event, "2026-12-03T08:11:12+00:00", "vehicle")
    # Recorder matching reads into the next local day.
    record(hass, event, "2026-12-03T23:00:06+00:00", "vehicle")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    before = hass.states.get(event)
    alerts = []
    hass.bus.async_listen("eufy_viewer_event", alerts.append)
    data = bridge_rows(
        ("2026-12-03T12:00:00", "2026-12-03T12:01:00"),
        ("2026-12-03T08:00:00", "2026-12-03T08:01:00"),
        ("2026-12-03T09:00:00", "2026-12-03T09:01:00"),
        ("2026-12-03T13:00:00", "2026-12-03T13:01:00"),
    )
    data["recordings"][-1]["ring"] = True
    data["recordings"].append(data["recordings"][0].copy())
    coordinator = viewer_setup.runtime_data
    registry.async_get_or_create(
        "camera",
        DOMAIN,
        "OTHER_camera",
        config_entry=viewer_setup,
        suggested_object_id="side",
    )
    coordinator.data.cameras["OTHER"] = replace(
        coordinator.data.cameras["CAM123"], serial="OTHER"
    )
    with patch.object(
        coordinator.api, "request", AsyncMock(return_value=data)
    ) as query:
        result = await get_history(hass, [CAMERA, CAMERA, "camera.side"])
        query.assert_awaited_once_with(
            "GET", "/v1/recordings?cameras=CAM123,OTHER&date=2026-12-03&summary=types"
        )
        assert result == {
            "date": DAY,
            "source": "history",
            "cameras": {
                CAMERA: {
                    "recordings_complete": True,
                    "recorder_read": True,
                    "last_motion": "2026-12-03T07:00:06+00:00",
                    "last_person": "2026-12-03T08:00:02+00:00",
                    "last_vehicle": "2026-12-03T08:11:12+00:00",
                    "last_recording": "2026-12-03T12:00:00+00:00",
                    "last_unclassified": "2026-12-03T11:00:00+00:00",
                },
                "camera.side": {
                    "recordings_complete": True,
                    "recorder_read": False,
                    "last_motion": None,
                    "last_person": None,
                    "last_vehicle": None,
                    "last_recording": None,
                    "last_unclassified": None,
                },
            },
        }
        with pytest.raises(ServiceValidationError) as limited:
            await get_history(hass, "camera.side")
        assert limited.value.translation_key == "history_rate_limit"
        query.assert_awaited_once()
        coordinator.next_history_query -= 60
        assert await get_history(hass, [CAMERA, "camera.side"]) == result
    await hass.async_block_till_done()
    assert hass.states.get(event) is before
    assert not alerts


async def test_linked_history_without_recorder(hass, hass_client, viewer_setup):
    """#583: only a true bridge marker classifies the target, without an alert."""
    await hass.config.async_set_time_zone("UTC")
    data = bridge_rows(
        (DAY + "T08:00:00", DAY + "T08:00:10"),
        (DAY + "T08:05:00", DAY + "T08:05:10"),
        (DAY + "T08:10:00", DAY + "T08:10:10"),
        (DAY + "T08:15:00", DAY + "T08:15:10"),
    )
    for row, marker in zip(data["recordings"], (False, 1, "true", True), strict=True):
        row.update(linked=marker, automation_id=123)
    alerts = []
    hass.bus.async_listen("eufy_viewer_event", alerts.append)
    client = await hass_client()
    url = f"/api/eufy_viewer/events?entities={CAMERA}&date={DAY}"
    with patch.object(viewer_setup.runtime_data.api, "request", return_value=data):
        rows = (await (await client.get(url)).json())["recordings"]
        assert [r["detections"] for r in rows] == [["linked"], [], [], []]
        assert all("linked" not in r and "automation_id" not in r for r in rows)
        summary = await (await client.get(url + "&summary=types")).json()
        assert summary["types"] == {CAMERA: ["linked", "unclassified"]}
        camera = (await get_history(hass))["cameras"][CAMERA]
        assert not camera["recorder_read"]
        assert camera["last_recording"] == DAY + "T08:15:00+00:00"
        assert camera["last_unclassified"] == DAY + "T08:10:00+00:00"
        assert camera["last_motion"] is None
    await hass.async_block_till_done()
    assert not alerts


async def test_history_default_day_partial_stays_unclassified(hass, viewer_setup):
    await hass.config.async_set_time_zone("UTC")
    today = dt_util.now().date().isoformat()
    coordinator = viewer_setup.runtime_data
    coordinator.data.cameras["CAM123"].capabilities.update(
        recordings={"available": False}, recordingPreviews={"available": True}
    )
    data = bridge_rows((today + "T00:01:00", today + "T00:01:10"))
    # A HomeBase 2 preview has no confirmed linked-event marker.
    data["recordings"][0]["linked"] = True
    data.update(complete=False, truncated=True, preview_cameras=["CAM123"])
    with patch.object(
        coordinator.api, "request", AsyncMock(return_value=data)
    ) as query:
        result = await get_history(hass, day=None)
        query.assert_awaited_once_with(
            "GET", f"/v1/recordings?cameras=CAM123&date={today}&summary=types"
        )
        assert result["date"] == today
        assert result["cameras"][CAMERA] == {
            "recordings_complete": False,
            "recorder_read": False,
            "last_motion": None,
            "last_person": None,
            "last_vehicle": None,
            "last_recording": today + "T00:01:00+00:00",
            "last_unclassified": today + "T00:01:00+00:00",
        }


async def test_history_checks_camera_and_event_access_again_after_request(
    recorder_mock, hass, viewer_setup
):
    await hass.config.async_set_time_zone("UTC")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    record(hass, event, "2026-12-03T07:00:06+00:00", "person")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    user = Mock(is_active=True)
    denied = set()
    user.permissions.check_entity.side_effect = lambda entity, _: entity not in denied
    context = Context(user_id="test")
    coordinator = viewer_setup.runtime_data

    async def revoke(*args):
        denied.add(revoked)
        return bridge_rows(("2026-12-03T07:00:00", "2026-12-03T07:01:00"))

    with (
        patch.object(
            hass.auth, "async_get_user", AsyncMock(return_value=user)
        ) as lookup,
        patch.object(coordinator.api, "request", side_effect=revoke) as query,
    ):
        revoked = event
        camera = (await get_history(hass, context=context))["cameras"][CAMERA]
        assert not camera["recorder_read"] and camera["last_person"] is None
        assert camera["last_unclassified"] == "2026-12-03T07:00:00+00:00"
        denied.clear()
        coordinator.next_history_query -= 60
        revoked = CAMERA
        with pytest.raises(Unauthorized):
            await get_history(hass, context=context)
        # Now already denied, then deleted. Neither case reaches the bridge.
        with pytest.raises(Unauthorized):
            await get_history(hass, context=context)
        lookup.return_value = None
        with pytest.raises(Unauthorized):
            await get_history(hass, context=context)
        assert query.await_count == 2


async def test_history_validates_before_read_and_rate_limits_failures(
    hass, viewer_setup
):
    with patch.object(
        viewer_setup.runtime_data.api, "request", side_effect=BridgeError("busy")
    ) as query:
        for data in (
            {"day": "2026-02-30"},
            {"cameras": []},
            {"cameras": "light.entry"},
        ):
            with pytest.raises(vol.Invalid):
                await get_history(hass, **data)
        query.assert_not_awaited()
        with pytest.raises(HomeAssistantError) as busy:
            await get_history(hass)
        assert busy.value.translation_key == "history_unavailable"
        with pytest.raises(ServiceValidationError):
            await get_history(hass)
        query.assert_awaited_once()


async def test_history_does_not_invent_an_offset_for_a_repeated_hour(
    hass, viewer_setup
):
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    data = bridge_rows(("2026-10-25T02:10:00", "2026-10-25T02:10:05"))
    with patch.object(viewer_setup.runtime_data.api, "request", return_value=data):
        camera = (await get_history(hass, day="2026-10-25"))["cameras"][CAMERA]
        assert not camera["recordings_complete"]
        assert camera["last_recording"] is None
        assert camera["last_unclassified"] is None


@pytest.mark.parametrize("same_handle", [True, False])
async def test_duplicate_classified_clip_has_no_unclassified_time(
    recorder_mock, hass, hass_client, viewer_setup, same_handle
):
    """The bridge may issue a distinct opaque handle for every returned row."""
    await hass.config.async_set_time_zone("UTC")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    record(hass, event, "2026-12-03T08:00:03+00:00", "person")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    window = ("2026-12-03T08:00:00", "2026-12-03T08:00:20")
    data = bridge_rows(window, window)
    if same_handle:
        data["recordings"][1]["id"] = data["recordings"][0]["id"]
    client = await hass_client()
    with patch.object(viewer_setup.runtime_data.api, "request", return_value=data):
        camera = (await get_history(hass))["cameras"][CAMERA]
        assert camera["last_unclassified"] is None
        assert camera["last_person"] == "2026-12-03T08:00:03+00:00"
        url = f"/api/eufy_viewer/events?entities={CAMERA}&date={DAY}"
        rows = (await (await client.get(url)).json())["recordings"]
        assert [row["id"] for row in rows] == [row["id"] for row in data["recordings"]]
        assert all(row["detections"] == ["person"] for row in rows)
        summary = await (await client.get(url + "&summary=types")).json()
        assert summary["types"] == {CAMERA: ["person"]}


async def test_late_notice_belongs_only_to_its_occurrence_day(
    recorder_mock, hass, viewer_setup
):
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    record(
        hass,
        event,
        "2026-12-03T23:01:31+00:00",
        "person",
        occurred_at="2026-12-03T22:59:55Z",
    )
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    data = bridge_rows(("2026-12-03T23:59:50", "2026-12-04T00:00:20"))
    coordinator = viewer_setup.runtime_data
    with patch.object(coordinator.api, "request", side_effect=[data, bridge_rows()]):
        yesterday = (await get_history(hass))["cameras"][CAMERA]
        assert yesterday["last_person"] == "2026-12-03T22:59:55+00:00"
        assert yesterday["last_unclassified"] is None
        coordinator.next_history_query -= 60
        today = (await get_history(hass, day="2026-12-04"))["cameras"][CAMERA]
        assert today["recorder_read"] and today["last_person"] is None


@pytest.mark.parametrize("ring_position", [0, 1, 2])
@pytest.mark.parametrize("ring_end", ["08:00:05", "08:00:59"])
async def test_same_start_windows_ignore_handle_order(
    recorder_mock, hass, hass_client, viewer_setup, ring_position, ring_end
):
    """Identical input times in any order must yield the same labels and history."""
    await hass.config.async_set_time_zone("UTC")
    event = er.async_get(hass).async_get_entity_id("event", DOMAIN, "CAM123_event")
    record(hass, event, DAY + "T08:00:01+00:00", "ring")
    record(hass, event, DAY + "T08:00:40+00:00", "person")
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    window = (DAY + "T08:00:00", DAY + "T08:00:59")
    data = bridge_rows(window, window, (window[0], DAY + "T" + ring_end))
    rows = data["recordings"]
    rows.insert(ring_position, {**rows.pop(), "ring": True})
    client = await hass_client()
    with patch.object(viewer_setup.runtime_data.api, "request", return_value=data):
        camera = (await get_history(hass))["cameras"][CAMERA]
        assert camera["last_unclassified"] is None
        url = f"/api/eufy_viewer/events?entities={CAMERA}&date={DAY}"
        listed = (await (await client.get(url)).json())["recordings"]
        for index, row in enumerate(listed):
            assert row["detections"] == (
                ["ring"] if index == ring_position else ["person"]
            )
        summary = await (await client.get(url + "&summary=types")).json()
        assert summary["types"] == {CAMERA: ["person", "ring"]}
