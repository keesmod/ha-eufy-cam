"""Floodlight on and off (issue #360): protocol, client errors and the light."""

import asyncio
import copy
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from aiohttp import ClientSession, web
from homeassistant.components.light import ColorMode
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er

from custom_components.eufy_viewer import async_remove_config_entry_device
from custom_components.eufy_viewer.api import (
    LIGHT_ERRORS,
    PRESET_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeConnectionError,
    BridgeError,
    BridgeLightError,
    BridgeState,
)
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.diagnostics import support_report
from custom_components.eufy_viewer.light import light_error_key, switchable

from .conftest import STATE
from .test_accessories import _legacy_parser
from .test_button import setup_bridge, update

SET = "custom_components.eufy_viewer.api.BridgeClient.set_light"
START = "custom_components.eufy_viewer.coordinator.EufyCoordinator.start"
COMPONENT = Path(__file__).parents[1] / "custom_components" / "eufy_viewer"
FIXTURES = Path(__file__).parent / "fixtures"
LIGHT = "light.front_door_floodlight"
ABSENT = object()
AVAILABLE = {"available": True, "status": "experimental", "reason": None}
UNSUPPORTED = {
    "available": False,
    "status": "unsupported",
    "reason": "operation_outside_hardware_scope",
}


def light_state(available=True, flag=1, light=None, model="T8425", **data):
    """A bridge that advertises the route, with the camera's light capability."""
    state = copy.deepcopy(STATE)
    state["light_switch"] = flag
    camera = state["cameras"][0]
    camera["model"] = model
    camera["capabilities"] = {"light": AVAILABLE if available else UNSUPPORTED}
    if light is not ABSENT:
        camera["light"] = light
    state.update(data)
    return state


def test_state_advertises_light_switch_only_for_exact_version():
    assert BridgeState.parse(STATE).light_switch is False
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
            {**STATE, "light_switch": value, "preset_move": 1, "snapshot_refresh": 1}
        )
        assert state.light_switch is supported
        # The new field leaves the positional fields before it in place.
        assert state.preset_move is True
        assert state.snapshot_refresh is True
        assert state.accessories == {}


