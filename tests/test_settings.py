"""Settings protocol, admission and single-command API (#563)."""

import json
from dataclasses import replace
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.eufy_viewer.api import (
    SETTING_ERRORS,
    BridgeAuthError,
    BridgeClient,
    BridgeError,
    BridgeSettingError,
    BridgeState,
)
from custom_components.eufy_viewer.settings import (
    CAMERA_SETTINGS,
    SELECT_OPTIONS,
    STATION_SETTINGS,
    DeviceSetting,
    parse_settings,
)

from .conftest import STATE
from .test_accessories import _legacy_parser
from .test_alarm import STATION
from .test_button import COMPONENT

MOTION = {"key": "motion_detection", "type": "switch", "writable": True, "value": True}
LENGTH = {
    "key": "recording_clip_length",
    "type": "number",
    "writable": True,
    "min": 5,
    "max": 120,
    "step": 1,
    "value": 60,
}
MODE = {
    "key": "power_working_mode",
    "type": "select",
    "writable": True,
    "options": ["optimal_battery_life", "optimal_surveillance", "custom_recording"],
    "value": "custom_recording",
}
STORAGE = {"key": "storage_total", "type": "sensor", "writable": False, "value": 1024}
DISK = {**STORAGE, "key": "disk_free", "value": 0}
VOLUME = {**LENGTH, "key": "alarm_volume", "min": 0, "max": 100, "value": 25}
TIME = {**MODE, "key": "time_format", "options": ["12h", "24h"], "value": "24h"}


def settings_state(
    *,
    camera=(MOTION, LENGTH, MODE),
    station=(STORAGE, DISK, VOLUME, TIME),
    connected=True,
    owner="HB3",
    **values,
):
    """One camera and its owner, with different sets of settings."""
    return {
        **STATE,
        "device_settings": 1,
        "cameras": [
            {**STATE["cameras"][0], "station_serial": owner, "settings": list(camera)}
        ],
        "stations": [{**STATION, "settings": list(station), "connected": connected}],
        **values,
    }


def test_protocol_is_additive_and_only_version_one_enables_settings():
    data = settings_state(camera=[{**MOTION, "private": "secret"}, LENGTH, MODE])
    state = BridgeState.parse(data)
    assert state.device_settings is True
    assert "secret" not in repr(state)
    camera, station = state.cameras["CAM123"], state.stations["HB3"]
    assert camera.station_serial == station.serial
    assert camera.settings == {
        "motion_detection": DeviceSetting("motion_detection", "switch", True, True),
        "recording_clip_length": DeviceSetting(
            "recording_clip_length", "number", True, 60, 5, 120
        ),
        "power_working_mode": DeviceSetting(
            "power_working_mode",
            "select",
            True,
            "custom_recording",
            options=tuple(MODE["options"]),
        ),
    }
    assert station.settings["time_format"].options == ("12h", "24h")
    assert station.settings["disk_free"].value == 0
    assert not station.settings["storage_total"].writable
    for flag in (True, False, 0, 2, "1", 1.0, None, {}):
        old = BridgeState.parse({**data, "device_settings": flag})
        assert old.device_settings is False
        assert not old.cameras["CAM123"].settings
        assert not old.stations["HB3"].settings
    assert not BridgeState.parse(STATE).device_settings
    assert BridgeState.parse(STATE).cameras["CAM123"].station_serial is None
    legacy = _legacy_parser().parse(data)
    assert set(legacy.cameras) == {"CAM123"}
    assert set(legacy.stations) == {"HB3"}


def test_only_a_distinct_known_homebase_can_own_camera_controls():
    for owner in (None, "other", "", "HB3/other", [], True, "CAM123"):
        data = settings_state(owner=owner)
        if owner == "CAM123":
            data["stations"].append({**STATION, "serial": owner})
        state = BridgeState.parse(data)
        assert state.cameras["CAM123"].station_serial is None
        assert not state.cameras["CAM123"].settings
        assert state.stations["HB3"].settings
    state = BridgeState.parse(
        settings_state(camera=[VOLUME, TIME, STORAGE], station=[MOTION, LENGTH, MODE])
    )
    assert not state.cameras["CAM123"].settings
    assert not state.stations["HB3"].settings


