"""Support downloads stay bounded and private, including failed HA setup."""

import json
from pathlib import Path
from time import monotonic
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.eufy_viewer.api import BridgeError, BridgeState
from custom_components.eufy_viewer.const import DOMAIN
from custom_components.eufy_viewer.diagnostics import (
    _fields,
    _version,
    async_get_config_entry_diagnostics,
    audio_report,
    support_report,
)
from custom_components.eufy_viewer.recording_diagnostics import release_version

from .conftest import STATE
from .test_config_flow import DATA

STAMP = "2026-09-11T12:00:00.000Z"
MANIFEST = Path(__file__).parents[1] / "custom_components/eufy_viewer/manifest.json"


def test_audio_evidence_is_bounded_and_contains_no_payload_or_identifiers():
    row = {
        "attempt": 123,
        "model": "T8134",
        "state": "ended",
        "initial_codec": "none",
        "first_data_codec": "aac-lc",
        "admission": "excluded",
        "header": "adts",
        "metadata_ms": 3000,
        "first_data_ms": 5000,
        "first_data_after_metadata_ms": 2000,
        "duration_ms": 10000,
        "chunks": 12,
        "bytes": 1200,
    }
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "live_audio": [{**row, "payload": "PRIVATE", "serial": "PRIVATE"}] * 10,
        }
    )
    assert result["live_audio"] == [row] * 8
    invalid = audio_report(
        {
            "attempt": True,
            "model": "T8134\nPRIVATE",
            "state": "PRIVATE",
            "initial_codec": [],
            "first_data_codec": "PRIVATE",
            "header": "PRIVATE",
            "admission": "PRIVATE",
            "bytes": -1,
            "chunks": 2**31,
            "first_data_ms": 3600001,
            "duration_ms": 2.5,
            "payload": "PRIVATE",
        }
    )
    assert "PRIVATE" not in json.dumps(invalid)
    assert set(invalid) == {"model"}
    assert audio_report(None) == {}


def test_report_projects_values_and_never_passes_unknown_fields():
    row = {
        "diagnostic": "discovery",
        "schema": 2,
        "timestamp": STAMP,
        "event": "device",
        "ref": 2,
        "owner_ref": 1,
        "model": "T8160",
        "firmware": "3.4.3.0",
        "hardware": "1",
        "station_status": "not_applicable",
        "owner_status": "connected",
        "station_connected": None,
        "owner_connected": True,
        "software": {
            "bridge": "0.8.5",
            "library": "0.12.2",
            "node": "24.21.0",
            "platform": "linux",
            "arch": "x64",
            "token": "PRIVATE",
        },
        "media": {
            "snapshot": {
                "available": True,
                "status": "experimental",
                "reason": None,
                "url": "PRIVATE",
            },
            "live": None,
            "recordings": {},
            "homeBase2Detections": {"available": False, "token": "PRIVATE"},
            "recordingPreviews": {"available": True, "url": "PRIVATE"},
            "recordingPlayback": {"available": False, "key": "PRIVATE"},
        },
        "token": "PRIVATE",
        "name": "PRIVATE",
        "deviceId": "PRIVATE",
        "context": {"parentId": "PRIVATE"},
    }
    result = support_report(
        {
            "schema": 2,
            "generated_at": STAMP,
            "last_discovery": [row],
            "recent_events": [{"event": "fault", "code": "connection_failed"}],
        }
    )
    assert "PRIVATE" not in json.dumps(result)
    assert result["last_discovery"][0]["owner_connected"] is True
    assert result["last_discovery"][0]["owner_status"] == "connected"
    media = result["last_discovery"][0]["media"]
    assert media["snapshot"]["available"] is True
    assert media["homeBase2Detections"]["available"] is False
    assert media["recordingPreviews"]["available"] is True
    assert media["recordingPlayback"]["available"] is False
    assert result["recent_events"][0]["code"] == "connection_failed"
    assert _fields(None) == {}


def test_report_bounds_malformed_values_and_collection_sizes():
    row = {
        "event": "issue",
        "code": "PRIVATE",
        "owner_ref": True,
        "report": -1,
        "device_type": 65536,
        "model": "T8160\nPRIVATE",
        "firmware": "PRIVATE",
        "owner_connected": "PRIVATE",
        "timestamp": "PRIVATE",
        "media": [],
        "software": "PRIVATE",
    }
    result = support_report(
        {
            "schema": 2,
            "generated_at": "PRIVATE",
            "last_discovery": [row] * 350,
            "recent_events": [row] * 150,
        }
    )
    assert len(result["last_discovery"]) == 299
    assert len(result["recent_events"]) == 100
    assert "PRIVATE" not in json.dumps(result)
    assert result["last_discovery"][0]["device_type"] is None
    assert result["last_discovery"][0]["owner_ref"] is None
    assert support_report(
        {"schema": 2, "last_discovery": [], "recent_events": None}
    ) == {"status": "invalid_report"}
    assert (
        support_report(
            {
                "schema": 2,
                "last_discovery": [None, {"event": []}, {"event": "PRIVATE"}],
                "recent_events": [],
            }
        )["last_discovery"]
        == []
    )
    for value in (None, [], {"schema": True}, {"schema": 1}):
        assert support_report(value) == {"status": "unsupported_schema"}
    for value in (None, [], 12, "1\n", "1" * 20, "PRIVATE"):
        assert _version(value) == "unavailable"


@pytest.mark.parametrize(
    "failure", [None, BridgeError("PRIVATE"), TimeoutError("PRIVATE")]
)
async def test_download_without_successful_setup(hass, failure):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    response = {
        "schema": 2,
        "generated_at": STAMP,
        "last_discovery": [{"event": "summary", "outcome": "camera_inventory_empty"}],
        "recent_events": [],
    }
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(return_value=response, side_effect=failure),
    ) as request:
        result = await async_get_config_entry_diagnostics(hass, entry)
    request.assert_awaited_once_with("GET", "/v1/diagnostics?refresh=homebase2")
    assert result["active_viewers"] == 0
    assert result["bridge_available"] is None
    assert result["home_assistant"] != "unavailable"
    # Also a candidate such as 0.8.47-beta.1, as loaded by Home Assistant.
    assert result["integration"] == json.loads(MANIFEST.read_text())["version"]
    assert "PRIVATE" not in json.dumps(result) and DATA["token"] not in json.dumps(
        result
    )
    if failure:
        assert result["support"] == {"status": "unavailable"}
    else:
        assert (
            result["support"]["last_discovery"][0]["outcome"]
            == "camera_inventory_empty"
        )


def test_extended_audio_report_projects_header_timing_and_pipeline_only():
    from custom_components.eufy_viewer.diagnostics import audio_format_report

    header = {
        "mpeg_version": 4,
        "object_type": 2,
        "sample_rate_hz": 16000,
        "channel_config": 1,
        "crc_present": False,
        "frame_bytes": 123,
        "raw_data_blocks": 1,
    }
    fmt = {
        "inspected_bytes": 123,
        "inspection_limited": False,
        "format_hint": "adts",
        "first_adts": header,
        "adts": header,
        "adts_frames": 1,
        "adts_header_changes": 0,
        "adts_multiblock_frames": 0,
        "skipped_bytes": 0,
        "pending_frame_bytes": 0,
        "trailing_header_bytes": 0,
        "adts_min_frame_bytes": 123,
        "adts_max_frame_bytes": 123,
    }
    row = {
        "firmware": "3.3.6.0",
        "owner_model": "T8030",
        "owner_firmware": "3.8.5.2",
        "stop_confirmed": True,
        "stream_ended": True,
        "stream_destroyed": True,
        "initial_buffered_bytes": 123,
        "buffered_bytes": 0,
        "last_data_ms": 6000,
        "last_data_age_ms": 1000,
        "max_gap_ms": 30,
        "min_chunk_bytes": 12,
        "max_chunk_bytes": 123,
        "latest_codec": "none",
        "format": fmt,
        "pipeline": [{"event": "media_audio_error", "elapsed_ms": 6001}],
    }
    assert audio_report(row) == row
    # A raised session cap keeps rows of long sessions up to one hour.
    long_row = {
        **row,
        "duration_ms": 1800000,
        "pipeline": [
            {"event": "media_audio_error", "elapsed_ms": 3600000},
            {"event": "media_audio_error", "elapsed_ms": 3600001},
        ],
    }
    assert audio_report(long_row)["duration_ms"] == 1800000
    assert audio_report(long_row)["pipeline"] == [
        {"event": "media_audio_error", "elapsed_ms": 3600000}
    ]
    assert "duration_ms" not in audio_report({**row, "duration_ms": 3600001})
    bad = audio_format_report(
        {
            "format_hint": "PRIVATE",
            "inspected_bytes": 262145,
            "adts_frames": True,
            "adts": {
                "payload": "PRIVATE",
                "object_type": 5,
                "sample_rate_hz": 13,
                "mpeg_version": 3,
                "crc_present": "PRIVATE",
            },
        }
    )
    assert bad == {"adts": {}}
    assert audio_format_report(None) == {}
    bad_row = audio_report(
        {
            "firmware": "PRIVATE",
            "owner_model": "PRIVATE",
            "owner_firmware": "PRIVATE",
            "format": {"payload": "PRIVATE"},
            "pipeline": [
                {"event": "media_audio_error", "elapsed_ms": True},
                {"event": "PRIVATE", "elapsed_ms": 1},
                None,
            ],
        }
    )
    assert "PRIVATE" not in json.dumps(bad_row)
    assert bad_row["pipeline"] == []


