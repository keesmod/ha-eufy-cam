"""Talkback relay (#434): the card's microphone to the camera's speaker.

One subscription per Talk press on the card. After the bridge reports that the
camera started talkback, the card sends PCM chunks, signed 16-bit
little-endian, 16 kHz, mono, at most 8192 bytes each, in base64. Each chunk
goes to the bridge's talkback socket once. The bridge bounds the session and
closes the socket with a fixed reason, which the card may show.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
from typing import Any

import aiohttp
import probatio as vol
from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .api import BridgeError
from .const import DOMAIN
from .coordinator import EufyCoordinator

# The largest PCM chunk the bridge accepts, 256 ms.
MAX_TALK_CHUNK = 8192
# The bridge ends a session after 60 seconds. The slack lets its close arrive
# first, so HA ends a relay itself only when the bridge did not.
TALK_RELAY_SECONDS = 70
# The bridge's close reasons that the card may show. Any other reason is
# reported without one.
TALK_REASONS = frozenset(
    {
        "stopped",
        "max_duration",
        "idle",
        "live_ended",
        "invalid_audio",
        "backpressure",
        "encoder_failed",
        "capability_unavailable",
        "not_connected",
        "live_not_running",
        "talkback_busy",
        "station_busy",
        "talkback_not_started",
        "talkback_rejected",
        "talkback_unconfirmed",
    }
)


class Talker:
    """One Talk press: one frontend subscription, one bridge talkback socket."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        subscription: int,
        coordinator: EufyCoordinator,
        serial: str,
        entity_id: str,
    ) -> None:
        self.hass = hass
        self.connection = connection
        self.subscription = subscription
        self.coordinator = coordinator
        self.serial = serial
        self.entity_id = entity_id
        self.socket: aiohttp.ClientWebSocketResponse | None = None
        self.task: asyncio.Task[None] | None = None
        self.closed = False
        self.ready = False

    @callback
    def cancel(self) -> None:
        """Called synchronously by HA on unsubscribe or socket loss."""
        self.closed = True
        self.coordinator.talkers.discard(self)
        self.hass.data[DOMAIN]["talkers"].pop(
            (self.connection, self.subscription), None
        )
        if self.task:
            self.task.cancel()

    async def close(self) -> None:
        """Await actual socket teardown when unloading HA."""
        self.cancel()
        if self.task and self.task is not asyncio.current_task():
            await asyncio.gather(self.task, return_exceptions=True)

    async def run(self) -> None:
        """Wait for the bridge's ready, then for its close and its reason."""
        reason: str | None = None
        try:
            async with await self.coordinator.api.websocket(
                f"/v1/talkback/{self.serial}"
            ) as socket:
                self.socket = socket
                if self.closed:
                    return
                async with asyncio.timeout(TALK_RELAY_SECONDS):
                    while True:
                        message = await socket.receive()
                        if message.type == aiohttp.WSMsgType.CLOSE:
                            reason = message.extra
                            break
                        if (
                            message.type != aiohttp.WSMsgType.TEXT
                            or self.ready
                            or not self._is_ready(message.data)
                        ):
                            break
                        if not self.connection.user.permissions.check_entity(
                            self.entity_id, POLICY_CONTROL
                        ):
                            break
                        self.ready = True
                        self.connection.send_event(
                            self.subscription,
                            {"type": "ready", "subscription": self.subscription},
                        )
        except BridgeError, aiohttp.ClientError, TimeoutError:
            pass
        finally:
            self.socket = None
            self.ready = False
            self.coordinator.talkers.discard(self)
            self.hass.data[DOMAIN]["talkers"].pop(
                (self.connection, self.subscription), None
            )
            # Leave HA's subscription callback in place until frontend unsubscribe.
            if not self.closed:
                event: dict[str, Any] = {"type": "ended"}
                if reason in TALK_REASONS:
                    event["reason"] = reason
                self.connection.send_event(self.subscription, event)
            self.closed = True

    @staticmethod
    def _is_ready(data: str) -> bool:
        try:
            return json.loads(data) == {"type": "ready"}
        except ValueError:
            return False

    async def audio(self, chunk: bytes) -> bool:
        """Forward one PCM chunk once, only while the camera talks.

        A failed send ends nothing here: the bridge socket's own end wakes
        run(), which then tells the card.
        """
        if self.closed or not self.ready or not self.socket:
            return False
        try:
            await self.socket.send_bytes(chunk)
        except aiohttp.ClientError, ConnectionError:
            return False
        return True


