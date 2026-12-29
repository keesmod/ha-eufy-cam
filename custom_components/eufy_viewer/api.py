"""Async client for the local, authenticated Eufy Viewer bridge protocol."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime
from ipaddress import AddressValueError, IPv4Address, IPv4Network
from typing import Any

import aiohttp
from yarl import URL

from .const import LIVE_BOUND_DEFAULT_SECONDS, LIVE_BOUND_MAX_SECONDS
from .recording_file import (
    CHUNK_BYTES,
    RECORDING_BYTES,
    RecordingFile,
    RecordingStorageError,
)
from .settings import (
    CAMERA_SETTINGS,
    STATION_SETTINGS,
    DeviceSetting,
    SettingValue,
    parse_settings,
)

try:
    import orjson

    _json_loads: Callable[[str | bytes], Any] = orjson.loads
except ImportError:
    _json_loads = json.loads

_LOGGER = logging.getLogger(__name__)


# The bound of one bridge request. The bridge answers a guard mode change, a
# preset move, a pan or tilt step, a floodlight command and a camera switch
# command within 50 s each, so their results arrive inside it (#349, #360,
# #396, #430).
REQUEST_TIMEOUT = 62


class BridgeError(Exception):
    """Bridge unavailable or returned an invalid response."""


def recording_media_header(value: str | None) -> dict[str, str | bool] | None:
    """Accept only bounded, coherent public media facts, never driver messages."""
    if not value or len(value) > 256:
        return None
    try:
        data = json.loads(value)
        if not isinstance(data, dict) or set(data) != {
            "source",
            "output",
            "processing",
            "fallback",
        }:
            return None
        source, output, processing, fallback = (
            data[k] for k in ("source", "output", "processing", "fallback")
        )
        if (
            source not in ("h264", "hevc")
            or output not in ("h264", "hevc")
            or type(fallback) is not bool
        ):
            return None
        if processing == "remux":
            if source != output or fallback:
                return None
        elif processing in ("software", "nvidia"):
            if (
                source != "hevc"
                or output != "h264"
                or (processing == "nvidia" and fallback)
            ):
                return None
        else:
            return None
        return {
            "source": source,
            "output": output,
            "processing": processing,
            "fallback": fallback,
        }
    except ValueError, TypeError:
        return None


class BridgeRecordingError(BridgeError):
    """An allowlisted recording failure safe to display to the viewer."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


_RECORDING_ERROR_STATUSES = {
    "live_busy": 409,
    "live_stopping": 409,
    "recording_busy": 409,
    "recording_unavailable": 503,
    "recording_storage_unavailable": 503,
    "recording_expired": 410,
    "history_incomplete": 503,
    "thumbnail_unavailable": 503,
    "capability_unavailable": 503,
    # #499: a delete that may have reached the HomeBase but was not confirmed.
    "recording_delete_failed": 503,
}


async def _check_status_error(
    response: aiohttp.ClientResponse,
    mapping: dict[str, int],
    exc_type: type[BridgeError],
    statuses: frozenset[int] | None = None,
) -> None:
    if (
        statuses is not None
        and response.status not in statuses
        or (statuses is None and response.status not in mapping.values())
    ):
        return
    data = _json_loads(await read_bounded(response.content, 4096))
    code = data.get("error") if isinstance(data, dict) else None
    if isinstance(code, str) and mapping.get(code) == response.status:
        raise exc_type(code, response.status)


async def check_recording_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(
        response,
        _RECORDING_ERROR_STATUSES,
        BridgeRecordingError,
        frozenset({409, 410, 503}),
    )


class BridgeSnapshotError(BridgeError):
    """An allowlisted snapshot refresh failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


SNAPSHOT_ERRORS = {
    "capability_unavailable": 503,
    "not_connected": 503,
    "recording_busy": 409,
    "live_stopping": 409,
    "station_limit": 409,
    "camera_busy": 409,
    "refresh_timeout": 504,
    "refresh_failed": 502,
    "not_found": 404,
}


async def check_snapshot_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, SNAPSHOT_ERRORS, BridgeSnapshotError)


class BridgePresetError(BridgeError):
    """An allowlisted preset move failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Mirrors the bridge's PresetError statuses. A code with another status stays
# generic. The integration validates the preset itself, so invalid_preset is
# not displayed.
PRESET_ERRORS = {
    "capability_unavailable": 503,
    "not_connected": 503,
    "preset_not_sent": 503,
    "station_busy": 409,
    "preset_rejected": 502,
    "preset_unconfirmed": 504,
    "not_found": 404,
}


async def check_preset_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, PRESET_ERRORS, BridgePresetError)


class BridgePanTiltError(BridgeError):
    """An allowlisted pan or tilt step failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Mirrors the bridge's PanTiltError statuses (#430). A code with another status
# stays generic. The integration validates the direction itself, so
# invalid_direction is not displayed.
PAN_TILT_ERRORS = {
    "capability_unavailable": 503,
    "not_connected": 503,
    "pan_tilt_not_sent": 503,
    "station_busy": 409,
    "pan_tilt_rejected": 502,
    "pan_tilt_unconfirmed": 504,
    "not_found": 404,
}

# The step directions the bridge accepts (#430).
PAN_TILT_DIRECTIONS = ("left", "right", "up", "down")


async def check_pan_tilt_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, PAN_TILT_ERRORS, BridgePanTiltError)


class BridgeLightError(BridgeError):
    """An allowlisted floodlight command failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Mirrors the bridge's LightError statuses (#360). A code with another status
