"""Dynamic configuration and diagnostic entities for cameras and HomeBases."""

from __future__ import annotations

from itertools import chain
from typing import ClassVar

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.entity import EntityCategory
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import (
    BridgeConnectionError,
    BridgeError,
    BridgeSettingError,
    CameraInfo,
    StationInfo,
)
from .const import DOMAIN
from .coordinator import EufyConfigEntry, EufyCoordinator
from .entity import EufyDeviceEntity
from .settings import DeviceSetting, SettingType, SettingValue

SETTING_ERROR_KEYS = {
    "invalid_request": "setting_invalid",
    "invalid_setting": "setting_invalid",
    "not_found": "setting_not_found",
    "unknown_device": "setting_not_found",
    "station_busy": "setting_station_busy",
    "setting_rejected": "setting_rejected",
    "setting_failed": "setting_failed",
    "unsupported_setting": "setting_unavailable",
    "not_connected": "setting_not_connected",
    "device_disconnected": "setting_device_disconnected",
    "cancelled": "setting_cancelled",
    "authentication_required": "setting_authentication_required",
    "device_request_timeout": "setting_timeout",
}


@callback
def discover_settings(
    entry: EufyConfigEntry,
    async_add_entities: AddEntitiesCallback,
    entity_type: type[EufySettingEntity],
) -> None:
    """Add each setting once, even when it first appears in a later push."""
    coordinator = entry.runtime_data
    known: dict[str, set[str]] = {}

    @callback
    def discover() -> None:
        data = coordinator.data
        if not data.device_settings or data.auth != "connected":
            return
        new = []
        for info in chain[CameraInfo | StationInfo](
            data.cameras.values(), data.stations.values()
        ):
            keys = known.setdefault(info.serial, set())
            for key, setting in info.settings.items():
                if setting.type == entity_type.kind and key not in keys:
                    keys.add(key)
                    new.append(entity_type(coordinator, info, setting))
        if new:
            async_add_entities(new)

    @callback
    def forget(serial: str) -> None:
        known.pop(serial, None)

    entry.async_on_unload(coordinator.on_forget(forget))
    discover()
    entry.async_on_unload(coordinator.async_add_listener(discover))


class EufySettingEntity(EufyDeviceEntity):
    """Expose one setting. Only a subsequent bridge report may change its state."""

    kind: ClassVar[SettingType]
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(
        self,
        coordinator: EufyCoordinator,
        info: CameraInfo | StationInfo,
        setting: DeviceSetting,
    ) -> None:
        super().__init__(coordinator, info)
        self._station = isinstance(info, StationInfo)
        self.key = setting.key
        self._attr_unique_id = f"{info.serial}_setting_{setting.key}"
        self._attr_translation_key = setting.key

    @property
    def setting(self) -> DeviceSetting | None:
        """Use the current constraints even if the device has moved or reconnected."""
        return self.coordinator.device_setting(
            self.serial, self.key, station=self._station
        )

    @property
    def reported_value(self) -> SettingValue | None:
        setting = self.setting
        return setting.value if setting is not None else None

    @property
    def available(self) -> bool:
        setting = self.setting
        return (
            super().available
            and setting is not None
            and (
                self.kind == "sensor"
                or (setting.writable and setting.value is not None)
            )
        )

    def _state_snapshot(self) -> tuple[bool, DeviceSetting | None]:
        return self.available, self.setting

    async def _set_setting(self, value: SettingValue) -> None:
        """Recheck admission at dispatch, including for previously queued actions."""
        setting = self.setting
        if not self.available or setting is None:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_unavailable"
            )
        if not setting.can_write(value):
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="setting_invalid"
            )
        try:
            await self.coordinator.api.set_device_setting(
                self.serial, setting, value, station=self._station
            )
        except BridgeSettingError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key=SETTING_ERROR_KEYS.get(err.code, "setting_failed"),
            ) from err
        except BridgeConnectionError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_bridge_unreachable"
            ) from err
        except BridgeError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_failed"
            ) from err