_CODE_CASES = json.loads(
    (Path(__file__).parent / "fixtures" / "diagnostic-codes.json").read_text()
)


@pytest.mark.parametrize("code", _CODE_CASES["accepted"])
def test_machine_codes_survive_download_without_enumerating_codes(code):
    row = {
        "event": "station_connection",
        "phase": "connect",
        "status": "error",
        "reason": code,
        "code": code,
        "outcome": code,
        "relationship_reason": code,
        "media": {
            feature: {"available": False, "status": "unsupported", "reason": code}
            for feature in ("snapshot", "live", "recordings")
        },
    }
    result = support_report(
        {"schema": 2, "last_discovery": [row], "recent_events": [row]}
    )
    assert result["last_discovery"] == [row]
    assert result["recent_events"] == [row]


# The bridge applies the same release and numeric version bounds.
_VERSION_CASES = json.loads(
    (Path(__file__).parent / "fixtures" / "diagnostic-versions.json").read_text()
)


def test_bridge_and_library_may_be_betas_but_device_versions_stay_numeric():
    for value in _VERSION_CASES["release"]["accepted"]:
        assert release_version(value) == value
    for value in _VERSION_CASES["release"]["rejected"]:
        assert release_version(value) == "unavailable", value
    for value in _VERSION_CASES["numeric"]["accepted"]:
        assert _version(value) == value
    for value in _VERSION_CASES["numeric"]["rejected"]:
        assert _version(value) == "unavailable", value
    software = {
        "bridge": "0.8.38-beta.1",
        "library": "0.30.0-beta.1",
        "node": "24.21.0-beta.1",
        "platform": "linux",
        "arch": "arm64",
    }
    beta = "3.3.4.4-beta.1"
    result = support_report(
        {
            "schema": 2,
            "software": software,
            "last_discovery": [
                {"event": "summary", "software": software},
                {"event": "device", "firmware": beta, "hardware": "1-beta.1"},
                {"event": "issue", "firmware": beta, "parent_firmware": beta},
            ],
            "recent_events": [{"event": "connection", "software": software}],
        }
    )
    expected = {**software, "node": "unavailable"}
    assert result["software"] == expected
    assert result["last_discovery"][0]["software"] == expected
    assert result["recent_events"][0]["software"] == expected
    assert result["last_discovery"][1:] == [
        {"event": "device", "firmware": "unavailable", "hardware": "unavailable"},
        {"event": "issue", "firmware": "unavailable", "parent_firmware": "unavailable"},
    ]
    assert audio_report({"firmware": beta, "owner_firmware": beta}) == {
        "firmware": "unavailable",
        "owner_firmware": "unavailable",
    }


@pytest.mark.parametrize("value", _CODE_CASES["rejected"])
def test_invalid_code_values_still_rejected_without_coercion(value):
    assert _fields(
        dict.fromkeys(("code", "reason", "outcome", "relationship_reason"), value)
    ) == dict.fromkeys(("code", "reason", "outcome", "relationship_reason"))


async def test_timeout_and_future_codes_reach_failed_setup_download(hass):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    events = [
        {
            "event": "station_connection",
            "phase": "connect",
            "reason": "device_request_timeout",
        },
        {"event": "fault", "code": "future_station_handshake_failed"},
    ]
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(
            return_value={"schema": 2, "last_discovery": [], "recent_events": events}
        ),
    ):
        result = await async_get_config_entry_diagnostics(hass, entry)
    assert result["support"]["recent_events"] == events
    assert "PRIVATE" not in json.dumps(result)


async def test_download_keeps_live_evidence_for_the_cap_plus_fifteen_minutes(hass):
    """A session that ran to a raised cap is still in a download after its end."""
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    now = monotonic()
    reports = [
        {"_created": now - 2800, "acks": 1},
        {"_created": now - 1700, "acks": 2},
        {"_created": now - 800, "acks": 3},
    ]
    support = {
        "schema": 2,
        "generated_at": STAMP,
        "last_discovery": [],
        "recent_events": [],
        "live_audio": [
            {"attempt": 1, "age_ms": 2_800_000},
            {"attempt": 2, "age_ms": 1_700_000},
            {"attempt": 3, "age_ms": 800_000},
        ],
    }

    def runtime(state: BridgeState) -> SimpleNamespace:
        return SimpleNamespace(
            api=SimpleNamespace(request=AsyncMock(return_value=support)),
            data=state,
            live_diagnostics=reports,
            viewers={},
            last_update_success=True,
            recording_diagnostics=SimpleNamespace(
                report=lambda: {"schema": 1, "attempts": [], "expired": 0}
            ),
        )

    # With the bridge cap at 1800 s the window is 2700 s for playback and audio.
    entry.runtime_data = runtime(
        BridgeState.parse({**STATE, "live_max_seconds_mains": 1800})
    )
    result = await async_get_config_entry_diagnostics(hass, entry)
    assert [live["acks"] for live in result["live_playback"]] == [2, 3]
    assert [row["attempt"] for row in result["support"]["live_audio"]] == [2, 3]
    assert "recent_live_playback_not_recorded" not in result["assessment"].get(
        "missing_evidence", []
    )
    # A listed battery camera with its own 1800 s cap widens the window the
    # same way while the mains bound stays at 120 s (#381).
    listed = {**STATE, "cameras": [{**STATE["cameras"][0], "live_max_seconds": 1800}]}
    entry.runtime_data = runtime(BridgeState.parse(listed))
    result = await async_get_config_entry_diagnostics(hass, entry)
    assert [live["acks"] for live in result["live_playback"]] == [2, 3]
    assert [row["attempt"] for row in result["support"]["live_audio"]] == [2, 3]
    # A bridge at the default cap keeps the fifteen-minute window plus 120 s.
    entry.runtime_data = runtime(BridgeState.parse(STATE))
    result = await async_get_config_entry_diagnostics(hass, entry)
    assert [live["acks"] for live in result["live_playback"]] == [3]
    assert [row["attempt"] for row in result["support"]["live_audio"]] == [3]
    assert "PRIVATE" not in json.dumps(result)


