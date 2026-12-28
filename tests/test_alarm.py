"""Station telemetry, alarm services, discovery and fail-closed behavior."""

from copy import deepcopy
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.components.alarm_control_panel import AlarmControlPanelEntityFeature
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.eufy_viewer.api import (
    BridgeError,
    BridgeState,
    BridgeStationError,
)
from custom_components.eufy_viewer.const import DOMAIN

from .conftest import STATE
from .test_config_flow import DATA

STATION = {
    "serial": "HB3",
    "name": "HomeBase 3",
    "model": "T8030",
    "hardware": "1",
    "software": "2",
    "connected": True,
    "guard_mode": 1,
    "current_mode": 1,
    "alarm": False,
    "alarm_delay": 0,
    "arm_delay": 0,
    "modes": [0, 1, 2, 3, 4, 5, 47, 63],
}


async def test_alarm_discovery_services_and_actual_state(hass, bridge):
    assert await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    with (
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.set_guard_mode",
            new_callable=AsyncMock,
        ) as command,
    ):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        assert hass.states.get("alarm_control_panel.homebase_3") is None

        async def update(**values):
            entry.runtime_data.async_set_updated_data(
                BridgeState.parse({**STATE, "stations": [{**STATION, **values}]})
            )
            await hass.async_block_till_done()

        await update(serial="HB2", name="HomeBase 2", model="T8010", modes=[])
        assert hass.states.get("select.homebase_2_guard_mode") is None
        panel = hass.states.get("alarm_control_panel.homebase_2")
        assert panel.state == "armed_home"
        assert not panel.attributes["supported_features"]
        command.assert_not_awaited()

        await update()
        entity = "alarm_control_panel.homebase_3"
        assert hass.states.get(entity).state == "armed_home"
        for service, mode in [
            ("alarm_arm_home", 1),
            ("alarm_arm_away", 0),
            ("alarm_disarm", 63),
            ("alarm_arm_night", 4),
            ("alarm_arm_vacation", 5),
            ("alarm_arm_custom_bypass", 3),
        ]:
            await hass.services.async_call(
                "alarm_control_panel", service, {"entity_id": entity}, blocking=True
            )
            command.assert_awaited_with("HB3", mode)
            assert hass.states.get(entity).state == "armed_home"
        selector = "select.homebase_3_guard_mode"
        for option, mode in [
            ("Home", 1),
            ("Away", 0),
            ("Schedule", 2),
            ("Geofencing", 47),
        ]:
            await hass.services.async_call(
                "select",
                "select_option",
                {"entity_id": selector, "option": option},
                blocking=True,
            )
            command.assert_awaited_with("HB3", mode)
        for values, expected in [
            ({"current_mode": 0}, "armed_away"),
            ({"current_mode": 63}, "disarmed"),
            ({"alarm_delay": 10}, "pending"),
            ({"arm_delay": 10}, "arming"),
            ({"alarm": True, "arm_delay": 10}, "triggered"),
            ({"current_mode": None}, "unknown"),
            ({"connected": False}, "unavailable"),
        ]:
            await update(**values)
            assert hass.states.get(entity).state == expected
        await update()
        command.side_effect = BridgeError("private upstream detail")
        with pytest.raises(
            HomeAssistantError, match="Could not change the security mode"
        ):
            await hass.services.async_call(
                "alarm_control_panel",
                "alarm_arm_away",
                {"entity_id": entity},
                blocking=True,
            )
        assert hass.states.get(entity).state == "armed_home"
        entry.runtime_data.async_set_updated_data(BridgeState.parse(STATE))
        await hass.async_block_till_done()
        assert hass.states.get(entity).state == "unavailable"
        assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.parametrize(
    "key,value",
    [
        ("connected", "yes"),
        ("current_mode", True),
        ("arm_delay", -1),
        ("alarm", 1),
        ("modes", [999]),
        ("serial", "../private"),
    ],
)
def test_invalid_station_telemetry(key, value):
    station = deepcopy(STATION)
    station[key] = value
    with pytest.raises(BridgeError):
        BridgeState.parse({**STATE, "stations": [station]})


