"""Recording access must enforce HA entity permissions and propagate cancellation."""

import asyncio
from unittest.mock import ANY, AsyncMock, Mock, PropertyMock, patch

import pytest

from custom_components.eufy_viewer.api import BridgeError
from custom_components.eufy_viewer.recordings import DELETE_LIMIT

from .test_viewers import viewer_setup as _viewer_setup

viewer_setup = _viewer_setup

BASE = "/api/eufy_viewer/recordings/camera.front_door"
CLIP = "a" * 32


def file_download(body, media=None):
    async def download(*_, target, **kwargs):
        try:
            await target.write(body)
        except ValueError as err:
            raise BridgeError("Recording storage limit") from err
        return media

    return download


async def test_history_and_clip_are_authenticated_entity_routes(
    hass, hass_client, viewer_setup
):
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    data = {"recordings": [{"id": CLIP}], "returned": 1}
    with patch.object(api, "request", AsyncMock(return_value=data)) as query:
        response = await client.get(BASE + "?date=2026-09-05")
        assert response.status == 200
        assert await response.json() == data
        assert response.headers["Cache-Control"] == "no-store"
        query.assert_awaited_once_with("GET", "/v1/recordings/CAM123?date=2026-09-05")
    with patch.object(
        api, "recording_media", AsyncMock(side_effect=file_download(b"mp4"))
    ) as video:
        response = await client.get(BASE + "/" + CLIP)
        assert response.status == 200
        assert response.content_type == "video/mp4"
        assert await response.read() == b"mp4"
        video.assert_awaited_once_with("CAM123", CLIP, target=ANY)


async def test_denied_entity_and_invalid_paths_never_reach_bridge(
    hass, hass_client, viewer_setup
):
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    with (
        patch.object(api, "request") as query,
        patch.object(api, "recording_media") as video,
    ):
        for url, status in [
            (BASE, 400),
            (BASE + "/not-an-id", 400),
            (BASE.replace("camera.", "sensor.") + "?date=2026-09-05", 404),
        ]:
            assert (await client.get(url)).status == status
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            assert (await client.get(BASE + "/" + CLIP)).status == 403
        query.assert_not_called()
        video.assert_not_called()


async def test_upstream_error_is_redacted(hass, hass_client, viewer_setup):
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        side_effect=BridgeError("secret path and token"),
    ):
        response = await client.get(BASE + "/" + CLIP)
        assert response.status == 502
        assert "secret" not in await response.text()


async def test_browser_abort_cancels_pending_download(hass, hass_client, viewer_setup):
    client = await hass_client()
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def pending(*_, **kwargs):
        started.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    with patch.object(
        viewer_setup.runtime_data.api, "recording_media", side_effect=pending
    ):
        task = asyncio.create_task(client.get(BASE + "/" + CLIP))
        await asyncio.wait_for(started.wait(), 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.wait_for(cancelled.wait(), 2)


async def test_stop_recovery_reason_is_forwarded(hass, hass_client, viewer_setup):
    from custom_components.eufy_viewer.api import BridgeRecordingError

    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "request",
        side_effect=BridgeRecordingError("live_stopping", 409),
    ):
        response = await client.get(BASE + "?date=2026-09-05")
        assert response.status == 409
        assert await response.json() == {"error": "live_stopping"}


async def test_events_and_calendar_map_camera_permissions(
    hass, hass_client, viewer_setup
):
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    url = "/api/eufy_viewer/events?entities=camera.front_door"
    row = {
        "serial": "CAM123",
        "id": CLIP,
        "start": "2026-09-05T12:00:00",
        "end": "2026-09-05T12:01:00",
        "thumbnail": True,
        "storage_path": "must not escape",
    }
    with patch.object(
        api, "request", AsyncMock(return_value={"recordings": [row], "complete": True})
    ) as query:
        response = await client.get(url + "&date=2026-09-05")
        assert response.status == 200
        data = await response.json()
        assert data["recordings"][0]["entity_id"] == "camera.front_door"
        # Without a recorder there are no recorded notifications to label with.
        assert data["recordings"][0]["detections"] == []
        assert "storage_path" not in str(data)
        query.assert_awaited_once_with(
            "GET", "/v1/recordings?cameras=CAM123&date=2026-09-05"
        )
    with patch.object(api, "request", AsyncMock(return_value={"days": ["2026-09-05"]})):
        response = await client.get(url + "&month=2026-09")
        assert response.status == 200
        assert await response.json() == {"days": ["2026-09-05"], "scope": "homebase"}
    with patch.object(
        api, "recording_thumbnail", AsyncMock(return_value=b"jpeg")
    ) as image:
        response = await client.get(BASE + "/" + CLIP + "/thumbnail")
        assert response.content_type == "image/jpeg"
        image.assert_awaited_once_with("CAM123", CLIP)