# stays generic. The integration validates the value itself, so invalid_light
# is not displayed.
LIGHT_ERRORS = {
    "capability_unavailable": 503,
    "not_connected": 503,
    "light_not_sent": 503,
    "station_busy": 409,
    "light_rejected": 502,
    "light_unconfirmed": 504,
    "not_found": 404,
}


async def check_light_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, LIGHT_ERRORS, BridgeLightError)


class BridgeEnableError(BridgeError):
    """An allowlisted camera switch failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Mirrors the bridge's EnableError statuses (#396). A code with another status
# stays generic. The integration validates the value itself, so
# invalid_enabled is not displayed.
ENABLE_ERRORS = {
    "capability_unavailable": 503,
    "not_connected": 503,
    "enable_not_sent": 503,
    "station_busy": 409,
    "enable_rejected": 502,
    "enable_unconfirmed": 504,
    "not_found": 404,
}


async def check_enable_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, ENABLE_ERRORS, BridgeEnableError)


class BridgeSettingError(BridgeError):
    """A settings error whose code and HTTP status match the bridge contract."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


SETTING_ERRORS = {
    "invalid_request": 400,
    "invalid_setting": 400,
    "not_found": 404,
    "unknown_device": 404,
    "station_busy": 409,
    "setting_rejected": 502,
    "setting_failed": 502,
    "unsupported_setting": 503,
    "not_connected": 503,
    "device_disconnected": 503,
    "cancelled": 503,
    "authentication_required": 503,
    "device_request_timeout": 504,
}


class BridgeStationError(BridgeError):
    """An allowlisted guard mode failure safe to display to the user."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Mirrors the bridge's StationError statuses (#349). A code with another status
# stays generic. The integration validates the mode itself, so invalid_mode is
# not displayed.
STATION_ERRORS = {
    "station_unavailable": 503,
    "station_unreachable": 503,
    "station_busy": 409,
    "station_superseded": 409,
    "station_rejected": 503,
    "station_unconfirmed": 503,
}


async def check_station_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, STATION_ERRORS, BridgeStationError)


class BridgeLoginError(BridgeError):
    """An allowlisted login refusal safe to display in the setup form."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


# Codes the bridge sends after Eufy accepted the account, so the setup form can
# say what to check instead of pointing at the bridge connection (#327).
LOGIN_ERRORS = {
    "camera_inventory_empty": 409,
}


async def check_login_error(response: aiohttp.ClientResponse) -> None:
    """Forward only known codes, never arbitrary bridge error details."""
    await _check_status_error(response, LOGIN_ERRORS, BridgeLoginError)


class BridgeAuthError(BridgeError):
    """Bridge rejected its access token."""


class BridgeConnectionError(BridgeError):
    """The bridge could not be reached or did not answer within the request bound."""


_CAPABILITY_REASON_TEXT = {
    "standalone_transport_unverified": (
        "Standalone camera transport is not implemented"
    ),
    "standalone_recordings_unverified": (
        "Recordings are not available on the standalone camera connection"
    ),
    "camera_media_unverified": (
        "Media is unverified for this camera and owner firmware"
    ),
    "unsupported_station": "This connection owner is unsupported",
    "invalid_connection_credentials": (
        "The connection owner has no usable local credentials"
    ),
    "invalid_device_relationship": "The camera connection owner is invalid",
    "device_initialization_failed": (
        "The camera or connection owner could not initialize"
    ),
}
_VALID_AUTH = frozenset(
    {"unconfigured", "connected", "connecting", "error", "verify", "captcha"}
)
_VALID_CAPABILITY_FEATURES = (
    "snapshot",
    "live",
    "recordings",
    "homeBase2Detections",
    "recordingPreviews",
    "recordingPlayback",
    "presets",
    "panTilt",
    "talkback",
    "light",
    "enable",
)
_VALID_CAPABILITY_REASONS = frozenset(
    {
        "standalone_transport_unverified",
        "standalone_recordings_unverified",
        "camera_media_unverified",
        "unsupported_station",
        "invalid_connection_credentials",
        "invalid_device_relationship",
        "device_initialization_failed",
        "unknown_camera",
        "unknown_station",
        "operation_outside_hardware_scope",
    }
)
_VALID_STATION_MODES = frozenset({0, 1, 2, 3, 4, 5, 47, 63})
_VALID_MIGRATION_ERRORS = frozenset(
    {
        "inventory_required",
        "inventory_invalid",
        "bridge_identity_mismatch",
        "camera_inventory_empty",
        "expected_devices_missing",
    }
)
_PRESET_PATH_RE = re.compile(r"/v1/cameras/[^/]+/preset")
_PAN_TILT_PATH_RE = re.compile(r"/v1/cameras/[^/]+/pan_tilt")
_LIGHT_PATH_RE = re.compile(r"/v1/cameras/[^/]+/light")
_ENABLED_PATH_RE = re.compile(r"/v1/cameras/[^/]+/enabled")
_SETTING_PATH_RE = re.compile(r"/v1/(?:cameras|stations)/[^/]+/settings")
_STATION_MODE_PATH_RE = re.compile(r"/v1/stations/[^/]+/mode")
_RTSP_NETWORKS = (
    IPv4Network("10.0.0.0/8"),
    IPv4Network("172.16.0.0/12"),
    IPv4Network("192.168.0.0/16"),
)


