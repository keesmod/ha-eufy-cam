"""Minute-precision local doorbell times on the bridge and HA time platform."""

from datetime import UTC, time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.components.time.const import DATA_COMPONENT
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations

from custom_components.eufy_viewer.api import BridgeClient, BridgeError, BridgeState
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.coordinator import EufyCoordinator
from custom_components.eufy_viewer.settings import CAMERA_SETTINGS, parse_settings

from .conftest import STATE
from .test_button import setup_bridge, update
from .test_settings import MOTION, settings_state

TIMES = {
    "ring_auto_response_start": "08:05",
    "ring_auto_response_end": "19:30",
    "loitering_response_start": "23:59",
    "loitering_response_end": "00:00",
    "package_guarding_start": "06:00",
    "package_guarding_end": "21:45",
    "uncollected_package_check_time": "17:15",
}
START = "ring_auto_response_start"
ROWS = [
    {"key": key, "type": "time", "value": value, "writable": True}
    for key, value in TIMES.items()
]


def doorbell(rows=ROWS, **kwargs):
    data = settings_state(camera=[MOTION, *rows], **kwargs)
    data["cameras"][0]["model"] = "T8213"
    return data


def test_exactly_the_admitted_doorbell_times_and_no_raw_schedule_data(caplog):
    assert {
        key for key, kind in CAMERA_SETTINGS.items() if kind == "time"
    } == TIMES.keys()
    assert parse_settings(ROWS, station=True) == {}
    settings = parse_settings(ROWS, station=False)
    assert {key: setting.value for key, setting in settings.items()} == TIMES
    assert settings[START].can_write("00:00")
    assert settings[START].can_write("23:59")
    unknown = parse_settings([{**ROWS[0], "value": None}], station=False)
    assert unknown[START].value is None and not unknown[START].can_write("09:00")
    for changes in (
        {"key": "unexpected_time"},
        {"key": "time_format"},
        {"type": "select"},
        {"writable": 1},
        {"options": []},
        {"min": 0},
        {"max": 1},
        {"step": 1},
        {"schedule": ["private"]},
        {"voice": "private"},
    ):
        state = BridgeState.parse(doorbell([{**ROWS[0], **changes}]))
        assert list(state.cameras["CAM123"].settings) == ["motion_detection"]
        assert "private" not in repr(state)
    assert not parse_settings([ROWS[0], ROWS[0]], station=False)
    assert "private" not in caplog.text


async def test_bad_wire_times_are_not_displayed_or_sent():
    api = BridgeClient(MagicMock(), "http://bridge", "test")
    api.request = AsyncMock()
    setting = parse_settings(ROWS, station=False)[START]
    for value in (
        "",
        "8:05",
        "08:5",
        "24:00",
        "12:60",
        "-1:00",
        "08:05:00",
        "08:05:04",
        "08:05.1",
        "08:05Z",
        "08:05+01:00",
        "2026-01-01T08:05",
        "８:０５",
        "０８:０５",
        " 08:05",
        "08:05 ",
        "08:05\n",
        "0805",
        "08:05\x00",
        "private",
        805,
        8.05,
        False,
        {},
        ["08:05"],
        time(8, 5),
    ):
        assert not parse_settings([{**ROWS[0], "value": value}], station=False)
        with pytest.raises(BridgeError) as raised:
            await api.set_device_setting("CAM123", setting, value, station=False)
        assert "private" not in str(raised.value)
    with pytest.raises(BridgeError):
        await api.set_device_setting("CAM123", setting, None, station=False)
    with pytest.raises(BridgeError):
        await api.set_device_setting("HB3", setting, "08:05", station=True)
    api.request.assert_not_called()