async def test_events_reject_partial_malformed_and_unauthorized_results(
    hass, hass_client, viewer_setup
):
    client = await hass_client()
    api = viewer_setup.runtime_data.api
    url = "/api/eufy_viewer/events?entities=camera.front_door"
    with patch.object(api, "request", AsyncMock()) as query:
        for suffix in ("", "&month=2026-09&date=2026-09-05", "&date=no", "&month=no"):
            assert (await client.get(url + suffix)).status == 400
        assert (
            await client.get("/api/eufy_viewer/events?date=2026-09-05")
        ).status == 400
        assert (await client.get(BASE + "/" + CLIP + "/unsafe")).status == 400
        query.assert_not_called()
        for result in (
            None,
            {"complete": False, "recordings": []},
            {"complete": True, "recordings": [{"serial": "DENIED"}]},
            {
                "complete": True,
                "recordings": [{"serial": "CAM123", "id": CLIP, "start": 0}],
            },
        ):
            query.return_value = result
            assert (await client.get(url + "&date=2026-09-05")).status == 502
        for result in ({"days": ["2026-10-01"]}, {"days": [1]}, {"days": None}):
            query.return_value = result
            assert (await client.get(url + "&month=2026-09")).status == 502
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            query.reset_mock()
            assert (await client.get(url + "&month=2026-09")).status == 403
            assert (await client.get(BASE + "/" + CLIP + "/thumbnail")).status == 403
            query.assert_not_called()


async def test_calendar_does_not_leak_days_of_other_cameras(
    hass, hass_client, viewer_setup
):
    from dataclasses import replace

    coordinator = viewer_setup.runtime_data
    original = coordinator.data
    coordinator.async_set_updated_data(
        replace(
            original,
            cameras={**original.cameras, "PRIVATE": original.cameras["CAM123"]},
        )
    )
    client = await hass_client()
    with patch.object(coordinator.api, "request") as query:
        response = await client.get(
            "/api/eufy_viewer/events?entities=camera.front_door&month=2026-09"
        )
        assert response.status == 403
        query.assert_not_called()


async def test_unsupported_recordings_never_reach_bridge(
    hass, hass_client, viewer_setup
):
    info = viewer_setup.runtime_data.data.cameras["CAM123"]
    info.capabilities["recordings"] = {
        "available": False,
        "status": "unsupported",
        "reason": "camera_media_unverified",
    }
    client = await hass_client()
    with (
        patch.object(viewer_setup.runtime_data.api, "request") as query,
        patch.object(viewer_setup.runtime_data.api, "recording_media") as media,
    ):
        for path in (
            BASE + "?date=2026-09-11",
            BASE + "/" + CLIP,
            BASE + "/" + CLIP + "/thumbnail",
            "/api/eufy_viewer/events?entities=camera.front_door&date=2026-09-11",
        ):
            response = await client.get(path)
            assert response.status == 503
            assert (await response.json())["error"] == "capability_unavailable"
        query.assert_not_called()
        media.assert_not_called()


