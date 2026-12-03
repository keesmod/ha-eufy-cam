"""Guard mode errors and request bounds (issue #349)."""

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from aiohttp import ClientSession, web
from homeassistant.exceptions import HomeAssistantError

from custom_components.eufy_viewer import api as api_module
from custom_components.eufy_viewer.api import (
    STATION_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeConnectionError,
    BridgeError,
    BridgePresetError,
    BridgeState,
    BridgeStationError,
)
from custom_components.eufy_viewer.const import DOMAIN

from .conftest import STATE
from .test_alarm import STATION
from .test_button import setup_bridge

COMMAND = "custom_components.eufy_viewer.api.BridgeClient.set_guard_mode"
START = "custom_components.eufy_viewer.coordinator.EufyCoordinator.start"
COMPONENT = Path(__file__).parents[1] / "custom_components" / "eufy_viewer"
PANEL = "alarm_control_panel.homebase_3"
SELECT = "select.homebase_3_guard_mode"


async def mode_server(aiohttp_server, handler):
    app = web.Application()
    app.router.add_post("/v1/stations/{serial}/mode", handler)
    server = await aiohttp_server(app)
    return str(server.make_url(""))


def test_request_bound_leaves_room_for_the_bridge():
    # The bridge bounds a guard mode change at 50 s and the client at 45 s,
    # one reconnect included. This request must outlast both.
    assert api_module.REQUEST_TIMEOUT == 62


@pytest.mark.parametrize("code,status", sorted(STATION_ERRORS.items()))
async def test_set_guard_mode_forwards_allowlisted_errors(
    aiohttp_server, socket_enabled, code, status
):
    calls = []

    async def failed(request):
        calls.append(await request.json())
        return web.json_response({"error": code, "detail": "secret"}, status=status)

    url = await mode_server(aiohttp_server, failed)
    async with ClientSession() as session:
        with pytest.raises(BridgeStationError) as error:
            await BridgeClient(session, url, "test").set_guard_mode("HB3", 1)
    assert (error.value.code, error.value.status) == (code, status)
    assert "secret" not in str(error.value)
    # The integration never repeats a change.
    assert calls == [{"mode": 1}]


@pytest.mark.parametrize(
    "status,body",
    [
        (400, {"error": "invalid_mode"}),
        (409, {"error": "station_unconfirmed"}),
        (503, {"error": "station_superseded"}),
        (503, {"error": "secret"}),
        (400, {"error": "request_failed"}),
        (500, {"error": "station_busy"}),
        (503, ["station_unreachable"]),
        (503, {"error": 503}),
        (503, "<html>secret</html>"),
        (503, {"error": "station_busy", "detail": "x" * 5000}),
    ],
)
async def test_set_guard_mode_keeps_other_errors_generic(
    aiohttp_server, socket_enabled, status, body
):
    async def failed(_request):
        if isinstance(body, str):
            return web.Response(text=body, status=status, content_type="text/html")
        return web.json_response(body, status=status)

    url = await mode_server(aiohttp_server, failed)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_guard_mode("HB3", 1)
    assert not isinstance(error.value, BridgeStationError | BridgeConnectionError)
    assert "secret" not in str(error.value)


async def test_station_codes_apply_only_to_the_mode_route(
    aiohttp_server, socket_enabled
):
    async def busy(_request):
        return web.json_response({"error": "station_busy"}, status=409)

    app = web.Application()
    app.router.add_post("/v1/stations/{serial}/mode/extra", busy)
    app.router.add_post("/v1/cameras/{serial}/preset", busy)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        with pytest.raises(BridgeError) as error:
            await api.request("POST", "/v1/stations/HB3/mode/extra", {})
        assert not isinstance(error.value, BridgeStationError)
        with pytest.raises(BridgePresetError):
            await api.move_to_preset("CAM123", 0)


async def test_a_bridge_that_does_not_answer_in_time_is_a_connection_error(
    aiohttp_server, socket_enabled, monkeypatch
):
    async def slow(_request):
        await asyncio.sleep(1)
        return web.json_response({"accepted": True})

    monkeypatch.setattr(api_module, "REQUEST_TIMEOUT", 0.05)
    url = await mode_server(aiohttp_server, slow)
    async with ClientSession() as session:
        with pytest.raises(BridgeConnectionError):
            await BridgeClient(session, url, "test").set_guard_mode("HB3", 1)