def test_video_evidence_is_bounded_and_contains_no_identifiers_or_encoder_text():
    from custom_components.eufy_viewer.diagnostic_assessment import assess
    from custom_components.eufy_viewer.diagnostics import video_report

    row = {
        "attempt": 123,
        "audio_attempt": 456,
        "age_ms": 30000,
        "model": "T8425",
        "state": "ended",
        "codec": "h264",
        "duration_ms": 20828,
        "encoder": {
            "mode": "nvidia",
            "exits": 1,
            "stderr_chunks": 0,
            "frames": 210,
            "dropped": 0,
            "duplicated": 0,
            "out_time_ms": 13800,
            "bytes": 4785975,
            "last_progress_ms": 20500,
            "last_progress_age_ms": 328,
            "last_frame_ms": 15400,
        },
        "input": {
            "chunks": 300,
            "bytes": 4785975,
            "first_data_ms": 900,
            "last_data_ms": 14900,
            "last_data_age_ms": 5928,
            "max_gap_ms": 210,
        },
        "output": {
            "chunks": 2500,
            "bytes": 4785975,
            "first_data_ms": 1100,
            "last_data_ms": 15000,
            "last_data_age_ms": 5828,
            "max_gap_ms": 200,
        },
        "jpeg": {"chunks": 0, "bytes": 0},
        "readers": {
            "attached": 1,
            "backpressure": 0,
            "closed": 0,
            "revoked": 1,
            "last_destroy_ms": 20828,
        },
        "audio_readers": {"attached": 1, "backpressure": 0, "closed": 0, "revoked": 1},
        "pipeline": [
            {"event": "media_active_nvidia", "elapsed_ms": 1100},
            {"event": "fallback_playback_timeout", "elapsed_ms": 20828},
        ],
    }
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "live_video": [{**row, "stderr": "PRIVATE", "serial": "PRIVATE"}] * 10,
        }
    )
    assert result["live_video"] == [row] * 8
    invalid = video_report(
        {
            "attempt": True,
            "audio_attempt": 2**48,
            "model": "T8425\nPRIVATE",
            "state": "PRIVATE",
            "codec": "PRIVATE",
            "duration_ms": 3600001,
            "encoder": {
                "mode": "PRIVATE",
                "exits": -1,
                "software_fallback_ms": 2.5,
                "stderr_chunks": True,
                "frames": -1,
                "dropped": "PRIVATE",
                "duplicated": 1.5,
                "out_time_ms": 2**31,
                "bytes": None,
                "speed": 1,
                "stderr": "PRIVATE",
                "last_progress_ms": 3600001,
                "last_progress_age_ms": -1,
                "last_frame_ms": "PRIVATE",
                "last_drop_ms": 3600001,
            },
            "input": {"chunks": 2**31, "bytes": "PRIVATE", "last_data_age_ms": -1},
            "output": "PRIVATE",
            "jpeg": {"path": "PRIVATE", "first_data_ms": 3600001},
            "readers": {"attached": True, "last_destroy_ms": 3600001},
            "audio_readers": [],
            "pipeline": [{"event": "PRIVATE", "elapsed_ms": 1}, None],
        }
    )
    assert "PRIVATE" not in json.dumps(invalid)
    assert invalid == {
        "model": "unavailable",
        "encoder": {},
        "input": {},
        "jpeg": {},
        "readers": {},
        "pipeline": [],
    }
    assert video_report(None) == {}
    # A row's own age decides its retention, even when the report is cached.
    kept = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "cache_age_ms": 800_000,
            "live_video": [
                {"attempt": 1, "age_ms": 899_999},
                {"attempt": 2, "age_ms": 900_000},
                {"attempt": 3},
            ],
        }
    )
    assert [r.get("attempt") for r in kept["live_video"]] == [1, 3]
    # A finished row whose input stopped more than 6 s before its end is a finding.
    assessment = assess({"support": {**result, "live_video": [row]}})
    stalls = [f for f in assessment["findings"] if f["stage"] == "video_stall"]
    assert stalls == []
    stalled = {
        **row,
        "input": {**row["input"], "last_data_age_ms": 8123},
        "output": {**row["output"], "last_data_age_ms": 7900},
        "jpeg": {"chunks": 5, "bytes": 5, "last_data_age_ms": 6001},
    }
    assessment = assess({"support": {**result, "live_video": [stalled]}})
    stalls = [f for f in assessment["findings"] if f["stage"] == "video_stall"]
    assert len(stalls) == 1
    assert stalls[0]["attempt"] == 123
    assert stalls[0]["evidence"] == "support.live_video"
    assert (
        "the P2P video input 8123 ms, the encoder output 7900 ms, the JPEG frames "
        "6001 ms had stopped" in stalls[0]["observation"]
    )
    # A session still streaming or one that stopped within 6 s adds no finding.
    for quiet in (
        {**stalled, "state": "streaming"},
        {**stalled, "input": {"last_data_age_ms": 6000}, "output": {}, "jpeg": {}},
    ):
        assessment = assess({"support": {**result, "live_video": [quiet]}})
        assert not [f for f in assessment["findings"] if f["stage"] == "video_stall"]


def test_video_catch_up_is_bounded_and_explained():
    """Bridge 0.8.58 reports skips of the paced video to a key frame (#430)."""
    from custom_components.eufy_viewer.diagnostic_assessment import assess
    from custom_components.eufy_viewer.diagnostics import video_report

    row = video_report(
        {
            "attempt": 7,
            "state": "ended",
            "codec": "hevc",
            "catch_up": {
                "skips": 9,
                "frames": 412,
                "max_behind_ms": 2061,
                "serial": "PRIVATE",
            },
            "pipeline": [{"event": "video_catch_up", "elapsed_ms": 9400}],
        }
    )
    assert row["catch_up"] == {"skips": 9, "frames": 412, "max_behind_ms": 2061}
    assert row["pipeline"] == [{"event": "video_catch_up", "elapsed_ms": 9400}]
    assert video_report(
        {"catch_up": {"skips": -1, "frames": True, "max_behind_ms": 3600001}}
    ) == {"catch_up": {}}
    assert "catch_up" not in video_report({"catch_up": "PRIVATE"})
    findings = assess({"support": {"live_video": [row]}})["findings"]
    skips = [f for f in findings if f["stage"] == "video_catch_up"]
    assert len(skips) == 1
    assert skips[0]["attempt"] == 7
    assert skips[0]["evidence"] == "support.live_video.catch_up"
    assert "412 video frames in 9 jumps" in skips[0]["observation"]
    partial = {**row, "catch_up": {"skips": 1}}
    findings = assess({"support": {"live_video": [partial]}})["findings"]
    assert (
        "left out video frames in 1 jump to"
        in [f for f in findings if f["stage"] == "video_catch_up"][0]["observation"]
    )
    # A backlog above two seconds without a newer key frame to skip to is named.
    stuck = {**row, "catch_up": {"skips": 0, "frames": 0, "max_behind_ms": 9000}}
    findings = assess({"support": {"live_video": [stuck]}})["findings"]
    assert [f["observation"] for f in findings if f["stage"] == "video_catch_up"] == [
        "The live encoders fell up to 9000 ms behind the camera, but no newer "
        "key frame waited, so the bridge skipped nothing. Either the bridge does "
        "not recognise this camera's key frames, or the session ended before the "
        "next one arrived."
    ]
    # A session that never skipped, or a bridge without the counters, adds none.
    for quiet in (
        {**row, "catch_up": {"skips": 0, "frames": 0, "max_behind_ms": 2000}},
        {key: value for key, value in row.items() if key != "catch_up"},
    ):
        findings = assess({"support": {"live_video": [quiet]}})["findings"]
        assert not [f for f in findings if f["stage"] == "video_catch_up"]


def test_live_start_stages_are_bounded_and_explain_a_start_without_video():
    from custom_components.eufy_viewer.diagnostic_assessment import assess
    from custom_components.eufy_viewer.diagnostics import video_report

    projected = video_report(
        {
            "state": "ended",
            "start": {
                "session_ready_ms": 180,
                "issued_ms": 190,
                "result_ms": True,
                "return_code": -(2**31) - 1,
                "no_data_end_ms": 3600001,
                "metadata_ms": "PRIVATE",
                "serial": "PRIVATE",
            },
        }
    )
    assert projected["start"] == {"session_ready_ms": 180, "issued_ms": 190}
    assert video_report({"start": {"return_code": -133}})["start"] == {
        "return_code": -133
    }
    assert "start" not in video_report({"start": "PRIVATE"})

    # The shape of the three T8425 starts of 2026-09-24: no P2P video at all.
    quiet = {
        "attempt": 36787778134067,
        "model": "T8425",
        "state": "ended",
        "duration_ms": 20189,
        "input": {"chunks": 0, "bytes": 0},
        "output": {"chunks": 0, "bytes": 0},
        "jpeg": {"chunks": 0, "bytes": 0},
    }

    def observation(start, **row):
        raw = {**quiet, **row, "start": start}
        findings = assess({"support": {"live_video": [video_report(raw)]}})["findings"]
        starts = [f for f in findings if f["stage"] == "live_start"]
        assert len(starts) == 1
        assert starts[0]["attempt"] == 36787778134067
        assert starts[0]["evidence"] == "support.live_video.start"
        prefix = "No P2P video reached the bridge. "
        assert starts[0]["observation"].startswith(prefix)
        return starts[0]["observation"].removeprefix(prefix)

    assert observation({}) == (
        "The camera's P2P session did not become ready before the session "
        "ended, so no START went out."
    )
    assert observation({}, state="failed") == (
        "The start failed before the camera's P2P session was ready."
    )
    assert observation({"session_ready_ms": 180}) == (
        "The camera's P2P session was ready at 180 ms, but no START followed."
    )
    issued = {"session_ready_ms": 180, "issued_ms": 190}
    assert observation(issued) == (
        "START went out at 190 ms and the station did not answer it."
    )
    assert observation({**issued, "no_data_end_ms": 20190}) == (
        "START went out at 190 ms and the station did not answer it, and the "
        "P2P library ended the stream at 20190 ms."
    )
    answered = {**issued, "result_ms": 400}
    assert observation({**answered, "return_code": -133}) == (
        "The station refused START with return code -133 at 400 ms."
    )
    assert observation({**answered, "return_code": 0, "no_data_end_ms": 5400}) == (
        "The station answered START with return code 0 at 400 ms and sent no "
        "stream, and the P2P library ended the stream at 5400 ms."
    )
    assert observation(answered) == (
        "The station answered START at 400 ms and sent no stream."
    )
    assert observation({**answered, "return_code": 0, "metadata_ms": 1037}) == (
        "The stream's metadata arrived at 1037 ms, but no P2P video chunk "
        "reached the bridge."
    )
    # Video that arrived, a session still starting and an older bridge add none.
    for row in (
        {**quiet, "input": {"chunks": 2791}, "start": answered},
        {**quiet, "state": "starting", "start": {}},
        quiet,
    ):
        findings = assess({"support": {"live_video": [video_report(row)]}})
        assert not [f for f in findings["findings"] if f["stage"] == "live_start"]


