"""Opt-in local RTSP address on a camera, without any network interaction."""

from datetime import timedelta
from unittest.mock import AsyncMock, patch

from homeassistant.components.sensor import DATA_COMPONENT
from homeassistant.config_entries import RELOAD_AFTER_UPDATE_DELAY
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.helpers.update_coordinator import UpdateFailed
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.eufy_viewer import async_remove_config_entry_device
from custom_components.eufy_viewer.api import BridgeClient, BridgeState, RtspEndpoint
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.coordinator import EufyCoordinator
from custom_components.eufy_viewer.diagnostics import async_get_config_entry_diagnostics

from .test_button import setup_bridge, update
from .test_settings import MOTION, settings_state

RTSP = {**MOTION, "key": "rtsp_stream"}
ENDPOINT = {"host": "10.252.244.33", "port": 554, "path": "/live17"}
UNIQUE_ID = "CAM123_rtsp_address"


def frame(endpoint=ENDPOINT, *, camera=(RTSP,), **kwargs):
    data = settings_state(camera=camera, **kwargs)
    data["cameras"][0]["rtsp_endpoint"] = endpoint
    return data


def test_only_canonical_local_endpoints_are_kept_outside_repr():
    for host, port, path in (
        ("10.252.244.33", 554, "/live"),
        ("172.16.225.101", 1, "/live0"),
        ("172.31.225.102", 65535, "/live999"),
        ("192.168.252.7", 8554, "/live001"),
    ):
        state = BridgeState.parse(frame({"host": host, "port": port, "path": path}))
        endpoint = state.cameras["CAM123"].rtsp_endpoint
        assert endpoint == RtspEndpoint(host, port, path)
        assert host not in repr(state) + repr(endpoint)
        assert path not in repr(state) + repr(endpoint)


def test_reject_injected_and_malformed_endpoints_without_losing_camera_or_settings(
    caplog,
):
    for bad in [
        None,
        [],
        {},
        "rtsp://example.invalid/live",
        *({k: v for k, v in ENDPOINT.items() if k != missing} for missing in ENDPOINT),
        *(
            {**ENDPOINT, key: "injected"}
            for key in ("query", "userinfo", "url", "extra")
        ),
        *(
            {**ENDPOINT, "host": host}
            for host in (
                None,
                1,
                [],
                "",
                "example.invalid",
                "10.0.0.01",
                "10.0.0.1 ",
                " 10.0.0.1",
                "10.0.0.1\n",
                "10.0.0",
                "10.0.0.256",
                "0x0a000001",
                "10.0.0.1:554",
                "x@10.0.0.1",
                "10.0.0.1/other",
                "10.0.0.1%zone",
                "127.0.0.1",
                "169.254.1.2",
                "0.0.0.0",
                "172.15.255.255",
                "172.32.0.1",
                "192.169.0.1",
                "203.0.113.8",
                "100.64.0.1",
                "::1",
                "::ffff:10.0.0.1",
                "fc00::1",
                "10.0.0.１",
                "x" * 500,
            )
        ),
        *(
            {**ENDPOINT, "port": port}
            for port in (
                None,
                False,
                True,
                0,
                -1,
                65536,
                554.0,
                "554",
                {},
                [],
                float("nan"),
            )
        ),
        *(
            {**ENDPOINT, "path": path}
            for path in (
                None,
                [],
                "",
                "/Live",
                "/live/",
                "/live1000",
                "/live-1",
                "/live１",
                "/live/../live",
                "/live\n",
                "/live0#injected",
                "/live?injected",
                "/live%3Finjected",
                "/live@injected",
                "/live1\x00",
                "//live",
                "live",
            )
        ),
    ]:
        data = BridgeState.parse(frame(bad))
        camera = data.cameras["CAM123"]
        assert camera.rtsp_endpoint is None
        assert camera.settings["rtsp_stream"].value is True
        assert "injected" not in repr(data)
    assert "injected" not in caplog.text
    assert ENDPOINT["host"] not in caplog.text


def unavailable_frames():
    return [
        settings_state(camera=[RTSP]),
        frame(None),
        frame({**ENDPOINT, "path": "/live?injected"}),
        frame(device_settings=True),
        frame(device_settings=0),
        frame(auth="connecting"),
        frame(auth="error"),
        frame(owner=None),
        frame(owner="not_listed"),
        frame(owner="CAM123"),
        frame(stations=[]),
        frame(connected=False),
        frame(camera=[]),
        frame(camera=[MOTION]),
        frame(camera=[RTSP, RTSP]),
        frame(camera=[{**RTSP, "writable": False}]),
        frame(camera=[{**RTSP, "value": False}]),
        frame(camera=[{**RTSP, "value": None}]),
        frame(camera=[{**RTSP, "value": 1}]),
    ]


