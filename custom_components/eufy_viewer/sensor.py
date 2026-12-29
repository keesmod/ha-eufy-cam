"""Camera and HomeBase diagnostics from the current bridge inventory."""

from __future__ import annotations

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE, UnitOfInformation
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity import EntityCategory
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import CameraInfo, RtspEndpoint, StationInfo
from .coordinator import EufyConfigEntry, EufyCoordinator
from .entity import EufyEntity
from .setting_entity import EufySettingEntity, discover_settings
from .station import EufyStationEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Discover sensors when their inventory data becomes available."""
    known: set[str] = set()
    stations: set[str] = set()
    endpoints: set[str] = set()

    @callback
    def discover() -> None:
        new = [
            info
            for serial, info in entry.runtime_data.data.cameras.items()
            if serial not in known and info.battery is not None
        ]
        if new:
            known.update(info.serial for info in new)
            async_add_entities(EufyBattery(entry.runtime_data, info) for info in new)
        data = entry.runtime_data.data
        if data.device_settings and data.auth == "connected":
            cameras = [
                info
                for key, info in data.cameras.items()
                if key not in endpoints and info.rtsp_endpoint is not None
            ]
            if cameras:
                endpoints.update(info.serial for info in cameras)
                async_add_entities(
                    EufyRtspAddress(entry.runtime_data, info) for info in cameras
                )
            hubs = [info for key, info in data.stations.items() if key not in stations]
            if hubs:
                stations.update(info.serial for info in hubs)
                async_add_entities(
                    EufyLinkedCameras(entry.runtime_data, info) for info in hubs
                )

    entry.async_on_unload(entry.runtime_data.on_forget(known.discard))
    entry.async_on_unload(entry.runtime_data.on_forget(stations.discard))
    entry.async_on_unload(entry.runtime_data.on_forget(endpoints.discard))
    discover()
    entry.async_on_unload(entry.runtime_data.async_add_listener(discover))
    discover_settings(entry, async_add_entities, EufyStorage)


class EufyRtspAddress(EufyEntity, SensorEntity):
    """Only show a reported local RTSP address on explicit user opt-in."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False
    _attr_translation_key = "rtsp_address"
    _unrecorded_attributes = frozenset({"host", "port", "path"})

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_rtsp_address"

    def __repr__(self) -> str:
        """Keep the local address out of HA's default entity representation."""
        return "<EufyRtspAddress>"

    @property
    def endpoint(self) -> RtspEndpoint | None:
        """Discard the last report as soon as the connection is unavailable."""
        info = self.info
        if not super().available or info is None:
            return None
        return info.rtsp_endpoint

    @property
    def available(self) -> bool:
        return self.endpoint is not None

    def _state_snapshot(self) -> RtspEndpoint | None:
        return self.endpoint

    @property
    def native_value(self) -> str | None:
        endpoint = self.endpoint
        if endpoint is None:
            return None
        return f"rtsp://{endpoint.host}:{endpoint.port}{endpoint.path}"

    @property
    def extra_state_attributes(self) -> dict[str, str | int] | None:
        endpoint = self.endpoint
        if endpoint is None:
            return None
        return {"host": endpoint.host, "port": endpoint.port, "path": endpoint.path}


class EufyStorage(EufySettingEntity, SensorEntity):
    """Read-only HomeBase capacity, distinct for built-in storage and the disk."""

    kind = "sensor"
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_device_class = SensorDeviceClass.DATA_SIZE
    _attr_native_unit_of_measurement = UnitOfInformation.MEBIBYTES
    _attr_state_class = SensorStateClass.MEASUREMENT

    @property
    def native_value(self) -> int | None:
        value = self.reported_value
        return value if type(value) is int else None


class EufyLinkedCameras(EufyStationEntity, SensorEntity):
    """Count the cameras linked on the device page without copying their names."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_translation_key = "linked_cameras"

    def __init__(self, coordinator: EufyCoordinator, info: StationInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_linked_cameras"

    @property
    def available(self) -> bool:
        return super().available and self.coordinator.data.device_settings

    @property
    def native_value(self) -> int:
        return sum(
            camera.station_serial == self.serial
            for camera in self.coordinator.data.cameras.values()
        )

    def _state_snapshot(self) -> tuple[bool, int]:
        return self.available, self.native_value


class EufyBattery(EufyEntity, SensorEntity):
    """The latest battery value delivered by Eufy."""

    _attr_device_class = SensorDeviceClass.BATTERY
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_translation_key = "battery"

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_battery"

    def _state_snapshot(self) -> tuple[bool, float | None]:
        info = self.info
        return (self.available, info.battery if info else None)

    @property
    def native_value(self) -> float | None:
        """Return cached battery percentage."""
        info = self.info
        return info.battery if info else None