def test_light_capability_is_optional_and_strict():
    camera = BridgeState.parse(STATE).cameras["CAM123"]
    # An older bridge reports no light. permits() would admit an absent key, so
    # the light must not use it.
    assert "light" not in camera.capabilities
    assert camera.permits("light")
    assert not switchable(BridgeState.parse({**STATE, "light_switch": 1}), camera)
    data = copy.deepcopy(STATE)
    data["cameras"][0]["capabilities"] = {
        "light": {**UNSUPPORTED, "private_extra": "discard"}
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.capabilities == {"light": UNSUPPORTED}
    data["cameras"][0]["capabilities"]["light"] = {
        "available": True,
        "status": "future",
        "reason": "secret upstream detail",
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.capabilities["light"] == {
        "available": True,
        "status": "unknown",
        "reason": None,
    }
    for value in ([], {}, {"available": "true"}, {"available": 1}, None):
        data["cameras"][0]["capabilities"]["light"] = value
        with pytest.raises(BridgeError):
            BridgeState.parse(data)


def test_the_camera_light_field_is_optional_and_strict():
    # A bridge before 0.8.54, or a camera without an available light, has no field.
    assert BridgeState.parse(STATE).cameras["CAM123"].light is None
    assert BridgeState.parse(light_state(light=ABSENT)).cameras["CAM123"].light is None
    for value in (True, False, None):
        camera = BridgeState.parse(light_state(light=value)).cameras["CAM123"]
        assert camera.light is value
    for value in (1, 0, "on", "true", [], {}, 1.0):
        with pytest.raises(BridgeError):
            BridgeState.parse(light_state(light=value))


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
    data["light_switch"] = flag
    if capability is not None:
        data["cameras"][0]["capabilities"] = {"light": capability}
    state = BridgeState.parse(data)
    assert switchable(state, state.cameras["CAM123"]) is expected
    assert switchable(state, None) is False


def test_rolling_upgrade_in_both_directions():
    # Integration 0.8.52 with bridge 0.8.54 ignores the route flag, the light
    # capability and the light field, and keeps the camera.
    legacy = _legacy_parser()
    old = legacy.parse(light_state(light=True))
    assert set(old.cameras) == {"CAM123"}
    assert not hasattr(old.cameras["CAM123"], "light")
    assert not hasattr(old, "light_switch")
    # Integration 0.8.63 with bridge 0.8.53 has no light at all.
    new = BridgeState.parse({**STATE, "preset_move": 1})
    assert new.light_switch is False
    assert new.cameras["CAM123"].light is None
    assert "light" not in new.cameras["CAM123"].capabilities


async def light_server(aiohttp_server, handler):
    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/light", handler)
    server = await aiohttp_server(app)
    return str(server.make_url(""))


async def test_set_light_posts_once_and_validates_the_body(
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

    url = await light_server(aiohttp_server, switch)
    async with ClientSession() as session:
        api = BridgeClient(session, url, "test")
        assert await api.set_light("CAM123", True) is None
        assert await api.set_light("CAM123", False) is None
        assert calls == [
            ("POST", "CAM123", {"on": True}),
            ("POST", "CAM123", {"on": False}),
        ]
        for _ in bodies[2:]:
            with pytest.raises(BridgeError) as error:
                await api.set_light("CAM123", True)
            assert not isinstance(error.value, BridgeLightError)
    assert calls[2:] == [("POST", "CAM123", {"on": True})] * (len(bodies) - 2)


@pytest.mark.parametrize("value", [1, 0, "true", "on", None, 1.0, [True]])
async def test_set_light_refuses_a_value_that_is_not_a_boolean_before_any_request(
    aiohttp_server, socket_enabled, value
):
    calls = []

    async def switch(request):
        calls.append(request)
        return web.json_response({"accepted": True})

    url = await light_server(aiohttp_server, switch)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_light("CAM123", value)
    assert not isinstance(error.value, BridgeLightError)
    assert calls == []


@pytest.mark.parametrize("code,status", sorted(LIGHT_ERRORS.items()))
async def test_set_light_forwards_allowlisted_errors(
    aiohttp_server, socket_enabled, code, status
):
    async def rejected(_request):
        return web.json_response({"error": code, "detail": "secret"}, status=status)

    url = await light_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        with pytest.raises(BridgeLightError) as error:
            await BridgeClient(session, url, "test").set_light("CAM123", True)
    assert (error.value.code, error.value.status) == (code, status)
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    "status,body",
    [
        (400, {"error": "invalid_light"}),
        (503, {"error": "secret"}),
        (409, {"error": "light_rejected"}),
        (502, {"error": "station_busy"}),
        (504, {"error": "not_found"}),
        (404, {"error": "capability_unavailable"}),
        (503, {"error": "light_unconfirmed"}),
        (503, {"error": "preset_not_sent"}),
        (500, {"error": "light_unconfirmed"}),
        (400, {"error": "request_failed"}),
        (504, ["light_unconfirmed"]),
        (502, {"error": 502}),
        (503, "<html>secret</html>"),
        (503, {"error": "not_connected", "detail": "x" * 5000}),
    ],
)
async def test_set_light_keeps_other_errors_generic(
    aiohttp_server, socket_enabled, status, body
):
    async def rejected(_request):
        if isinstance(body, str):
            return web.Response(text=body, status=status, content_type="text/html")
        return web.json_response(body, status=status)

    url = await light_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_light("CAM123", False)
    assert not isinstance(error.value, BridgeLightError)
    assert "secret" not in str(error.value)


async def test_light_codes_apply_only_to_the_light_route(
    aiohttp_server, socket_enabled
):
    async def busy(_request):
        return web.json_response({"error": "light_rejected"}, status=502)

    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/light/extra", busy)
    app.router.add_post("/v1/cameras/{serial}/preset", busy)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        for path in ("/v1/cameras/CAM123/light/extra", "/v1/cameras/CAM123/preset"):
            with pytest.raises(BridgeError) as error:
                await api.request("POST", path, {})
            assert not isinstance(error.value, BridgeLightError)
    # The preset route keeps its own codes, which have no light_ prefix.
    assert "light_rejected" not in PRESET_ERRORS


async def test_set_light_reports_a_rejected_token(aiohttp_server, socket_enabled):
    async def unauthorized(_request):
        return web.Response(status=401)

    url = await light_server(aiohttp_server, unauthorized)
    async with ClientSession() as session:
        with pytest.raises(BridgeAuthError):
            await BridgeClient(session, url, "test").set_light("CAM123", True)


async def test_the_light_appears_only_with_the_route_and_the_capability(hass, bridge):
    with patch(START), patch(SET, new_callable=AsyncMock) as switch:
        entry = await setup_bridge(hass, bridge, STATE)
        assert hass.states.get("camera.front_door")
        # An older bridge has neither the route nor the capability.
        assert hass.states.get(LIGHT) is None
        for data in (
            light_state(flag=None),
            light_state(available=False),
            {**light_state(), "cameras": STATE["cameras"]},
        ):
            await update(hass, entry, data)
            assert hass.states.get(LIGHT) is None
        # A capability that becomes available later still gets the light.
        await update(hass, entry, light_state())
        assert hass.states.get(LIGHT).state == "unknown"
        registry = er.async_get(hass)
        assert registry.async_get_entity_id("light", DOMAIN, "CAM123_floodlight") == (
            LIGHT
        )
        assert hass.states.get(LIGHT).name == "Front door Floodlight"
        entity = registry.async_get(LIGHT)
        assert entity.entity_category is None
        assert entity.disabled_by is None
        # A second update adds no duplicate.
        await update(hass, entry, light_state())
        assert hass.states.async_entity_ids("light") == [LIGHT]
        # Nothing switches on setup or on an inventory update.
        switch.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_a_t8600_light_is_named_spotlight_with_the_same_unique_id(hass, bridge):
    """#475: the eufyCam E330 Professional's light is its spotlight."""
    with patch(START), patch(SET, AsyncMock(return_value=None)) as switch:
        entry = await setup_bridge(hass, bridge, light_state(model="T8600"))
        spotlight = "light.front_door_spotlight"
        assert hass.states.get(LIGHT) is None
        assert hass.states.get(spotlight).state == "unknown"
        assert hass.states.get(spotlight).name == "Front door Spotlight"
        registry = er.async_get(hass)
        assert registry.async_get_entity_id("light", DOMAIN, "CAM123_floodlight") == (
            spotlight
        )
        assert registry.async_get(spotlight).translation_key == "spotlight"
        await update(hass, entry, light_state(model="T8600", light=True))
        assert hass.states.get(spotlight).state == "on"
        await hass.services.async_call(
            "light", "turn_off", {"entity_id": spotlight}, blocking=True
        )
        switch.assert_awaited_once_with("CAM123", False)
        assert hass.states.async_entity_ids("light") == [spotlight]
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_a_t8600_light_from_an_older_integration_keeps_its_entity_id(
    hass, bridge
):
    """#475: a light created as Floodlight is renamed but keeps its entity ID."""
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "light",
        DOMAIN,
        "CAM123_floodlight",
        suggested_object_id="front_door_floodlight",
        translation_key="floodlight",
        original_name="Floodlight",
    )
    with patch(START):
        entry = await setup_bridge(hass, bridge, light_state(model="T8600"))
        assert hass.states.async_entity_ids("light") == [LIGHT]
        assert hass.states.get(LIGHT).name == "Front door Spotlight"
        assert registry.async_get(LIGHT).translation_key == "spotlight"
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_the_light_created_at_setup_and_its_availability(hass, bridge):
    with patch(START):
        entry = await setup_bridge(hass, bridge, light_state(light=True))
        assert hass.states.get(LIGHT).state == "on"
        for data in (
            STATE,
            light_state(flag=None),
            light_state(available=False),
            {**light_state(), "cameras": STATE["cameras"]},
            light_state(auth="error"),
            light_state(cameras=[]),
        ):
            await update(hass, entry, data)
            assert hass.states.get(LIGHT).state == "unavailable"
        await update(hass, entry, light_state(light=False))
        assert hass.states.get(LIGHT).state == "off"
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    ("model", "entity_id"),
    [("T8425", LIGHT), ("T8600", "light.front_door_spotlight")],
)
async def test_light_offers_explicit_buttons_only_while_state_is_unknown(
    hass, bridge, model, entity_id
):
    with patch(START), patch(SET, AsyncMock(return_value=None)) as switch:
        # A bridge that restarted has no light state until the HomeBase reports.
        entry = await setup_bridge(hass, bridge, light_state(model=model))
        state = hass.states.get(entity_id)
        assert state.state == "unknown"
        assert state.attributes["assumed_state"] is True
        assert state.attributes["supported_color_modes"] == [ColorMode.ONOFF]
        # The bridge's light state arrives on its push socket.
        await update(hass, entry, light_state(model=model, light=True))
        assert hass.states.get(entity_id).state == "on"
        assert "assumed_state" not in hass.states.get(entity_id).attributes
        assert hass.states.get(entity_id).attributes["color_mode"] == ColorMode.ONOFF
        await update(hass, entry, light_state(model=model, light=False))
        assert hass.states.get(entity_id).state == "off"
        assert "assumed_state" not in hass.states.get(entity_id).attributes
        # An unconfirmed command makes it unknown again.
        await update(hass, entry, light_state(model=model, light=None))
        assert hass.states.get(entity_id).state == "unknown"
        assert hass.states.get(entity_id).attributes["assumed_state"] is True
        await update(hass, entry, light_state(model=model, available=False))
        assert hass.states.get(entity_id).state == "unavailable"
        assert "assumed_state" not in hass.states.get(entity_id).attributes
        switch.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_turn_on_and_turn_off_each_send_one_command(hass, bridge):
    with patch(START), patch(SET, AsyncMock(return_value=None)) as switch:
        entry = await setup_bridge(hass, bridge, light_state(light=False))
        switch.assert_not_called()
        for service, value in (("turn_on", True), ("turn_off", False)):
            await hass.services.async_call(
                "light", service, {"entity_id": LIGHT}, blocking=True
            )
            switch.assert_awaited_once_with("CAM123", value)
            switch.reset_mock()
        # The entity never writes the requested value. The bridge reports it.
        assert hass.states.get(LIGHT).state == "off"
        await hass.services.async_call(
            "light", "toggle", {"entity_id": LIGHT}, blocking=True
        )
        switch.assert_awaited_once_with("CAM123", True)
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_home_assistant_holds_the_next_command_until_the_first_ends(hass, bridge):
    """PARALLEL_UPDATES = 1 holds, never refuses, a second command (USAGE.md).

    It covers every floodlight of the config entry. The integration does not
    know a camera's HomeBase, so a second camera stands for another HomeBase.
    """
    data = light_state(light=False)
    data["cameras"].append(
        {**data["cameras"][0], "serial": "CAM456", "name": "Back yard"}
    )
    sent: list[tuple[str, bool]] = []
    first_sent = asyncio.Event()
    release = asyncio.Event()

    async def held(serial: str, on: bool) -> None:
        sent.append((serial, on))
        if len(sent) == 1:
            first_sent.set()
            await release.wait()
            raise BridgeLightError("light_unconfirmed", 504)

    def call(service: str, entity_id: str) -> asyncio.Task:
        return hass.async_create_task(
            hass.services.async_call(
                "light", service, {"entity_id": entity_id}, blocking=True
            )
        )

    with patch(START), patch(SET, AsyncMock(side_effect=held)):
        entry = await setup_bridge(hass, bridge, data)
        first = call("turn_on", LIGHT)
        await first_sent.wait()
        later = [
            call("turn_on", "light.back_yard_floodlight"),
            call("turn_off", LIGHT),
        ]
        for _ in range(20):
            await asyncio.sleep(0)
        # Both wait for the running command. Neither is sent nor refused.
        assert sent == [("CAM123", True)]
        assert not any(task.done() for task in later)
        release.set()
        with pytest.raises(HomeAssistantError) as raised:
            await first
        assert raised.value.translation_key == "light_unconfirmed"
        await asyncio.gather(*later)
        # Each held command is sent once after the first ended.
        assert sent == [("CAM123", True), ("CAM456", True), ("CAM123", False)]
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    "error,key",
    [
        *(
            (BridgeLightError(code, status), light_error_key(code))
            for code, status in sorted(LIGHT_ERRORS.items())
        ),
        (BridgeConnectionError("secret"), "light_bridge_unreachable"),
        (BridgeError("secret"), "light_failed"),
        (BridgeAuthError("secret"), "light_failed"),
    ],
)
async def test_errors_use_translated_messages_and_never_change_state(
    hass, bridge, error, key
):
    messages = json.loads((COMPONENT / "translations/en.json").read_text())
    with patch(START), patch(SET, AsyncMock(side_effect=error)) as switch:
        entry = await setup_bridge(hass, bridge, light_state(light=False))
        with pytest.raises(HomeAssistantError) as raised:
            await hass.services.async_call(
                "light", "turn_on", {"entity_id": LIGHT}, blocking=True
            )
        # A failed command is never repeated.
        switch.assert_awaited_once_with("CAM123", True)
        assert raised.value.translation_domain == DOMAIN
        assert raised.value.translation_key == key
        # Home Assistant drops the final period of a translated message.
        assert str(raised.value) == messages["exceptions"][key]["message"][:-1]
        assert "secret" not in str(raised.value)
        assert hass.states.get(LIGHT).state == "off"
        assert await hass.config_entries.async_unload(entry.entry_id)


