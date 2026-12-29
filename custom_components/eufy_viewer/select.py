"""HomeBase profile selector, including Eufy schedule and geofencing."""

from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import StationInfo
from .coordinator import EufyConfigEntry, EufyCoordinator
from .setting_entity import EufySettingEntity, discover_settings
from .station import MODES, EufyStationEntity, mode_labels


class GuardModeOptions(list[str]):
    """The labels to choose from, which also accept each mode's standard name.

    Home Assistant refuses an option that is not in this list before it asks the
    entity. An automation or scene that selects "Custom 1" must keep working when
    the list shows the name from the Eufy app (#538), without a second entry.
    """

    def __init__(self, modes: list[int], labels: dict[int, str]) -> None:
        super().__init__(labels[mode] for mode in modes)
        self._standard = tuple(MODES[mode] for mode in modes)

    def __contains__(self, option: object) -> bool:
        return super().__contains__(option) or option in self._standard


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EufyConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    known: set[str] = set()

    @callback
    def discover() -> None:
        new = [
            s
            for key, s in entry.runtime_data.data.stations.items()
            if key not in known and s.settable_modes
        ]
        if not new:
            return
        known.update(s.serial for s in new)
        async_add_entities(EufyGuardMode(entry.runtime_data, s) for s in new)

    entry.async_on_unload(entry.runtime_data.on_forget(known.discard))
    discover()
    entry.async_on_unload(entry.runtime_data.async_add_listener(discover))
    discover_settings(entry, async_add_entities, EufySettingSelect)


class EufySettingSelect(EufySettingEntity, SelectEntity):
    """Offer exactly the stable, translated choices in the latest report."""

    kind = "select"

    @property
    def options(self) -> list[str]:
        setting = self.setting
        return list(setting.options) if setting else []

    @property
    def current_option(self) -> str | None:
        value = self.reported_value
        return value if isinstance(value, str) else None

    async def async_select_option(self, option: str) -> None:
        await self._set_setting(option)


class EufyGuardMode(EufyStationEntity, SelectEntity):
    _attr_translation_key = "guard_mode"

    def __init__(self, coordinator: EufyCoordinator, info: StationInfo) -> None:
        super().__init__(coordinator, info)
        self._attr_unique_id = f"{info.serial}_guard_mode"

    @property
    def available(self) -> bool:
        """A previously writable station can become read-only after discovery."""
        info = self.info
        return super().available and info is not None and bool(info.settable_modes)

    @property
    def options(self) -> list[str]:
        info = self.info
        if info is None or not info.settable_modes:
            return []
        modes = info.settable_modes
        # Preserve the HomeBase 3 display of Off chosen on an unlisted keypad
        # (#275). Other observed profiles must never expand the offered list.
        current = info.guard_mode
        if current == 6 and current not in modes and not info.listed_modes_only:
            modes = [*modes, current]
        return GuardModeOptions(modes, mode_labels(info))

    @property
    def current_option(self) -> str | None:
        info = self.info
        if info is None or info.guard_mode is None:
            return None
        # HA starts select_next at the first choice only for a missing selection.
        current = mode_labels(info).get(info.guard_mode)
        return current if current in self.options else None

    async def async_select_option(self, option: str) -> None:
        info = self.info
        labels = mode_labels(info) if info else MODES
        # A label never equals the standard name of another mode.
        await self.set_mode(
            next(mode for mode in MODES if option in (labels[mode], MODES[mode]))
        )
