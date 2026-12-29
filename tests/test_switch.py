"""Camera switch on and off (issue #396): protocol, client errors and the switch."""

import asyncio
import copy
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from aiohttp import ClientSession, web
from homeassistant.components.switch.const import DATA_COMPONENT
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.update_coordinator import UpdateFailed

from custom_components.eufy_viewer import async_remove_config_entry_device
from custom_components.eufy_viewer.api import (
    ENABLE_ERRORS,
    LIGHT_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeConnectionError,
    BridgeEnableError,
    BridgeError,
    BridgeState,
)
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.switch import enable_error_key, switchable

from .conftest import STATE
from .test_accessories import _legacy_parser
from .test_alarm import STATION
from .test_button import setup_bridge, update

SET = "custom_components.eufy_viewer.api.BridgeClient.set_enabled"
START = "custom_components.eufy_viewer.coordinator.EufyCoordinator.start"
COMPONENT = Path(__file__).parents[1] / "custom_components" / "eufy_viewer"
SWITCH = "switch.front_door_camera"
ABSENT = object()
AVAILABLE = {"available": True, "status": "experimental", "reason": None}
UNSUPPORTED = {
    "available": False,
    "status": "unsupported",
    "reason": "operation_outside_hardware_scope",
}


def enable_state(available=True, flag=1, enabled=None, **data):
    """A bridge that advertises the route, with the camera's enable capability."""
    state = copy.deepcopy(STATE)
    state["camera_switch"] = flag
    camera = state["cameras"][0]
    camera["model"] = "T8160"
    camera["capabilities"] = {"enable": AVAILABLE if available else UNSUPPORTED}
    if enabled is not ABSENT:
        camera["enabled"] = enabled
    state.update(data)
    return state


def doorbell_state(*, owner="HB3", enabled=False, **data):
    """A T8213 may report its switch even when other settings are absent."""
    state = enable_state(enabled=enabled, **data)
    state.setdefault("device_settings", 1)
    state.setdefault("stations", [STATION])
    state["cameras"][0].update(model="T8213", station_serial=owner)
    return state


def test_t8213_requires_a_current_switch_reading_and_its_own_connected_homebase():
    for enabled in (False, True):
        state = BridgeState.parse(doorbell_state(enabled=enabled))
        assert switchable(state, state.cameras["CAM123"])
    stale = state.cameras["CAM123"]
    revoked = BridgeState.parse(doorbell_state(enabled=True, available=False))
    assert not switchable(revoked, stale)
    for data in (
        doorbell_state(device_settings=True),
        doorbell_state(device_settings=2),
        doorbell_state(auth="connecting"),
        doorbell_state(auth="error"),
        doorbell_state(enabled=None),
        doorbell_state(enabled=ABSENT),
        doorbell_state(owner=None),
        doorbell_state(owner="missing"),
        doorbell_state(owner="CAM123", stations=[{**STATION, "serial": "CAM123"}]),
        doorbell_state(stations=[{**STATION, "model": "T8010"}]),
        doorbell_state(
            stations=[
                {**STATION, "connected": False},
                {**STATION, "serial": "OTHER"},
            ]
        ),
    ):
        state = BridgeState.parse(data)
        assert not switchable(state, state.cameras["CAM123"])


