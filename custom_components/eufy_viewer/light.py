"""The light of a camera, switched on or off only on request (#360).

A Floodlight Cam E340 `T8425` on a HomeBase 3 gets it as its floodlight, and
from client 0.31.14 a eufyCam E330 Professional `T8600` there as its spotlight
(#475), while the bridge reports its light capability available. This is
experimental. The state is the bridge's: from bridge 0.8.55 the last light
report of the HomeBase or the last command it accepted (#388). It is unknown
until then and after a command the HomeBase did not confirm.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.light import ColorMode, LightEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import (
    BridgeConnectionError,
    BridgeError,
    BridgeLightError,
    BridgeState,
    CameraInfo,
)
from .const import DOMAIN
from .coordinator import EufyConfigEntry, EufyCoordinator
from .entity import EufyEntity

# One command at a time. Home Assistant holds the next light command of this
# config entry, on any HomeBase, until the running one ends, then sends it.
# The bridge refuses a command while another source keeps the HomeBase busy
# with station_busy and never queues it.
PARALLEL_UPDATES = 1

# Cameras whose light is a spotlight, by exact model (#475). Every other
# camera's light is named floodlight. The name only, the unique ID stays
# `<serial>_floodlight` for every model.
SPOTLIGHT_MODELS = frozenset({"T8600"})


def switchable(state: BridgeState, info: CameraInfo | None) -> bool:
    """The bridge must advertise the route and explicitly admit the light.

    An absent capability means an older bridge or client and never admits.
    """
    return (
        state.light_switch
        and info is not None
        and info.capabilities.get("light", {}).get("available") is True
    )


def light_error_key(code: str) -> str:
    """Translation key of an allowlisted light error code."""
    return code if code.startswith("light_") else f"light_{code}"


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Add a light once the bridge and the camera's capability allow it."""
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
        async_add_entities([EufyFloodlight(entry.runtime_data, info) for info in new])

    entry.async_on_unload(entry.runtime_data.on_forget(known.discard))
    discover()
    entry.async_on_unload(entry.runtime_data.async_add_listener(discover))


class EufyFloodlight(EufyEntity, LightEntity):
    """Switch the floodlight or spotlight on or off with one command per request.

    A request ends when the HomeBase accepts the command, which is not proof
    that the light switched. Nothing is sent at setup or on an inventory update.
    """

    _attr_translation_key = "floodlight"
    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_color_modes = {ColorMode.ONOFF}

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_floodlight"
        if info.model in SPOTLIGHT_MODELS:
            self._attr_translation_key = "spotlight"

    def _state_snapshot(self) -> tuple[bool, bool | None]:
        return (self.available, self.is_on)

    @property
    def available(self) -> bool:
        """A bridge downgrade or a withdrawn capability disables the light."""
        return super().available and switchable(self.coordinator.data, self.info)

    @property
    def is_on(self) -> bool | None:
        """The bridge's light state, None while unknown."""
        info = self.info
        return None if info is None else info.light

    @property
    def assumed_state(self) -> bool:
        """Offer explicit on and off buttons only when a toggle lacks a direction."""
        return self.available and self.is_on is None

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Send one command to switch the light on."""
        await self._switch(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Send one command to switch the light off."""
        await self._switch(False)

    async def _switch(self, on: bool) -> None:
        """Show only allowlisted bridge codes, never bridge text.

        The state follows the bridge, which reports the client's light state on
        its push socket. This entity never writes a requested value as state.
        """
        try:
            await self.coordinator.api.set_light(self.serial, on)
        except BridgeLightError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key=light_error_key(err.code),
            ) from err
        except BridgeConnectionError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="light_bridge_unreachable",
            ) from err
        except BridgeError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="light_failed",
            ) from err