async def test_unsupported_other_camera_keeps_authorized_calendar_available(
    hass, hass_client, viewer_setup
):
    from custom_components.eufy_viewer.api import BridgeState

    from .conftest import STATE

    second = {
        **STATE["cameras"][0],
        "serial": "SOLO",
        "name": "Standalone",
        "capabilities": {
            "recordings": {
                "available": False,
                "status": "unsupported",
                "reason": "standalone_transport_unverified",
            }
        },
    }
    viewer_setup.runtime_data.async_set_updated_data(
        BridgeState.parse({**STATE, "cameras": [STATE["cameras"][0], second]})
    )
    await hass.async_block_till_done()
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "request",
        AsyncMock(return_value={"days": ["2026-09-11"]}),
    ) as query:
        url = "/api/eufy_viewer/events?entities=camera.front_door&month=2026-09"
        assert (await client.get(url)).status == 200
        query.assert_awaited_once_with(
            "GET", "/v1/recording-days?cameras=CAM123&month=2026-09"
        )
        permissions = Mock()
        permissions.check_entity.side_effect = lambda entity, policy: (
            entity != "camera.standalone"
        )
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            query.reset_mock()
            assert (await client.get(url)).status == 403
            query.assert_not_called()


async def test_direct_recording_route_maps_reserve_errors_to_json(
    hass, hass_client, viewer_setup
):
    from contextlib import asynccontextmanager

    from custom_components.eufy_viewer.api import BridgeRecordingError
    from custom_components.eufy_viewer.const import DOMAIN

    client = await hass_client()
    playback = hass.data[DOMAIN]["playback"]

    @asynccontextmanager
    async def busy_reserve():
        raise BridgeRecordingError("recording_busy", 409)
        yield

    with patch.object(playback, "reserve", busy_reserve):
        response = await client.get(BASE + "/" + CLIP)
        assert response.status == 409
        assert response.headers.get("Cache-Control") == "no-store"
        assert await response.json() == {"error": "recording_busy"}


async def test_multi_bridge_events_cancels_sibling_on_failure(
    hass, hass_client, viewer_setup
):
    from pytest_homeassistant.common import MockConfigEntry

    from custom_components.eufy_viewer.api import BridgeRecordingError, BridgeState
    from custom_components.eufy_viewer.const import DOMAIN

    from .conftest import STATE

    second_state = {
        **STATE,
        "bridge_id": "bridge-456",
        "cameras": [{**STATE["cameras"][0], "serial": "CAM456", "name": "Side door"}],
    }
    second = MockConfigEntry(
        domain=DOMAIN,
        unique_id="bridge-456",
        data={"url": "http://second:8080", "token": "t" * 32},
    )
    second.add_to_hass(hass)
    with (
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.state",
            AsyncMock(return_value=BridgeState.parse(second_state)),
        ),
        patch(
            "custom_components.eufy_viewer.coordinator.EufyCoordinator.start",
        ),
    ):
        assert await hass.config_entries.async_setup(second.entry_id)
        await hass.async_block_till_done()

    sibling_started = asyncio.Event()
    sibling_cancelled = asyncio.Event()

    async def slow_sibling(*_args):
        sibling_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            sibling_cancelled.set()
            raise

    async def failing_first(*_args):
        await sibling_started.wait()
        raise BridgeRecordingError("recording_busy", 409)

    client = await hass_client()
    with (
        patch.object(viewer_setup.runtime_data.api, "request", failing_first),
        patch.object(second.runtime_data.api, "request", slow_sibling),
    ):
        response = await client.get(
            "/api/eufy_viewer/events?entities=camera.front_door,camera.side_door&date=2026-09-11"
        )
        assert response.status == 409
        assert await response.json() == {"error": "recording_busy"}
        assert sibling_cancelled.is_set()


DELETE = "/api/eufy_viewer/events/delete"


def delete_ready(setup, ready=True):
    from dataclasses import replace

    coordinator = setup.runtime_data
    coordinator.async_set_updated_data(
        replace(coordinator.data, recording_delete=ready)
    )
    return coordinator


async def test_delete_sends_listed_recordings_once_to_their_bridge(
    hass, hass_client, viewer_setup
):
    coordinator = delete_ready(viewer_setup)
    client = await hass_client()
    other = "b" * 32
    with patch.object(
        coordinator.api, "delete_recordings", AsyncMock(return_value=2)
    ) as delete:
        response = await client.post(
            DELETE,
            json={
                "recordings": [
                    {"entity_id": "camera.front_door", "id": CLIP},
                    {"entity_id": "camera.front_door", "id": other},
                ]
            },
        )
        assert response.status == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert await response.json() == {"deleted": 2}
        delete.assert_awaited_once_with(
            [{"serial": "CAM123", "id": CLIP}, {"serial": "CAM123", "id": other}]
        )
    state = hass.states.get("camera.front_door")
    assert state.attributes["viewer_recording_delete"] is True