async def test_t8213_switch_waits_for_a_connected_homebase(hass, bridge):
    with patch(START), patch(SET, new_callable=AsyncMock) as command:
        entry = await setup_bridge(hass, bridge, doorbell_state(stations=[]))
        assert hass.states.get(SWITCH) is None
        await update(hass, entry, doorbell_state())
        assert hass.states.get(SWITCH).state == "off"
        assert "assumed_state" not in hass.states.get(SWITCH).attributes
        command.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_t8213_cannot_inherit_admission_from_an_older_route(hass, bridge):
    with patch(START), patch(SET, new_callable=AsyncMock) as command:
        entry = await setup_bridge(hass, bridge, enable_state(enabled=True))
        entity = hass.data[DATA_COMPONENT].get_entity(SWITCH)
        await update(hass, entry, doorbell_state(stations=[]))
        assert not entity.available
        with pytest.raises(HomeAssistantError):
            await entity.async_turn_off()
        command.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_t8213_switch_rechecks_the_session_at_dispatch(hass, bridge):
    with patch(START), patch(SET, new_callable=AsyncMock) as command:
        entry = await setup_bridge(hass, bridge, doorbell_state())
        entity = hass.data[DATA_COMPONENT].get_entity(SWITCH)

        async def blocked():
            assert hass.states.get(SWITCH).state == "unavailable"
            for action in (entity.async_turn_on, entity.async_turn_off):
                with pytest.raises(HomeAssistantError) as error:
                    await action()
                assert error.value.translation_key == "enable_capability_unavailable"
            command.assert_not_called()

        # A dropped push socket leaves the last authenticated frame in the cache.
        entry.runtime_data.async_set_update_error(UpdateFailed("Disconnected"))
        await blocked()
        for data in (
            doorbell_state(auth="verify"),
            doorbell_state(available=False),
            doorbell_state(flag=None),
            doorbell_state(device_settings=0),
            doorbell_state(stations=[]),
            doorbell_state(stations=[{**STATION, "connected": False}]),
            enable_state(enabled=True),  # Same serial under a different model.
            {**doorbell_state(), "cameras": []},
        ):
            await update(hass, entry, data)
            await blocked()

        await update(hass, entry, doorbell_state())
        assert hass.states.get(SWITCH).state == "off"
        await hass.services.async_call(
            "switch", "turn_on", {"entity_id": SWITCH}, blocking=True
        )
        command.assert_awaited_once_with("CAM123", True)
        assert hass.states.get(SWITCH).state == "off"
        await update(hass, entry, doorbell_state(enabled=True))
        assert hass.states.get(SWITCH).state == "on"
        assert await hass.config_entries.async_unload(entry.entry_id)
        with pytest.raises(HomeAssistantError):
            await entity.async_turn_off()
        command.assert_awaited_once_with("CAM123", True)


def test_state_advertises_camera_switch_only_for_exact_version():
    assert BridgeState.parse(STATE).camera_switch is False
    for value, supported in [
        (1, True),
        (True, False),
        ("1", False),
        (1.0, False),
        (2, False),
        (0, False),
        (None, False),
    ]:
        state = BridgeState.parse(
            {**STATE, "camera_switch": value, "light_switch": 1, "preset_move": 1}
        )
        assert state.camera_switch is supported
        # The new field leaves the fields before it in place.
        assert state.light_switch is True
        assert state.preset_move is True


