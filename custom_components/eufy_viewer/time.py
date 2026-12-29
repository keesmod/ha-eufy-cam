"""Device-local doorbell response and package monitoring times."""

from __future__ import annotations

from datetime import time

from homeassistant.components.time import TimeEntity
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import EufyConfigEntry
from .setting_entity import EufySettingEntity, discover_settings
from .settings import valid_setting_time

PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Discover the time fields admitted by the bridge."""
    discover_settings(entry, async_add_entities, EufySettingTime)


class EufySettingTime(EufySettingEntity, TimeEntity):
    """One local wall-clock time, with no conversion to HA's time zone."""

    kind = "time"

    @property
    def native_value(self) -> time | None:
        value = self.reported_value
        return time.fromisoformat(value) if valid_setting_time(value) else None

    async def async_set_value(self, value: time) -> None:
        # HA passes a time object. Reject any information HH:MM would lose.
        if (
            type(value) is not time
            or value.tzinfo is not None
            or value.second
            or value.microsecond
            or value.fold
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="setting_invalid_time"
            )
        await self._set_setting(value.isoformat(timespec="minutes"))
