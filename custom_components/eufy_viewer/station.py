"""Shared HomeBase ownership and command handling."""

from __future__ import annotations

from collections import Counter
from typing import Any

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.exceptions import HomeAssistantError

from .api import BridgeConnectionError, BridgeError, BridgeStationError, StationInfo
from .const import DOMAIN
from .entity import EufyDeviceEntity

MODES = {
    0: "Away",
    1: "Home",
    2: "Schedule",
    3: "Custom 1",
    4: "Custom 2",
    5: "Custom 3",
    # Off is the mode a keypad sets. Settable only on a HomeBase with a keypad.
    6: "Off",
    47: "Geofencing",
    63: "Disarmed",
}


# A custom mode with one of these names keeps its standard name: the names of the
# other modes, and the states Home Assistant uses for a missing value.
_RESERVED = {name.casefold() for name in MODES.values()} | {
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
}


def mode_labels(info: StationInfo) -> dict[int, str]:
    """The label of every mode, a custom mode by its name in the Eufy app (#538).

    Every label names one mode. Custom modes that share a name, or that use a
    reserved one, keep their standard name.
    """
    used = Counter(name.casefold() for name in info.mode_names.values())
    return MODES | {
        mode: name
        for mode, name in info.mode_names.items()
        if used[name.casefold()] == 1 and name.casefold() not in _RESERVED
    }


class EufyStationEntity(EufyDeviceEntity):
    """A station is unavailable when its local connection is lost."""

    @property
    def info(self) -> StationInfo | None:
        return self.coordinator.data.stations.get(self.serial)

    @property
    def available(self) -> bool:
        info = self.info
        return super().available and info is not None and info.connected

    def _state_snapshot(self) -> Any:
        return self.available, self.info

    async def set_mode(self, mode: int) -> None:
        """Change the mode once and show only allowlisted bridge codes (#349).

        Home Assistant state follows the mode the HomeBase reports, never the
        requested one.
        """
        info = self.info
        if not self.available or info is None or mode not in info.settable_modes:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="guard_mode_unavailable"
            )
        try:
            await self.coordinator.api.set_guard_mode(self.serial, mode)
        except BridgeStationError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key=f"guard_mode_{err.code}"
            ) from err
        except BridgeConnectionError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="guard_mode_bridge_unreachable",
            ) from err
        except BridgeError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="guard_mode_failed"
            ) from err