async def test_delete_is_for_administrators_and_valid_recordings_only(
    hass, hass_client, hass_read_only_access_token, viewer_setup
):
    coordinator = delete_ready(viewer_setup)
    item = {"entity_id": "camera.front_door", "id": CLIP}
    with patch.object(coordinator.api, "delete_recordings", AsyncMock()) as delete:
        reader = await hass_client(hass_read_only_access_token)
        assert (await reader.post(DELETE, json={"recordings": [item]})).status == 403
        client = await hass_client()
        for body, status in [
            ({}, 400),
            ({"recordings": []}, 400),
            ({"recordings": [item, item]}, 400),
            ({"recordings": [{**item, "id": "x"}]}, 400),
            ({"recordings": [{**item, "entity_id": "sensor.front_door"}]}, 400),
            (
                {
                    "recordings": [
                        {**item, "id": f"{n:032x}"} for n in range(DELETE_LIMIT + 1)
                    ]
                },
                400,
            ),
            ({"recordings": [{**item, "entity_id": "camera.unknown"}]}, 404),
        ]:
            assert (await client.post(DELETE, json=body)).status == status
        assert (await client.post(DELETE, data="not json")).status == 400
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            assert (
                await client.post(DELETE, json={"recordings": [item]})
            ).status == 403
        delete.assert_not_called()
    # A bridge without the delete route offers no delete.
    delete_ready(viewer_setup, False)
    with patch.object(coordinator.api, "delete_recordings", AsyncMock()) as delete:
        response = await client.post(DELETE, json={"recordings": [item]})
        assert response.status == 503
        assert await response.json() == {"error": "capability_unavailable"}
        delete.assert_not_called()
    assert (
        hass.states.get("camera.front_door").attributes["viewer_recording_delete"]
        is False
    )


async def test_delete_failures_never_claim_success(hass, hass_client, viewer_setup):
    from custom_components.eufy_viewer.api import BridgeRecordingError

    coordinator = delete_ready(viewer_setup)
    client = await hass_client()
    body = {"recordings": [{"entity_id": "camera.front_door", "id": CLIP}]}
    for error, status, code in [
        (BridgeRecordingError("recording_expired", 410), 410, "recording_expired"),
        (BridgeRecordingError("recording_busy", 409), 409, "recording_busy"),
        (
            BridgeRecordingError("recording_delete_failed", 503),
            503,
            "recording_delete_failed",
        ),
        # The bridge may have received the delete. Its answer is unknown.
        (BridgeError("secret detail"), 503, "recording_delete_failed"),
        (TimeoutError(), 503, "recording_delete_failed"),
    ]:
        with patch.object(
            coordinator.api, "delete_recordings", AsyncMock(side_effect=error)
        ) as delete:
            response = await client.post(DELETE, json=body)
            assert response.status == status
            assert await response.json() == {"error": code}
            delete.assert_awaited_once()


async def test_delete_after_another_bridge_deleted_reports_a_partial_delete(
    hass, hass_client, viewer_setup
):
    from pytest_homeassistant.common import MockConfigEntry

    from custom_components.eufy_viewer.api import BridgeRecordingError, BridgeState
    from custom_components.eufy_viewer.const import DOMAIN

    from .conftest import STATE

    second_state = {
        **STATE,
        "bridge_id": "bridge-456",
        "recording_delete": 1,
        "cameras": [{**STATE["cameras"][0], "serial": "CAM456", "name": "Side door"}],
    }
    second = MockConfigEntry(
        domain=DOMAIN,
        unique_id="bridge-456",
        data={"url": "http://second:8080", "token": "t" * 32},
    )
    second.add_to_hass(hass)
    with (
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.state",
            AsyncMock(return_value=BridgeState.parse(second_state)),
        ),
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
    ):
        assert await hass.config_entries.async_setup(second.entry_id)
        await hass.async_block_till_done()
    first = delete_ready(viewer_setup)
    delete_ready(second)
    body = {
        "recordings": [
            {"entity_id": "camera.front_door", "id": CLIP},
            {"entity_id": "camera.side_door", "id": "b" * 32},
        ]
    }
    client = await hass_client()
    # The second bridge refuses before any delete, but the first one deleted.
    with (
        patch.object(
            first.api, "delete_recordings", AsyncMock(return_value=1)
        ) as earlier,
        patch.object(
            second.runtime_data.api,
            "delete_recordings",
            AsyncMock(side_effect=BridgeRecordingError("recording_expired", 410)),
        ) as later,
    ):
        response = await client.post(DELETE, json=body)
        assert response.status == 503
        assert await response.json() == {"error": "recording_delete_failed"}
        earlier.assert_awaited_once_with([{"serial": "CAM123", "id": CLIP}])
        later.assert_awaited_once_with([{"serial": "CAM456", "id": "b" * 32}])
    # Both bridges confirm.
    with (
        patch.object(first.api, "delete_recordings", AsyncMock(return_value=1)),
        patch.object(
            second.runtime_data.api, "delete_recordings", AsyncMock(return_value=1)
        ),
    ):
        response = await client.post(DELETE, json=body)
        assert response.status == 200
        assert await response.json() == {"deleted": 2}