async def test_an_unreachable_bridge_is_a_connection_error(
    unused_tcp_port, socket_enabled
):
    async with ClientSession() as session:
        api = BridgeClient(session, f"http://127.0.0.1:{unused_tcp_port}", "test")
        with pytest.raises(BridgeConnectionError):
            await api.set_guard_mode("HB3", 1)


async def test_an_invalid_success_body_is_not_a_connection_error(
    aiohttp_server, socket_enabled
):
    async def odd(_request):
        return web.Response(text="not json", status=200)

    url = await mode_server(aiohttp_server, odd)
    async with ClientSession() as session:
        with pytest.raises(BridgeError) as error:
            await BridgeClient(session, url, "test").set_guard_mode("HB3", 1)
    assert not isinstance(error.value, BridgeConnectionError)


def station_state(**values):
    return BridgeState.parse({**STATE, "stations": [{**STATION, **values}]})


@pytest.mark.parametrize(
    "error,key",
    [
        (
            BridgeStationError("station_unavailable", 503),
            "guard_mode_station_unavailable",
        ),
        (
            BridgeStationError("station_unreachable", 503),
            "guard_mode_station_unreachable",
        ),
        (BridgeStationError("station_busy", 409), "guard_mode_station_busy"),
        (
            BridgeStationError("station_superseded", 409),
            "guard_mode_station_superseded",
        ),
        (BridgeStationError("station_rejected", 503), "guard_mode_station_rejected"),
        (
            BridgeStationError("station_unconfirmed", 503),
            "guard_mode_station_unconfirmed",
        ),
        (BridgeConnectionError("secret"), "guard_mode_bridge_unreachable"),
        (BridgeAuthError("secret"), "guard_mode_failed"),
        (BridgeError("secret"), "guard_mode_failed"),
    ],
)
async def test_mode_errors_use_translated_messages_and_never_change_state(
    hass, bridge, error, key
):
    messages = json.loads((COMPONENT / "translations/en.json").read_text())
    with patch(START), patch(COMMAND, AsyncMock(side_effect=error)) as command:
        entry = await setup_bridge(hass, bridge, STATE)
        entry.runtime_data.async_set_updated_data(station_state())
        await hass.async_block_till_done()
        assert hass.states.get(PANEL).state == "armed_home"
        for domain, service, data in [
            ("alarm_control_panel", "alarm_arm_away", {"entity_id": PANEL}),
            ("select", "select_option", {"entity_id": SELECT, "option": "Away"}),
        ]:
            command.reset_mock()
            with pytest.raises(HomeAssistantError) as raised:
                await hass.services.async_call(domain, service, data, blocking=True)
            # A failed change is never repeated.
            command.assert_awaited_once_with("HB3", 0)
            assert raised.value.translation_domain == DOMAIN
            assert raised.value.translation_key == key
            # Home Assistant drops the final period of a translated message.
            assert str(raised.value) == messages["exceptions"][key]["message"][:-1]
            assert "secret" not in str(raised.value)
        # The state follows the HomeBase only, never the request.
        assert hass.states.get(PANEL).state == "armed_home"
        assert hass.states.get(SELECT).state == "Home"
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_an_unavailable_mode_is_refused_before_the_bridge(hass, bridge):
    messages = json.loads((COMPONENT / "translations/en.json").read_text())
    with patch(START), patch(COMMAND, new_callable=AsyncMock) as command:
        entry = await setup_bridge(hass, bridge, STATE)
        entry.runtime_data.async_set_updated_data(station_state(modes=[0, 1]))
        await hass.async_block_till_done()
        with pytest.raises(HomeAssistantError) as raised:
            await hass.services.async_call(
                "alarm_control_panel",
                "alarm_disarm",
                {"entity_id": PANEL},
                blocking=True,
            )
        command.assert_not_awaited()
        assert raised.value.translation_key == "guard_mode_unavailable"
        assert (
            str(raised.value)
            == messages["exceptions"]["guard_mode_unavailable"]["message"][:-1]
        )
        assert await hass.config_entries.async_unload(entry.entry_id)


def test_every_guard_mode_key_is_translated():
    keys = {f"guard_mode_{code}" for code in STATION_ERRORS} | {
        "guard_mode_unavailable",
        "guard_mode_bridge_unreachable",
        "guard_mode_failed",
    }
    strings = json.loads((COMPONENT / "strings.json").read_text())["exceptions"]
    for name in ("en", "nl"):
        translated = json.loads((COMPONENT / f"translations/{name}.json").read_text())
        assert keys <= set(translated["exceptions"]), name
    assert keys <= set(strings)