def test_video_stall_names_the_ffmpeg_stage_only_when_its_counters_cover_the_stop():
    from custom_components.eufy_viewer.diagnostic_assessment import assess
    from custom_components.eufy_viewer.diagnostics import video_report

    # The shape of the 2026-09-23 field row: the encoder output stopped at
    # 45116 ms while the input and the JPEG frames flowed to the end.
    field = {
        "attempt": 76510626341049,
        "model": "T8425",
        "state": "ended",
        "codec": "hevc",
        "duration_ms": 66384,
        "encoder": {"mode": "nvidia", "exits": 0, "stderr_chunks": 0},
        "input": {"chunks": 973, "last_data_ms": 66318, "last_data_age_ms": 66},
        "output": {"chunks": 676, "last_data_ms": 45116, "last_data_age_ms": 21268},
        "jpeg": {"chunks": 517, "last_data_ms": 66339, "last_data_age_ms": 45},
    }
    progress = {
        "frames": 646,
        "dropped": 0,
        "duplicated": 0,
        "out_time_ms": 43100,
        "bytes": 21771528,
        "last_progress_ms": 66100,
        "last_progress_age_ms": 284,
        "last_frame_ms": 45300,
    }

    def observation(encoder, **points):
        raw = {**field, **points, "encoder": {**field["encoder"], **encoder}}
        findings = assess({"support": {"live_video": [video_report(raw)]}})["findings"]
        stalls = [f for f in findings if f["stage"] == "video_stall"]
        assert len(stalls) == 1
        assert stalls[0]["attempt"] == 76510626341049
        return stalls[0]["observation"]

    # An older bridge sends no counters, and the finding stays as it was.
    plain = observation({})
    assert plain == (
        "Before the session's end the encoder output 21268 ms had stopped. "
        "The earliest point in the chain from the P2P input through the encoder "
        "output to the JPEG frames locates the stall, and a later point that kept "
        "flowing clears the points before it."
    )
    # Frames stopped with the output, no drops, FFmpeg kept reporting.
    assert observation(progress) == plain + (
        " Neither FFmpeg's frame count nor its drop count rose in the 20984 ms "
        "it kept reporting after the last output chunk while the input flowed, "
        "so the decoder delivered no frames."
    )
    # Frames stopped and the drop count kept rising.
    assert observation({**progress, "dropped": 300, "last_drop_ms": 66100}) == (
        plain + " FFmpeg's frame count stopped with the output while its drop "
        "count kept rising for 20984 ms after the last output chunk, so the video "
        "sync dropped the frames."
    )
    # Frames kept rising without output, with or without drops.
    for dropped in ({}, {"dropped": 9, "last_drop_ms": 66100}):
        assert observation({**progress, **dropped, "last_frame_ms": 66100}) == (
            plain + " FFmpeg's frame count kept rising for 20984 ms after the "
            "last output chunk while the input flowed, so the encoder or the "
            "muxer emitted nothing."
        )
    # A rise within two one-second reports of the last chunk can predate it.
    late = {**progress, "last_frame_ms": 47116, "dropped": 2, "last_drop_ms": 47116}
    assert observation(late).endswith("so the decoder delivered no frames.")
    # Without counters that cover the stop, the finding stays as it is:
    # FFmpeg's reports stopped with the output, or the input stopped with it.
    assert observation({**progress, "last_progress_ms": 51116}) == plain
    stopped_input = {"last_data_ms": 51116, "last_data_age_ms": 15268}
    both = observation(progress, input=stopped_input)
    assert both == observation({}, input=stopped_input)
    assert "the P2P video input 15268 ms, the encoder output 21268 ms" in both
    assert "FFmpeg" not in both


def test_station_connection_stage_and_suffixed_models_survive_download():
    row = {
        "event": "station_connection",
        "phase": "connect",
        "status": "error",
        "reason": "device_request_timeout",
        "model": "T8113-Z",
        "stage": "station_found",
        "inventory_address": False,
    }
    assert _fields(row) == row
    assert _fields({**row, "stage": "PRIVATE"})["stage"] is None
    assert _fields({**row, "inventory_address": "yes"})["inventory_address"] is None
    for model in ("T8113-PRIVATE", "T8113-", "t8113-z", "T8113-z"):
        assert _fields({**row, "model": model})["model"] == "unavailable"


_KEY_COUNTS = (
    "key_request_sends key_answers key_data_datagrams key_other_messages "
    "key_heartbeats key_results key_control_messages key_media_datagrams "
    "key_repeated_datagrams key_signed_messages"
).split()
_KEY_FLAGS = (
    "key_request_acknowledged key_result_wait_expired key_ended key_result_encrypted "
    "key_without_answer"
).split()
_KEY_COMMANDS = "key_other_command_1 key_other_command_2 key_other_command_3".split()


def test_station_connection_key_setup_fields_survive_download_within_their_bounds():
    # Bridge 0.8.40 with client 0.30.2 reports the attempt's key setup (client #142).
    row = {
        "event": "station_connection",
        "phase": "connect",
        "status": "error",
        "reason": "device_request_timeout",
        "model": "T8424",
        "stage": "session_open",
        "session_open_ms": 450,
        "key_request_sends": 199,
        "key_request_acknowledged": False,
        "key_result_wait_expired": False,
        "key_answers": 0,
        "key_data_datagrams": 0,
        "key_other_messages": 0,
        "key_heartbeats": 4,
        "key_ended": False,
        "key_results": 1,
        "key_result_code": -103,
        "key_result_encrypted": False,
        "key_control_messages": 2,
        "key_other_command_1": 1100,
        "key_other_command_2": 1350,
        "key_other_command_3": 0,
        "key_media_datagrams": 20,
        "key_repeated_datagrams": 7,
        "key_signed_messages": 2,
        "key_without_answer": True,
    }
    assert _fields(row) == row
    edges = {
        "session_open_ms": 120000,
        "key_result_code": -999999,
        **dict.fromkeys(_KEY_COUNTS, 999),
        **dict.fromkeys(_KEY_COMMANDS, 65535),
    }
    assert _fields({**row, **edges}) == {**row, **edges}
    assert _fields({**row, "key_result_code": 999999})["key_result_code"] == 999999
    integers = [1.0, "3", True, None, [1], {"value": 1}]
    hostile = {
        "session_open_ms": [120001, -1, *integers],
        "key_result_code": [1000000, -1000000, *integers],
        **{key: [1000, 2**53, -1, *integers] for key in _KEY_COUNTS},
        **{key: [65536, -1, *integers] for key in _KEY_COMMANDS},
        **{key: [1, 0, "true", "PRIVATE", None, [True]] for key in _KEY_FLAGS},
    }
    for key, values in hostile.items():
        for value in values:
            assert _fields({**row, key: value}) == {**row, key: None}, (key, value)
    # The observation never arrives as an object, and unknown key fields are dropped.
    result = support_report(
        {
            "schema": 2,
            "generated_at": STAMP,
            "last_discovery": [],
            "recent_events": [
                {
                    **row,
                    "keySetup": {"key": "PRIVATE_KEY"},
                    "key_cipher_id": 7,
                    "key_payload": "PRIVATE",
                }
            ],
        }
    )
    assert result["recent_events"] == [row]
    assert "PRIVATE" not in json.dumps(result)