@pytest.mark.parametrize("opt_in", [False, True])
async def test_bounded_camera_history_and_no_delete(
    hass, hass_client, viewer_setup, opt_in
):
    from dataclasses import replace

    coordinator = viewer_setup.runtime_data
    coordinator.data.cameras["CAM123"] = replace(
        coordinator.data.cameras["CAM123"], recording_context="f" * 32
    )
    camera = coordinator.data.cameras["CAM123"]
    camera.capabilities.update(
        recordings={"available": False},
        recordingPreviews={"available": True},
        recordingPlayback={"available": opt_in},
    )
    delete_ready(viewer_setup)
    assert (
        hass.states.get("camera.front_door").attributes["viewer_recording_delete"]
        is False
    )
    client = await hass_client()
    api = coordinator.api
    url = "/api/eufy_viewer/events?entities=camera.front_door&date=2026-09-11"
    row = {
        "id": CLIP,
        "playback_id": "b" * 32,
        "deletion_id": "c" * 32,
        "serial": "CAM123",
        "start": "2026-09-11T08:30:00",
        "end": "2026-09-11T08:30:12",
        "thumbnail": True,
    }
    page = {
        "recordings": [row],
        "complete": False,
        "truncated": False,
        "preview_cameras": ["CAM123"],
    }
    with (
        patch.object(api, "request", AsyncMock(return_value=page)) as query,
        patch.object(api, "recording_media") as media,
        patch.object(
            api, "recording_thumbnail", AsyncMock(return_value=b"jpeg")
        ) as thumbnail,
        patch.object(api, "delete_recordings") as delete,
    ):
        result = await (await client.get(url)).json()
        assert result["complete"] is False
        assert result["preview_entities"] == ["camera.front_door"]
        assert result["recordings"][0]["preview"] is True
        assert result["recordings"][0]["deletion_id"] == "c" * 32
        assert result["recordings"][0].get("playback_id") == (
            "b" * 32 if opt_in else None
        )
        single = await (await client.get(BASE + "?date=2026-09-11")).json()
        assert single["complete"] is False
        assert single["recordings"][0].get("playback_id") == (
            "b" * 32 if opt_in else None
        )
        assert not {"truncated", "preview_cameras"} & single.keys()
        assert "CAM123" not in str(single) and "f" * 32 not in str(single)
        assert "CAM123" not in str(result)
        assert (await client.get(BASE + "/" + CLIP + "/thumbnail")).status == 200
        thumbnail.assert_awaited_once_with("CAM123", CLIP)
        summary = await (await client.get(url + "&summary=types")).json()
        assert summary == {
            "types": {"camera.front_door": ["unclassified"]},
            "complete": False,
            "preview_entities": ["camera.front_door"],
        }
        if not opt_in:
            assert (await client.get(BASE + "/" + CLIP)).status == 503
            assert (await client.post(BASE + "/" + CLIP + "/playback")).status == 503
        media.assert_not_awaited()
        deny = await client.post(
            DELETE,
            json={"recordings": [{"entity_id": "camera.front_door", "id": CLIP}]},
        )
        assert deny.status == 503
        delete.assert_not_awaited()
        query.return_value = {**page, "recordings": [], "truncated": True}
        empty = await (await client.get(url)).json()
        assert empty == {
            "complete": False,
            "preview_entities": ["camera.front_door"],
            "recordings": [],
        }
        for ended in (False, "true", 1):
            query.return_value = {**page, "recordings": [], "previews_ended": ended}
            assert await (await client.get(url)).json() == empty
        query.return_value = {**page, "recordings": [], "previews_ended": True}
        assert await (await client.get(url)).json() == {
            **empty,
            "previews_ended": True,
        }
        assert (
            "previews_ended"
            not in await (await client.get(url + "&summary=types")).json()
        )
        single = await (await client.get(BASE + "?date=2026-09-11")).json()
        assert "previews_ended" not in single
        query.return_value = {
            **page,
            "truncated": True,
            "recordings": [{**row, "id": f"{i:032x}"} for i in range(25)],
        }
        partial = await (await client.get(url)).json()
        assert partial["complete"] is False
        assert partial["preview_entities"] == ["camera.front_door"]
        assert len(partial["recordings"]) == 25
        assert all(item["preview"] for item in partial["recordings"])
        single = await (await client.get(BASE + "?date=2026-09-11")).json()
        assert single["complete"] is False
        assert single["returned"] == 25
        assert "CAM123" not in str(single)
        assert not (await (await client.get(url + "&summary=types")).json())["complete"]
        query.return_value = {**page, "recordings": [row] * 1281}
        assert (await client.get(BASE + "?date=2026-09-11")).status == 502
        for change in (
            {"complete": True},
            {"complete": 1},
            {"preview_cameras": ["other"]},
            {"preview_cameras": ["CAM123", "CAM123"]},
            {"truncated": 1},
            {"recordings": [{**row, "serial": "other"}]},
        ):
            query.return_value = {**page, **change}
            assert (await client.get(url)).status == 502


