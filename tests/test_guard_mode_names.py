"""Names of custom guard modes from the Eufy app (#538)."""

import json
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import State
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.json import json_bytes
from homeassistant.helpers.state import async_reproduce_state
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.eufy_viewer.api import BridgeState
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.station import MODES, mode_labels

from .conftest import STATE
from .test_alarm import STATION
from .test_config_flow import DATA

SELECT = "select.homebase_3_guard_mode"
ALARM = "alarm_control_panel.homebase_3"


def parsed(**values):
    frame = {**STATE, "stations": [{**STATION, **values}]}
    return BridgeState.parse(json.loads(json.dumps(frame)))


def names(value):
    return parsed(mode_names=value).stations["HB3"].mode_names


def labels(value):
    changed = mode_labels(parsed(mode_names=value).stations["HB3"])
    assert set(changed) == set(MODES)
    return {mode: name for mode, name in changed.items() if name != MODES[mode]}


@pytest.fixture
async def guard(hass, bridge):
    """The Guard Mode entity, an updater and the command that would be sent."""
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

        async def update(**values):
            entry.runtime_data.async_set_updated_data(parsed(**values))
            await hass.async_block_till_done()
            return hass.states.get(SELECT)

        yield update, command
        assert await hass.config_entries.async_unload(entry.entry_id)


async def select(hass, option):
    await hass.services.async_call(
        "select",
        "select_option",
        {"entity_id": SELECT, "option": option},
        blocking=True,
    )


async def test_the_app_name_replaces_the_standard_name(hass, guard):
    update, command = guard
    state = await update(guard_mode=3, current_mode=3)
    assert state.state == "Custom 1"
    state = await update(guard_mode=3, current_mode=3, mode_names={"3": "Nachtmodus"})
    assert state.state == "Nachtmodus"
    options = ["Away", "Home", "Schedule", "Nachtmodus", "Custom 2", "Custom 3"]
    options += ["Geofencing", "Disarmed"]
    assert list(state.attributes["options"]) == options
    # What the frontend receives.
    assert json.loads(json_bytes(state.as_dict()))["attributes"]["options"] == options
    # The alarm panel keeps its fixed state.
    assert hass.states.get(ALARM).state == "armed_custom_bypass"
    await select(hass, "Nachtmodus")
    command.assert_awaited_once_with("HB3", 3)


async def test_the_standard_name_still_selects_a_renamed_mode(hass, guard):
    update, command = guard
    await update(mode_names={"3": "Nachtmodus", "5": "Vakantie"})
    for option, mode in [("Custom 1", 3), ("Custom 2", 4), ("Custom 3", 5)]:
        await select(hass, option)
        command.assert_awaited_with("HB3", mode)
    # A scene saved before the names selects the same mode.
    command.reset_mock()
    await async_reproduce_state(hass, [State(SELECT, "Custom 1")])
    command.assert_awaited_once_with("HB3", 3)


async def test_an_unknown_name_is_refused_and_never_sent(hass, guard):
    update, command = guard
    await update(mode_names={"3": "Nachtmodus"})
    await update(mode_names={"3": "Nacht"})
    # Off has a standard name, but this HomeBase has no keypad.
    for option in ("Nachtmodus", "nacht", "Off"):
        with pytest.raises(ServiceValidationError):
            await select(hass, option)
    command.assert_not_awaited()


async def test_next_and_previous_follow_the_named_modes(hass, guard):
    update, command = guard
    await update(guard_mode=3, current_mode=3, mode_names={"3": "Nacht", "4": "Dag"})
    for service, mode in [("select_next", 4), ("select_previous", 2)]:
        await hass.services.async_call(
            "select", service, {"entity_id": SELECT}, blocking=True
        )
        command.assert_awaited_with("HB3", mode)


@pytest.mark.parametrize(
    "value,expected",
    [
        ({"3": "Nacht", "4": "Dag", "5": "Tuin"}, {3: "Nacht", 4: "Dag", 5: "Tuin"}),
        # Two modes with one name stay apart by their standard names.
        ({"3": "Nacht", "4": "nacht", "5": "Tuin"}, {5: "Tuin"}),
        # The name of another mode never moves to a custom mode.
        ({"3": "Home", "4": "Custom 1", "5": "off"}, {}),
        # A state that Home Assistant uses for a missing value.
        ({"3": "Unknown", "4": "unavailable"}, {}),
        ({"3": "Custom 1"}, {}),
    ],
)
def test_every_label_names_one_mode(value, expected):
    assert labels(value) == expected


@pytest.mark.parametrize(
    "value",
    [None, [], "x", {}, {"3": 7}, {"3": ""}, {"3": " "}, {"3": "x" * 65}, {"0": "x"}],
)
def test_malformed_names_are_ignored_and_never_refuse_the_frame(value):
    assert names(value) == {}


def test_a_malformed_name_drops_only_itself():
    assert names({"1": "x", "3": None, "4": "Nacht", "47": "x"}) == {4: "Nacht"}


def test_a_bridge_without_names_keeps_the_standard_names():
    assert mode_labels(parsed().stations["HB3"]) == MODES