def test_every_light_key_is_translated():
    keys = {light_error_key(code) for code in LIGHT_ERRORS} | {
        "light_bridge_unreachable",
        "light_failed",
    }
    assert keys == {
        "light_capability_unavailable",
        "light_not_connected",
        "light_not_sent",
        "light_station_busy",
        "light_rejected",
        "light_unconfirmed",
        "light_not_found",
        "light_bridge_unreachable",
        "light_failed",
    }
    strings = json.loads((COMPONENT / "strings.json").read_text())
    for name in ("en", "nl"):
        translated = json.loads(
            (COMPONENT / f"translations/{name}.json").read_text(encoding="utf-8")
        )
        assert keys <= set(translated["exceptions"]), name
        assert translated["entity"]["light"]["floodlight"]["name"]
        assert translated["entity"]["light"]["spotlight"]["name"]
    assert keys <= set(strings["exceptions"])
    assert strings["entity"]["light"]["floodlight"]["name"] == "Floodlight"
    assert strings["entity"]["light"]["spotlight"]["name"] == "Spotlight"


async def test_a_removed_camera_returns_with_its_light(hass, bridge):
    with patch(START):
        entry = await setup_bridge(hass, bridge, light_state(light=True))
        devices = dr.async_get(hass)
        await update(hass, entry, light_state(cameras=[]))
        device = devices.async_get_device_by_identifier(
            (DOMAIN, "CAM123"), entry.entry_id
        )
        assert await async_remove_config_entry_device(hass, entry, device)
        devices.async_remove_device(device.id)
        await hass.async_block_till_done()
        assert hass.states.get(LIGHT) is None
        await update(hass, entry, light_state(light=True))
        assert hass.states.get(LIGHT).state == "on"
        assert await hass.config_entries.async_unload(entry.entry_id)