@dataclass(frozen=True, slots=True, repr=False)
class RtspEndpoint:
    """Local address components for one opt-in diagnostic sensor only."""

    host: str
    port: int
    path: str

    @classmethod
    def parse(cls, raw: object) -> RtspEndpoint | None:
        """Accept only a canonical RFC 1918 literal, port and Eufy live path.

        The client checks ownership against the active HomeBase session. HA
        never receives the original URL or contacts the reported address.
        """
        if not isinstance(raw, dict) or raw.keys() != {"host", "port", "path"}:
            return None
        host, port, path = raw["host"], raw["port"], raw["path"]
        if (
            not isinstance(host, str)
            or len(host) > 15
            or type(port) is not int
            or not 1 <= port <= 65535
            or not isinstance(path, str)
            or not re.fullmatch(r"/live[0-9]{0,3}", path)
        ):
            return None
        try:
            address = IPv4Address(host)
        except AddressValueError:
            return None
        if str(address) != host or not any(address in net for net in _RTSP_NETWORKS):
            return None
        return cls(host, port, path)


@dataclass(frozen=True, slots=True)
class CameraInfo:
    """Whitelisted, non-secret inventory fields."""

    serial: str
    name: str
    model: str
    hardware: str
    software: str
    battery: float | None
    snapshot_received_at: str | None
    capabilities: dict[str, dict[str, Any]] = field(default_factory=dict)
    # The floodlight's state, from the HomeBase's light reports and accepted
    # commands since bridge 0.8.55 (#388), before that the last accepted
    # value. None while unknown and from bridges before 0.8.54 (#360).
    light: bool | None = None
    # Whether the camera itself is on, from the connection owner's reports,
    # accepted commands and the cloud row. None while unknown and from bridges
    # before 0.8.56 (#396).
    enabled: bool | None = None
    # The live session cap the bridge enforces for this camera, whole seconds
    # from 120 to 3600. None from bridges before 0.8.55 (#381).
    live_max_seconds: int | None = None
    # Private bridge binding, never included in camera attributes or diagnostics.
    recording_context: str | None = field(default=None, repr=False)
    station_serial: str | None = None
    settings: dict[str, DeviceSetting] = field(default_factory=dict)
    rtsp_endpoint: RtspEndpoint | None = field(default=None, repr=False)

    def permits(self, feature: str) -> bool:
        """Preserve older bridges while honoring explicit software admission."""
        return self.capabilities.get(feature, {}).get("available") is not False

    @property
    def bounded_recordings(self) -> bool:
        """A missing full-history flag is compatible only on older bridges."""
        return (
            self.capabilities.get("recordingPreviews", {}).get("available") is True
            and self.capabilities.get("recordings", {}).get("available") is not True
        )

    @property
    def can_play_recordings(self) -> bool:
        """Bounded history requires an explicit playback capability."""
        if self.bounded_recordings:
            return (
                self.recording_context is not None
                and self.capabilities.get("recordingPlayback", {}).get("available")
                is True
            )
        return self.permits("recordings")

    def capability_reason(self, feature: str) -> str:
        """Only display validated capability reasons."""
        reason = self.capabilities.get(feature, {}).get("reason")
        return _CAPABILITY_REASON_TEXT.get(
            reason if isinstance(reason, str) else "",
            "This media operation is unavailable",
        )


@dataclass(frozen=True, slots=True)
class StationInfo:
    """Station telemetry and supported security profiles."""

    serial: str
    name: str
    model: str
    hardware: str
    software: str
    connected: bool
    guard_mode: int | None
    current_mode: int | None
    alarm: bool
    alarm_delay: int | float
    arm_delay: int | float
    modes: list[int]
    # Settable modes outside the legacy list, from bridge 0.8.44. Today only Off
    # (6) on a HomeBase with a paired keypad. Older bridges omit the key.
    extra_modes: list[int] = field(default_factory=list)
    # Names from the Eufy app of the custom modes (#538), from bridge 0.8.63.
    # Older bridges omit the key.
    mode_names: dict[int, str] = field(default_factory=dict)
    # Older bridges display a reported keypad Off even without an admitted keypad.
    listed_modes_only: bool = False
    settings: dict[str, DeviceSetting] = field(default_factory=dict)

    @property
    def settable_modes(self) -> list[int]:
        """The legacy modes followed by any extra settable mode."""
        return [*self.modes, *self.extra_modes]


SERIAL = re.compile(r"[A-Za-z0-9_-]{1,64}")
ACCESSORY_CATEGORIES = {
    "entry_sensor": ("open", "battery_low"),
    "keypad": ("battery_low", "charging"),
    "chime": (),
}
READING_SOURCES = {"p2p", "push", "cloud"}
# Guard modes a bridge may report as extra settable modes. Off (6) is the mode a
# keypad sets. Unknown values are ignored, never a reason to refuse the frame.
EXTRA_MODES = {6}
# The modes a user creates and names in the Eufy app, as the frame's keys.
CUSTOM_MODES = {"3": 3, "4": 4, "5": 5}
MODE_NAME_LIMIT = 64
ACCESSORY_LIMIT = 100


@dataclass(frozen=True, slots=True)
class Reading:
    """One accessory value with where and when the bridge observed it."""

    value: bool
    source: str
    observed_at: str
    live: bool

    @property
    def observed(self) -> bool:
        """A device or push observation, never a cached cloud value."""
        return self.source in ("p2p", "push")


@dataclass(frozen=True, slots=True)
class AccessoryInfo:
    """A HomeBase accessory or a recognized chime, never a camera or station."""

    serial: str
    name: str
    model: str
    hardware: str
    software: str
    category: str
    station: str | None
    readings: dict[str, Reading] = field(default_factory=dict)


