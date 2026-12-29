"""Camera power (#396) and configuration switches (#563).

The experimental Camera switch requires explicit bridge admission. The T8213
also needs a known power state and a connected HomeBase 3 in the current
authenticated inventory. Earlier models retain their original routes, including
standalone cameras. Only bridge reports update the state.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import (
    BridgeConnectionError,
    BridgeEnableError,
    BridgeError,
    BridgeState,
    CameraInfo,
)
from .const import DOMAIN
from .coordinator import EufyConfigEntry, EufyCoordinator
from .entity import EufyEntity
from .setting_entity import EufySettingEntity, discover_settings

# One command at a time. Home Assistant holds the next camera switch command of
# this config entry until the running one ends, then sends it. The bridge
# refuses a command while another source keeps the HomeBase or the camera busy
# with station_busy and never queues it.
PARALLEL_UPDATES = 1


def switchable(state: BridgeState, info: CameraInfo | None) -> bool:
    """The bridge must advertise the route and explicitly admit the switch.

    An absent capability means an older bridge or client and never admits.
    """
    if (
        not state.camera_switch
        or info is None
        or info.capabilities.get("enable", {}).get("available") is not True
    ):
        return False
    if info.model != "T8213":
        return True
    if (
        not state.device_settings
        or state.auth != "connected"
        or info.enabled is None
        or info.station_serial is None
        or info.station_serial == info.serial
        or state.cameras.get(info.serial) != info
    ):
        return False
    owner = state.stations.get(info.station_serial)
    return owner is not None and owner.model == "T8030" and owner.connected


def enable_error_key(code: str) -> str:
    """Translation key of an allowlisted camera switch error code."""
    return code if code.startswith("enable_") else f"enable_{code}"


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Add a camera switch once the bridge and the camera's capability allow it."""
    known: set[str] = set()

    @callback
    def discover() -> None:
        state = entry.runtime_data.data
        new = [
            info
            for serial, info in state.cameras.items()
            if serial not in known and switchable(state, info)
        ]
        if not new:
            return
        known.update(info.serial for info in new)
        async_add_entities([EufyCameraSwitch(entry.runtime_data, info) for info in new])

    entry.async_on_unload(entry.runtime_data.on_forget(known.discard))
    discover()
    entry.async_on_unload(entry.runtime_data.async_add_listener(discover))
    discover_settings(entry, async_add_entities, EufySettingSwitch)


class EufySettingSwitch(EufySettingEntity, SwitchEntity):
    """A boolean configuration control reported by the camera or HomeBase."""

    kind = "switch"

    @property
    def is_on(self) -> bool | None:
        value = self.reported_value
        return value if type(value) is bool else None

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._set_setting(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._set_setting(False)


class EufyCameraSwitch(EufyEntity, SwitchEntity):
    """Switch the camera on or off with one command per request.

    A request ends when the HomeBase or the camera accepts the command, which
    is not proof that the camera switched. Nothing is sent at setup or on an
    inventory update. The switch stays available while the camera is off, so
    it can be switched on again.
    """

    _attr_translation_key = "camera_enabled"

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_camera_enabled"
        self._initial_model = info.model

    def _requires_settings(self, info: CameraInfo | None) -> bool:
        """A retained switch must not inherit a less restrictive route."""
        return self._initial_model == "T8213" or (
            info is not None and info.model == "T8213"
        )

    def _state_snapshot(self) -> tuple[bool, bool | None]:
        return (self.available, self.is_on)

    @property
    def available(self) -> bool:
        """A bridge downgrade or a withdrawn capability disables the switch."""
        info = self.info
        if self._requires_settings(info) and (
            self.coordinator._closed or info is None or info.model != "T8213"
        ):
            return False
        return super().available and switchable(self.coordinator.data, info)

    @property
    def is_on(self) -> bool | None:
        """The bridge's camera state, None while unknown."""
        info = self.info
        return None if info is None else info.enabled

    @property
    def assumed_state(self) -> bool:
        """Offer explicit on and off buttons only when a toggle lacks a direction."""
        return self.available and self.is_on is None

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Send one command to switch the camera on."""
        await self._switch(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Send one command to switch the camera off."""
        await self._switch(False)

    async def _switch(self, enabled: bool) -> None:
        """Show only allowlisted bridge codes, never bridge text.

        The state follows the bridge, which reports the client's camera state
        on its push socket. This entity never writes a requested value as state.
        """
        # A queued or direct request can outlive the session that admitted it.
        if self._requires_settings(self.info) and not self.available:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="enable_capability_unavailable",
            )
        try:
            await self.coordinator.api.set_enabled(self.serial, enabled)
        except BridgeEnableError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key=enable_error_key(err.code),
            ) from err
        except BridgeConnectionError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="enable_bridge_unreachable",
            ) from err
        except BridgeError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="enable_failed",
            ) from err