_LOOKUP_COUNTS = (
    "lookup_send_errors lookup_datagrams lookup_other_headers lookup_own_replies "
    "lookup_account_replies lookup_foreign_replies lookup_near_replies"
).split()


def test_station_connection_lookup_fields_survive_download_within_their_bounds():
    # Bridge 0.8.38 with client 0.30.0 reports what the attempt's lookup saw (#152).
    row = {
        "event": "station_connection",
        "phase": "connect",
        "status": "error",
        "reason": "device_request_timeout",
        "model": "T8410",
        "stage": "lookup",
        "inventory_address": True,
        "lookup_rounds": 3,
        "lookup_broadcast_targets": 2,
        "lookup_broadcast_enabled": True,
        "lookup_send_errors": 0,
        "lookup_datagrams": 4,
        "lookup_other_headers": 1,
        "lookup_own_replies": 1,
        "lookup_own_round": 2,
        "lookup_account_replies": 1,
        "lookup_foreign_replies": 1,
        "lookup_near_replies": 0,
        "lookup_inventory_reply": "account",
        "inventory_address_on_subnet": False,
        "inventory_address_shared": True,
    }
    assert _fields(row) == row
    edges = {
        "lookup_rounds": 99,
        "lookup_broadcast_targets": 16,
        "lookup_own_round": 99,
        **dict.fromkeys(_LOOKUP_COUNTS, 999),
    }
    assert _fields({**row, **edges}) == {**row, **edges}
    for reply in ("none", "own", "account", "foreign", "near"):
        assert _fields({**row, "lookup_inventory_reply": reply}) == {
            **row,
            "lookup_inventory_reply": reply,
        }
    integers = [-1, 1.0, "3", True, None, [1], {"value": 1}]
    hostile = {
        "lookup_rounds": [100, *integers],
        "lookup_broadcast_targets": [17, *integers],
        "lookup_own_round": [100, *integers],
        **{key: [1000, 2**53, *integers] for key in _LOOKUP_COUNTS},
        **{
            key: [1, 0, "true", "PRIVATE", None, [True]]
            for key in (
                "lookup_broadcast_enabled",
                "inventory_address_on_subnet",
                "inventory_address_shared",
            )
        },
        "lookup_inventory_reply": ["NONE", "own ", "PRIVATE_192.168.1.2", 1, None],
    }
    for key, values in hostile.items():
        for value in values:
            assert _fields({**row, key: value}) == {**row, key: None}, (key, value)
    # An older bridge sends none of them, and none are added.
    stage_only = {
        key: value
        for key, value in row.items()
        if not key.startswith(("lookup_", "inventory_address_"))
    }
    assert _fields(stage_only) == stage_only
    # The observation never arrives as an object, and unknown lookup keys are dropped.
    result = support_report(
        {
            "schema": 2,
            "generated_at": STAMP,
            "last_discovery": [],
            "recent_events": [
                {
                    **row,
                    "lookup": {"did": "PRIVATE_DID", "address": "192.168.1.2"},
                    "lookup_did": "PRIVATE_DID",
                    "lookup_address": "192.168.1.2",
                }
            ],
        }
    )
    assert result["recent_events"] == [row]
    assert "PRIVATE" not in json.dumps(result)
    assert "192.168" not in json.dumps(result)


# Recording query rows of bridge 0.8.39 (#152), shared with the bridge tests.
_RECORDING_QUERIES = json.loads(
    (Path(__file__).parent / "fixtures" / "recording-query.json").read_text()
)["rows"]
_QUERY_CODES = "ack_code query_result_code unhandled_result_code result_code".split()
_QUERY_ROWS = (
    "query_rows rows_own rows_other_device rows_station_mismatch "
    "rows_invalid_time rows_other_day rows_cipher_id "
    "preview_only_path preview_only_account preview_only_storage "
    "preview_only_locked preview_only_key"
).split()


@pytest.mark.parametrize("name", sorted(_RECORDING_QUERIES))
def test_recording_query_rows_survive_download_unchanged(name):
    row = {
        "diagnostic": "discovery",
        "schema": 2,
        "timestamp": STAMP,
        **_RECORDING_QUERIES[name],
    }
    result = support_report({"schema": 2, "last_discovery": [], "recent_events": [row]})
    assert result["recent_events"] == [row]


def test_recording_query_fields_keep_their_bounds_and_drop_hostile_values():
    row = _RECORDING_QUERIES["connect_failed"]
    highs = {
        "elapsed_ms": 3600000,
        "pages": 4,
        "history_pages": 200,
        "query_limit": 10000,
        "unhandled_replies": 99,
        "returned": 599,
        **dict.fromkeys(_QUERY_CODES, 999999),
        **dict.fromkeys(_QUERY_ROWS, 10000),
    }
    lows = {
        "elapsed_ms": 0,
        "pages": 0,
        "history_pages": 0,
        "query_limit": 0,
        "unhandled_replies": 0,
        "returned": 100,
        **dict.fromkeys(_QUERY_CODES, -999999),
        **dict.fromkeys(_QUERY_ROWS, 0),
    }
    for edges in (highs, lows):
        assert _fields({**row, **edges}) == {**row, **edges}
    for key, values in {
        "query": ["list", "calendar", "thumbnail", "download", "probe", "delete"],
        "owner": ["standalone", "station"],
        "status": ["completed", "error"],
        "query_stage": ["admission", "connect", "query", "validate", "transfer"],
        "unhandled_reason": ["unknown_cmd", "parse_error"],
    }.items():
        for value in values:
            assert _fields({**row, key: value}) == {**row, key: value}
    integers = [1.0, "3", True, None, [1], {"value": 1}]
    hostile = {
        "elapsed_ms": [-1, 3600001, *integers],
        "pages": [-1, 5, *integers],
        "history_pages": [-1, 201, *integers],
        "query_limit": [-1, 10001, *integers],
        "unhandled_replies": [-1, 100, *integers],
        "returned": [99, 600, *integers],
        **{key: [-1000000, 1000000, 2**53, *integers] for key in _QUERY_CODES},
        **{key: [-1, 10001, *integers] for key in _QUERY_ROWS},
        "session_open": [1, 0, "true", "PRIVATE", None],
        "query_answered": [1, 0, "false", "PRIVATE", None],
        "query": [
            "LIST",
            "list ",
            "history",
            "PROBE",
            "probe ",
            "DELETE",
            "PRIVATE",
            1,
            None,
        ],
        "owner": ["homebase", "camera", "PRIVATE_T8410", 1, None],
        "status": ["failed", "Completed", "PRIVATE", 1, None],
        "query_stage": ["download", "lookup", "PRIVATE", 1, None],
        "unhandled_reason": ["unknown", "parse error", "PRIVATE", 1, None],
        "reason": ["PRIVATE_TOKEN", "history rejected", "/data/x", 1, None],
        "model": ["T8410\nPRIVATE", "PRIVATE_SERIAL"],
    }
    for key, values in hostile.items():
        expected = "unavailable" if key == "model" else None
        for value in values:
            assert _fields({**row, key: value}) == {**row, key: expected}, (key, value)
    # Other rows keep the two-minute elapsed bound of a cloud request.
    cloud = {"event": "cloud", "operation": "login", "elapsed_ms": 120000}
    assert _fields(cloud) == cloud
    for value in (120001, 3600000):
        assert _fields({**cloud, "elapsed_ms": value})["elapsed_ms"] is None
    assert _fields({**row, "event": ["recording_query"]})["elapsed_ms"] == 20012


