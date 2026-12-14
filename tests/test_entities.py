"""Push setup, dynamic discovery, snapshots, diagnostics and unloading."""

from datetime import timedelta
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.components.lovelace import LOVELACE_DATA
from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.eufy_viewer.api import BridgeState
from custom_components.eufy_viewer.const import CARD_URL, DOMAIN
from custom_components.eufy_viewer.diagnostics import async_get_config_entry_diagnostics

from .conftest import STATE
from .test_config_flow import DATA


async def test_setup_discovery_unload(hass, bridge):
    assert await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    with (
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.snapshot",
            AsyncMock(return_value=b"image"),
        ),
    ):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        camera = hass.states.get("camera.front_door")
        assert camera is not None
        assert camera.state == "idle"
        assert camera.attributes["supported_features"] == 0
        assert hass.states.get("sensor.front_door_battery").state == "72"
        updated = {
            **STATE,
            "cameras": [
                {**STATE["cameras"][0], "battery": 55},
                {**STATE["cameras"][0], "serial": "CAM2", "name": "Back door"},
            ],
        }
        entry.runtime_data.async_set_updated_data(BridgeState.parse(updated))
        await hass.async_block_till_done()
        assert hass.states.get("sensor.front_door_battery").state == "55"
        assert hass.states.get("camera.back_door")
        with patch(
            "custom_components.eufy_viewer.api.BridgeClient.request",
            AsyncMock(
                return_value={"schema": 2, "last_discovery": [], "recent_events": []}
            ),
        ):
            diagnostics = await async_get_config_entry_diagnostics(hass, entry)
        assert "CAM123" not in str(diagnostics) and DATA["token"] not in str(
            diagnostics
        )
        coordinator = entry.runtime_data
        assert await hass.config_entries.async_unload(entry.entry_id)
        await hass.async_block_till_done()
        assert not coordinator.viewers


async def test_camera_snapshots_never_offer_stream(hass):
    from custom_components.eufy_viewer.api import BridgeClient, BridgeError
    from custom_components.eufy_viewer.camera import EufyCamera
    from custom_components.eufy_viewer.coordinator import EufyCoordinator

    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    api = AsyncMock(spec=BridgeClient)
    coordinator = EufyCoordinator(hass, entry, api)
    coordinator.async_set_updated_data(BridgeState.parse(STATE))
    camera = EufyCamera(coordinator, coordinator.data.cameras["CAM123"])
    camera.hass = hass
    for image in (b"\xff\xd8\xff\xd9", b"\x89PNG\r\n\x1a\nimage"):
        api.snapshot.return_value = image
        assert await camera.async_camera_image() == image
    assert camera.content_type == "image/png"
    assert await camera.stream_source() is None
    api.websocket.assert_not_called()
    api.snapshot.side_effect = BridgeError()
    assert await camera.async_camera_image() is None
    coordinator.async_set_updated_data(BridgeState.parse({**STATE, "cameras": []}))
    assert not camera.available
    assert await camera.async_camera_image() is None


async def test_setup_distinguishes_retry_auth_and_wrong_identity(hass):
    import pytest
    from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryNotReady

    from custom_components.eufy_viewer import async_setup_entry
    from custom_components.eufy_viewer.api import BridgeAuthError, BridgeError

    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    with patch("custom_components.eufy_viewer.api.BridgeClient.state") as state:
        for error, expected in [
            (BridgeError(), ConfigEntryNotReady),
            (BridgeAuthError(), ConfigEntryAuthFailed),
        ]:
            state.side_effect = error
            with pytest.raises(expected):
                await async_setup_entry(hass, entry)
        state.side_effect = None
        state.return_value = BridgeState.parse({**STATE, "bridge_id": "different"})
        with pytest.raises(ConfigEntryNotReady):
            await async_setup_entry(hass, entry)
        state.return_value = BridgeState.parse({**STATE, "auth": "error"})
        with pytest.raises(ConfigEntryAuthFailed):
            await async_setup_entry(hass, entry)