async def test_single_camera_does_not_expose_a_new_preview_or_sibling_activity(
    hass, hass_client, viewer_setup
):
    coordinator = viewer_setup.runtime_data
    page = {
        "complete": False,
        "truncated": True,
        "preview_cameras": ["CAM123"],
        "returned": 20,
        "recordings": [],
    }
    client = await hass_client()
    with patch.object(coordinator.api, "request", AsyncMock(return_value=page)):
        url = BASE + "?date=2026-09-11"
        assert (await client.get(url)).status == 502
        coordinator.data.cameras["CAM123"].capabilities.update(
            recordings={"available": False}, recordingPreviews={"available": True}
        )
        full = await (await client.get(url)).json()
        page.update(truncated=False, returned=0)
        empty = await (await client.get(url)).json()
        assert full == empty == {"complete": False, "recordings": [], "returned": 0}


@pytest.mark.parametrize("calendar", [True, False])
async def test_recording_access_after_calendar_or_slow_labels(
    hass, hass_client, viewer_setup, calendar
):
    from dataclasses import replace

    from homeassistant.helpers import entity_registry as er

    from custom_components.eufy_viewer.const import DOMAIN

    coordinator = viewer_setup.runtime_data
    other = er.async_get(hass).async_get_or_create(
        "camera",
        DOMAIN,
        "OTHER_camera",
        config_entry=viewer_setup,
        suggested_object_id="side",
    )
    coordinator.data.cameras["OTHER"] = replace(
        coordinator.data.cameras["CAM123"], serial="OTHER"
    )
    denied = set()
    permissions = Mock()
    permissions.check_entity.side_effect = lambda entity, _policy: entity not in denied
    responded = asyncio.Event()

    async def query(*args):
        if calendar:
            denied.add(other.entity_id)
            return {"days": ["2026-09-11"]}
        responded.set()
        return {"complete": True, "recordings": []}

    async def notifications(*args):
        await responded.wait()
        await asyncio.sleep(0)
        denied.add("camera.front_door")
        return {}

    client = await hass_client()
    url = "/api/eufy_viewer/events?entities=camera.front_door&" + (
        "month=2026-09" if calendar else "date=2026-09-11"
    )
    with (
        patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ),
        patch.object(coordinator.api, "request", side_effect=query) as requested,
        patch(
            "custom_components.eufy_viewer.recordings.notifications_for",
            side_effect=notifications,
        ),
    ):
        assert (await client.get(url)).status == 403
        requested.assert_awaited_once()