def _extra_modes(item: dict[str, Any]) -> list[int]:
    """Known extra modes only. Anything else is ignored, never fatal."""
    extra = item.get("extra_modes", [])
    modes: list[int] = []
    for mode in extra if isinstance(extra, list) else []:
        if (
            type(mode) is int
            and mode in EXTRA_MODES
            and mode not in item["modes"]
            and mode not in modes
        ):
            modes.append(mode)
    return modes


def _mode_names(item: dict[str, Any]) -> dict[int, str]:
    """Well-formed names of custom modes only. Anything else is ignored."""
    names = item.get("mode_names")
    if not isinstance(names, dict):
        return {}
    return {
        mode: name
        for key, mode in CUSTOM_MODES.items()
        if isinstance(name := names.get(key), str)
        and len(name) <= MODE_NAME_LIMIT
        and name.strip()
    }


def _reading(raw: Any) -> Reading | None:
    """Keep one well-formed reading, drop anything else."""
    if not isinstance(raw, dict):
        return None
    value, source = raw.get("value"), raw.get("source")
    observed_at, live = raw.get("observed_at"), raw.get("live")
    if (
        type(value) is not bool
        or not isinstance(source, str)
        or source not in READING_SOURCES
        or type(live) is not bool
        or not isinstance(observed_at, str)
        or len(observed_at) > 40
    ):
        return None
    try:
        if datetime.fromisoformat(observed_at).tzinfo is None:
            return None
    except ValueError:
        return None
    return Reading(value, source, observed_at, live)


def _accessory(item: Any, stations: dict[str, StationInfo]) -> AccessoryInfo | None:
    """Validate one accessory row. A bad row never affects other rows."""
    if not isinstance(item, dict):
        return None
    serial, category, station = (
        item.get("serial"),
        item.get("category"),
        item.get("station"),
    )
    if (
        not isinstance(serial, str)
        or not SERIAL.fullmatch(serial)
        or not isinstance(category, str)
        or category not in ACCESSORY_CATEGORIES
    ):
        return None
    if any(
        not isinstance(item.get(key), str) or len(item[key]) > 256
        for key in ("name", "model", "hardware", "software")
    ):
        return None
    # Sensors and keypads belong to a HomeBase in this frame. A chime has none.
    if category == "chime":
        if station is not None:
            return None
    elif not isinstance(station, str) or station not in stations:
        return None
    raw = item.get("readings", {})
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        return None
    readings = {
        key: reading
        for key in ACCESSORY_CATEGORIES[category]
        if (reading := _reading(raw.get(key))) is not None
    }
    return AccessoryInfo(
        serial,
        item["name"],
        item["model"],
        item["hardware"],
        item["software"],
        category,
        station,
        readings,
    )


def parse_accessories(
    data: dict[str, Any],
    cameras: dict[str, CameraInfo],
    stations: dict[str, StationInfo],
) -> tuple[dict[str, AccessoryInfo], int]:
    """Return the valid accessories and how many rows were dropped.

    Never raises. Bridges before 0.8.44 send no accessories. A malformed row, a
    duplicate serial or a serial of a camera or station is dropped alone.
    """
    items = data.get("accessories", [])
    if not isinstance(items, list):
        return {}, 0
    if len(items) > ACCESSORY_LIMIT:
        _LOGGER.debug("Dropped all %d accessory rows: over the limit", len(items))
        return {}, len(items)
    rows = [_accessory(item, stations) for item in items]
    counts: dict[str, int] = {}
    for row in rows:
        if row is not None:
            counts[row.serial] = counts.get(row.serial, 0) + 1
    accessories: dict[str, AccessoryInfo] = {}
    for index, row in enumerate(rows):
        # The reason and row index only. Serials and names stay out of the log.
        if row is None:
            reason = "invalid row"
        elif counts[row.serial] > 1:
            reason = "duplicate serial"
        elif row.serial in cameras or row.serial in stations:
            reason = "serial of a camera or station"
        else:
            accessories[row.serial] = row
            continue
        _LOGGER.debug("Dropped accessory row %d: %s", index, reason)
    return accessories, len(items) - len(accessories)


