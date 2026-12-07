"""Talkback relay (#434): authorization, ready, audio forwarding and the end."""

import asyncio
import base64
import copy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, PropertyMock, patch

import aiohttp
import pytest
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.eufy_viewer.api import BridgeState
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.talkback import TALK_REASONS

from .conftest import STATE
from .test_config_flow import DATA


def talk_state(flag=1, available=True):
    state = copy.deepcopy(STATE)
    state["talkback"] = flag
    state["cameras"][0]["capabilities"] = {
        "talkback": {"available": available, "status": "experimental", "reason": None}
    }
    return state


class TalkSocket:
    """The bridge's talkback socket: text and close frames in, bytes out."""

    def __init__(self):
        self.queue = asyncio.Queue()
        self.closed = asyncio.Event()
        self.sent = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        self.closed.set()

    async def receive(self):
        return await self.queue.get()

    async def send_bytes(self, value):
        self.sent.append(value)

    async def ready(self):
        await self.queue.put(
            SimpleNamespace(type=aiohttp.WSMsgType.TEXT, data='{"type": "ready"}')
        )

    async def close_with(self, reason):
        await self.queue.put(
            SimpleNamespace(type=aiohttp.WSMsgType.CLOSE, data=4000, extra=reason)
        )


@pytest.fixture
async def talk_setup(hass):
    await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    with (
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.state",
            AsyncMock(return_value=BridgeState.parse(talk_state())),
        ),
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.login",
            AsyncMock(return_value={"state": "connected"}),
        ),
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
    ):
        await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        yield entry
    await hass.config_entries.async_unload(entry.entry_id)


