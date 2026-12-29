"""Public settings admitted by the bridge and translated by this integration."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal, TypeGuard

type SettingValue = bool | int | str
type SettingType = Literal["switch", "number", "select", "sensor", "time"]

# A reported key must match both its device and its platform. Unknown keys and
# option labels (including custom voice names) must never reach HA or its logs.
CAMERA_SETTINGS: dict[str, SettingType] = {
    "status_led": "switch",
    "motion_detection": "switch",
    "motion_detection_sensitivity": "number",
    "motion_detection_type": "select",
    "motion_human": "switch",
    "motion_recognition": "switch",
    "motion_vehicle": "switch",
    "motion_pet": "switch",
    "motion_other": "switch",
    "antitheft_detection": "switch",
    "night_vision": "select",
    "auto_night_vision": "switch",
    "rtsp_stream": "switch",
    "nas_recording_type": "select",
    "watermark": "select",
    "status_led_mode": "select",
    "microphone": "switch",
    "speaker": "switch",
    "speaker_volume": "select",
    "speaker_volume_level": "number",
    "audio_recording": "switch",
    "power_source": "select",
    "power_working_mode": "select",
    "recording_clip_length": "number",
    "recording_retrigger_interval": "number",
    "recording_end_clip_motion_stops": "switch",
    "continuous_recording": "switch",
    "notification_type": "select",
    "notification_interval": "select",
    "video_streaming_quality": "select",
    "video_recording_quality": "select",
    "light_settings_enable": "switch",
    "light_brightness": "select",
    "light_brightness_level": "number",
    "light_brightness_motion": "number",
    "light_brightness_schedule": "number",
    "light_motion_triggered": "switch",
    "light_motion_timer": "select",
    "light_motion_activation": "select",
    "ringtone_volume": "number",
    "video_wdr": "switch",
    "chime_indoor": "switch",
    "chime_homebase": "switch",
    "chime_homebase_ringtone_volume": "number",
    "chime_homebase_ringtone_type": "select",
    "notification_ring": "switch",
    "notification_motion": "switch",
    "notification_radar_detector": "switch",
    "radar_mode": "select",
    "radar_sensitivity": "number",
    **{f"radar_sensitivity_{zone}": "number" for zone in "abcdefgh"},
    "loitering_detection": "switch",
    "loitering_detection_range": "select",
    "loitering_detection_length": "select",
    "loitering_voice_response": "switch",
    "loitering_homebase_notification": "switch",
    "loitering_phone_notification": "switch",
    "loitering_response_start": "time",
    "loitering_response_end": "time",
    "delivery_guard": "switch",
    "package_guarding": "switch",
    "package_guarding_start": "time",
    "package_guarding_end": "time",
    "package_live_check": "switch",
    "uncollected_package_alert": "switch",
    "uncollected_package_check_time": "time",
    "dual_cam_view": "select",
    "ring_auto_response": "switch",
    "ring_auto_response_start": "time",
    "ring_auto_response_end": "time",
    "ring_auto_response_voice_response": "switch",
    "sound_detection": "switch",
    "sound_detection_type": "select",
    "sound_detection_sensitivity": "number",
    "pet_detection": "switch",
    "motion_tracking": "switch",
    "rotation_speed": "number",
    "notification_person": "switch",
    "notification_pet": "switch",
    "notification_other_motion": "switch",
    "notification_all_sound": "switch",
    "notification_crying": "switch",
}
STATION_SETTINGS: dict[str, SettingType] = {
    "storage_total": "sensor",
    "storage_free": "sensor",
    "storage_used": "sensor",
    "disk_total": "sensor",
    "disk_free": "sensor",
    "disk_used": "sensor",
    "time_format": "select",
    "prompt_volume": "number",
    "alarm_volume": "number",
    "alarm_tone": "select",
}
SELECT_OPTIONS = {
    "status_led_mode": {"off", "all_day", "at_night"},
    "motion_detection_type": {"humans_only", "all_motions"},
    "night_vision": {"off", "infrared", "spotlight", "auto", "on", "pure_color"},
    "watermark": {"off", "timestamp", "timestamp_and_logo", "on", "logo"},
    "speaker_volume": {"low", "medium", "high"},
    "power_source": {"battery", "solar_panel"},
    "power_working_mode": {
        "optimal_battery_life",
        "optimal_surveillance",
        "custom_recording",
        "delivery_mode",
        "balanced_surveillance",
    },
    "notification_type": {"text_only", "include_thumbnail", "text_then_thumbnail"},
    "video_streaming_quality": {
        "auto",
        "low",
        "medium",
        "high",
        "hd_720p",
        "full_hd_1080p",
        "hd_2k",
        "hd_3k",
        "ultra_4k",
        "auto_low_encoding",
        "low_low_encoding",
        "medium_low_encoding",
        "high_low_encoding",
        "auto_high_encoding",
        "low_high_encoding",
        "medium_high_encoding",
        "high_high_encoding",
    },
    "video_recording_quality": {
        "medium",
        "high",
        "hd_720p",
        "full_hd_1080p",
        "hd_2k",
        "hd_3k",
        "ultra_4k",
        "storage_saver",
        "full_hd",
    },
    "light_brightness": {"low", "medium", "high"},
    "chime_homebase_ringtone_type": {
        "default",
        "silent",
        "beacon",
        "chord",
        "christmas",
        "circuit",
        "clock",
        "ding",
        "hillside",
        "presto",
    },
    "radar_mode": {"standard", "advanced"},
    "loitering_detection_range": {"2ft", "4ft", "6ft", "8ft", "10ft"},
    "loitering_detection_length": {"15s", "20s", "25s", "30s", "45s", "60s"},
    "dual_cam_view": {
        "top_left",
        "top_right",
        "bottom_left",
        "bottom_right",
        "split_view",
        "single_view",
        "double_view",
    },
    "time_format": {"12h", "24h"},
    "alarm_tone": {"alarm_1", "alarm_2"},
    "sound_detection_type": {"crying", "all_sounds"},
    "nas_recording_type": {"events", "continuous"},
    "light_motion_activation": {"smart", "fast"},
    "light_motion_timer": {"30s", "60s", "180s", "300s", "900s"},
    "notification_interval": {"0s", "60s", "120s", "180s", "240s", "300s"},
}


def _integer(value: object) -> TypeGuard[int]:
    """The bridge uses JavaScript safe integers. In particular, reject bool."""
    return type(value) is int and -(2**53) < value < 2**53


def valid_setting_time(value: object) -> TypeGuard[str]:
    """The device uses a zero-padded local clock with minute precision."""
    return (
        type(value) is str
        and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value) is not None
    )


@dataclass(frozen=True, slots=True)
class DeviceSetting:
    """One bounded setting as last reported, without arbitrary bridge fields."""

    key: str
    type: SettingType
    writable: bool
    value: SettingValue | None
    minimum: int = 0
    maximum: int = 0
    options: tuple[str, ...] = ()

    def accepts(self, value: object) -> bool:
        """Check exact wire types and the range or choices for this device."""
        if self.type == "switch":
            return type(value) is bool
        if self.type == "time":
            return valid_setting_time(value)
        if self.type == "select":
            return (
                type(value) is str
                and value in self.options
                and value in SELECT_OPTIONS[self.key]
            )
        if not _integer(value):
            return False
        if self.type == "sensor":
            return value >= 0
        return (
            _integer(self.minimum)
            and _integer(self.maximum)
            and self.minimum < self.maximum
            and self.minimum <= value <= self.maximum
        )

    def can_write(self, value: object) -> bool:
        """A missing value or a temporarily inactive control blocks commands."""
        return (
            self.type != "sensor"
            and self.writable is True
            and self.value is not None
            and self.accepts(self.value)
            and self.accepts(value)
        )


def parse_settings(raw: object, *, station: bool) -> dict[str, DeviceSetting]:
    """Ignore invalid or duplicate keys without losing the device or its peers."""
    if not isinstance(raw, list) or len(raw) > 128:
        return {}
    allowed = STATION_SETTINGS if station else CAMERA_SETTINGS
    seen: set[str] = set()
    settings: dict[str, DeviceSetting] = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        key = item.get("key")
        if not isinstance(key, str) or key not in allowed:
            continue
        if key in seen:
            settings.pop(key, None)
            continue
        seen.add(key)
        kind, writable = allowed[key], item.get("writable")
        if (
            item.get("type") != kind
            or type(writable) is not bool
            or "value" not in item
            or (kind == "sensor" and writable)
        ):
            continue
        minimum = maximum = 0
        options: tuple[str, ...] = ()
        if kind == "time":
            if item.keys() != {"key", "type", "writable", "value"}:
                continue
        elif kind == "number":
            low, high, step = item.get("min"), item.get("max"), item.get("step")
            if (
                not _integer(low)
                or not _integer(high)
                or low >= high
                or type(step) is not int
                or step != 1
            ):
                continue
            minimum, maximum = low, high
        elif kind == "select":
            choices = item.get("options")
            if (
                not isinstance(choices, list)
                or not 1 <= len(choices) <= 64
                or any(
                    not isinstance(choice, str) or choice not in SELECT_OPTIONS[key]
                    for choice in choices
                )
                or len(set(choices)) != len(choices)
            ):
                continue
            options = tuple(choices)
        setting = DeviceSetting(
            key, kind, writable, item["value"], minimum, maximum, options
        )
        if setting.value is None or setting.accepts(setting.value):
            settings[key] = setting
    return settings
