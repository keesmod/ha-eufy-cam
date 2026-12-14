"""Switch a camera itself on or off, only on request (#396).

Only a camera whose capability the bridge reports available gets it: a
`T8114-Z`, `T8160`, `T8214` or `T8425` on a HomeBase 3, and a `T8400` or
`T8410` on the experimental standalone route or, from client 0.31.15 (#488)
and camera firmware 2.3.1.0 or later, on a HomeBase 3. This is experimental.
The state is the bridge's: the camera's enabled parameter that its HomeBase or
the camera itself last reported, or the last command it accepted, and before
either the Eufy cloud's value. It is unknown after a command that was not
confirmed.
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

# One command at a time. Home Assistant holds the next camera switch command of
# this config entry until the running one ends, then sends it. The bridge
# refuses a command while another source keeps the HomeBase or the camera busy
# with station_busy and never queues it.
PARALLEL_UPDATES = 1


def switchable(state: BridgeState, info: CameraInfo | None) -> bool:
    """The bridge must advertise the route and explicitly admit the switch.

    An absent capability means an older bridge or client and never admits.
    """
    return (
        state.camera_switch
        and info is not None
        and info.capabilities.get("enable", {}).get("available") is True
    )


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


class EufyCameraSwitch(EufyEntity, SwitchEntity):
    """Switch the camera on or off with one command per request.

    A request ends when the HomeBase or the camera accepts the command, which
    is not proof that the camera switched. Nothing is sent at setup or on an
    inventory update. The switch stays available while the camera is off, so
    it can be switched on again.
    """

    _attr_translation_key = "camera_enabled"
    _attr_assumed_state = True

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_camera_enabled"

    def _state_snapshot(self) -> tuple[bool, bool | None]:
        return (self.available, self.is_on)

    @property
    def available(self) -> bool:
        """A bridge downgrade or a withdrawn capability disables the switch."""
        return super().available and switchable(self.coordinator.data, self.info)

    @property
    def is_on(self) -> bool | None:
        """The bridge's camera state, None while unknown."""
        info = self.info
        return None if info is None else info.enabled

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