async def test_selected_delete_requires_one_bounded_camera(hass_client, viewer_setup):
    coordinator = delete_ready(viewer_setup)
    client = await hass_client()
    data = {"entity_id": "camera.front_door", "deletion_id": "c" * 32}
    with patch.object(coordinator.api, "request", AsyncMock()) as send:
        assert (
            await client.post(DELETE, json={**data, "recordings": []})
        ).status == 400
        assert await (await client.post(DELETE, json=data)).json() == {
            "outcome": "rejected"
        }
        send.assert_not_awaited()
        coordinator.data.cameras["CAM123"].capabilities.update(
            recordings={"available": False}, recordingPreviews={"available": True}
        )
        for reason in (
            "busy",
            "expired",
            "changed",
            "station",
            "disconnected",
            "unrecognized",
        ):
            send.return_value = {"outcome": "rejected", "reason": reason}
            response = await client.post(DELETE, json=data)
            assert (await response.json()).get("reason") == (
                None if reason == "unrecognized" else reason
            )
            send.reset_mock()
        for result in ("confirmed", "rejected", "unexpected"):
            send.return_value = {"outcome": result}
            response = await client.post(DELETE, json=data)
            assert await response.json() == {
                "outcome": "unknown" if result == "unexpected" else result
            }
            send.assert_awaited_once_with(
                "POST",
                "/v1/recordings/delete-selected",
                {"serial": "CAM123", "id": "c" * 32},
            )
            send.reset_mock()


async def test_tracking_stays_within_accessible_station_and_day(
    hass, hass_client, viewer_setup
):
    from dataclasses import replace

    from homeassistant.helpers import entity_registry as er

    from custom_components.eufy_viewer.const import DOMAIN

    coordinator = viewer_setup.runtime_data
    cameras = coordinator.data.cameras
    cameras["CAM123"] = replace(cameras["CAM123"], station_serial="BASE")
    cameras["OTHER"] = replace(cameras["CAM123"], serial="OTHER")
    side = er.async_get(hass).async_get_or_create(
        "camera",
        DOMAIN,
        "OTHER_camera",
        config_entry=viewer_setup,
        suggested_object_id="side",
    )
    client = await hass_client()
    url = (
        "/api/eufy_viewer/events?entities=camera.front_door,"
        + side.entity_id
        + "&date=2026-09-05"
    )
    row = {
        "serial": "CAM123",
        "id": CLIP,
        "start": "2026-09-05T12:00:00",
        "end": "2026-09-05T12:00:10",
        "track_next_id": "b" * 32,
    }
    other = {
        **row,
        "serial": "OTHER",
        "id": "b" * 32,
        "start": "2026-09-05T12:00:06",
        "track_next_id": CLIP,
        "linked": True,
    }
    with patch.object(
        coordinator.api,
        "request",
        AsyncMock(return_value={"recordings": [row, other], "complete": True}),
    ) as query:
        ordinary = await (await client.get(url)).json()
        assert "track_next_id" not in str(ordinary)
        data = await (await client.get(url + "&tracking=1")).json()
        assert query.await_args.args[1].endswith("&tracking=1")
        assert [x.get("track_next_id") for x in data["recordings"]] == [None, "b" * 32]
        # A tracking link alone never marks its source as automation-triggered.
        for result in (ordinary, data):
            assert [r["detections"] for r in result["recordings"]] == [["linked"], []]
        for target in ("c" * 32, "private/path", [CLIP]):
            row["track_next_id"] = target
            assert (
                "track_next_id"
                not in await (await client.get(url + "&tracking=1")).text()
            )
        row["track_next_id"] = other["id"]
        cameras["OTHER"] = replace(cameras["OTHER"], station_serial="OTHERBASE")
        assert (
            "track_next_id" not in await (await client.get(url + "&tracking=1")).text()
        )
        summary = await (await client.get(url + "&tracking=1&summary=types")).json()
        assert query.await_args.args[1].endswith("&summary=types")
        assert summary["types"] == {
            "camera.front_door": ["unclassified"],
            side.entity_id: ["linked"],
        }