async def test_homebase_2_guard_controls_follow_each_stations_grant(hass, bridge):
    """Offer the owner's actual modes and retire the selector on loss of rights."""
    assert await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    selector, panel = "select.homebase_2_guard_mode", "alarm_control_panel.homebase_2"
    base = {
        **STATION,
        "serial": "HB2",
        "name": "HomeBase 2",
        "model": "T8010",
        "software": "3.4.2.6",
        "modes": [0, 1, 2, 4, 47, 63],
        "listed_modes_only": True,
        "mode_names": {"4": "Night"},
        "guard_mode": 2,
        "current_mode": 1,
    }
    with (
        patch("custom_components.eufy_viewer.coordinator.EufyCoordinator.start"),
        patch(
            "custom_components.eufy_viewer.api.BridgeClient.set_guard_mode",
            new_callable=AsyncMock,
        ) as command,
    ):
        assert await hass.config_entries.async_setup(entry.entry_id)

        async def update(**values):
            entry.runtime_data.async_set_updated_data(
                BridgeState.parse({**STATE, "stations": [STATION, {**base, **values}]})
            )
            await hass.async_block_till_done()

        await update(modes=[])
        assert hass.states.get(selector) is None
        await update()
        assert hass.states.get(selector).state == "Schedule"
        assert hass.states.get(panel).state == "armed_home"
        assert hass.states.get(panel).attributes["supported_features"] == (
            AlarmControlPanelEntityFeature.ARM_AWAY
            | AlarmControlPanelEntityFeature.ARM_HOME
            | AlarmControlPanelEntityFeature.ARM_NIGHT
        )
        assert hass.states.get(selector).attributes["options"] == [
            "Away",
            "Home",
            "Schedule",
            "Night",
            "Geofencing",
            "Disarmed",
        ]
        for option, mode in [
            ("Away", 0),
            ("Home", 1),
            ("Schedule", 2),
            ("Night", 4),
            ("Custom 2", 4),
            ("Geofencing", 47),
            ("Disarmed", 63),
        ]:
            await hass.services.async_call(
                "select",
                "select_option",
                {"entity_id": selector, "option": option},
                blocking=True,
            )
            command.assert_awaited_once_with("HB2", mode)
            command.reset_mock()
        for service, mode in [
            ("alarm_arm_home", 1),
            ("alarm_arm_away", 0),
            ("alarm_disarm", 63),
            ("alarm_arm_night", 4),
        ]:
            await hass.services.async_call(
                "alarm_control_panel", service, {"entity_id": panel}, blocking=True
            )
            command.assert_awaited_once_with("HB2", mode)
            command.reset_mock()

        # There is no optimistic state and each HomeBase keeps its own choices.
        assert hass.states.get(selector).state == "Schedule"
        assert hass.states.get(panel).state == "armed_home"
        # A previously selected profile does not make it settable after revocation.
        await update(modes=[1])
        assert hass.states.get(panel).attributes["supported_features"] == (
            AlarmControlPanelEntityFeature.ARM_HOME
        )
        assert hass.states.get(selector).attributes["options"] == ["Home"]
        for domain, action, data in [
            ("select", "select_option", {"entity_id": selector, "option": "Schedule"}),
            ("alarm_control_panel", "alarm_disarm", {"entity_id": panel}),
        ]:
            with pytest.raises(HomeAssistantError):
                await hass.services.async_call(domain, action, data, blocking=True)
        command.assert_not_awaited()
        await update(modes=[1], guard_mode=6, current_mode=6)
        assert hass.states.get(selector).attributes["options"] == ["Home"]
        assert hass.states.get(panel).state == "disarmed"
        # HA starts with the first allowed choice when the selection is unknown.
        for observed in [2, 6]:
            await update(modes=[1, 63], guard_mode=observed)
            assert hass.states.get(selector).state == "unknown"
            await hass.services.async_call(
                "select", "select_next", {"entity_id": selector}, blocking=True
            )
            command.assert_awaited_once_with("HB2", 1)
            command.reset_mock()
            # With no selection HA starts at the last option when moving back,
            # even if wrapping is disabled.
            await hass.services.async_call(
                "select",
                "select_previous",
                {"entity_id": selector, "cycle": False},
                blocking=True,
            )
            command.assert_awaited_once_with("HB2", 63)
            command.reset_mock()
        # The cloud session can end after HA received its last connected frame.
        command.side_effect = BridgeStationError("station_unavailable", 503)
        with pytest.raises(HomeAssistantError, match="not connected to Eufy") as raised:
            await hass.services.async_call(
                "alarm_control_panel",
                "alarm_arm_home",
                {"entity_id": panel},
                blocking=True,
            )
        assert raised.value.translation_key == "guard_mode_station_unavailable"
        command.assert_awaited_once_with("HB2", 1)
        command.reset_mock(side_effect=True)
        await update(connected=False)
        assert hass.states.get(selector).state == "unavailable"
        await update(modes=[])
        assert hass.states.get(selector).state == "unavailable"
        assert hass.states.get(panel).state == "armed_home"
        assert not hass.states.get(panel).attributes["supported_features"]
        assert hass.states.get("select.homebase_3_guard_mode").state == "Home"
        with pytest.raises(HomeAssistantError):
            await hass.services.async_call(
                "alarm_control_panel",
                "alarm_disarm",
                {"entity_id": panel},
                blocking=True,
            )
        command.assert_not_awaited()
        await update(guard_mode=63, current_mode=63)
        assert hass.states.get(selector).state == "Disarmed"
        assert hass.states.get(panel).state == "disarmed"
        assert await hass.config_entries.async_unload(entry.entry_id)