def test_enable_capability_is_optional_and_strict():
    camera = BridgeState.parse(STATE).cameras["CAM123"]
    # An older bridge reports no enable capability. permits() would admit an
    # absent key, so the switch must not use it.
    assert "enable" not in camera.capabilities
    assert camera.permits("enable")
    assert not switchable(BridgeState.parse({**STATE, "camera_switch": 1}), camera)
    data = copy.deepcopy(STATE)
    data["cameras"][0]["capabilities"] = {
        "enable": {**UNSUPPORTED, "private_extra": "discard"}
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.capabilities == {"enable": UNSUPPORTED}
    data["cameras"][0]["capabilities"]["enable"] = {
        "available": True,
        "status": "future",
        "reason": "secret upstream detail",
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.capabilities["enable"] == {
        "available": True,
        "status": "unknown",
        "reason": None,
    }
    for value in ([], {}, {"available": "true"}, {"available": 1}, None):
        data["cameras"][0]["capabilities"]["enable"] = value
        with pytest.raises(BridgeError):
            BridgeState.parse(data)


def test_the_camera_enabled_field_is_optional_and_strict():
    # A bridge before 0.8.56, or a camera without an available switch, has no field.
    assert BridgeState.parse(STATE).cameras["CAM123"].enabled is None
    parsed = BridgeState.parse(enable_state(enabled=ABSENT))
    assert parsed.cameras["CAM123"].enabled is None
    for value in (True, False, None):
        camera = BridgeState.parse(enable_state(enabled=value)).cameras["CAM123"]
        assert camera.enabled is value
        # The camera switch and the floodlight state stay separate fields.
        assert camera.light is None
    for value in (1, 0, "true", "on", [True], {}):
        with pytest.raises(BridgeError):
            BridgeState.parse(enable_state(enabled=value))


@pytest.mark.parametrize(
    "flag,capability,expected",
    [
        (1, AVAILABLE, True),
        (1, UNSUPPORTED, False),
        (None, AVAILABLE, False),
        (1, None, False),
    ],
)
def test_switchable_needs_the_route_and_an_explicit_capability(
    flag, capability, expected
):
    data = copy.deepcopy(STATE)
    data["camera_switch"] = flag
    if capability is not None:
        data["cameras"][0]["capabilities"] = {"enable": capability}
    state = BridgeState.parse(data)
    assert switchable(state, state.cameras["CAM123"]) is expected
    assert switchable(state, None) is False


def test_the_light_capability_never_admits_the_camera_switch():
    data = enable_state(available=False)
    data["light_switch"] = 1
    data["cameras"][0]["capabilities"]["light"] = AVAILABLE
    state = BridgeState.parse(data)
    assert switchable(state, state.cameras["CAM123"]) is False


def test_rolling_upgrade_in_both_directions():
    # An integration before 0.8.65 with bridge 0.8.56 ignores the route flag,
    # the enable capability and the enabled field, and keeps the camera.
    legacy = _legacy_parser()
    old = legacy.parse(enable_state(enabled=True))
    assert set(old.cameras) == {"CAM123"}
    assert not hasattr(old.cameras["CAM123"], "enabled")
    assert not hasattr(old, "camera_switch")
    # Integration 0.8.65 with bridge 0.8.55 has no camera switch at all.
    new = BridgeState.parse({**STATE, "light_switch": 1})
    assert new.camera_switch is False
    assert new.cameras["CAM123"].enabled is None
    assert "enable" not in new.cameras["CAM123"].capabilities


async def enable_server(aiohttp_server, handler):
    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/enabled", handler)
    server = await aiohttp_server(app)
    return str(server.make_url(""))


async def test_set_enabled_posts_once_and_validates_the_body(
    aiohttp_server, socket_enabled
):
    calls = []
    bodies: list[object] = [
        {"accepted": True},
        {"accepted": True},
        [],
        {},
        {"accepted": False},
        {"accepted": 1},
        {"accepted": "true"},
        None,
    ]

    async def switch(request):
        calls.append(
            (request.method, request.match_info["serial"], await request.json())
        )
        assert request.headers["Authorization"] == "Bearer test"
        return web.json_response(bodies[len(calls) - 1])

    url = await enable_server(aiohttp_server, switch)
    async with ClientSession() as session:
        api = BridgeClient(session, url, "test")
        assert await api.set_enabled("CAM123", False) is None
        assert await api.set_enabled("CAM123", True) is None
        assert calls == [
            ("POST", "CAM123", {"enabled": False}),
            ("POST", "CAM123", {"enabled": True}),
        ]
        for _ in bodies[2:]:
            with pytest.raises(BridgeError) as error:
                await api.set_enabled("CAM123", False)
            assert not isinstance(error.value, BridgeEnableError)
    assert calls[2:] == [("POST", "CAM123", {"enabled": False})] * (len(bodies) - 2)


@pytest.mark.parametrize("value", [1, 0, "true", "off", None, 1.0, [True]])
async def test_set_enabled_refuses_a_value_that_is_not_a_boolean_before_any_request(
    aiohttp_server, socket_enabled, value
):
    calls = []

    async def switch(request):
        calls.append(request)
        return web.json_response({"accepted": True})

    url = await enable_server(aiohttp_server, switch)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_enabled("CAM123", value)
    assert not isinstance(error.value, BridgeEnableError)
    assert calls == []


@pytest.mark.parametrize("code,status", sorted(ENABLE_ERRORS.items()))
async def test_set_enabled_forwards_allowlisted_errors(
    aiohttp_server, socket_enabled, code, status
):
    async def rejected(_request):
        return web.json_response({"error": code, "detail": "secret"}, status=status)

    url = await enable_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        with pytest.raises(BridgeEnableError) as error:
            await BridgeClient(session, url, "test").set_enabled("CAM123", False)
    assert (error.value.code, error.value.status) == (code, status)
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    "status,body",
    [
        (400, {"error": "invalid_enabled"}),
        (503, {"error": "secret"}),
        (409, {"error": "enable_rejected"}),
        (502, {"error": "station_busy"}),
        (504, {"error": "not_found"}),
        (404, {"error": "capability_unavailable"}),
        (503, {"error": "enable_unconfirmed"}),
        (503, {"error": "light_not_sent"}),
        (504, {"error": "light_unconfirmed"}),
        (500, {"error": "enable_unconfirmed"}),
        (400, {"error": "request_failed"}),
        (504, ["enable_unconfirmed"]),
        (502, {"error": 502}),
        (503, "<html>secret</html>"),
        (503, {"error": "not_connected", "detail": "x" * 5000}),
    ],
)
async def test_set_enabled_keeps_other_errors_generic(
    aiohttp_server, socket_enabled, status, body
):
    async def rejected(_request):
        if isinstance(body, str):
            return web.Response(text=body, status=status, content_type="text/html")
        return web.json_response(body, status=status)

    url = await enable_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_enabled("CAM123", True)
    assert not isinstance(error.value, BridgeEnableError)
    assert "secret" not in str(error.value)


async def test_enable_codes_apply_only_to_the_enabled_route(
    aiohttp_server, socket_enabled
):
    async def busy(_request):
        return web.json_response({"error": "enable_rejected"}, status=502)

    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/enabled/extra", busy)
    app.router.add_post("/v1/cameras/{serial}/light", busy)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        for path in ("/v1/cameras/CAM123/enabled/extra", "/v1/cameras/CAM123/light"):
            with pytest.raises(BridgeError) as error:
                await api.request("POST", path, {})
            assert not isinstance(error.value, BridgeEnableError)
    # The light route keeps its own codes, which have no enable_ prefix.
    assert "enable_rejected" not in LIGHT_ERRORS


async def test_set_enabled_reports_a_rejected_token(aiohttp_server, socket_enabled):
    async def unauthorized(_request):
        return web.Response(status=401)

    url = await enable_server(aiohttp_server, unauthorized)
    async with ClientSession() as session:
        with pytest.raises(BridgeAuthError):
            await BridgeClient(session, url, "test").set_enabled("CAM123", True)


async def test_the_switch_appears_only_with_the_route_and_the_capability(hass, bridge):
    with patch(START), patch(SET, new_callable=AsyncMock) as switch:
        entry = await setup_bridge(hass, bridge, STATE)
        assert hass.states.get("camera.front_door")
        # An older bridge has neither the route nor the capability.
        assert hass.states.get(SWITCH) is None
        for data in (
            enable_state(flag=None),
            enable_state(available=False),
            {**enable_state(), "cameras": STATE["cameras"]},
        ):
            await update(hass, entry, data)
            assert hass.states.get(SWITCH) is None
        # A capability that becomes available later still gets the switch.
        await update(hass, entry, enable_state())
        assert hass.states.get(SWITCH).state == "unknown"
        registry = er.async_get(hass)
        assert (
            registry.async_get_entity_id("switch", DOMAIN, "CAM123_camera_enabled")
            == SWITCH
        )
        assert hass.states.get(SWITCH).name == "Front door Camera"
        entity = registry.async_get(SWITCH)
        assert entity.entity_category is None
        assert entity.disabled_by is None
        # A second update adds no duplicate.
        await update(hass, entry, enable_state())
        assert hass.states.async_entity_ids("switch") == [SWITCH]
        # Nothing switches on setup or on an inventory update.
        switch.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_the_switch_created_at_setup_and_its_availability(hass, bridge):
    with patch(START):
        entry = await setup_bridge(hass, bridge, enable_state(enabled=True))
        assert hass.states.get(SWITCH).state == "on"
        for data in (
            STATE,
            enable_state(flag=None),
            enable_state(available=False),
            {**enable_state(), "cameras": STATE["cameras"]},
            enable_state(auth="error"),
            enable_state(cameras=[]),
        ):
            await update(hass, entry, data)
            assert hass.states.get(SWITCH).state == "unavailable"
        # A camera that is off keeps its switch available, so it can go on again.
        await update(hass, entry, enable_state(enabled=False))
        assert hass.states.get(SWITCH).state == "off"
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_camera_offers_explicit_buttons_only_while_power_is_unknown(hass, bridge):
    with patch(START), patch(SET, AsyncMock(return_value=None)) as switch:
        entry = await setup_bridge(hass, bridge, enable_state())
        state = hass.states.get(SWITCH)
        assert state.state == "unknown"
        assert state.attributes["assumed_state"] is True
        # The bridge's camera state arrives on its push socket.
        await update(hass, entry, enable_state(enabled=True))
        assert hass.states.get(SWITCH).state == "on"
        assert "assumed_state" not in hass.states.get(SWITCH).attributes
        await update(hass, entry, enable_state(enabled=False))
        assert hass.states.get(SWITCH).state == "off"
        assert "assumed_state" not in hass.states.get(SWITCH).attributes
        # An unconfirmed command makes it unknown again.
        await update(hass, entry, enable_state(enabled=None))
        assert hass.states.get(SWITCH).state == "unknown"
        assert hass.states.get(SWITCH).attributes["assumed_state"] is True
        await update(hass, entry, enable_state(available=False))
        assert hass.states.get(SWITCH).state == "unavailable"
        assert "assumed_state" not in hass.states.get(SWITCH).attributes
        switch.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_turn_on_and_turn_off_each_send_one_command(hass, bridge):
    with patch(START), patch(SET, AsyncMock(return_value=None)) as switch:
        entry = await setup_bridge(hass, bridge, enable_state(enabled=True))
        switch.assert_not_called()
        for service, value in (("turn_off", False), ("turn_on", True)):
            await hass.services.async_call(
                "switch", service, {"entity_id": SWITCH}, blocking=True
            )
            switch.assert_awaited_once_with("CAM123", value)
            switch.reset_mock()
        # The entity never writes the requested value. The bridge reports it.
        assert hass.states.get(SWITCH).state == "on"
        await hass.services.async_call(
            "switch", "toggle", {"entity_id": SWITCH}, blocking=True
        )
        switch.assert_awaited_once_with("CAM123", False)
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_home_assistant_holds_the_next_command_until_the_first_ends(hass, bridge):
    """PARALLEL_UPDATES = 1 holds, never refuses, a second command (USAGE.md)."""
    data = enable_state(enabled=True)
    data["cameras"].append(
        {**data["cameras"][0], "serial": "CAM456", "name": "Back yard"}
    )
    sent: list[tuple[str, bool]] = []
    first_sent = asyncio.Event()
    release = asyncio.Event()

    async def held(serial: str, enabled: bool) -> None:
        sent.append((serial, enabled))
        if len(sent) == 1:
            first_sent.set()
            await release.wait()
            raise BridgeEnableError("enable_unconfirmed", 504)

    def call(service: str, entity_id: str) -> asyncio.Task:
        return hass.async_create_task(
            hass.services.async_call(
                "switch", service, {"entity_id": entity_id}, blocking=True
            )
        )

    with patch(START), patch(SET, AsyncMock(side_effect=held)):
        entry = await setup_bridge(hass, bridge, data)
        first = call("turn_off", SWITCH)
        await first_sent.wait()
        later = [
            call("turn_off", "switch.back_yard_camera"),
            call("turn_on", SWITCH),
        ]
        for _ in range(20):
            await asyncio.sleep(0)
        # Both wait for the running command. Neither is sent nor refused.
        assert sent == [("CAM123", False)]
        assert not any(task.done() for task in later)
        release.set()
        with pytest.raises(HomeAssistantError) as raised:
            await first
        assert raised.value.translation_key == "enable_unconfirmed"
        await asyncio.gather(*later)
        # Each held command is sent once after the first ended.
        assert sent == [("CAM123", False), ("CAM456", False), ("CAM123", True)]
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    "error,key",
    [
        *(
            (BridgeEnableError(code, status), enable_error_key(code))
            for code, status in sorted(ENABLE_ERRORS.items())
        ),
        (BridgeConnectionError("secret"), "enable_bridge_unreachable"),
        (BridgeError("secret"), "enable_failed"),
        (BridgeAuthError("secret"), "enable_failed"),
    ],
)
async def test_errors_use_translated_messages_and_never_change_state(
    hass, bridge, error, key
):
    messages = json.loads((COMPONENT / "translations/en.json").read_text())
    with patch(START), patch(SET, AsyncMock(side_effect=error)) as switch:
        entry = await setup_bridge(hass, bridge, enable_state(enabled=True))
        with pytest.raises(HomeAssistantError) as raised:
            await hass.services.async_call(
                "switch", "turn_off", {"entity_id": SWITCH}, blocking=True
            )
        # A failed command is never repeated.
        switch.assert_awaited_once_with("CAM123", False)
        assert raised.value.translation_domain == DOMAIN
        assert raised.value.translation_key == key
        # Home Assistant drops the final period of a translated message.
        assert str(raised.value) == messages["exceptions"][key]["message"][:-1]
        assert "secret" not in str(raised.value)
        assert hass.states.get(SWITCH).state == "on"
        assert await hass.config_entries.async_unload(entry.entry_id)