async def test_package_guarding_appears_from_its_own_report_and_reuses_its_id(
    hass, bridge
):
    delivery = {**MOTION, "key": "delivery_guard", "value": True}
    neighbours = [delivery, *ROWS]
    guard = {**MOTION, "key": "package_guarding", "value": False}
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(BridgeClient, "set_device_setting") as command,
    ):
        entry = await setup_bridge(hass, bridge, doorbell(neighbours))
        registry = er.async_get(hass)

        def lookup(key):
            return registry.async_get_entity_id(
                "switch", DOMAIN, f"CAM123_setting_{key}"
            )

        assert lookup("package_guarding") is None
        assert hass.states.get(lookup("delivery_guard")).state == "on"
        await update(hass, entry, doorbell([*neighbours, guard]))
        entity_id = lookup("package_guarding")
        assert hass.states.get(entity_id).state == "off"
        assert "assumed_state" not in hass.states.get(entity_id).attributes
        assert (
            registry.async_get(entity_id).device_id
            == registry.async_get("camera.front_door").device_id
        )
        await update(hass, entry, doorbell(neighbours))
        assert hass.states.get(entity_id).state == "unavailable"
        await update(hass, entry, doorbell([*neighbours, {**guard, "value": True}]))
        assert lookup("package_guarding") == entity_id
        assert hass.states.get(entity_id).state == "on"
        assert "assumed_state" not in hass.states.get(entity_id).attributes
        assert hass.states.get(lookup("delivery_guard")).state == "on"
        for key in ("package_guarding_start", "package_guarding_end"):
            clock = registry.async_get_entity_id(
                "time", DOMAIN, f"CAM123_setting_{key}"
            )
            assert hass.states.get(clock).state == TIMES[key] + ":00"
        command.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_native_time_discovery_and_commands_are_local_and_push_only(hass, bridge):
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(
            BridgeClient, "request", AsyncMock(return_value={"accepted": True})
        ) as request,
    ):
        entry = await setup_bridge(hass, bridge, STATE)
        assert not hass.states.async_entity_ids("time")
        await update(hass, entry, doorbell(device_settings=0))
        assert not hass.states.async_entity_ids("time")
        await update(hass, entry, doorbell())
        request.assert_not_called()
        assert len(hass.states.async_entity_ids("time")) == 7
        registry = er.async_get(hass)
        camera = registry.async_get("camera.front_door")
        for key, reported in TIMES.items():
            entity_id = registry.async_get_entity_id(
                "time", DOMAIN, f"CAM123_setting_{key}"
            )
            registered = registry.async_get(entity_id)
            assert registered.device_id == camera.device_id
            assert registered.entity_category == "config"
            assert registered.translation_key == key
            assert registered.disabled_by is None
            entity = hass.data[DATA_COMPONENT].get_entity(entity_id)
            assert entity.native_value == time.fromisoformat(reported)
            assert not entity.should_poll
            # The HA time platform renders seconds even for whole minutes.
            assert hass.states.get(entity_id).state == reported + ":00"
            target = "00:00" if reported != "00:00" else "23:59"
            await hass.services.async_call(
                "time",
                "set_value",
                {"entity_id": entity_id, "time": target},
                blocking=True,
            )
            request.assert_awaited_once_with(
                "POST", "/v1/cameras/CAM123/settings", {"key": key, "value": target}
            )
            request.reset_mock()
            assert hass.states.get(entity_id).state == reported + ":00"

        start = registry.async_get_entity_id("time", DOMAIN, f"CAM123_setting_{START}")
        await update(hass, entry, doorbell([{**ROWS[0], "value": "09:07"}, *ROWS[1:]]))
        assert hass.states.get(start).state == "09:07:00"
        for language in ("nl", "en"):
            labels = await async_get_translations(hass, language, "entity", {DOMAIN})
            names = {
                labels[f"component.{DOMAIN}.entity.time.{key}.name"] for key in TIMES
            }
            assert len(names) == len(TIMES)
        assert hass.states.get("select.homebase_3_time_format").state == "24h"
        request.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_invalid_precision_timezone_and_stale_controls_never_send(hass, bridge):
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(BridgeClient, "set_device_setting") as command,
    ):
        entry = await setup_bridge(hass, bridge, doorbell())
        registry = er.async_get(hass)
        entity_id = registry.async_get_entity_id(
            "time", DOMAIN, f"CAM123_setting_{START}"
        )
        entity = hass.data[DATA_COMPONENT].get_entity(entity_id)
        for value in (
            "08:05:09",
            time(8, 5, 0, 1),
            time(8, 5, tzinfo=UTC),
            time(8, 5, fold=1),
        ):
            with pytest.raises(ServiceValidationError) as error:
                await hass.services.async_call(
                    "time",
                    "set_value",
                    {"entity_id": entity_id, "time": value},
                    blocking=True,
                )
            assert error.value.translation_key == "setting_invalid_time"
            assert error.value.translation_domain == DOMAIN
            assert "HH:MM" in str(error.value)
        with pytest.raises(ServiceValidationError):
            await entity.async_set_value("08:05")
        assert hass.states.get(entity_id).state == "08:05:00"
        for data in (
            doorbell([{**ROWS[0], "value": None}]),
            doorbell([{**ROWS[0], "value": "08:05:00"}]),
            doorbell([{**ROWS[0], "writable": False}]),
            doorbell([]),
            doorbell(connected=False),
            doorbell(owner=None),
            doorbell(auth="error"),
            STATE,
        ):
            await update(hass, entry, data)
            assert hass.states.get(entity_id).state == "unavailable"
            with pytest.raises(HomeAssistantError) as error:
                await entity.async_set_value(time(7, 3))
            assert error.value.translation_key == "setting_unavailable"
        assert entity.native_value is None
        await update(hass, entry, doorbell())
        assert hass.states.get(entity_id).state == "08:05:00"
        assert len(hass.states.async_entity_ids("time")) == 7
        command.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)