def test_download_transfer_fields_keep_their_bounds_and_drop_hostile_values():
    # Bridge 0.8.57 with client 0.31.12 names a download's camera and what its
    # transfer saw (#403).
    row = _RECORDING_QUERIES["download_accepted_silent"]
    times = (
        "transfer_result_ms transfer_announced_ms transfer_started_ms transfer_ended_ms"
    ).split()
    highs = {
        "camera_ref": 99,
        "storage_type": 99,
        "transfer_result_code": 999999,
        "transfer_announced_bytes": 4294967295,
        **dict.fromkeys(times, 3600000),
    }
    lows = {
        "camera_ref": 1,
        "storage_type": 0,
        "transfer_result_code": -999999,
        "transfer_announced_bytes": 0,
        **dict.fromkeys(times, 0),
    }
    for edges in (highs, lows, dict.fromkeys(highs)):
        assert _fields({**row, **edges}) == {**row, **edges}
    integers = [1.0, "3", True, [1], {"value": 1}]
    hostile = {
        "camera_ref": [0, 100, *integers],
        "storage_type": [-1, 100, *integers],
        "transfer_result_code": [-1000000, 1000000, *integers],
        "transfer_announced_bytes": [-1, 2**32, *integers],
        **{key: [-1, 3600001, *integers] for key in times},
    }
    for key, values in hostile.items():
        for value in values:
            assert _fields({**row, key: value}) == {**row, key: None}, (key, value)
    for value in ("PRIVATE_SERIAL", "T8224\nPRIVATE", None, 1):
        assert _fields({**row, "camera_model": value})["camera_model"] == "unavailable"
    # What reached the session during the download, client 0.31.12-beta.3.
    counts = (
        "transfer_binary_datagrams transfer_video_datagrams transfer_stale_datagrams "
        "transfer_queued_datagrams transfer_idle_datagrams transfer_unframed_datagrams "
        "transfer_message_headers transfer_binary_messages transfer_video_frames"
    ).split()
    for key, high in (
        *((key, 99999) for key in counts),
        ("transfer_other_command", 65535),
        ("transfer_sign_code", 255),
    ):
        for value in (0, high):
            assert _fields({**row, key: value})[key] == value, (key, value)
        for value in (-1, high + 1, *integers):
            assert _fields({**row, key: value})[key] is None, (key, value)
    discarded = _RECORDING_QUERIES["download_discarded"]
    assert _fields(discarded) == discarded
    for key in ("transfer_finished_before_start", "transfer_channel_moved"):
        for value in (True, False):
            assert _fields({**row, key: value})[key] is value
        for value in (1, 0, "true", "PRIVATE", None):
            assert _fields({**row, key: value})[key] is None
    key = "transfer_discarded"
    for value in ("key_undecryptable", "key_missing"):
        assert _fields({**row, key: value})[key] == value
    for value in ("KEY_MISSING", "PRIVATE", 1, True):
        assert _fields({**row, key: value})[key] is None


def test_recording_query_history_pages_of_an_older_bridge_stay_absent():
    # Bridge 0.8.55 adds history_pages (#380). An older bridge's row has none,
    # and the download adds none.
    row = {
        key: value
        for key, value in _RECORDING_QUERIES["completed_with_rows"].items()
        if key != "history_pages"
    }
    assert _fields(row) == row
    assert "history_pages" not in _fields(row)
    paged = _RECORDING_QUERIES["paged_day"]
    assert _fields(paged) == paged
    assert (paged["history_pages"], paged["query_limit"]) == (3, 50)


def test_recording_query_download_contains_no_identifiers_or_reply_text():
    row = _RECORDING_QUERIES["completed_with_rows"]
    private = {
        "serial": "PRIVATE_SERIAL",
        "device_sn": "PRIVATE_SERIAL",
        "station_sn": "PRIVATE_SERIAL",
        "did": "PRIVATE_DID",
        "cipher_id": 7,
        "path": "/PRIVATE/recording.mp4",
        "payload": '{"mIntRet":-6006,"PRIVATE":1}',
        "recordings": [{"device_sn": "PRIVATE_SERIAL", "start_time": "PRIVATE"}],
        "pages_detail": [{"ack": "PRIVATE"}],
        "lookup": {"address": "192.168.1.2"},
        "date": "2026-10-15",
    }
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [
                {**row, **private},
                {**row, "event": "recording_query\n", "serial": "PRIVATE_SERIAL"},
                {**row, "event": "RECORDING_QUERY"},
            ],
        }
    )
    assert result["recent_events"] == [row]
    text = json.dumps(result)
    for value in ("PRIVATE", "192.168", "2026-10-15", "mIntRet", "-6006"):
        assert value not in text


async def test_recording_query_rows_reach_the_download_without_a_finding(hass):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    events = list(_RECORDING_QUERIES.values())
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(
            return_value={"schema": 2, "last_discovery": [], "recent_events": events}
        ),
    ):
        result = await async_get_config_entry_diagnostics(hass, entry)
    assert result["support"]["recent_events"] == events
    assert "recording_query" not in json.dumps(result["assessment"])
    assert "PRIVATE" not in json.dumps(result)


def test_unhyphenated_catalogue_codes_survive_download_but_serials_never():
    # Issue #149: a rejected Indoor Cam row showed only "unavailable".
    for model in ("T8410C", "T8160-C", "T8W11C", "T8419N", "T8410AB", "T8410ABC"):
        row = {"event": "issue", "model": model, "parent_model": model}
        assert _fields(row) == row
        assert audio_report({"owner_model": model})["owner_model"] == model
    for model in (
        "T8410ABCD",
        "T8224-ABC",
        "T8224A-B",
        "T8410c",
        "t8410C",
        "T8410PRIVATE0001",
        "T8410C ",
        " T8410C",
        "T8410C\n",
        "T84 10C",
        "",
        None,
        8410,
    ):
        fields = _fields({"event": "issue", "model": model, "parent_model": model})
        assert fields["model"] == "unavailable"
        assert fields["parent_model"] == "unavailable"
        assert audio_report({"owner_model": model})["owner_model"] == "unavailable"


def test_standalone_descriptor_and_transport_survive_download_as_booleans_only():
    row = {
        "event": "device",
        "ref": 3,
        "relationship": "standalone",
        "relationship_transport": "experimental",
        "descriptor": {
            "did": True,
            "license": "PRIVATE",
            "admin_user": False,
            "lan_address": 1,
            "p2p_did": "PRIVATE",
        },
    }
    result = support_report(
        {
            "schema": 2,
            "generated_at": STAMP,
            "last_discovery": [row],
            "recent_events": [],
        }
    )
    (projected,) = result["last_discovery"]
    assert projected["relationship_transport"] == "experimental"
    assert projected["descriptor"] == {
        "did": True,
        "license": None,
        "admin_user": False,
        "lan_address": None,
    }
    assert "PRIVATE" not in json.dumps(result)
    other = _fields(
        {**row, "relationship_transport": "legacy", "descriptor": "PRIVATE"}
    )
    assert other["relationship_transport"] is None
    assert "descriptor" not in other


def test_experimental_standalone_survives_download_only_as_a_strict_boolean():
    # Issue #154: the option state a bridge 0.8.37 summary carries.
    for value in (True, False):
        row = {"event": "summary", "experimental_standalone": value}
        assert _fields(row)["experimental_standalone"] is value
    for value in ("true", 1, 0, None, "PRIVATE", {}, []):
        row = {"event": "summary", "experimental_standalone": value}
        assert _fields(row)["experimental_standalone"] is None
    assert "experimental_standalone" not in _fields({"event": "summary"})


def test_standalone_recording_probe_survives_download_only_as_a_strict_boolean():
    # Issue #178: the probe option state a bridge 0.8.39 summary carries.
    for value in (True, False):
        row = {"event": "summary", "standalone_recording_probe": value}
        assert _fields(row)["standalone_recording_probe"] is value
    for value in ("true", 1, 0, 1.0, None, "PRIVATE", {}, []):
        row = {"event": "summary", "standalone_recording_probe": value}
        assert _fields(row)["standalone_recording_probe"] is None
    assert "standalone_recording_probe" not in _fields({"event": "summary"})


def test_standalone_recording_probe_rows_keep_their_outcome_and_no_identifiers():
    # Issue #178: a probe record names only the query, never the probe's day,
    # serial, path or reply. Its answer is either a page or silence.
    empty, silent = (
        _RECORDING_QUERIES[name] for name in ("probe_empty_page", "probe_silent")
    )
    assert (empty["query"], silent["query"]) == ("probe", "probe")
    assert (empty["returned"], silent["returned"]) == (None, None)
    private = {
        "start_date": "20261016",
        "end_date": "20261017",
        "device_sn": "PRIVATE_SERIAL",
        "account_id": "PRIVATE_ACCOUNT",
        "storage_path": "/PRIVATE/clip.mp4",
        "payload": '{"cmd":10017,"mIntRet":0,"PRIVATE":1}',
    }
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [{**empty, **private}, {**silent, **private}],
        }
    )
    assert result["recent_events"] == [empty, silent]
    text = json.dumps(result)
    for value in ("PRIVATE", "20261016", "20261017", "10017", "mIntRet"):
        assert value not in text