def test_bad_keys_are_dropped_individually_without_exposing_private_text(caplog):
    invalid = [
        None,
        "secret",
        [],
        {},
        {"key": []},
        {**MOTION, "key": "secret"},
        {**MOTION, "key": "rtsp_url"},
        {**MOTION, "key": "rtsp_password"},
        {**MOTION, "key": "motion_detection\n"},
        {**MOTION, "type": "number"},
        {**MOTION, "type": {}},
        {**MOTION, "writable": 1},
        {key: value for key, value in MOTION.items() if key != "value"},
        {key: value for key, value in MOTION.items() if key != "writable"},
        *({**MOTION, "value": bad} for bad in (0, 1, "true", [], "secret")),
    ]
    state = BridgeState.parse(settings_state(camera=[*invalid, LENGTH]))
    assert list(state.cameras["CAM123"].settings) == ["recording_clip_length"]
    assert "secret" not in repr(state) + caplog.text
    for bad in invalid:
        assert not parse_settings([bad], station=False)
    for bad_list in (None, {}, "secret", [MOTION] + [None] * 128):
        assert not parse_settings(bad_list, station=False)
    assert parse_settings([MOTION] + [None] * 127, station=False)
    for duplicate in (MOTION, {**MOTION, "value": False}, {"key": MOTION["key"]}):
        rows = [MOTION, duplicate, LENGTH, MODE, MODE, MODE]
        assert list(parse_settings(rows, station=False)) == ["recording_clip_length"]


def test_setting_values_are_exact_safe_and_bounded():
    for row in (LENGTH, MODE, MOTION, STORAGE):
        unknown = {**row, "value": None}
        parsed = parse_settings([unknown], station=row is STORAGE)
        assert parsed[row["key"]].value is None
        assert not parsed[row["key"]].can_write(row["value"])
    for field, bad in [
        ("min", -(2**53)),
        ("min", True),
        ("min", 5.0),
        ("min", 120),
        ("max", 2**53),
        ("max", 2),
        ("max", "120"),
        ("max", None),
        ("step", 0),
        ("step", 2),
        ("step", True),
        ("step", 1.0),
        ("value", True),
        ("value", 60.0),
        ("value", 4),
        ("value", 121),
        ("value", float("nan")),
        ("value", float("inf")),
    ]:
        assert not parse_settings([{**LENGTH, field: bad}], station=False)
    for field in ("min", "max", "step"):
        missing = {key: value for key, value in LENGTH.items() if key != field}
        assert not parse_settings([missing], station=False)
    for value in (60, None):
        fixed = {**LENGTH, "min": 60, "max": 60, "value": value}
        assert not parse_settings([fixed], station=False)
    for value in (False, 1.2, -1, 2**53, "secret", [], {}):
        assert not parse_settings([{**STORAGE, "value": value}], station=True)
    assert not parse_settings([{**STORAGE, "writable": True}], station=True)
    for options in (
        None,
        [],
        {},
        "custom_recording",
        [MODE["value"]] * 65,
        [MODE["value"]] * 2,
        ["optimal_surveillance"],
        [MODE["value"], "private_label"],
        [MODE["value"], "Custom recording"],
        [MODE["value"], {}],
        [MODE["value"], 1],
    ):
        assert not parse_settings([{**MODE, "options": options}], station=False)
    for value in (True, 1, "private_label", {}, []):
        assert not parse_settings([{**MODE, "value": value}], station=False)


def test_all_supported_keys_and_choices_are_translated_for_both_languages():
    settings = CAMERA_SETTINGS | STATION_SETTINGS
    assert not (CAMERA_SETTINGS.keys() & STATION_SETTINGS.keys())
    assert {
        k for k, kind in settings.items() if kind == "select"
    } == SELECT_OPTIONS.keys()
    for path in ("strings.json", "translations/en.json", "translations/nl.json"):
        entities = json.loads((COMPONENT / path).read_text())["entity"]
        assert entities["sensor"]["linked_cameras"]["name"]
        for key, kind in settings.items():
            translation = entities[kind][key]
            assert translation["name"].strip()
            if kind == "select":
                assert translation["state"].keys() == SELECT_OPTIONS[key]
                assert all(choice.strip() for choice in translation["state"].values())
    assert json.loads((COMPONENT / "strings.json").read_text()) == json.loads(
        (COMPONENT / "translations/en.json").read_text()
    )


