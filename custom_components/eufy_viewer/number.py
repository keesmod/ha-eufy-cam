"""Whole-number settings with the device's current bounds."""

from __future__ import annotations

from homeassistant.components.number import NumberDeviceClass, NumberEntity
from homeassistant.const import UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import CameraInfo, StationInfo
from .const import DOMAIN
from .coordinator import EufyConfigEntry, EufyCoordinator
from .setting_entity import EufySettingEntity, discover_settings
from .settings import DeviceSetting

PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Discover sliders for supported settings, including later additions."""
    discover_settings(entry, async_add_entities, EufySettingNumber)


class EufySettingNumber(EufySettingEntity, NumberEntity):
    """Use a device's native scale. Only recording durations use seconds."""

    kind = "number"
    _attr_native_step = 1

    def __init__(
        self,
        coordinator: EufyCoordinator,
        info: CameraInfo | StationInfo,
        setting: DeviceSetting,
    ) -> None:
        super().__init__(coordinator, info, setting)
        # HA still asks for the bounds when a device is unavailable.
        self._initial = setting
        if setting.key in ("recording_clip_length", "recording_retrigger_interval"):
            self._attr_device_class = NumberDeviceClass.DURATION
            self._attr_native_unit_of_measurement = UnitOfTime.SECONDS

    @property
    def native_min_value(self) -> int:
        return (self.setting or self._initial).minimum

    @property
    def native_max_value(self) -> int:
        return (self.setting or self._initial).maximum

    @property
    def native_value(self) -> int | None:
        value = self.reported_value
        return value if type(value) is int else None

    async def async_set_native_value(self, value: float) -> None:
        # HA passes floats to number entities. Never round a fractional command.
        if type(value) not in (int, float) or not value.is_integer():
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="setting_invalid"
            )
        await self._set_setting(int(value))