def pcm(size=3200):
    return base64.b64encode(
        bytes(range(256)) * (size // 256) + bytes(size % 256)
    ).decode()


async def test_the_camera_attribute_offers_talk_only_with_the_bridge_route(
    hass, talk_setup
):
    state = hass.states.get("camera.front_door")
    assert state.attributes["viewer_talkback"] is True
    assert state.attributes["capabilities"]["talkback"]["available"] is True
    assert BridgeState.parse(STATE).talkback is False
    for value in (True, "1", 1.0, 2, 0, None):
        assert BridgeState.parse({**STATE, "talkback": value}).talkback is False


async def test_audio_reaches_the_bridge_only_after_ready_and_only_for_its_owner(
    hass, hass_ws_client, talk_setup
):
    socket = TalkSocket()
    coordinator = talk_setup.runtime_data

    async def open_socket(path):
        assert path == "/v1/talkback/CAM123"
        return socket

    with patch.object(coordinator.api, "websocket", side_effect=open_socket):
        client = await hass_ws_client(hass)
        other = await hass_ws_client(hass)
        await client.send_json(
            {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        assert (await client.receive_json())["success"]
        # Before ready nothing is forwarded.
        await client.send_json(
            {
                "id": 2,
                "type": "eufy_viewer/talk_audio",
                "subscription": 1,
                "audio": pcm(),
            }
        )
        assert not (await client.receive_json())["result"]["accepted"]
        await socket.ready()
        assert (await client.receive_json())["event"] == {
            "type": "ready",
            "subscription": 1,
        }
        # A talker is no live viewer, so it never counts toward the viewer cap.
        assert len(coordinator.talkers) == 1
        assert not coordinator.viewers
        await client.send_json(
            {
                "id": 3,
                "type": "eufy_viewer/talk_audio",
                "subscription": 1,
                "audio": pcm(),
            }
        )
        assert (await client.receive_json())["result"]["accepted"]
        assert socket.sent == [base64.b64decode(pcm())]
        # Another connection cannot use this subscription.
        await other.send_json(
            {
                "id": 1,
                "type": "eufy_viewer/talk_audio",
                "subscription": 1,
                "audio": pcm(),
            }
        )
        assert not (await other.receive_json())["result"]["accepted"]
        # Odd, empty, oversized or invalid chunks are refused.
        for number, audio in enumerate(
            [pcm(321), "====", pcm(8194), "not base64!"],
            start=4,
        ):
            await client.send_json(
                {
                    "id": number,
                    "type": "eufy_viewer/talk_audio",
                    "subscription": 1,
                    "audio": audio,
                }
            )
            response = await client.receive_json()
            assert not (response.get("result") or {}).get("accepted"), audio[:10]
        assert len(socket.sent) == 1
        # A second Talk for the same camera is refused while one runs.
        await other.send_json(
            {"id": 2, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        assert (await other.receive_json())["error"]["code"] == "busy"
        await client.send_json(
            {"id": 20, "type": "unsubscribe_events", "subscription": 1}
        )
        assert (await client.receive_json())["success"]
        await asyncio.wait_for(socket.closed.wait(), 1)
        assert not coordinator.talkers
        assert not hass.data[DOMAIN]["talkers"]
        await client.close()
        await other.close()


@pytest.mark.parametrize("reason", sorted(TALK_REASONS) + ["PRIVATE detail", ""])
async def test_the_bridge_close_ends_the_talk_with_an_allowlisted_reason(
    hass, hass_ws_client, talk_setup, reason
):
    socket = TalkSocket()
    with patch.object(talk_setup.runtime_data.api, "websocket", return_value=socket):
        client = await hass_ws_client(hass)
        await client.send_json(
            {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        await client.receive_json()
        await socket.ready()
        await client.receive_json()
        await socket.close_with(reason)
        event = (await client.receive_json())["event"]
        assert event == (
            {"type": "ended", "reason": reason}
            if reason in TALK_REASONS
            else {"type": "ended"}
        )
        await client.close()


async def test_a_refused_start_ends_before_ready(hass, hass_ws_client, talk_setup):
    socket = TalkSocket()
    with patch.object(talk_setup.runtime_data.api, "websocket", return_value=socket):
        client = await hass_ws_client(hass)
        await client.send_json(
            {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        await client.receive_json()
        await socket.close_with("live_not_running")
        assert (await client.receive_json())["event"] == {
            "type": "ended",
            "reason": "live_not_running",
        }
        await client.send_json(
            {
                "id": 2,
                "type": "eufy_viewer/talk_audio",
                "subscription": 1,
                "audio": pcm(),
            }
        )
        assert not (await client.receive_json())["result"]["accepted"]
        assert socket.sent == []
        await client.close()


async def test_talk_needs_control_the_route_and_the_capability(
    hass, hass_ws_client, talk_setup
):
    coordinator = talk_setup.runtime_data
    with patch.object(coordinator.api, "websocket") as connect:
        client = await hass_ws_client(hass)
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            await client.send_json(
                {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
            )
            assert (await client.receive_json())["error"]["code"] == "unauthorized"
        for number, data in enumerate(
            [talk_state(flag=None), talk_state(available=False), STATE], start=2
        ):
            coordinator.async_set_updated_data(BridgeState.parse(data))
            await client.send_json(
                {
                    "id": number,
                    "type": "eufy_viewer/talk",
                    "entity_id": "camera.front_door",
                }
            )
            assert (await client.receive_json())["error"][
                "code"
            ] == "capability_unavailable"
        coordinator.async_set_updated_data(BridgeState.parse(talk_state()))
        await client.send_json(
            {
                "id": 9,
                "type": "eufy_viewer/talk",
                "entity_id": "sensor.front_door_battery",
            }
        )
        assert (await client.receive_json())["error"]["code"] == "not_found"
        connect.assert_not_called()
        await client.close()


async def test_disconnect_and_unload_close_the_bridge_socket(
    hass, hass_ws_client, talk_setup
):
    coordinator = talk_setup.runtime_data
    for ending in ("disconnect", "unload"):
        socket = TalkSocket()
        with patch.object(coordinator.api, "websocket", return_value=socket):
            client = await hass_ws_client(hass)
            await client.send_json(
                {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
            )
            await client.receive_json()
            await socket.ready()
            await client.receive_json()
            if ending == "disconnect":
                await client.close()
            else:
                await coordinator.close_viewers()
            await asyncio.wait_for(socket.closed.wait(), 1)
            assert not coordinator.talkers
            assert not hass.data[DOMAIN]["talkers"]
            if ending == "unload":
                await client.close()


async def test_a_bridge_that_never_answers_ends_at_the_relay_bound(
    hass, hass_ws_client, talk_setup
):
    socket = TalkSocket()
    with (
        patch.object(talk_setup.runtime_data.api, "websocket", return_value=socket),
        patch("custom_components.eufy_viewer.talkback.TALK_RELAY_SECONDS", 0.05),
    ):
        client = await hass_ws_client(hass)
        await client.send_json(
            {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        await client.receive_json()
        assert (await client.receive_json())["event"] == {"type": "ended"}
        await asyncio.wait_for(socket.closed.wait(), 1)
        await client.close()


async def test_a_failed_send_still_tells_the_card_when_the_socket_ends(
    hass, hass_ws_client, talk_setup
):
    socket = TalkSocket()

    async def broken(_value):
        raise aiohttp.ClientConnectionResetError("reset")

    socket.send_bytes = broken
    with patch.object(talk_setup.runtime_data.api, "websocket", return_value=socket):
        client = await hass_ws_client(hass)
        await client.send_json(
            {"id": 1, "type": "eufy_viewer/talk", "entity_id": "camera.front_door"}
        )
        await client.receive_json()
        await socket.ready()
        await client.receive_json()
        await client.send_json(
            {
                "id": 2,
                "type": "eufy_viewer/talk_audio",
                "subscription": 1,
                "audio": pcm(),
            }
        )
        assert not (await client.receive_json())["result"]["accepted"]
        # The lost socket ends run(), which tells the card.
        await socket.queue.put(
            SimpleNamespace(type=aiohttp.WSMsgType.CLOSED, data=None, extra=None)
        )
        assert (await client.receive_json())["event"] == {"type": "ended"}
        await client.close()