def test_every_enable_key_is_translated():
    keys = {enable_error_key(code) for code in ENABLE_ERRORS} | {
        "enable_bridge_unreachable",
        "enable_failed",
    }
    assert keys == {
        "enable_capability_unavailable",
        "enable_not_connected",
        "enable_not_sent",
        "enable_station_busy",
        "enable_rejected",
        "enable_unconfirmed",
        "enable_not_found",
        "enable_bridge_unreachable",
        "enable_failed",
    }
    strings = json.loads((COMPONENT / "strings.json").read_text())
    for name in ("en", "nl"):
        translated = json.loads(
            (COMPONENT / f"translations/{name}.json").read_text(encoding="utf-8")
        )
        assert keys <= set(translated["exceptions"]), name
        assert translated["entity"]["switch"]["camera_enabled"]["name"]
    assert keys <= set(strings["exceptions"])
    assert strings["entity"]["switch"]["camera_enabled"]["name"] == "Camera"


async def test_a_removed_camera_returns_with_its_switch(hass, bridge):
    with patch(START):
        entry = await setup_bridge(hass, bridge, enable_state(enabled=True))
        devices = dr.async_get(hass)
        await update(hass, entry, enable_state(cameras=[]))
        device = devices.async_get_device_by_identifier(
            (DOMAIN, "CAM123"), entry.entry_id
        )
        assert await async_remove_config_entry_device(hass, entry, device)
        devices.async_remove_device(device.id)
        await hass.async_block_till_done()
        assert hass.states.get(SWITCH) is None
        await update(hass, entry, enable_state(enabled=True))
        assert hass.states.get(SWITCH).state == "on"
        assert await hass.config_entries.async_unload(entry.entry_id)
