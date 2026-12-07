"""Pan and tilt steps (issue #430): protocol flag, capability, errors, buttons."""

import copy
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from aiohttp import ClientSession, web
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er

from custom_components.eufy_viewer.api import (
    PAN_TILT_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeError,
    BridgePanTiltError,
    BridgeState,
)
from custom_components.eufy_viewer.button import pan_tilt_error_key, pan_tiltable
from custom_components.eufy_viewer.const import DOMAIN

from .conftest import STATE
from .test_button import setup_bridge, update

STEP = "custom_components.eufy_viewer.api.BridgeClient.pan_tilt_step"
MOVE = "custom_components.eufy_viewer.api.BridgeClient.move_to_preset"
START = "custom_components.eufy_viewer.coordinator.EufyCoordinator.start"
COMPONENT = Path(__file__).parents[1] / "custom_components" / "eufy_viewer"
KEYS = ["pan_left", "pan_right", "tilt_up", "tilt_down"]
DIRECTIONS = ["left", "right", "up", "down"]
BUTTONS = [f"button.front_door_{key}" for key in KEYS]
NAMES = ["Pan left", "Pan right", "Tilt up", "Tilt down"]


def pan_tilt_state(available=True, flag=1, **data):
    """A bridge that advertises the route and the camera's panTilt capability."""
    state = copy.deepcopy(STATE)
    state["pan_tilt"] = flag
    state["cameras"][0]["capabilities"] = {
        "panTilt": {"available": available, "status": "experimental", "reason": None}
    }
    state.update(data)
    return state


def test_state_advertises_pan_tilt_only_for_exact_version():
    assert BridgeState.parse(STATE).pan_tilt is False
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
            {**STATE, "pan_tilt": value, "preset_move": 1, "camera_switch": 1}
        )
        assert state.pan_tilt is supported
        # The new keyword field leaves the fields before it in place.
        assert state.preset_move is True
        assert state.camera_switch is True