async def test_invalid_commands_never_reach_the_transport():
    api = BridgeClient(MagicMock(), "http://bridge", "test")
    api.request = AsyncMock()
    state = BridgeState.parse(settings_state())
    camera = state.cameras["CAM123"].settings
    storage = state.stations["HB3"].settings["storage_total"]
    motion = camera["motion_detection"]
    length = camera["recording_clip_length"]
    mode = camera["power_working_mode"]
    for setting, value in [
        (motion, 1),
        (motion, "off"),
        (motion, None),
        (replace(motion, writable=False), True),
        (replace(motion, value=None), True),
        (replace(motion, key="rtsp_password"), True),
        (replace(motion, key="recording_clip_length"), True),
        (length, 4),
        (replace(length, minimum=60, maximum=60), 60),
        (length, 121),
        (length, 5.0),
        (length, 5.2),
        (length, True),
        (length, None),
        (length, 2**53),
        (mode, "delivery_mode"),
        (mode, "unknown"),
        (mode, "Custom recording"),
        (mode, 1),
        (mode, []),
    ]:
        with pytest.raises(BridgeError):
            await api.set_device_setting("CAM123", setting, value, station=False)
    for serial in ("../HB3", "", "x" * 65, "CAM123?secret", None):
        with pytest.raises(BridgeError):
            await api.set_device_setting(serial, motion, False, station=False)
    for setting, value in [(motion, False), (storage, 1024)]:
        with pytest.raises(BridgeError):
            await api.set_device_setting("HB3", setting, value, station=True)
    with pytest.raises(BridgeError):
        await api.set_device_setting("CAM123", motion, False, station=0)
    api.request.assert_not_called()


async def test_every_setting_route_and_error_is_bounded_and_authenticated():
    """Exercise the HTTP client using a fake session, including malformed replies."""
    session = MagicMock()
    response = session.request.return_value.__aenter__.return_value
    response.content = MagicMock()
    api = BridgeClient(session, "http://bridge", "test")
    state = BridgeState.parse(settings_state())

    async def send(status, body, *, station=False):
        response.status = status
        response.content.iter_chunked.return_value.__aiter__.return_value = [
            body if isinstance(body, bytes) else json.dumps(body).encode()
        ]
        session.request.reset_mock()
        if station:
            setting = state.stations["HB3"].settings["time_format"]
            await api.set_device_setting("HB3", setting, "12h", station=True)
        else:
            setting = state.cameras["CAM123"].settings["motion_detection"]
            await api.set_device_setting("CAM123", setting, False, station=False)

    for station, path, body in (
        (True, "stations/HB3", {"key": "time_format", "value": "12h"}),
        (False, "cameras/CAM123", {"key": "motion_detection", "value": False}),
    ):
        await send(200, {"accepted": True}, station=station)
        session.request.assert_called_once_with(
            "POST",
            f"http://bridge/v1/{path}/settings",
            json=body,
            headers={"Authorization": "Bearer test"},
            allow_redirects=False,
        )
        for code, status in SETTING_ERRORS.items():
            with pytest.raises(BridgeSettingError) as error:
                await send(status, {"error": code, "detail": "secret"}, station=station)
            assert (error.value.code, error.value.status) == (code, status)
            assert "secret" not in str(error.value)
            session.request.assert_called_once()

    with pytest.raises(BridgeAuthError):
        await send(401, {})
    for status, body in [
        (200, []),
        (200, {}),
        (200, {"accepted": 1}),
        (200, {"accepted": False}),
        (503, {"error": "secret"}),
        (502, {"error": "station_busy"}),
        (503, {"error": "setting_failed"}),
        (503, {"error": {}}),
        (503, b"secret"),
        (503, {"error": "not_connected", "extra": "x" * 4096}),
        (302, {}),
        (500, {"error": "setting_rejected"}),
    ]:
        with pytest.raises(BridgeError) as error:
            await send(status, body)
        assert not isinstance(error.value, BridgeSettingError)
        assert "secret" not in str(error.value)
        session.request.assert_called_once()
