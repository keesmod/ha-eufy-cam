"""Shared device ownership and push availability."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .api import CameraInfo, StationInfo
from .const import DOMAIN
from .coordinator import EufyConfigEntry, EufyCoordinator

_UNSET = object()


def device_fields(info: CameraInfo | StationInfo) -> dict[str, Any]:
    """Use the same fields for a device and the entities linked to it."""
    return {
        "identifiers": {(DOMAIN, info.serial)},
        "manufacturer": "Eufy",
        "name": info.name,
        "model": info.model,
        "hw_version": info.hardware,
        "sw_version": info.software,
    }


def sync_camera_links(
    hass: HomeAssistant, entry: EufyConfigEntry, known: dict[str, str | None]
) -> None:
    """Link cameras to their current HomeBase before any platform adds entities."""
    data = entry.runtime_data.data
    if data.auth != "connected":
        return
    registry = dr.async_get(hass)
    for serial in known.keys() - data.cameras.keys():
        if known.pop(serial) is not None:
            camera = registry.async_get_device_by_identifier(
                (DOMAIN, serial), entry.entry_id
            )
            if camera is not None:
                registry.async_update_device(camera.id, via_device_id=None)
    for serial, info in data.cameras.items():
        station = info.station_serial
        if serial in known and known[serial] == station:
            continue
        via = None
        if station is not None:
            via = registry.async_get_or_create(
                config_entry_id=entry.entry_id,
                **device_fields(data.stations[station]),
            ).id
        registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            **device_fields(info),
            via_device_id=via,
        )
        known[serial] = station


class EufyDeviceEntity(CoordinatorEntity[EufyCoordinator]):
    """An entity backed only by cached push data."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(
        self, coordinator: EufyCoordinator, info: CameraInfo | StationInfo
    ) -> None:
        super().__init__(coordinator)
        self.serial = info.serial
        self._last_snapshot: Any = _UNSET
        self._attr_device_info = DeviceInfo(**device_fields(info))

    @property
    def available(self) -> bool:
        """Treat disconnection as unavailable, preserving registry IDs."""
        return super().available and self.coordinator.data.auth == "connected"

    def _state_snapshot(self) -> Any:
        """Slice of coordinator state that affects this entity."""
        return self.available

    async def async_added_to_hass(self) -> None:
        """Record the initial snapshot once added to Home Assistant."""
        await super().async_added_to_hass()
        self._last_snapshot = self._state_snapshot()

    @callback
    def _handle_coordinator_update(self) -> None:
        """Write state only when this entity's own slice of coordinator data changed."""
        snapshot = self._state_snapshot()
        if snapshot == self._last_snapshot:
            return
        self._last_snapshot = snapshot
        self.async_write_ha_state()


class EufyEntity(EufyDeviceEntity):
    """An entity of one camera in the current inventory."""

    @property
    def info(self) -> CameraInfo | None:
        """Return the current inventory record, or None if removed."""
        return self.coordinator.data.cameras.get(self.serial)

    @property
    def available(self) -> bool:
        return super().available and self.info is not None

    def _state_snapshot(self) -> Any:
        return self.available, self.info