def test_pan_tilt_capability_is_optional_and_strict():
    camera = BridgeState.parse(STATE).cameras["CAM123"]
    # An older bridge reports no panTilt. permits() would admit an absent key,
    # so the buttons must not use it.
    assert "panTilt" not in camera.capabilities
    assert camera.permits("panTilt")
    assert not pan_tiltable(BridgeState.parse({**STATE, "pan_tilt": 1}), camera)
    data = copy.deepcopy(STATE)
    data["cameras"][0]["capabilities"] = {
        "panTilt": {
            "available": False,
            "status": "unsupported",
            "reason": "operation_outside_hardware_scope",
            "private_extra": "discard",
        }
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.capabilities == {
        "panTilt": {
            "available": False,
            "status": "unsupported",
            "reason": "operation_outside_hardware_scope",
        }
    }
    for value in ([], {}, {"available": "true"}, {"available": 1}, None):
        data["cameras"][0]["capabilities"]["panTilt"] = value
        with pytest.raises(BridgeError):
            BridgeState.parse(data)


@pytest.mark.parametrize(
    "flag,capability,expected",
    [
        (1, {"available": True}, True),
        (1, {"available": False}, False),
        (None, {"available": True}, False),
        (1, None, False),
    ],
)
def test_pan_tiltable_needs_the_route_and_an_explicit_capability(
    flag, capability, expected
):
    data = copy.deepcopy(STATE)
    data["pan_tilt"] = flag
    if capability is not None:
        data["cameras"][0]["capabilities"] = {"panTilt": capability}
    state = BridgeState.parse(data)
    assert pan_tiltable(state, state.cameras["CAM123"]) is expected
    assert pan_tiltable(state, None) is False


def test_presets_alone_never_admit_pan_and_tilt():
    data = copy.deepcopy(STATE)
    data["pan_tilt"] = 1
    data["preset_move"] = 1
    data["cameras"][0]["capabilities"] = {"presets": {"available": True}}
    state = BridgeState.parse(data)
    assert pan_tiltable(state, state.cameras["CAM123"]) is False


async def pan_tilt_server(aiohttp_server, handler):
    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/pan_tilt", handler)
    server = await aiohttp_server(app)
    return str(server.make_url(""))


async def test_pan_tilt_step_posts_once_and_validates_the_body(
    aiohttp_server, socket_enabled
):
    calls = []
    bodies: list[object] = [
        {"accepted": True},
        [],
        {},
        {"accepted": False},
        {"accepted": 1},
        {"accepted": "true"},
        None,
    ]

    async def step(request):
        calls.append(
            (request.method, request.match_info["serial"], await request.json())
        )
        assert request.headers["Authorization"] == "Bearer test"
        return web.json_response(bodies[len(calls) - 1])

    url = await pan_tilt_server(aiohttp_server, step)
    async with ClientSession() as session:
        api = BridgeClient(session, url, "test")
        assert await api.pan_tilt_step("CAM123", "left") is None
        assert calls == [("POST", "CAM123", {"direction": "left"})]
        for _ in bodies[1:]:
            with pytest.raises(BridgeError) as error:
                await api.pan_tilt_step("CAM123", "down")
            assert not isinstance(error.value, BridgePanTiltError)
    assert calls[1:] == [("POST", "CAM123", {"direction": "down"})] * (len(bodies) - 1)


@pytest.mark.parametrize(
    "direction", ["LEFT", "rotate360", " left", "", 1, 0, None, True, ["left"]]
)
async def test_pan_tilt_step_refuses_invalid_directions_before_any_request(
    aiohttp_server, socket_enabled, direction
):
    calls = []

    async def step(request):
        calls.append(request)
        return web.json_response({"accepted": True})

    url = await pan_tilt_server(aiohttp_server, step)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").pan_tilt_step("CAM123", direction)
    assert not isinstance(error.value, BridgePanTiltError)
    assert calls == []


@pytest.mark.parametrize("code,status", sorted(PAN_TILT_ERRORS.items()))
async def test_pan_tilt_step_forwards_allowlisted_errors(
    aiohttp_server, socket_enabled, code, status
):
    async def rejected(_request):
        return web.json_response({"error": code, "detail": "secret"}, status=status)

    url = await pan_tilt_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        api = BridgeClient(session, url, "test")
        with pytest.raises(BridgePanTiltError) as error:
            await api.pan_tilt_step("CAM123", "up")
    assert (error.value.code, error.value.status) == (code, status)
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    "status,body",
    [
        (400, {"error": "invalid_direction"}),
        (503, {"error": "secret"}),
        (409, {"error": "pan_tilt_rejected"}),
        (502, {"error": "station_busy"}),
        (504, {"error": "not_found"}),
        (404, {"error": "capability_unavailable"}),
        (503, {"error": "pan_tilt_unconfirmed"}),
        (500, {"error": "pan_tilt_unconfirmed"}),
        (502, {"error": "preset_rejected"}),
        (400, {"error": "request_failed"}),
        (504, ["pan_tilt_unconfirmed"]),
        (502, {"error": 502}),
        (503, "<html>secret</html>"),
        (503, {"error": "not_connected", "detail": "x" * 5000}),
    ],
)
async def test_pan_tilt_step_keeps_other_errors_generic(
    aiohttp_server, socket_enabled, status, body
):
    async def rejected(_request):
        if isinstance(body, str):
            return web.Response(text=body, status=status, content_type="text/html")
        return web.json_response(body, status=status)

    url = await pan_tilt_server(aiohttp_server, rejected)
    async with ClientSession() as session:
        api = BridgeClient(session, url, "test")
        with pytest.raises(BridgeError) as error:
            await api.pan_tilt_step("CAM123", "right")
    assert not isinstance(error.value, BridgePanTiltError)
    assert "secret" not in str(error.value)


async def test_pan_tilt_codes_apply_only_to_the_pan_tilt_route(
    aiohttp_server, socket_enabled
):
    async def busy(_request):
        return web.json_response({"error": "station_busy"}, status=409)

    app = web.Application()
    app.router.add_post("/v1/cameras/{serial}/pan_tilt/extra", busy)
    app.router.add_post("/v1/cameras/{serial}/preset", busy)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        for path in ("/v1/cameras/CAM123/pan_tilt/extra", "/v1/cameras/CAM123/preset"):
            with pytest.raises(BridgeError) as error:
                await api.request("POST", path, {})
            assert not isinstance(error.value, BridgePanTiltError)


async def test_pan_tilt_step_reports_a_rejected_token(aiohttp_server, socket_enabled):
    async def unauthorized(_request):
        return web.Response(status=401)

    url = await pan_tilt_server(aiohttp_server, unauthorized)
    async with ClientSession() as session:
        with pytest.raises(BridgeAuthError):
            await BridgeClient(session, url, "test").pan_tilt_step("CAM123", "left")


