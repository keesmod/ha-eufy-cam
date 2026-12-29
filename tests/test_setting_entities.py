"""Native HA settings, push updates and camera links on HomeBase devices (#563)."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import aiohttp
import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.helpers.update_coordinator import UpdateFailed

from custom_components.eufy_viewer import async_remove_config_entry_device
from custom_components.eufy_viewer.api import (
    SETTING_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeConnectionError,
    BridgeError,
    BridgeSettingError,
)
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.coordinator import EufyCoordinator
from custom_components.eufy_viewer.number import EufySettingNumber
from custom_components.eufy_viewer.select import EufySettingSelect
from custom_components.eufy_viewer.setting_entity import SETTING_ERROR_KEYS
from custom_components.eufy_viewer.switch import EufySettingSwitch

from .conftest import STATE
from .test_alarm import STATION
from .test_button import COMPONENT, setup_bridge, update
from .test_settings import (
    DISK,
    LENGTH,
    MODE,
    MOTION,
    STORAGE,
    TIME,
    VOLUME,
    settings_state,
)
from .test_viewers import MediaSocket

SWITCH = "switch.front_door_motion_detection"
NUMBER = "number.front_door_recording_clip_length"
SELECT = "select.front_door_power_mode"
SPACE = "sensor.homebase_3_built_in_storage_capacity"
DRIVE = "sensor.homebase_3_free_space_on_additional_drive"
COUNT = "sensor.homebase_3_linked_cameras"
ALARM = "number.homebase_3_alarm_volume"
CLOCK = "select.homebase_3_time_format"


@pytest.fixture
async def settings_entry(hass, bridge):
    with (
        patch.object(EufyCoordinator, "start"),
        patch.object(
            BridgeClient, "request", AsyncMock(return_value={"accepted": True})
        ) as request,
    ):
        entry = await setup_bridge(hass, bridge, settings_state())
        request.assert_not_called()
        yield entry, request
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_settings_attached_to_correct_devices_with_units_and_categories(
    hass, settings_entry
):
    entry, request = settings_entry
    entities = er.async_get(hass)
    devices = dr.async_get(hass)
    camera = devices.async_get_device_by_identifier((DOMAIN, "CAM123"), entry.entry_id)
    station = devices.async_get_device_by_identifier((DOMAIN, "HB3"), entry.entry_id)
    assert camera.via_device_id == station.id
    assert station.via_device_id is None
    for entity_id, key, device, value, category in [
        (SWITCH, "motion_detection", camera, "on", "config"),
        (NUMBER, "recording_clip_length", camera, "60", "config"),
        (SELECT, "power_working_mode", camera, "custom_recording", "config"),
        (ALARM, "alarm_volume", station, "25", "config"),
        (CLOCK, "time_format", station, "24h", "config"),
        (SPACE, "storage_total", station, "1024", "diagnostic"),
        (DRIVE, "disk_free", station, "0", "diagnostic"),
        (COUNT, "linked_cameras", station, "1", "diagnostic"),
    ]:
        state = hass.states.get(entity_id)
        assert state is not None, hass.states.async_entity_ids()
        assert state.state == value
        entity = entities.async_get(entity_id)
        assert entity.device_id == device.id
        assert entity.entity_category == category
        assert entity.disabled_by is None
        assert entity.translation_key == key
        assert "CAM123" not in repr(state.attributes)
        assert "HB3" not in repr(state.attributes)
    assert (
        entities.async_get(NUMBER).unique_id == "CAM123_setting_recording_clip_length"
    )
    assert "assumed_state" not in hass.states.get(SWITCH).attributes
    assert hass.states.get(SELECT).attributes["options"] == MODE["options"]
    assert hass.states.get(CLOCK).attributes["options"] == ["12h", "24h"]
    assert "unit_of_measurement" not in hass.states.get(ALARM).attributes
    bounds = hass.states.get(NUMBER).attributes
    assert (bounds["min"], bounds["max"], bounds["step"]) == (5, 120, 1)
    assert (bounds["unit_of_measurement"], bounds["device_class"]) == ("s", "duration")
    for entity_id in (SPACE, DRIVE):
        attrs = hass.states.get(entity_id).attributes
        assert (attrs["device_class"], attrs["unit_of_measurement"]) == (
            "data_size",
            "MiB",
        )
    assert "settings" not in hass.states.get("camera.front_door").attributes
    request.assert_not_called()


async def test_ha_resolves_names_and_select_states_in_each_language(
    hass, settings_entry
):
    for language, recognition, detection, night_vision, clock in (
        (
            "en",
            "Human recognition",
            "Human detection",
            "Infrared (black and white)",
            "24-hour clock",
        ),
        (
            "nl",
            "Persoonsherkenning",
            "Persoonsdetectie",
            "Infrarood (zwart-wit)",
            "24-uursnotatie",
        ),
    ):
        translations = await async_get_translations(hass, language, "entity", {DOMAIN})
        prefix = f"component.{DOMAIN}.entity."
        assert translations[prefix + "switch.motion_recognition.name"] == recognition
        assert translations[prefix + "switch.motion_human.name"] == detection
        assert (
            translations[prefix + "select.night_vision.state.infrared"] == night_vision
        )
        assert translations[prefix + "select.time_format.state.24h"] == clock


async def test_one_command_per_service_and_only_reports_change_state(
    hass, settings_entry
):
    entry, request = settings_entry
    for entity_id, service, fields, path, key, value in (
        (SWITCH, "turn_off", {}, "cameras/CAM123", "motion_detection", False),
        (SWITCH, "turn_on", {}, "cameras/CAM123", "motion_detection", True),
        (SWITCH, "toggle", {}, "cameras/CAM123", "motion_detection", False),
        (
            NUMBER,
            "set_value",
            {"value": 5},
            "cameras/CAM123",
            "recording_clip_length",
            5,
        ),
        (
            NUMBER,
            "set_value",
            {"value": 120.0},
            "cameras/CAM123",
            "recording_clip_length",
            120,
        ),
        (
            SELECT,
            "select_option",
            {"option": "optimal_surveillance"},
            "cameras/CAM123",
            "power_working_mode",
            "optimal_surveillance",
        ),
        (ALARM, "set_value", {"value": 0}, "stations/HB3", "alarm_volume", 0),
        (
            CLOCK,
            "select_option",
            {"option": "12h"},
            "stations/HB3",
            "time_format",
            "12h",
        ),
    ):
        old = hass.states.get(entity_id).state
        await hass.services.async_call(
            entity_id.split(".")[0],
            service,
            {"entity_id": entity_id, **fields},
            blocking=True,
        )
        request.assert_awaited_once_with(
            "POST", f"/v1/{path}/settings", {"key": key, "value": value}
        )
        assert type(request.await_args.args[2]["value"]) is type(value)
        request.reset_mock()
        assert hass.states.get(entity_id).state == old

    await update(
        hass,
        entry,
        settings_state(
            camera=[
                {**MOTION, "value": False},
                {**LENGTH, "min": 10, "max": 45, "value": 35},
                {
                    **MODE,
                    "options": ["optimal_surveillance", "custom_recording"],
                    "value": "optimal_surveillance",
                },
            ],
            station=[
                {**STORAGE, "value": 2048},
                {**DISK, "value": None},
                {**VOLUME, "value": 0},
                {**TIME, "value": "12h"},
            ],
        ),
    )
    assert hass.states.get(SWITCH).state == "off"
    assert "assumed_state" not in hass.states.get(SWITCH).attributes
    assert hass.states.get(SELECT).state == "optimal_surveillance"
    assert hass.states.get(SELECT).attributes["options"] == [
        "optimal_surveillance",
        "custom_recording",
    ]
    number = hass.states.get(NUMBER)
    assert number.state == "35"
    assert (number.attributes["min"], number.attributes["max"]) == (10, 45)
    assert hass.states.get(ALARM).state == "0"
    assert hass.states.get(CLOCK).state == "12h"
    assert hass.states.get(SPACE).state == "2048"
    assert hass.states.get(DRIVE).state == "unknown"
    for entity_id, service, fields in (
        (NUMBER, "set_value", {"value": 5}),
        (NUMBER, "set_value", {"value": 10.2}),
        (NUMBER, "set_value", {"value": 46}),
        (SELECT, "select_option", {"option": "optimal_battery_life"}),
    ):
        with pytest.raises(ServiceValidationError):
            await hass.services.async_call(
                entity_id.split(".")[0],
                service,
                {"entity_id": entity_id, **fields},
                blocking=True,
            )
    request.assert_not_called()


async def test_websocket_discovers_and_downgrades_without_actions(hass, bridge):
    socket = MediaSocket()
    with (
        patch.object(BridgeClient, "websocket", AsyncMock(return_value=socket)),
        patch.object(BridgeClient, "set_device_setting", AsyncMock()) as command,
    ):
        entry = await setup_bridge(hass, bridge, STATE)

        async def push(data):
            await socket.queue.put(
                SimpleNamespace(type=aiohttp.WSMsgType.TEXT, data=json.dumps(data))
            )
            await hass.async_block_till_done()

        await push(settings_state(device_settings=True))
        controls = [SWITCH, NUMBER, SELECT, ALARM, CLOCK, SPACE, DRIVE, COUNT]
        assert all(hass.states.get(entity) is None for entity in controls)
        await push(settings_state())
        assert all(hass.states.get(entity) is not None for entity in controls)
        previous = hass.states.get(SWITCH).last_reported
        await push(settings_state(camera=[MOTION, {**LENGTH, "value": 45}, MODE]))
        assert hass.states.get(NUMBER).state == "45"
        # Another setting's update must leave this switch alone.
        assert hass.states.get(SWITCH).last_reported == previous
        await push(STATE)
        assert all(
            hass.states.get(entity).state == "unavailable" for entity in controls
        )
        assert hass.states.get("camera.front_door").state == "idle"
        await push(settings_state(camera=[{**MOTION, "value": False}]))
        assert hass.states.get(SWITCH).state == "off"
        assert hass.states.get(NUMBER).state == "unavailable"
        assert hass.states.get(SELECT).state == "unavailable"
        assert hass.states.async_entity_ids("switch") == [SWITCH]
        command.assert_not_called()
        bridge[0].assert_awaited_once()
        assert await hass.config_entries.async_unload(entry.entry_id)
        assert socket.closed.is_set()


async def test_invalid_stale_and_inactive_controls_do_not_call_the_api(
    hass, settings_entry
):
    entry, request = settings_entry
    coordinator = entry.runtime_data
    camera = coordinator.data.cameras["CAM123"]
    station = coordinator.data.stations["HB3"]
    switch = EufySettingSwitch(coordinator, camera, camera.settings["motion_detection"])
    number = EufySettingNumber(
        coordinator, camera, camera.settings["recording_clip_length"]
    )
    select = EufySettingSelect(
        coordinator, camera, camera.settings["power_working_mode"]
    )
    clock = EufySettingSelect(coordinator, station, station.settings["time_format"])

    async def blocked():
        for call, args in [
            (switch.async_turn_off, ()),
            (number.async_set_native_value, (30,)),
            (select.async_select_option, ("custom_recording",)),
            (clock.async_select_option, ("12h",)),
        ]:
            with pytest.raises(HomeAssistantError) as error:
                await call(*args)
            assert error.value.translation_key == "setting_unavailable"
        assert all(
            hass.states.get(entity).state == "unavailable"
            for entity in [SWITCH, NUMBER, SELECT, CLOCK]
        )
        assert "assumed_state" not in hass.states.get(SWITCH).attributes

    with patch.object(coordinator.api, "set_device_setting") as command:
        for value in (
            True,
            False,
            "45",
            None,
            4,
            121,
            13.99,
            float("inf"),
            float("nan"),
        ):
            with pytest.raises(ServiceValidationError):
                await number.async_set_native_value(value)
        for option in ("custom", "delivery_mode", "Custom recording", "", None):
            with pytest.raises(ServiceValidationError):
                await select.async_select_option(option)
        coordinator.async_set_update_error(UpdateFailed("Disconnected"))
        await blocked()
        for changed in (
            settings_state(auth="error"),
            settings_state(connected=False),
            settings_state(device_settings=0),
            settings_state(stations=[]),
            settings_state(camera=[], station=[]),
            settings_state(
                camera=[{**row, "writable": False} for row in (MOTION, LENGTH, MODE)],
                station=[{**TIME, "writable": False}],
            ),
            settings_state(
                camera=[{**row, "value": None} for row in (MOTION, LENGTH, MODE)],
                station=[{**TIME, "value": None}],
            ),
        ):
            await update(hass, entry, changed)
            await blocked()
        await update(hass, entry, settings_state(owner="unlisted"))
        assert not switch.available and not number.available and not select.available
        assert clock.available
        await update(hass, entry, settings_state())
        assert switch.available and number.available and select.available
        assert hass.states.get(SWITCH).state == "on"
        assert hass.states.get(NUMBER).state == "60"
        assert hass.states.get(SELECT).state == "custom_recording"
        assert hass.states.get(CLOCK).state == "24h"
        command.assert_not_called()
    request.assert_not_called()


async def test_settings_errors_are_translated_and_never_retried(hass, settings_entry):
    entry, request = settings_entry
    messages = json.loads((COMPONENT / "translations/en.json").read_text())[
        "exceptions"
    ]
    for failure, key in [
        *(
            (BridgeSettingError(code, status), SETTING_ERROR_KEYS[code])
            for code, status in SETTING_ERRORS.items()
        ),
        (BridgeConnectionError("secret"), "setting_bridge_unreachable"),
        (BridgeAuthError("secret"), "setting_failed"),
        (BridgeError("secret"), "setting_failed"),
        (BridgeSettingError("secret", 503), "setting_failed"),
    ]:
        request.side_effect = failure
        with pytest.raises(HomeAssistantError) as error:
            await hass.services.async_call(
                "switch", "turn_off", {"entity_id": SWITCH}, blocking=True
            )
        assert error.value.translation_domain == DOMAIN
        assert error.value.translation_key == key
        assert str(error.value) == messages[key]["message"].removesuffix(".")
        assert "secret" not in str(error.value)
        assert hass.states.get(SWITCH).state == "on"
        request.assert_awaited_once()
        request.reset_mock()


async def test_links_follow_inventory_moves_disconnects_and_removal(
    hass, settings_entry
):
    entry, request = settings_entry
    registry = dr.async_get(hass)

    def device(serial):
        return registry.async_get_device_by_identifier((DOMAIN, serial), entry.entry_id)

    data = settings_state()
    data["stations"].append(
        {**STATION, "serial": "HB2", "name": "HomeBase 2", "model": "T8010"}
    )
    data["cameras"].append(
        {**data["cameras"][0], "serial": "CAM2", "name": "Garden", "settings": []}
    )
    await update(hass, entry, data)
    assert device("CAM2").via_device_id == device("HB3").id
    assert hass.states.get(COUNT).state == "2"
    second = "sensor.homebase_2_linked_cameras"
    assert hass.states.get(second).state == "0"
    assert hass.states.get("switch.garden_motion_detection") is None
    data["cameras"][0]["station_serial"] = "HB2"
    await update(hass, entry, data)
    assert device("CAM123").via_device_id == device("HB2").id
    assert hass.states.get(COUNT).state == hass.states.get(second).state == "1"
    data["stations"][1]["connected"] = False
    await update(hass, entry, data)
    assert hass.states.get(SWITCH).state == "unavailable"
    assert hass.states.get(COUNT).state == "1"
    assert hass.states.get(second).state == "unavailable"
    assert device("CAM123").via_device_id == device("HB2").id
    # Incomplete login frames must not detach devices.
    await update(
        hass, entry, settings_state(auth="connecting", cameras=[], stations=[])
    )
    assert device("CAM123").via_device_id == device("HB2").id
    # Keep the camera but remove the HomeBase from the authorized inventory.
    await update(hass, entry, {**data, "stations": [STATION]})
    assert device("CAM123").via_device_id is None
    assert hass.states.get(SWITCH).state == "unavailable"
    await update(hass, entry, settings_state())
    assert device("CAM123").via_device_id == device("HB3").id
    assert device("CAM2").via_device_id is None
    assert hass.states.get(COUNT).state == "1"
    assert hass.states.get(SWITCH).state == "on"
    request.assert_not_called()


async def test_forget_then_rediscover_preserves_ids_and_links(hass, settings_entry):
    entry, request = settings_entry
    registry = dr.async_get(hass)
    entities = er.async_get(hass)

    def device(serial):
        return registry.async_get_device_by_identifier((DOMAIN, serial), entry.entry_id)

    expected = {
        entity: entities.async_get(entity).unique_id
        for entity in (SWITCH, NUMBER, SELECT, SPACE, DRIVE, COUNT, CLOCK, ALARM)
    }
    await update(hass, entry, settings_state(cameras=[], stations=[]))
    for serial in ("CAM123", "HB3"):
        gone = device(serial)
        assert await async_remove_config_entry_device(hass, entry, gone)
        registry.async_remove_device(gone.id)
        await hass.async_block_till_done()
    assert all(hass.states.get(entity) is None for entity in expected)
    await update(hass, entry, settings_state())
    assert {
        entity: entities.async_get(entity).unique_id for entity in expected
    } == expected
    assert device("CAM123").via_device_id == device("HB3").id
    assert hass.states.get(COUNT).state == "1"
    assert hass.states.get(SWITCH).state == "on"
    request.assert_not_called()