@websocket_api.websocket_command(
    {
        vol.Required("type"): "eufy_viewer/talk",
        vol.Required("entity_id"): str,
    }
)
@websocket_api.async_response
async def websocket_talk(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Authorize control of the exact entity before talkback starts."""
    entity_id = msg["entity_id"]
    if not connection.user.permissions.check_entity(entity_id, POLICY_CONTROL):
        connection.send_error(msg["id"], "unauthorized", "Camera control denied")
        return
    entity = er.async_get(hass).async_get(entity_id)
    entry = (
        hass.config_entries.async_get_entry(entity.config_entry_id)
        if entity and entity.config_entry_id
        else None
    )
    if (
        not entity
        or entity.platform != DOMAIN
        or entity.domain != "camera"
        or entity.disabled
        or not entry
        or not hasattr(entry, "runtime_data")
    ):
        connection.send_error(msg["id"], "not_found", "Viewer camera unavailable")
        return
    coordinator: EufyCoordinator = entry.runtime_data
    serial = entity.unique_id.removesuffix("_camera")
    info = coordinator.data.cameras.get(serial)
    if (
        info is None
        or not coordinator.last_update_success
        or coordinator.data.auth != "connected"
    ):
        connection.send_error(msg["id"], "unavailable", "Camera unavailable")
        return
    if (
        not coordinator.data.talkback
        or info.capabilities.get("talkback", {}).get("available") is not True
    ):
        connection.send_error(
            msg["id"], "capability_unavailable", "Talkback unavailable"
        )
        return
    talkers = hass.data[DOMAIN]["talkers"]
    if any(talker.serial == serial for talker in talkers.values()) or (
        sum(talker.connection is connection for talker in talkers.values()) >= 2
    ):
        connection.send_error(msg["id"], "busy", "Talkback already running")
        return
    talker = Talker(hass, connection, msg["id"], coordinator, serial, entity_id)
    talkers[(connection, msg["id"])] = talker
    coordinator.talkers.add(talker)
    connection.subscriptions[msg["id"]] = talker.cancel
    connection.send_result(msg["id"])
    talker.task = entry.async_create_background_task(
        hass, talker.run(), "Eufy camera talkback"
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "eufy_viewer/talk_audio",
        vol.Required("subscription"): int,
        # Base64 of at most MAX_TALK_CHUNK bytes.
        vol.Required("audio"): vol.All(str, vol.Length(min=4, max=10924)),
    }
)
@websocket_api.async_response
async def websocket_talk_audio(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Forward one chunk only for this connection's own talkback."""
    talker = hass.data[DOMAIN]["talkers"].get((connection, msg["subscription"]))
    if (
        talker is None
        or talker.closed
        or not talker.ready
        or not connection.user.permissions.check_entity(
            talker.entity_id, POLICY_CONTROL
        )
    ):
        connection.send_result(msg["id"], {"accepted": False})
        return
    try:
        chunk = base64.b64decode(msg["audio"], validate=True)
    except binascii.Error, ValueError:
        chunk = b""
    accepted = (
        0 < len(chunk) <= MAX_TALK_CHUNK
        and len(chunk) % 2 == 0
        and await talker.audio(chunk)
    )
    connection.send_result(msg["id"], {"accepted": accepted})


@callback
def async_register_talkback(hass: HomeAssistant) -> None:
    """Register the talkback commands once per HA process."""
    websocket_api.async_register_command(hass, websocket_talk)
    websocket_api.async_register_command(hass, websocket_talk_audio)