async def test_startup_waits_for_bridge_then_loads_without_reauth(hass, bridge):
    """A running HTTP server does not mean the saved Eufy session is ready."""
    assert await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    state, _ = bridge
    state.return_value = BridgeState.parse({**STATE, "auth": "connecting"})
    with (
        patch.object(type(entry), "async_start_reauth") as reauth,
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
    ):
        assert not await hass.config_entries.async_setup(entry.entry_id)
        assert entry.state is ConfigEntryState.SETUP_RETRY
        reauth.assert_not_called()
        state.return_value = BridgeState.parse(STATE)
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done(wait_background_tasks=True)
        assert entry.state is ConfigEntryState.LOADED
        assert hass.states.get("camera.front_door").state == "idle"
        reauth.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    "component_loaded", [False, True], ids=["cold-start", "add-bridges"]
)
async def test_two_bridges_share_frontend_registration_and_reload(
    hass, component_loaded
):
    import asyncio

    from custom_components.eufy_viewer.api import BridgeClient

    await async_setup_component(hass, "http", {})
    # A cold component setup owns loading every registered entry. Only call
    # individual entry setup concurrently after the component is loaded.
    if component_loaded:
        assert await async_setup_component(hass, DOMAIN, {})
    shared = hass.data.get(DOMAIN)
    one = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    two = MockConfigEntry(
        domain=DOMAIN,
        unique_id="bridge-456",
        data={**DATA, "url": "http://second:8080"},
    )
    one.add_to_hass(hass)
    two.add_to_hass(hass)

    state_calls = []

    async def state(client):
        state_calls.append(client.url)
        if client.url == DATA["url"]:
            return BridgeState.parse(STATE)
        return BridgeState.parse(
            {
                **STATE,
                "bridge_id": "bridge-456",
                "cameras": [
                    {**STATE["cameras"][0], "serial": "OTHER", "name": "Other camera"}
                ],
            }
        )

    with (
        patch.object(BridgeClient, "state", state),
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
    ):
        if component_loaded:
            assert all(
                await asyncio.gather(
                    hass.config_entries.async_setup(one.entry_id),
                    hass.config_entries.async_setup(two.entry_id),
                )
            )
        else:
            assert await async_setup_component(hass, DOMAIN, {})
            shared = hass.data[DOMAIN]
        await hass.async_block_till_done()
        assert hass.states.get("camera.front_door")
        assert hass.states.get("camera.other_camera")
        assert one.state is ConfigEntryState.LOADED
        assert two.state is ConfigEntryState.LOADED
        assert sorted(state_calls) == sorted([DATA["url"], "http://second:8080"])
        assert hass.data[DOMAIN] is shared
        assert await hass.config_entries.async_reload(one.entry_id)
        await hass.async_block_till_done()
        assert hass.states.get("camera.front_door").state == "idle"
        assert hass.states.get("camera.other_camera").state == "idle"
        assert state_calls.count(DATA["url"]) == 2
        assert state_calls.count("http://second:8080") == 1
        assert hass.data[DOMAIN] is shared
        assert await hass.config_entries.async_unload(one.entry_id)
        assert await hass.config_entries.async_unload(two.entry_id)
        resources = hass.data[LOVELACE_DATA].resources.async_items()
        assert len(resources) == 1
        assert resources[0]["url"].startswith(f"{CARD_URL}?v=")