async def test_discovery_only_after_a_current_report_and_disabled_by_default(
    hass, bridge
):
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(BridgeClient, "request") as request,
    ):
        registry = er.async_get(hass)
        entry = await setup_bridge(hass, bridge, settings_state(camera=[RTSP]))
        for data in unavailable_frames():
            await update(hass, entry, data)
            assert entry.runtime_data.data.cameras["CAM123"].rtsp_endpoint is None
            assert registry.async_get_entity_id("sensor", DOMAIN, UNIQUE_ID) is None

        await update(hass, entry, frame())
        entity_id = registry.async_get_entity_id("sensor", DOMAIN, UNIQUE_ID)
        entity = registry.async_get(entity_id)
        assert entity.disabled_by is er.RegistryEntryDisabler.INTEGRATION
        assert entity.entity_category == "diagnostic"
        assert entity.translation_key == "rtsp_address"
        assert entity.device_id == registry.async_get("camera.front_door").device_id
        assert hass.states.get(entity_id) is None
        assert ENDPOINT["host"] not in repr(hass.states.async_all())
        await update(hass, entry, settings_state(cameras=[]))
        devices = dr.async_get(hass)
        camera = devices.async_get_device_by_identifier(
            (DOMAIN, "CAM123"), entry.entry_id
        )
        assert await async_remove_config_entry_device(hass, entry, camera)
        devices.async_remove_device(camera.id)
        await hass.async_block_till_done()
        assert registry.async_get(entity_id) is None
        await update(hass, entry, frame())
        assert (
            registry.async_get(entity_id).disabled_by
            is er.RegistryEntryDisabler.INTEGRATION
        )
        assert hass.states.get(entity_id) is None
        request.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_opt_in_shows_only_current_address_and_clears_all_attributes(
    hass, bridge, caplog
):
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(BridgeClient, "request", AsyncMock()) as request,
        patch.object(BridgeClient, "snapshot") as snapshot,
        patch.object(BridgeClient, "websocket") as websocket,
    ):
        registry = er.async_get(hass)
        entry = await setup_bridge(hass, bridge, frame())
        entity_id = registry.async_get_entity_id("sensor", DOMAIN, UNIQUE_ID)
        assert hass.states.get(entity_id) is None
        registry.async_update_entity(entity_id, disabled_by=None)
        await hass.async_block_till_done()
        async_fire_time_changed(
            hass, dt_util.utcnow() + timedelta(seconds=RELOAD_AFTER_UPDATE_DELAY + 1)
        )
        await hass.async_block_till_done(wait_background_tasks=True)
        entity = hass.data[DATA_COMPONENT].get_entity(entity_id)
        assert not entity.should_poll
        assert ENDPOINT["host"] not in repr(entity)
        assert entity.extra_state_attributes == ENDPOINT
        state = hass.states.get(entity_id)
        assert state.state == "rtsp://10.252.244.33:554/live17"
        assert {k: state.attributes[k] for k in ENDPOINT} == ENDPOINT
        assert ENDPOINT.keys() <= state.state_info["unrecorded_attributes"]
        for other in hass.states.async_all():
            if other.entity_id != entity_id:
                assert ENDPOINT["host"] not in repr(other)
                assert "rtsp_endpoint" not in other.attributes

        def assert_unavailable():
            state = hass.states.get(entity_id)
            assert state.state == "unavailable"
            assert not state.attributes.keys() & ENDPOINT.keys()
            assert entity.native_value is None
            assert entity.extra_state_attributes is None

        entry.runtime_data.async_set_update_error(UpdateFailed("Disconnected"))
        assert_unavailable()
        for data in [*unavailable_frames(), settings_state(cameras=[])]:
            await update(hass, entry, frame())
            assert hass.states.get(entity_id).state == "rtsp://10.252.244.33:554/live17"
            await update(hass, entry, data)
            assert_unavailable()
        await update(hass, entry, frame({**ENDPOINT, "port": 8554, "path": "/live"}))
        assert hass.states.get(entity_id).state == "rtsp://10.252.244.33:8554/live"
        assert registry.async_get(entity_id).disabled_by is None
        assert ENDPOINT["host"] not in caplog.text
        assert "injected" not in caplog.text
        request.assert_not_called()
        snapshot.assert_not_called()
        websocket.assert_not_called()

        request.return_value = {"schema": 2, "rtsp_endpoint": ENDPOINT}
        diagnostics = await async_get_config_entry_diagnostics(hass, entry)
        assert ENDPOINT["host"] not in repr(diagnostics)
        assert ENDPOINT["path"] not in repr(diagnostics)
        assert "rtsp_endpoint" not in repr(diagnostics)
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_localized_text_makes_absence_of_credentials_explicit(hass, bridge):
    with patch.object(EufyCoordinator, "start"):
        entry = await setup_bridge(hass, bridge, frame())
        prefix = f"component.{DOMAIN}.entity.sensor.rtsp_address"
        for language, text in (
            ("en", "without login details"),
            ("nl", "zonder inloggegevens"),
        ):
            translations = await async_get_translations(
                hass, language, "entity", {DOMAIN}
            )
            assert text in translations[f"{prefix}.name"]
            for field in ENDPOINT:
                assert translations[f"{prefix}.state_attributes.{field}.name"]
        assert await hass.config_entries.async_unload(entry.entry_id)