@dataclass(frozen=True, slots=True)
class BridgeState:
    """Protocol version and current push inventory."""

    bridge_id: str
    auth: str
    cameras: dict[str, CameraInfo]
    webrtc: bool = False
    push_connected: bool | None = None
    stations: dict[str, StationInfo] = field(default_factory=dict)
    backend: str | None = None
    migration: bool = False
    migration_error: str | None = None
    recording_playback: bool = False
    live_max_seconds_mains: int = LIVE_BOUND_DEFAULT_SECONDS
    snapshot_refresh: bool = False
    preset_move: bool = False
    accessories: dict[str, AccessoryInfo] = field(default_factory=dict)
    accessories_dropped: int = 0
    light_switch: bool = False
    camera_switch: bool = False
    pan_tilt: bool = False
    talkback: bool = False
    recording_delete: bool = False
    device_settings: bool = False

    def live_bound_seconds(self, serial: str) -> int:
        """Mirror the bridge's cap for one camera.

        A camera that has left the inventory keeps the default. From bridge
        0.8.55 each camera row carries its own cap, which can exceed 120 s also
        for a battery camera that the bridge option lists (#381). For an older
        bridge only a camera without a battery value may run to the configured
        mains bound, and a battery camera keeps the default.
        """
        camera = self.cameras.get(serial)
        if camera is None:
            return LIVE_BOUND_DEFAULT_SECONDS
        if camera.live_max_seconds is not None:
            return camera.live_max_seconds
        if camera.battery is not None:
            return LIVE_BOUND_DEFAULT_SECONDS
        return self.live_max_seconds_mains

    def live_ceiling_seconds(self) -> int:
        """Return the longest cap any camera of this bridge may run to."""
        return max(
            [
                self.live_max_seconds_mains,
                *(
                    camera.live_max_seconds
                    for camera in self.cameras.values()
                    if camera.live_max_seconds is not None
                ),
            ]
        )

    @classmethod
    def parse(cls, data: Any) -> BridgeState:
        """Validate the protocol at the boundary, before updating HA state."""
        try:
            if data["protocol"] != 1 or not isinstance(data["cameras"], list):
                raise ValueError
            bridge_id, auth = data["bridge_id"], data["auth"]
            if not isinstance(bridge_id, str) or not 1 <= len(bridge_id) <= 128:
                raise ValueError
            if auth not in _VALID_AUTH:
                raise ValueError
            device_settings = (
                type(data.get("device_settings")) is int
                and data["device_settings"] == 1
            )
            cameras = {}
            if len(data["cameras"]) > 100:
                raise ValueError
            for item in data["cameras"]:
                serial = item["serial"]
                if (
                    not isinstance(serial, str)
                    or not SERIAL.fullmatch(serial)
                    or serial in cameras
                ):
                    raise ValueError
                name, model, hardware, software = (
                    item["name"],
                    item["model"],
                    item["hardware"],
                    item["software"],
                )
                if (
                    not isinstance(name, str)
                    or len(name) > 256
                    or not isinstance(model, str)
                    or len(model) > 256
                    or not isinstance(hardware, str)
                    or len(hardware) > 256
                    or not isinstance(software, str)
                    or len(software) > 256
                ):
                    raise ValueError
                battery = item["battery"]
                if battery is not None and (
                    type(battery) not in (int, float) or not 0 <= battery <= 100
                ):
                    raise ValueError
                received = item["snapshot_received_at"]
                if received is not None and not isinstance(received, str):
                    raise ValueError
                capabilities = {}
                raw_capabilities = item.get("capabilities", {})
                if not isinstance(raw_capabilities, dict):
                    raise ValueError
                # Bridges before 0.8.41 report no presets, bridges before
                # 0.8.54 no light, bridges before 0.8.56 no enable and bridges
                # before 0.8.58 no panTilt or talkback. Gate on their explicit
                # availability, never on permits(), which admits an absent key.
                for feature in _VALID_CAPABILITY_FEATURES:
                    if feature not in raw_capabilities:
                        continue
                    raw = raw_capabilities[feature]
                    if (
                        not isinstance(raw, dict)
                        or type(raw.get("available")) is not bool
                    ):
                        raise ValueError
                    status = raw.get("status")
                    reason = raw.get("reason")
                    capabilities[feature] = {
                        "available": raw["available"],
                        "status": status
                        if status in ("experimental", "unsupported")
                        else "unknown",
                        "reason": reason
                        if reason in _VALID_CAPABILITY_REASONS
                        else None,
                    }
                # Optional, so a state from an older bridge still parses.
                light = item.get("light")
                if light is not None and type(light) is not bool:
                    raise ValueError
                enabled = item.get("enabled")
                if enabled is not None and type(enabled) is not bool:
                    raise ValueError
                # Optional, bridges before 0.8.55 send no own cap (#381).
                live_max_seconds = item.get("live_max_seconds")
                if live_max_seconds is not None and (
                    type(live_max_seconds) is not int
                    or not LIVE_BOUND_DEFAULT_SECONDS
                    <= live_max_seconds
                    <= LIVE_BOUND_MAX_SECONDS
                ):
                    raise ValueError
                context = item.get("recording_context")
                if not isinstance(context, str) or not re.fullmatch(
                    r"[a-f0-9]{32}", context
                ):
                    context = None
                cameras[serial] = CameraInfo(
                    serial=serial,
                    name=name,
                    model=model,
                    hardware=hardware,
                    software=software,
                    battery=battery,
                    snapshot_received_at=received,
                    capabilities=capabilities,
                    light=light,
                    enabled=enabled,
                    live_max_seconds=live_max_seconds,
                    recording_context=context,
                )
            stations = {}
            items = data.get("stations", [])
            if not isinstance(items, list) or len(items) > 100:
                raise ValueError
            for item in items:
                serial = item["serial"]
                if (
                    not isinstance(serial, str)
                    or not SERIAL.fullmatch(serial)
                    or serial in stations
                ):
                    raise ValueError
                name, model, hardware, software = (
                    item["name"],
                    item["model"],
                    item["hardware"],
                    item["software"],
                )
                if (
                    not isinstance(name, str)
                    or len(name) > 256
                    or not isinstance(model, str)
                    or len(model) > 256
                    or not isinstance(hardware, str)
                    or len(hardware) > 256
                    or not isinstance(software, str)
                    or len(software) > 256
                ):
                    raise ValueError
                connected, alarm = item["connected"], item["alarm"]
                if type(connected) is not bool or type(alarm) is not bool:
                    raise ValueError
                guard_mode, current_mode = item["guard_mode"], item["current_mode"]
                if (guard_mode is not None and type(guard_mode) is not int) or (
                    current_mode is not None and type(current_mode) is not int
                ):
                    raise ValueError
                alarm_delay, arm_delay = item["alarm_delay"], item["arm_delay"]
                if (
                    type(alarm_delay) not in (int, float)
                    or not 0 <= alarm_delay <= 86400
                    or type(arm_delay) not in (int, float)
                    or not 0 <= arm_delay <= 86400
                ):
                    raise ValueError
                modes = item["modes"]
                if not isinstance(modes, list) or any(
                    type(mode) is not int or mode not in _VALID_STATION_MODES
                    for mode in modes
                ):
                    raise ValueError
                stations[serial] = StationInfo(
                    serial=serial,
                    name=name,
                    model=model,
                    hardware=hardware,
                    software=software,
                    connected=connected,
                    guard_mode=guard_mode,
                    current_mode=current_mode,
                    alarm=alarm,
                    alarm_delay=alarm_delay,
                    arm_delay=arm_delay,
                    modes=modes,
                    extra_modes=_extra_modes(item),
                    mode_names=_mode_names(item),
                    listed_modes_only=item.get("listed_modes_only", False) is not False,
                    settings=parse_settings(item.get("settings"), station=True)
                    if device_settings
                    else {},
                )
            # Only link a camera to a different HomeBase in this same frame.
            # A missing or malformed link cannot authorize camera commands.
            for item in data["cameras"]:
                serial, station = item["serial"], item.get("station_serial")
                if (
                    isinstance(station, str)
                    and station != serial
                    and station in stations
                ):
                    settings = (
                        parse_settings(item.get("settings"), station=False)
                        if device_settings
                        else {}
                    )
                    rtsp = settings.get("rtsp_stream")
                    cameras[serial] = replace(
                        cameras[serial],
                        station_serial=station,
                        settings=settings,
                        rtsp_endpoint=RtspEndpoint.parse(item.get("rtsp_endpoint"))
                        if (
                            auth == "connected"
                            and stations[station].connected
                            and rtsp is not None
                            and rtsp.writable
                            and rtsp.value is True
                        )
                        else None,
                    )
            accessories, dropped = parse_accessories(data, cameras, stations)
            metrics = data.get("notification_metrics", {})
            if not isinstance(metrics, dict):
                raise ValueError
            push_connected = metrics.get("push_connected")
            if push_connected is not None and type(push_connected) is not bool:
                raise ValueError
            # Bridges before 0.8.22 do not report the option and cap at 120 s.
            mains = data.get("live_max_seconds_mains", LIVE_BOUND_DEFAULT_SECONDS)
            if (
                type(mains) is not int
                or not LIVE_BOUND_DEFAULT_SECONDS <= mains <= LIVE_BOUND_MAX_SECONDS
            ):
                raise ValueError
            return cls(
                bridge_id,
                auth,
                cameras,
                "webrtc" in data.get("transports", []),
                push_connected,
                stations,
                data.get("backend")
                if data.get("backend") in {"legacy", "mega"}
                else None,
                isinstance(data.get("migration"), dict)
                and data["migration"].get("version") == 1,
                data.get("migration", {}).get("error")
                if isinstance(data.get("migration"), dict)
                and data["migration"].get("error") in _VALID_MIGRATION_ERRORS
                else None,
                type(data.get("recording_playback")) is int
                and data["recording_playback"] == 1,
                mains,
                type(data.get("snapshot_refresh")) is int
                and data["snapshot_refresh"] == 1,
                type(data.get("preset_move")) is int and data["preset_move"] == 1,
                accessories,
                dropped,
                light_switch=type(data.get("light_switch")) is int
                and data["light_switch"] == 1,
                camera_switch=type(data.get("camera_switch")) is int
                and data["camera_switch"] == 1,
                pan_tilt=type(data.get("pan_tilt")) is int and data["pan_tilt"] == 1,
                talkback=type(data.get("talkback")) is int and data["talkback"] == 1,
                recording_delete=type(data.get("recording_delete")) is int
                and data["recording_delete"] == 1,
                device_settings=device_settings,
            )
        except (KeyError, TypeError, ValueError) as err:
            raise BridgeError("Invalid bridge protocol") from err