async def test_capability_attributes_and_unsupported_snapshot(hass):
    from custom_components.eufy_viewer.api import BridgeClient
    from custom_components.eufy_viewer.camera import EufyCamera
    from custom_components.eufy_viewer.coordinator import EufyCoordinator

    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    api = AsyncMock(spec=BridgeClient)
    coordinator = EufyCoordinator(hass, entry, api)
    coordinator.async_set_updated_data(BridgeState.parse(STATE))
    info = coordinator.data.cameras["CAM123"]
    info.capabilities["snapshot"] = {
        "available": False,
        "status": "unsupported",
        "reason": "camera_media_unverified",
    }
    camera = EufyCamera(coordinator, info)
    camera.hass = hass
    assert camera.unique_id == "CAM123_camera"
    assert camera.extra_state_attributes["capabilities"] == info.capabilities
    assert camera.extra_state_attributes["battery"] == 72
    assert camera.extra_state_attributes["serial"] == "CAM123"
    assert await camera.async_camera_image() is None
    api.snapshot.assert_not_called()
    mains = {**STATE, "cameras": [{**STATE["cameras"][0], "battery": None}]}
    coordinator.async_set_updated_data(BridgeState.parse(mains))
    assert "battery" not in camera.extra_state_attributes


async def test_selective_coordinator_updates_and_no_snapshot_fast_return(hass):
    from custom_components.eufy_viewer.api import BridgeClient
    from custom_components.eufy_viewer.binary_sensor import EufyPushConnection
    from custom_components.eufy_viewer.camera import EufyCamera
    from custom_components.eufy_viewer.coordinator import EufyCoordinator
    from custom_components.eufy_viewer.event import EufyCameraEvent
    from custom_components.eufy_viewer.sensor import EufyBattery

    two_cams = {
        **STATE,
        "notification_metrics": {"push_connected": True},
        "cameras": [
            STATE["cameras"][0],
            {
                **STATE["cameras"][0],
                "serial": "CAM999",
                "name": "Back yard",
                "battery": 50,
                "snapshot_received_at": None,
            },
        ],
    }
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    api = AsyncMock(spec=BridgeClient)
    coordinator = EufyCoordinator(hass, entry, api)
    coordinator.async_set_updated_data(BridgeState.parse(two_cams))

    cam_a = EufyCamera(coordinator, coordinator.data.cameras["CAM123"])
    cam_b = EufyCamera(coordinator, coordinator.data.cameras["CAM999"])
    bat_a = EufyBattery(coordinator, coordinator.data.cameras["CAM123"])
    evt_a = EufyCameraEvent(coordinator, coordinator.data.cameras["CAM123"])
    push = EufyPushConnection(coordinator)
    for ent in (cam_a, cam_b, bat_a, evt_a, push):
        ent.hass = hass
        ent._last_snapshot = ent._state_snapshot()

    # Camera without a cached snapshot returns None without contacting the bridge.
    assert await cam_b.async_camera_image() is None
    api.snapshot.assert_not_called()

    writes = {ent: 0 for ent in (cam_a, cam_b, bat_a, evt_a, push)}
    for ent in writes:
        ent.async_write_ha_state = lambda e=ent: writes.__setitem__(e, writes[e] + 1)

    # Updating only CAM999's battery should not rewrite CAM123 entities or push sensor.
    updated_b = {
        **two_cams,
        "cameras": [
            two_cams["cameras"][0],
            {**two_cams["cameras"][1], "battery": 49},
        ],
    }
    coordinator.async_set_updated_data(BridgeState.parse(updated_b))
    for ent in (cam_a, cam_b, bat_a, evt_a, push):
        ent._handle_coordinator_update()
    assert writes[cam_b] == 1
    assert writes[cam_a] == 0
    assert writes[bat_a] == 0
    assert writes[evt_a] == 0
    assert writes[push] == 0

    # Updating CAM123's snapshot rewrites cam_a only, not bat_a or evt_a.
    updated_a = {
        **updated_b,
        "cameras": [
            {**updated_b["cameras"][0], "snapshot_received_at": "2026-09-05T11:00:00Z"},
            updated_b["cameras"][1],
        ],
    }
    coordinator.async_set_updated_data(BridgeState.parse(updated_a))
    for ent in (cam_a, cam_b, bat_a, evt_a, push):
        ent._handle_coordinator_update()
    assert writes[cam_a] == 1
    assert writes[bat_a] == 0
    assert writes[evt_a] == 0
    assert writes[cam_b] == 1
    assert writes[push] == 0