def _bridge_0837_report():
    """A mixed bridge 0.8.37 report with the option on and a standalone T8410C."""
    unsupported = {
        "available": False,
        "status": "unsupported",
        "reason": "standalone_transport_unverified",
    }
    experimental = {"available": True, "status": "experimental", "reason": None}

    def record(**row):
        return {"diagnostic": "discovery", "schema": 2, "timestamp": STAMP, **row}

    def standalone(ref, model, media, **row):
        return record(
            event="device",
            ref=ref,
            kind="camera",
            model=model,
            firmware="3.3.4.4",
            hardware="1",
            availability=None,
            relationship="standalone",
            descriptor={"did": True, "license": True, "admin_user": True},
            owner_ref=ref,
            station_status="not_applicable",
            station_connected=None,
            media={"snapshot": media, "live": media, "recordings": media},
            report=1,
            **row,
        )

    return {
        "schema": 2,
        "generated_at": STAMP,
        "last_discovery": [
            record(
                event="summary",
                software={"bridge": "0.8.37", "library": "0.29.2", "node": "24.21.0"},
                outcome="accepted",
                inventory_available=True,
                scope="public_discovery_result",
                cameras=2,
                stations=1,
                issues=1,
                truncated=False,
                baseline="absent",
                experimental_standalone=True,
                experimental_models=["PRIVATE"],
                report=1,
                unchanged=False,
            ),
            record(
                event="device",
                ref=1,
                kind="station",
                model="T8030",
                relationship="station",
                owner_ref=1,
                owner_status="connected",
                station_status="connected",
                station_connected=True,
                report=1,
            ),
            standalone(
                2,
                "T84A1",
                experimental,
                relationship_reason=None,
                relationship_transport="experimental",
                owner_status="connected",
                owner_connected=True,
            ),
            standalone(
                3,
                "T8410C",
                unsupported,
                relationship_reason="standalone_transport_unverified",
                relationship_transport=None,
                owner_status="not_applicable",
                owner_connected=None,
                name="PRIVATE",
            ),
            record(
                event="issue",
                inventory_row=4,
                code="standalone_transport_unverified",
                device_ref=3,
                model="unavailable",
                parent_status="none",
                report=1,
            ),
            record(event="end", report=1, rows=4),
        ],
        "recent_events": [],
    }


def test_full_bridge_0837_report_keeps_the_option_state_and_nothing_unknown():
    result = support_report(_bridge_0837_report())
    summary = result["last_discovery"][0]
    assert summary["event"] == "summary"
    assert summary["experimental_standalone"] is True
    assert "experimental_models" not in summary
    assert all(
        "experimental_standalone" not in row for row in result["last_discovery"][1:]
    )
    assert "PRIVATE" not in json.dumps(result)


async def test_download_names_a_standalone_model_the_library_did_not_admit(hass):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(return_value=_bridge_0837_report()),
    ):
        result = await async_get_config_entry_diagnostics(hass, entry)
    assert result["support"]["last_discovery"][0]["experimental_standalone"] is True
    (finding,) = [
        f
        for f in result["assessment"]["findings"]
        if f["stage"] == "standalone_admission"
    ]
    assert "model code T8410C" in finding["observation"]
    assert finding["evidence"] == "support.last_discovery"
    assert "PRIVATE" not in json.dumps(result)


# Issue #185: the bridge's standalone push counts, numbers only.
_PUSHES = {
    "arrived": 5,
    "admitted": 2,
    "refused": {
        "events_not_enabled": 0,
        "owner_unavailable": 0,
        "serial_mismatch": 1,
        "type_mismatch": 1,
        "unsupported_event": 1,
    },
    "sources": {"cloud": 4, "local": 1},
    "event_codes": [
        {"code": 3101, "count": 1},
        {"code": 3102, "count": 1},
        {"code": 3105, "count": 2},
        {"code": "none", "count": 1},
    ],
    "push_types": [{"code": 18, "count": 1}, {"code": 151, "count": 4}],
}


def test_standalone_pushes_survive_download_unchanged():
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "standalone_pushes": _PUSHES,
        }
    )
    assert result["standalone_pushes"] == _PUSHES


@pytest.mark.parametrize("value", [None, "PRIVATE_SERIAL", 5, [], True])
def test_standalone_pushes_are_null_without_a_client_or_an_old_bridge(value):
    report = {"schema": 2, "last_discovery": [], "recent_events": []}
    assert support_report(report)["standalone_pushes"] is None
    report["standalone_pushes"] = value
    assert support_report(report)["standalone_pushes"] is None


def test_standalone_pushes_keep_bounded_integers_and_no_identifiers():
    hostile = {
        "arrived": 2**31,
        "admitted": True,
        "serial": "PRIVATE_SERIAL",
        "address": "192.168.1.20",
        "image": "data:image/jpeg;base64,PRIVATE",
        "refused": {
            "events_not_enabled": -1,
            "owner_unavailable": 1.0,
            "serial_mismatch": "1",
            "type_mismatch": None,
            "unsupported_event": 2**31 - 1,
            "PRIVATE_SERIAL": 3,
        },
        "sources": ["PRIVATE_SERIAL", 1],
        "event_codes": [
            {"code": 0, "count": 1},
            {"code": 99999, "count": 0},
            {"code": 100000, "count": 1},
            {"code": -1, "count": 1},
            {"code": "3101", "count": 1},
            {"code": "PRIVATE_SERIAL", "count": 1},
            {"code": True, "count": 1},
            {"code": 3101.0, "count": 1},
            {"code": ["none"], "count": 1},
            {"code": 3102, "count": 2**31},
            {"code": 3103, "count": False},
            {"code": "other", "count": 2, "serial": "PRIVATE_SERIAL"},
            "PRIVATE_SERIAL",
        ],
        "push_types": {"151": 4},
    }
    result = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "standalone_pushes": hostile,
        }
    )["standalone_pushes"]
    assert result == {
        "refused": {"unsupported_event": 2**31 - 1},
        "sources": {},
        "event_codes": [
            {"code": 0, "count": 1},
            {"code": 99999, "count": 0},
            {"code": "other", "count": 2},
        ],
        "push_types": [],
    }
    text = json.dumps(result)
    for value in ("PRIVATE", "192.168", "base64", "serial", "address", "image"):
        assert value not in text.replace("serial_mismatch", "")
    # At most 18 rows reach the download, 16 numeric codes plus none and other.
    many = [{"code": code, "count": 1} for code in range(40)]
    rows = support_report(
        {
            "schema": 2,
            "last_discovery": [],
            "recent_events": [],
            "standalone_pushes": {**_PUSHES, "event_codes": many},
        }
    )["standalone_pushes"]["event_codes"]
    assert len(rows) == 18


async def test_download_keeps_standalone_pushes_from_the_bridge(hass):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(
            return_value={
                **_bridge_0837_report(),
                "standalone_pushes": {**_PUSHES, "serial": "PRIVATE_SERIAL"},
            }
        ),
    ):
        result = await async_get_config_entry_diagnostics(hass, entry)
    assert result["support"]["standalone_pushes"] == _PUSHES
    assert "PRIVATE" not in json.dumps(result)


# Issue #293: how the client refreshes snapshots from latest event rows, by model.
_SNAPSHOT = json.loads(
    (
        Path(__file__).parent / "fixtures" / "snapshot-refresh-diagnostics.json"
    ).read_text()
)["support"]


def _with_snapshot(value):
    return {
        "schema": 2,
        "last_discovery": [],
        "recent_events": [],
        "snapshot_refresh": value,
    }


def test_snapshot_refresh_survives_download_unchanged():
    assert support_report(_with_snapshot(_SNAPSHOT))["snapshot_refresh"] == _SNAPSHOT


@pytest.mark.parametrize("value", [None, "PRIVATE_SERIAL", 5, [], True])
def test_snapshot_refresh_is_null_without_a_client_or_an_old_bridge(value):
    report = {"schema": 2, "last_discovery": [], "recent_events": []}
    assert support_report(report)["snapshot_refresh"] is None
    assert support_report(_with_snapshot(value))["snapshot_refresh"] is None