def normalize_url(value: str) -> str:
    """Accept explicit HTTP(S) endpoints without embedded secrets or paths."""
    try:
        url = URL(value)
        if (
            url.scheme not in {"http", "https"}
            or not url.host
            or url.user
            or url.password
            or url.query_string
            or url.fragment
            or url.path not in {"", "/"}
        ):
            raise ValueError
        _ = url.port
        return str(url.with_path(""))
    except (TypeError, ValueError) as err:
        raise BridgeError("Invalid bridge URL") from err


async def read_bounded(content: aiohttp.StreamReader, limit: int) -> bytes:
    """Consume fragmented HTTP bodies to EOF without exceeding the size limit."""
    chunks: list[bytes] = []
    size = 0
    async for chunk in content.iter_chunked(65536):
        size += len(chunk)
        if size > limit:
            raise BridgeError("Bridge response too large")
        chunks.append(chunk)
    return b"".join(chunks)


class BridgeClient:
    """No cloud access, no automatic media reconnect, no polling."""

    def __init__(self, session: aiohttp.ClientSession, url: str, token: str) -> None:
        self._session = session
        self.url = normalize_url(url)
        self._headers = {"Authorization": f"Bearer {token}"}

    async def request(
        self, method: str, path: str, data: dict[str, Any] | None = None
    ) -> Any:
        """Execute a bounded request; never forward secrets across redirects."""
        try:
            async with asyncio.timeout(REQUEST_TIMEOUT):
                async with self._session.request(
                    method,
                    self.url + path,
                    json=data,
                    headers=self._headers,
                    allow_redirects=False,
                ) as response:
                    if response.status == 401:
                        raise BridgeAuthError("Bridge authentication failed")
                    if response.status != 200:
                        if path.startswith(("/v1/recordings", "/v1/recording-days")):
                            await check_recording_error(response)
                        elif path.startswith("/v1/snapshot/"):
                            await check_snapshot_error(response)
                        elif _PRESET_PATH_RE.fullmatch(path):
                            await check_preset_error(response)
                        elif _PAN_TILT_PATH_RE.fullmatch(path):
                            await check_pan_tilt_error(response)
                        elif _LIGHT_PATH_RE.fullmatch(path):
                            await check_light_error(response)
                        elif _ENABLED_PATH_RE.fullmatch(path):
                            await check_enable_error(response)
                        elif _SETTING_PATH_RE.fullmatch(path):
                            await _check_status_error(
                                response, SETTING_ERRORS, BridgeSettingError
                            )
                        elif _STATION_MODE_PATH_RE.fullmatch(path):
                            await check_station_error(response)
                        elif path == "/v1/login":
                            await check_login_error(response)
                        raise BridgeError("Bridge request failed")
                    raw = await read_bounded(
                        response.content,
                        4_194_304 if path.startswith("/v1/recordings") else 1_048_576,
                    )

                    return _json_loads(raw)
        except (aiohttp.ClientError, TimeoutError, OSError) as err:
            raise BridgeConnectionError("Cannot communicate with bridge") from err
        except ValueError as err:
            raise BridgeError("Cannot communicate with bridge") from err

    async def state(self) -> BridgeState:
        """Read cached bridge inventory once during setup."""
        return BridgeState.parse(await self.request("GET", "/v1/state"))

    async def set_guard_mode(self, serial: str, mode: int) -> None:
        """Wait for device acknowledgement; never write optimistic HA state.

        The bridge bounds the change at 50 s, inside this request's 62 s (#349).
        """
        result = await self.request(
            "POST", f"/v1/stations/{serial}/mode", {"mode": mode}
        )
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("HomeBase did not confirm the command")

    async def login(self, data: dict[str, Any]) -> dict[str, Any]:
        """Submit credentials or a challenge without retaining them in HA."""
        result = await self.request("POST", "/v1/login", data)
        if not isinstance(result, dict) or "state" not in result:
            raise BridgeError("Invalid login response")
        return result

    async def snapshot(self, serial: str) -> bytes | None:
        """Read an existing image from bridge memory; never capture a new frame."""
        try:
            async with asyncio.timeout(10):
                async with self._session.get(
                    self.url + f"/v1/snapshot/{serial}",
                    headers=self._headers,
                    allow_redirects=False,
                ) as response:
                    if response.status == 404:
                        return None
                    if response.status != 200 or response.content_type not in {
                        "image/jpeg",
                        "image/png",
                    }:
                        raise BridgeError("Snapshot unavailable")
                    return await read_bounded(response.content, 5_000_000)
        except (aiohttp.ClientError, TimeoutError) as err:
            raise BridgeError("Snapshot unavailable") from err

    async def refresh_snapshot(self, serial: str) -> str:
        """Wake the camera on an explicit request and return the new receive time.

        The bridge bounds the refresh at 30 s, inside this request's timeout.
        """
        result = await self.request("POST", f"/v1/snapshot/{serial}/refresh")
        received = (
            result.get("snapshot_received_at") if isinstance(result, dict) else None
        )
        if not isinstance(received, str) or not 1 <= len(received) <= 64:
            raise BridgeError("Invalid snapshot refresh response")
        return received

    async def move_to_preset(self, serial: str, preset: int) -> None:
        """Send one move to a saved preset, wire index 0 to 3, and never retry it.

        The bridge answers once the HomeBase accepted the command, not once the
        camera stopped moving. It bounds the wait inside this request's timeout.
        """
        if type(preset) is not int or not 0 <= preset <= 3:
            raise BridgeError("Invalid preset")
        result = await self.request(
            "POST", f"/v1/cameras/{serial}/preset", {"preset": preset}
        )
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("HomeBase did not confirm the preset move")

    async def pan_tilt_step(self, serial: str, direction: str) -> None:
        """Send one pan or tilt step and never retry it (#430).

        The bridge answers once the HomeBase accepted the step, not once the
        camera stopped turning. It bounds the wait inside this request's
        timeout.
        """
        if direction not in PAN_TILT_DIRECTIONS:
            raise BridgeError("Invalid pan and tilt direction")
        result = await self.request(
            "POST", f"/v1/cameras/{serial}/pan_tilt", {"direction": direction}
        )
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("HomeBase did not confirm the pan or tilt step")

    async def set_light(self, serial: str, on: bool) -> None:
        """Switch the floodlight on or off once and never retry it (#360).

        The bridge answers once the HomeBase accepted the command, which is not
        proof of the light's state. It bounds the wait inside this request's
        timeout.
        """
        if type(on) is not bool:
            raise BridgeError("Invalid light value")
        result = await self.request("POST", f"/v1/cameras/{serial}/light", {"on": on})
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("HomeBase did not confirm the light command")

    async def set_enabled(self, serial: str, enabled: bool) -> None:
        """Switch the camera itself on or off once and never retry it (#396).

        The bridge answers once the camera's connection owner accepted the
        command, which is not proof of the camera's state. It bounds the wait
        inside this request's timeout.
        """
        if type(enabled) is not bool:
            raise BridgeError("Invalid camera switch value")
        result = await self.request(
            "POST", f"/v1/cameras/{serial}/enabled", {"enabled": enabled}
        )
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("The camera switch command was not confirmed")

    async def set_device_setting(
        self,
        serial: str,
        setting: DeviceSetting,
        value: SettingValue,
        *,
        station: bool,
    ) -> None:
        """Send a single validated command. Only push data updates HA state."""
        allowed = STATION_SETTINGS if station else CAMERA_SETTINGS
        if (
            type(station) is not bool
            or not isinstance(serial, str)
            or not SERIAL.fullmatch(serial)
            or not isinstance(setting, DeviceSetting)
            or not isinstance(setting.key, str)
            or setting.key not in allowed
            or allowed[setting.key] != setting.type
            or not setting.can_write(value)
        ):
            raise BridgeError("Invalid device setting")
        route = "stations" if station else "cameras"
        result = await self.request(
            "POST",
            f"/v1/{route}/{serial}/settings",
            {"key": setting.key, "value": value},
        )
        if not isinstance(result, dict) or result.get("accepted") is not True:
            raise BridgeError("The setting change was not confirmed")

    async def delete_recordings(self, recordings: list[dict[str, str]]) -> int:
        """Delete listed recordings from their HomeBase storage once (#499).

        The bridge answers once every HomeBase confirmed its delete commands. It
        never retries and bounds the operation inside this request's timeout.
        """
        result = await self.request(
            "POST", "/v1/recordings/delete", {"recordings": recordings}
        )
        deleted = result.get("deleted") if isinstance(result, dict) else None
        if type(deleted) is not int or not 0 <= deleted <= len(recordings):
            raise BridgeError("Invalid recording delete response")
        return deleted

    async def recording_thumbnail(self, serial: str, recording_id: str) -> bytes:
        """Thumbnails retain their small independent response budget."""
        result = await self.recording_media(serial, recording_id, thumbnail=True)
        assert isinstance(result, bytes)
        return result

    async def recording_media(
        self,
        serial: str,
        recording_id: str,
        *,
        thumbnail: bool = False,
        target: RecordingFile | None = None,
        output_format: str = "h264",
        hevc_supported: bool = False,
    ) -> bytes | dict[str, str | bool] | None:
        """Stream one MP4 into its reserved file and return actual media facts."""
        if (
            output_format not in {"auto", "native", "h264"}
            or type(hevc_supported) is not bool
        ):
            raise BridgeError("Invalid recording format")
        context = target.context if target is not None and not thumbnail else None
        headers = self._headers
        if context is not None:
            headers = {**headers, "X-Eufy-Recording-Context": context}
        try:
            async with asyncio.timeout(62):
                async with self._session.get(
                    self.url
                    + f"/v1/recordings/{serial}/{recording_id}/"
                    + ("thumbnail" if thumbnail else "video")
                    + (
                        f"?format={output_format}&hevc_supported={str(hevc_supported).lower()}"
                        if not thumbnail and output_format == "auto"
                        else "?format=native"
                        if not thumbnail and output_format == "native"
                        else ""
                    ),
                    headers=headers,
                    allow_redirects=False,
                ) as response:
                    if (
                        not thumbnail
                        and target is not None
                        and target.observation is not None
                    ):
                        target.observation.received(
                            response.headers.get("X-Eufy-Recording-Attempt")
                        )
                    await check_recording_error(response)
                    if response.status != 200 or response.content_type != (
                        "image/jpeg" if thumbnail else "video/mp4"
                    ):
                        raise BridgeError("Recording unavailable")
                    if thumbnail:
                        return await read_bounded(response.content, 2 * 1024 * 1024)
                    if target is None:
                        raise BridgeError("Recording storage required")
                    # An unexpected memory-only response must never reach a disk file.
                    if response.headers.get("X-Eufy-Recording-Context") != context:
                        raise BridgeRecordingError("recording_expired", 410)
                    if (
                        response.content_length is not None
                        and response.content_length > RECORDING_BYTES
                    ):
                        raise BridgeRecordingError("recording_storage_unavailable", 503)

                    async def write_storage(data: bytes) -> None:
                        try:
                            await target.write(data)
                        except (RecordingStorageError, OSError) as err:
                            raise BridgeRecordingError(
                                "recording_storage_unavailable", 503
                            ) from err

                    pending = bytearray()
                    async for chunk in response.content.iter_chunked(CHUNK_BYTES):
                        if (
                            target.budget.used + len(pending) + len(chunk)
                            > RECORDING_BYTES
                        ):
                            raise BridgeRecordingError(
                                "recording_storage_unavailable", 503
                            )
                        if not pending and len(chunk) >= CHUNK_BYTES:
                            await write_storage(chunk)
                            continue
                        pending.extend(chunk)
                        if len(pending) >= CHUNK_BYTES:
                            await write_storage(bytes(pending))
                            pending.clear()
                    if pending:
                        await write_storage(bytes(pending))
                        pending.clear()
                    if not target.size:
                        raise BridgeError("Empty recording")
                    return recording_media_header(
                        response.headers.get("X-Eufy-Recording-Media")
                    )
        except (aiohttp.ClientError, TimeoutError, ValueError, OSError) as err:
            raise BridgeError("Recording unavailable") from err

    async def websocket(self, path: str) -> aiohttp.ClientWebSocketResponse:
        """Open an authenticated local socket with bounded receive frames."""
        try:
            async with asyncio.timeout(10):
                return await self._session.ws_connect(
                    self.url + path,
                    headers=self._headers,
                    heartbeat=20,
                    max_msg_size=1_048_576,
                    compress=0,
                )
        except aiohttp.WSServerHandshakeError as err:
            if err.status == 401:
                raise BridgeAuthError("Bridge authentication failed") from err
            raise BridgeError("Bridge socket rejected") from err
        except (aiohttp.ClientError, TimeoutError) as err:
            raise BridgeError("Bridge socket unavailable") from err