async def test_buttons_appear_only_with_the_route_and_the_capability(hass, bridge):
    with patch(START), patch(STEP, new_callable=AsyncMock) as step:
        entry = await setup_bridge(hass, bridge, STATE)
        assert hass.states.get("camera.front_door")
        # An older bridge has neither the route nor the capability.
        assert all(hass.states.get(button) is None for button in BUTTONS)
        for data in (
            pan_tilt_state(flag=None),
            pan_tilt_state(available=False),
            {**pan_tilt_state(), "cameras": STATE["cameras"]},
        ):
            await update(hass, entry, data)
            assert all(hass.states.get(button) is None for button in BUTTONS)
        # A capability that becomes available later still gets the buttons, also
        # for a camera that already has its refresh button.
        await update(
            hass, entry, {**pan_tilt_state(available=False), "snapshot_refresh": 1}
        )
        assert hass.states.get("button.front_door_refresh_snapshot")
        await update(hass, entry, {**pan_tilt_state(), "snapshot_refresh": 1})
        assert [hass.states.get(button).state for button in BUTTONS] == ["unknown"] * 4
        registry = er.async_get(hass)
        assert [
            registry.async_get_entity_id("button", DOMAIN, f"CAM123_{key}")
            for key in KEYS
        ] == BUTTONS
        for button, name, key in zip(BUTTONS, NAMES, KEYS, strict=True):
            assert hass.states.get(button).name == f"Front door {name}"
            entity = registry.async_get(button)
            assert entity.translation_key == key
            assert entity.entity_category is None
            assert entity.disabled_by is None
        # A second update adds no duplicates.
        await update(hass, entry, {**pan_tilt_state(), "snapshot_refresh": 1})
        assert len(hass.states.async_entity_ids("button")) == 5
        # Nothing steps on setup or on an inventory update.
        step.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_buttons_created_at_setup_and_their_availability(hass, bridge):
    with patch(START):
        entry = await setup_bridge(hass, bridge, pan_tilt_state())
        assert [hass.states.get(button).state for button in BUTTONS] == ["unknown"] * 4
        for data in (
            STATE,
            pan_tilt_state(flag=None),
            pan_tilt_state(available=False),
            {**pan_tilt_state(), "cameras": STATE["cameras"]},
            pan_tilt_state(auth="error"),
            pan_tilt_state(cameras=[]),
        ):
            await update(hass, entry, data)
            assert [hass.states.get(button).state for button in BUTTONS] == [
                "unavailable"
            ] * 4
        await update(hass, entry, pan_tilt_state())
        assert [hass.states.get(button).state for button in BUTTONS] == ["unknown"] * 4
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_each_press_sends_one_step_in_its_direction(hass, bridge):
    with (
        patch(START),
        patch(STEP, AsyncMock(return_value=None)) as step,
        patch(MOVE, AsyncMock(return_value=None)) as move,
    ):
        entry = await setup_bridge(hass, bridge, pan_tilt_state())
        step.assert_not_called()
        for button, direction in zip(BUTTONS, DIRECTIONS, strict=True):
            await hass.services.async_call(
                "button", "press", {"entity_id": button}, blocking=True
            )
            step.assert_awaited_once_with("CAM123", direction)
            assert hass.states.get(button).state != "unknown"
            step.reset_mock()
        move.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    "error,key",
    [
        (
            BridgePanTiltError("capability_unavailable", 503),
            "pan_tilt_capability_unavailable",
        ),
        (BridgePanTiltError("not_connected", 503), "pan_tilt_not_connected"),
        (BridgePanTiltError("pan_tilt_not_sent", 503), "pan_tilt_not_sent"),
        (BridgePanTiltError("station_busy", 409), "pan_tilt_station_busy"),
        (BridgePanTiltError("pan_tilt_rejected", 502), "pan_tilt_rejected"),
        (BridgePanTiltError("pan_tilt_unconfirmed", 504), "pan_tilt_unconfirmed"),
        (BridgePanTiltError("not_found", 404), "pan_tilt_not_found"),
        (BridgeError("secret"), "pan_tilt_failed"),
        (BridgeAuthError("secret"), "pan_tilt_failed"),
    ],
)
async def test_press_errors_use_translated_messages(hass, bridge, error, key):
    messages = json.loads((COMPONENT / "translations/en.json").read_text())
    with patch(START), patch(STEP, AsyncMock(side_effect=error)) as step:
        entry = await setup_bridge(hass, bridge, pan_tilt_state())
        with pytest.raises(HomeAssistantError) as raised:
            await hass.services.async_call(
                "button", "press", {"entity_id": BUTTONS[2]}, blocking=True
            )
        # A failed step is never repeated.
        step.assert_awaited_once_with("CAM123", "up")
        assert raised.value.translation_domain == DOMAIN
        assert raised.value.translation_key == key
        # Home Assistant drops the final period of a translated message.
        assert str(raised.value) == messages["exceptions"][key]["message"][:-1]
        assert "secret" not in str(raised.value)
        assert await hass.config_entries.async_unload(entry.entry_id)


def test_pan_tilt_error_keys():
    assert {pan_tilt_error_key(code) for code in PAN_TILT_ERRORS} == {
        "pan_tilt_capability_unavailable",
        "pan_tilt_not_connected",
        "pan_tilt_not_sent",
        "pan_tilt_station_busy",
        "pan_tilt_rejected",
        "pan_tilt_unconfirmed",
        "pan_tilt_not_found",
    }