# The client's light report counts, shared with the bridge tests.
_REPORTS = json.loads((FIXTURES / "light-report-diagnostics.json").read_text())[
    "support"
]


def _with_reports(value):
    return {
        "schema": 2,
        "last_discovery": [],
        "recent_events": [],
        "light_reports": value,
    }


def test_light_reports_survive_download_unchanged():
    assert support_report(_with_reports(_REPORTS))["light_reports"] == _REPORTS


@pytest.mark.parametrize("value", [None, "PRIVATE_SERIAL", 5, [], True])
def test_light_reports_are_null_without_a_client_or_an_old_bridge(value):
    report = {"schema": 2, "last_discovery": [], "recent_events": []}
    assert support_report(report)["light_reports"] is None
    assert support_report(_with_reports(value))["light_reports"] is None


def test_light_reports_keep_routes_enums_channel_numbers_and_counts_only():
    hostile = {
        "serial": "PRIVATE_SERIAL",
        "data": {
            "targets": {"light_camera": 2**31, "other_camera": True, "no_camera": 3},
            "values": {"on": -1, "off": "1", "other": 2, "PRIVATE": 1},
            "channels": [
                {"channel": 7, "count": 1},
                {"channel": 256, "count": 1},
                {"channel": -1, "count": 1},
                {"channel": "PRIVATE_SERIAL", "count": 1},
                {"channel": True, "count": 1},
                {"channel": 3, "count": 1.5},
                "PRIVATE",
                {"channel": "other", "count": 4},
            ],
        },
        "camera_info": "PRIVATE",
        "PRIVATE_ROUTE": {"targets": {"light_camera": 9}},
    }
    result = support_report(_with_reports(hostile))["light_reports"]
    empty = {"targets": {}, "values": {}, "channels": []}
    assert result == {
        "data": {
            "targets": {"no_camera": 3},
            "values": {"other": 2},
            "channels": [
                {"channel": 7, "count": 1},
                {"channel": "other", "count": 4},
            ],
        },
        "camera_info": empty,
        "hub_notify": empty,
    }
    assert "PRIVATE" not in json.dumps(result)
    # At most 16 channel rows and other.
    many = [{"channel": n, "count": 1} for n in range(40)]
    rows = support_report(_with_reports({"hub_notify": {"channels": many}}))
    assert len(rows["light_reports"]["hub_notify"]["channels"]) == 17