def test_snapshot_refresh_keeps_models_enums_and_counts_only():
    hostile = {
        "replies": {"push": 2**31, "request": True, "connect": 1, "failed": -1},
        "serial": "PRIVATE_SERIAL",
        "path": "/PRIVATE/path.jpg",
        "rows": [
            {"model": "T8404", "trigger": "push", "outcome": "path_absent", "count": 2},
            {
                "model": "PRIVATE_SERIAL",
                "trigger": "push",
                "outcome": "no_row",
                "count": 1,
            },
            {"model": "other", "trigger": "connect", "outcome": "no_path", "count": 1},
            {"model": "T8404", "trigger": "later", "outcome": "no_row", "count": 1},
            {"model": "T8404", "trigger": "push", "outcome": "/PRIVATE", "count": 1},
            {"model": "T8404", "trigger": "push", "outcome": "no_row", "count": 0},
            {"model": "T8404", "trigger": "push", "outcome": "no_row", "count": 1.0},
            {
                "model": "T8404",
                "trigger": "push",
                "outcome": "no_row",
                "count": 1,
                "path": "/PRIVATE/path.jpg",
            },
            "PRIVATE_SERIAL",
        ],
        "event_counts": [
            {"model": "T8404", "trigger": "push", "change": "increased", "count": 3},
            {"model": "T8404", "trigger": "push", "change": "PRIVATE", "count": 3},
        ],
        "downloads": [
            {"model": "T8404", "outcome": "no_reply", "count": 1},
            {"model": "T8404", "outcome": "kept", "count": 2**31},
            {"model": "T8404", "trigger": "push", "outcome": "kept", "count": 1},
        ],
    }
    result = support_report(_with_snapshot(hostile))["snapshot_refresh"]
    assert result == {
        "replies": {"connect": 1},
        "rows": [
            {"model": "T8404", "trigger": "push", "outcome": "path_absent", "count": 2},
            {
                "model": "unavailable",
                "trigger": "push",
                "outcome": "no_row",
                "count": 1,
            },
            {"model": "other", "trigger": "connect", "outcome": "no_path", "count": 1},
            {"model": "T8404", "trigger": "push", "outcome": "no_row", "count": 1},
        ],
        "event_counts": [
            {"model": "T8404", "trigger": "push", "change": "increased", "count": 3}
        ],
        "downloads": [
            {"model": "T8404", "outcome": "no_reply", "count": 1},
            {"model": "T8404", "outcome": "kept", "count": 1},
        ],
    }
    assert "PRIVATE" not in json.dumps(result)
    many = [
        {"model": "T8404", "trigger": "push", "outcome": "no_row", "count": n}
        for n in range(1, 200)
    ]
    rows = support_report(_with_snapshot({**_SNAPSHOT, "rows": many}))
    assert len(rows["snapshot_refresh"]["rows"]) == 96


async def test_download_keeps_snapshot_refresh_from_the_bridge(hass):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    with patch(
        "custom_components.eufy_viewer.api.BridgeClient.request",
        AsyncMock(
            return_value={
                **_bridge_0837_report(),
                "snapshot_refresh": {**_SNAPSHOT, "serial": "PRIVATE_SERIAL"},
            }
        ),
    ):
        result = await async_get_config_entry_diagnostics(hass, entry)
    assert result["support"]["snapshot_refresh"] == _SNAPSHOT
    assert "PRIVATE" not in json.dumps(result)


async def test_download_camera_rows_carry_the_bound_the_relay_follows(hass):
    """Each camera row says its live bound, never a serial or a name (#381)."""
    entry = MockConfigEntry(domain=DOMAIN, unique_id="PRIVATE", data=DATA)
    entry.add_to_hass(hass)
    camera = STATE["cameras"][0]
    state = BridgeState.parse(
        {
            **STATE,
            "live_max_seconds_mains": 1800,
            "cameras": [
                {**camera, "serial": "PRIVATE_LISTED", "live_max_seconds": 300},
                {**camera, "serial": "PRIVATE_BATTERY", "name": "PRIVATE_NAME"},
                {**camera, "serial": "PRIVATE_MAINS", "battery": None},
            ],
        }
    )
    entry.runtime_data = SimpleNamespace(
        api=SimpleNamespace(request=AsyncMock(side_effect=BridgeError("down"))),
        data=state,
        live_diagnostics=[],
        viewers={},
        last_update_success=True,
        recording_diagnostics=SimpleNamespace(
            report=lambda: {"schema": 1, "attempts": [], "expired": 0}
        ),
    )
    result = await async_get_config_entry_diagnostics(hass, entry)
    assert [
        (row["has_battery"], row["live_bound_seconds"]) for row in result["cameras"]
    ] == [(True, 300), (True, 120), (False, 1800)]
    assert "PRIVATE" not in json.dumps(result["cameras"])


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ({"listed": 3, "matched": 1}, {"listed": 3, "matched": 1}),
        ({"listed": 0, "matched": 0}, {"listed": 0, "matched": 0}),
        ({"listed": 100, "matched": 100}, {"listed": 100, "matched": 100}),
        ({"listed": 2, "matched": 3}, {"listed": 2, "matched": None}),
        ({"listed": 101, "matched": 1}, {"listed": None, "matched": 1}),
        ({"listed": True, "matched": False}, {"listed": None, "matched": None}),
        ({"listed": "3", "matched": 1.0}, {"listed": None, "matched": None}),
        ({"listed": -1, "matched": 101}, {"listed": None, "matched": None}),
        ({"serials": ["PRIVATE"]}, {"listed": None, "matched": None}),
        (None, None),
        ([3, 1], None),
        ("PRIVATE", None),
    ],
)
def test_live_limit_camera_counts_are_bounded_numbers(raw, expected):
    """The download keeps the listed and matched counts only (#381)."""
    report = {"schema": 2, "last_discovery": [], "recent_events": []}
    assert support_report(report)["live_max_seconds_cameras"] is None
    result = support_report({**report, "live_max_seconds_cameras": raw})
    assert result["live_max_seconds_cameras"] == expected
    assert "PRIVATE" not in json.dumps(result)


def test_inventory_only_station_diagnostics_are_bounded():
    report = _bridge_0837_report()
    issue = report["last_discovery"][-2]
    issue.update(parent_inventory_row=0, station_transport="unsupported")
    row = support_report(report)["last_discovery"][-2]
    assert row["parent_inventory_row"] == 0
    assert row["station_transport"] == "unsupported"
    issue.update(parent_inventory_row=99, station_transport="PRIVATE")
    row = support_report(report)["last_discovery"][-2]
    assert row.get("parent_inventory_row") is None
    assert "PRIVATE" not in json.dumps(row)


def test_homebase2_switch_reports_allow_only_bounded_channels_and_values():
    key = "homebase2_switch_reports"
    base = {"schema": 2, "last_discovery": [], "recent_events": []}
    assert support_report(base)[key] is None
    refresh = "homebase2_switch_refresh"
    assert support_report({**base, refresh: "busy"})[refresh] == "busy"
    assert refresh not in support_report({**base, refresh: "PRIVATE"})
    row = {
        "owner_ref": 1,
        "status": "observed",
        "refresh": "failed",
        "received_at_ms": 123456,
        "channel": 0,
        "sample": 3,
        "99904": 0,
        "1035": 1,
        "2001": "other",
    }
    raw = [
        {**row, "serial": "PRIVATE", "1234": "PRIVATE"},
        None,
        {**row, "channel": 255},
        {**row, "sample": False},
        {**row, "owner_ref": "PRIVATE"},
        {**row, "received_at_ms": False},
        {**row, "refresh": "PRIVATE"},
        {**row, "status": "PRIVATE"},
        {**row, "channel": 2, "99904": True, "1035": "PRIVATE"},
    ]
    assert support_report({**base, key: raw})[key] == [
        row,
        {**row, "channel": 2, "99904": None, "1035": None},
    ]
    assert len(support_report({**base, key: [row] * 300})[key]) == 255
    for status in ("no_camera", "not_loaded"):
        only = support_report(
            {**base, key: [{**row, "status": status, "refresh": "busy"}]}
        )[key][0]
        assert only["status"] == status and only["refresh"] == "busy"
        assert only["channel"] is None and only["99904"] is None
