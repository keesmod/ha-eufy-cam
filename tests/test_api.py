"""Protocol validation and bounded snapshot requests."""

import copy

import pytest
from aiohttp import ClientSession, web

from custom_components.eufy_viewer.api import (
    BridgeClient,
    BridgeError,
    BridgeState,
    normalize_url,
)
from custom_components.eufy_viewer.recording_file import RecordingFile

from .conftest import STATE
from .test_accessories import _legacy_parser


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "https://user:password@host",
        "http://host/path",
        "http://host?token=x",
        "http://host/#fragment",
        "ws://host",
        "https://",
    ],
)
def test_reject_endpoint(url):
    with pytest.raises(BridgeError):
        normalize_url(url)


def test_protocol():
    assert BridgeState.parse(STATE).cameras["CAM123"].battery == 72
    for data in ({}, {**STATE, "protocol": 2}, {**STATE, "auth": "fake"}):
        with pytest.raises(BridgeError):
            BridgeState.parse(data)
    for field, value in [
        ("serial", "../../secret"),
        ("battery", 101),
        ("name", []),
        ("snapshot_received_at", 123),
    ]:
        data = copy.deepcopy(STATE)
        data["cameras"][0][field] = value
        with pytest.raises(BridgeError):
            BridgeState.parse(data)


async def test_snapshot_never_starts_camera(aiohttp_server, socket_enabled):
    calls = []

    async def cached(request):
        calls.append(request.path)
        assert request.headers["Authorization"] == "Bearer test"
        return web.Response(body=b"\xff\xd8\xff\xd9", content_type="image/jpeg")

    app = web.Application()
    app.router.add_get("/v1/snapshot/CAM123", cached)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        assert await api.snapshot("CAM123") == b"\xff\xd8\xff\xd9"
    assert calls == ["/v1/snapshot/CAM123"]


async def test_fragmented_http_and_auth_errors(aiohttp_server, socket_enabled):
    import json

    from custom_components.eufy_viewer.api import BridgeAuthError

    mode = "state"

    async def route(request):
        if mode == "unauthorized":
            return web.Response(status=401)
        if mode == "redirect":
            return web.Response(status=302, headers={"Location": "/unexpected"})
        if mode == "invalid":
            return web.Response(body=b"invalid")
        if mode == "oversized":
            return web.Response(body=b"x" * 1_048_577)
        if mode == "no_snapshot":
            return web.Response(status=404)
        if mode == "bad_image":
            return web.Response(body=b"html", content_type="text/html")
        if mode == "big_image":
            return web.Response(body=b"x" * 5_000_001, content_type="image/jpeg")
        if mode == "login":
            return web.json_response({"state": "connected"})
        if mode == "bad_login":
            return web.json_response([])
        response = web.StreamResponse(headers={"Content-Type": "application/json"})
        await response.prepare(request)
        raw = json.dumps(STATE).encode()
        for part in (raw[:10], raw[10:50], raw[50:]):
            await response.write(part)
        await response.write_eof()
        return response

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", route)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        assert (await api.state()).bridge_id == "bridge-123"
        for mode in ("unauthorized", "redirect", "invalid", "oversized"):
            with pytest.raises(
                BridgeAuthError if mode == "unauthorized" else BridgeError
            ):
                await api.state()
        mode = "login"
        assert await api.login({"verifyCode": "123456"}) == {"state": "connected"}
        mode = "bad_login"
        with pytest.raises(BridgeError):
            await api.login({})
        mode = "no_snapshot"
        assert await api.snapshot("CAM123") is None
        for response_mode in ("bad_image", "big_image"):
            mode = response_mode
            with pytest.raises(BridgeError):
                await api.snapshot("CAM123")


async def test_login_refusal_codes(aiohttp_server, socket_enabled):
    """Issue #327: only the allowlisted login refusal keeps its code."""
    from custom_components.eufy_viewer.api import BridgeLoginError

    reply = web.json_response({"error": "camera_inventory_empty"}, status=409)

    async def login(request):
        return reply

    app = web.Application()
    app.router.add_post("/v1/login", login)
    app.router.add_get("/v1/state", login)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        with pytest.raises(BridgeLoginError) as error:
            await api.login({"username": "u", "password": "p", "country": "NL"})
        assert (error.value.code, error.value.status) == (
            "camera_inventory_empty",
            409,
        )
        for body, status in (
            ({"error": "camera_inventory_empty"}, 400),
            ({"error": "camera_inventory_empty"}, 500),
            ({"error": "expected_devices_missing"}, 409),
            ({"error": "bridge_busy"}, 409),
            ({"error": ["camera_inventory_empty"]}, 409),
            (["camera_inventory_empty"], 409),
        ):
            reply = web.json_response(body, status=status)
            with pytest.raises(BridgeError) as error:
                await api.login({})
            assert not isinstance(error.value, BridgeLoginError), (body, status)
        reply = web.Response(status=409, body=b"not json")
        with pytest.raises(BridgeError) as error:
            await api.login({})
        assert not isinstance(error.value, BridgeLoginError)
        # The code is a login refusal only on the login route.
        reply = web.json_response({"error": "camera_inventory_empty"}, status=409)
        with pytest.raises(BridgeError) as error:
            await api.state()
        assert not isinstance(error.value, BridgeLoginError)


async def test_local_websocket_protocol(aiohttp_server, socket_enabled):
    from custom_components.eufy_viewer.api import BridgeAuthError

    mode = "normal"

    async def route(request):
        if mode == "401":
            return web.Response(status=401)
        if mode == "403":
            return web.Response(status=403)
        socket = web.WebSocketResponse()
        await socket.prepare(request)
        await socket.send_json(STATE)
        await socket.close()
        return socket

    app = web.Application()
    app.router.add_get("/v1/events", route)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        async with await api.websocket("/v1/events") as socket:
            assert (await socket.receive_json())["protocol"] == 1
        for mode in ("401", "403"):
            with pytest.raises(BridgeAuthError if mode == "401" else BridgeError):
                await api.websocket("/v1/events")


async def test_recording_media_type_auth_and_redirect_boundary(
    aiohttp_server, socket_enabled
):
    mode = "video"
    formats = []

    async def route(request):
        formats.append(request.query.get("format"))
        assert request.headers["Authorization"] == "Bearer test"
        if mode == "redirect":
            return web.Response(
                status=302, headers={"Location": "http://example.invalid"}
            )
        if mode == "html":
            return web.Response(body=b"not video", content_type="text/html")
        return web.Response(body=b"finite clip", content_type="video/mp4")

    app = web.Application()
    app.router.add_get("/v1/recordings/CAM123/abc/video", route)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        target = RecordingFile()
        await target.open()
        try:
            await api.recording_media("CAM123", "abc", target=target)
            assert await target.read(0, target.size) == b"finite clip"
            await api.recording_media(
                "CAM123", "abc", target=target, output_format="native"
            )
        finally:
            target.close()
        assert formats == [None, "native"]
        for response_mode in ("redirect", "html"):
            mode = response_mode
            with pytest.raises(BridgeError):
                await api.recording_media("CAM123", "abc")


@pytest.mark.parametrize(
    "code,status", [("live_stopping", 409), ("secret", 409), ("live_busy", 400)]
)
async def test_recording_errors_allowlist(aiohttp_server, socket_enabled, code, status):
    from custom_components.eufy_viewer.api import BridgeRecordingError

    async def rejected(_request):
        return web.json_response({"error": code}, status=status)

    app = web.Application()
    app.router.add_get("/v1/recordings/{tail:.*}", rejected)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        for action in (
            api.request("GET", "/v1/recordings/CAM123?date=2026-09-06"),
            api.recording_media("CAM123", "a" * 32),
        ):
            with pytest.raises(BridgeError) as error:
                await action
            if code == "live_stopping":
                assert isinstance(error.value, BridgeRecordingError)
                assert error.value.code == code
            else:
                assert not isinstance(error.value, BridgeRecordingError)
                assert "secret" not in str(error.value)


def test_capabilities_are_optional_and_unknown_fields_are_ignored():
    data = copy.deepcopy(STATE)
    data["cameras"][0]["future_optional"] = {"anything": True}
    assert BridgeState.parse(data).cameras["CAM123"].permits("live")
    data["cameras"][0]["capabilities"] = {
        "live": {
            "available": False,
            "status": "future",
            "reason": "standalone_transport_unverified",
            "private_extra": "discard",
        },
        "future_feature": {"anything": True},
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert not camera.permits("live")
    assert camera.permits("snapshot")
    assert (
        camera.capability_reason("live")
        == "Standalone camera transport is not implemented"
    )
    assert camera.capability_reason("snapshot") == "This media operation is unavailable"
    assert camera.capabilities["live"]["status"] == "unknown"
    assert "discard" not in str(camera.capabilities)
    data["cameras"][0]["capabilities"]["live"]["reason"] = "secret upstream detail"
    assert (
        BridgeState.parse(data).cameras["CAM123"].capabilities["live"]["reason"] is None
    )
    for value in ([], {"live": []}, {"live": {"available": "false"}}):
        data["cameras"][0]["capabilities"] = value
        with pytest.raises(BridgeError):
            BridgeState.parse(data)


def test_standalone_recordings_reason_passes_while_live_stays_available():
    # Issue #175: the client refuses recordings, not snapshot or live, on an
    # experimental standalone owner.
    data = copy.deepcopy(STATE)
    data["cameras"][0]["capabilities"] = {
        "snapshot": {"available": True, "status": "experimental", "reason": None},
        "live": {"available": True, "status": "experimental", "reason": None},
        "recordings": {
            "available": False,
            "status": "unsupported",
            "reason": "standalone_recordings_unverified",
        },
    }
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.permits("snapshot")
    assert camera.permits("live")
    assert not camera.permits("recordings")
    assert camera.capabilities["recordings"] == {
        "available": False,
        "status": "unsupported",
        "reason": "standalone_recordings_unverified",
    }
    assert (
        camera.capability_reason("recordings")
        == "Recordings are not available on the standalone camera connection"
    )


@pytest.mark.parametrize(
    "value",
    [
        None,
        "",
        "x" * 257,
        "{",
        "null",
        "[]",
        '{"source": "hevc"}',
        '{"source":"hevc","output":"h264","processing":"nvidia","fallback":true}',
        '{"source":"hevc","output":"h264","processing":"remux","fallback":false}',
        '{"source":"h264","output":"h264","processing":"software","fallback":false}',
        '{"source":"hevc","output":"h264","processing":"unknown","fallback":false}',
        '{"source":[],"output":"h264","processing":"software","fallback":false}',
        '{"source":"hevc","output":"h264","processing":"software","fallback":1}',
    ],
)
def test_recording_metadata_rejects_invalid_or_incoherent_facts(value):
    from custom_components.eufy_viewer.api import recording_media_header

    assert recording_media_header(value) is None


async def test_media_headers_and_auto_parameters(aiohttp_server, socket_enabled):
    import json

    media = {
        "source": "hevc",
        "output": "h264",
        "processing": "software",
        "fallback": True,
    }

    async def route(request):
        assert dict(request.query) == {"format": "auto", "hevc_supported": "true"}
        return web.Response(
            body=b"mp4",
            content_type="video/mp4",
            headers={"X-Eufy-Recording-Media": json.dumps(media)},
        )

    app = web.Application()
    app.router.add_get("/v1/recordings/CAM123/abc/video", route)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        target = RecordingFile()
        await target.open()
        try:
            assert (
                await api.recording_media(
                    "CAM123",
                    "abc",
                    target=target,
                    output_format="auto",
                    hevc_supported=True,
                )
                == media
            )
            assert await target.read(0, target.size) == b"mp4"
        finally:
            target.close()
        with pytest.raises(BridgeError):
            await api.recording_media("CAM123", "abc", output_format="bad")


def test_state_advertises_playback_extension_only_for_exact_version():
    from custom_components.eufy_viewer.api import BridgeState

    for version, supported in [
        (1, True),
        (True, False),
        ("1", False),
        (2, False),
        (None, False),
    ]:
        assert (
            BridgeState.parse(
                {**STATE, "recording_playback": version}
            ).recording_playback
            is supported
        )


def test_state_reports_the_mains_live_bound_and_the_camera_rule():
    """Older bridges cap at 120 s; only a camera without a battery may go longer."""
    default = BridgeState.parse(STATE)
    assert default.live_max_seconds_mains == 120
    assert default.live_bound_seconds("CAM123") == 120
    state = BridgeState.parse({**STATE, "live_max_seconds_mains": 1800})
    assert state.live_max_seconds_mains == 1800
    assert state.live_bound_seconds("CAM123") == 120
    assert state.live_bound_seconds("UNKNOWN") == 120
    mains = copy.deepcopy(STATE)
    mains["cameras"][0]["battery"] = None
    mains["live_max_seconds_mains"] = 1800
    assert BridgeState.parse(mains).live_bound_seconds("CAM123") == 1800
    for value in (119, 3601, True, "1800", 1800.0, None):
        with pytest.raises(BridgeError):
            BridgeState.parse({**STATE, "live_max_seconds_mains": value})


def _camera(**changes):
    return {**STATE["cameras"][0], **changes}


def test_state_parses_each_camera_own_live_bound():
    """Bridge 0.8.55 sends the bound it enforces per camera (#381)."""
    assert BridgeState.parse(STATE).cameras["CAM123"].live_max_seconds is None
    explicit_none = BridgeState.parse(
        {**STATE, "cameras": [_camera(live_max_seconds=None)]}
    )
    assert explicit_none.cameras["CAM123"].live_max_seconds is None
    for value in (120, 300, 3600):
        state = BridgeState.parse(
            {**STATE, "cameras": [_camera(live_max_seconds=value)]}
        )
        assert state.cameras["CAM123"].live_max_seconds == value
    for value in (True, False, 119, 3601, 0, -300, "300", 300.0, [300], {"s": 300}):
        with pytest.raises(BridgeError):
            BridgeState.parse({**STATE, "cameras": [_camera(live_max_seconds=value)]})


def test_live_bound_follows_the_camera_own_bound_before_the_battery_rule():
    """A listed battery camera runs to its own bound, a listed mains one too."""
    state = BridgeState.parse(
        {
            **STATE,
            "live_max_seconds_mains": 1800,
            "cameras": [
                _camera(serial="LISTED", battery=100, live_max_seconds=300),
                _camera(serial="LOWERED", battery=None, live_max_seconds=600),
                _camera(serial="BATTERY", battery=72),
                _camera(serial="MAINS", battery=None),
                _camera(serial="DEFAULT", battery=50, live_max_seconds=120),
            ],
        }
    )
    assert state.live_bound_seconds("LISTED") == 300
    assert state.live_bound_seconds("LOWERED") == 600
    # Without the field, as from a bridge before 0.8.55, the battery rule stays.
    assert state.live_bound_seconds("BATTERY") == 120
    assert state.live_bound_seconds("MAINS") == 1800
    assert state.live_bound_seconds("DEFAULT") == 120
    assert state.live_bound_seconds("UNKNOWN") == 120
    assert state.live_ceiling_seconds() == 1800
    raised = BridgeState.parse({**STATE, "cameras": [_camera(live_max_seconds=2400)]})
    assert raised.live_ceiling_seconds() == 2400
    assert BridgeState.parse(STATE).live_ceiling_seconds() == 120


def test_rolling_upgrade_of_the_camera_own_live_bound():
    """Old and new parsers both accept frames of either bridge (#381)."""
    new_frame = {
        **STATE,
        "live_max_seconds_mains": 1800,
        "cameras": [
            _camera(serial="LISTED", battery=100, live_max_seconds=300),
            _camera(serial="MAINS", battery=None, live_max_seconds=1800),
        ],
    }
    # An older integration ignores the field and keeps its battery rule, so it
    # still ends a listed battery camera's relay after 125 s. Both components
    # must be updated for the own bound to work in Home Assistant.
    legacy = _legacy_parser().parse(new_frame)
    assert set(legacy.cameras) == {"LISTED", "MAINS"}
    assert legacy.live_bound_seconds("LISTED") == 120
    assert legacy.live_bound_seconds("MAINS") == 1800
    new = BridgeState.parse(new_frame)
    assert new.live_bound_seconds("LISTED") == 300
    assert new.live_bound_seconds("MAINS") == 1800
    # A bridge before 0.8.55 sends no field, and the new parser keeps the
    # battery rule of the older integration.
    old_frame = copy.deepcopy(new_frame)
    for row in old_frame["cameras"]:
        del row["live_max_seconds"]
    old = BridgeState.parse(old_frame)
    assert old.live_bound_seconds("LISTED") == 120
    assert old.live_bound_seconds("MAINS") == 1800
    assert old.live_ceiling_seconds() == 1800


async def test_delete_recordings_posts_once_and_checks_the_count():
    from unittest.mock import AsyncMock as _AsyncMock

    from custom_components.eufy_viewer.api import BridgeClient, BridgeError

    client = BridgeClient(None, "http://bridge.local:8063", "token")
    items = [{"serial": "CAM123", "id": "a" * 32}]
    client.request = _AsyncMock(return_value={"deleted": 1})
    assert await client.delete_recordings(items) == 1
    client.request.assert_awaited_once_with(
        "POST", "/v1/recordings/delete", {"recordings": items}
    )
    for answer in ({"deleted": 2}, {"deleted": -1}, {"deleted": True}, {}, None):
        client.request = _AsyncMock(return_value=answer)
        with pytest.raises(BridgeError):
            await client.delete_recordings(items)


def test_state_reads_the_recording_delete_route():
    from custom_components.eufy_viewer.api import BridgeState

    base = {"protocol": 1, "bridge_id": "b", "auth": "connected", "cameras": []}
    assert BridgeState.parse({**base, "recording_delete": 1}).recording_delete
    for value in (None, 0, 2, True, "1"):
        assert not BridgeState.parse(
            {**base, "recording_delete": value}
        ).recording_delete


@pytest.mark.parametrize("playback", [None, False, True])
def test_bounded_recordings_require_explicit_playback(playback):
    data = copy.deepcopy(STATE)
    capabilities = data["cameras"][0]["capabilities"] = {
        "recordings": {"available": False},
        "recordingPreviews": {"available": True},
    }
    if playback is not None:
        capabilities["recordingPlayback"] = {"available": playback}
    for missing in (None, "invalid", "A" * 32):
        data["cameras"][0]["recording_context"] = missing
        assert not BridgeState.parse(data).cameras["CAM123"].can_play_recordings
    data["cameras"][0]["recording_context"] = "f" * 32
    camera = BridgeState.parse(data).cameras["CAM123"]
    assert camera.bounded_recordings
    assert camera.can_play_recordings is (playback is True)
    assert not camera.permits("recordings")
    del capabilities["recordings"]
    assert BridgeState.parse(data).cameras["CAM123"].bounded_recordings


async def test_recording_owner_checked_before_the_first_write(
    aiohttp_server, socket_enabled, tmp_path
):
    import os
    from tempfile import TemporaryFile
    from unittest.mock import patch

    from custom_components.eufy_viewer.api import BridgeRecordingError

    requests = []
    context = "a" * 32
    response_context = context

    async def route(request):
        requests.append(request.headers.get("X-Eufy-Recording-Context"))
        headers = (
            {"X-Eufy-Recording-Context": response_context}
            if response_context is not None
            else {}
        )
        return web.Response(
            body=b"synthetic mp4", content_type="video/mp4", headers=headers
        )

    app = web.Application()
    app.router.add_get("/v1/recordings/CAM123/abc/video", route)
    server = await aiohttp_server(app)
    async with ClientSession() as session:
        api = BridgeClient(session, str(server.make_url("")), "test")
        disk = RecordingFile()
        await disk.open()
        try:
            with pytest.raises(BridgeRecordingError) as err:
                await api.recording_media("CAM123", "abc", target=disk)
            assert err.value.status == 410 and disk.size == 0
        finally:
            disk.close()
        mem = RecordingFile()
        with (
            TemporaryFile(dir=tmp_path) as f,
            patch.object(
                os,
                "memfd_create",
                create=True,
                side_effect=lambda name: os.dup(f.fileno()),
            ),
        ):
            await mem.open(context=context)
        try:
            for unexpected in [None, "b" * 32]:
                response_context = unexpected
                with pytest.raises(BridgeRecordingError):
                    await api.recording_media("CAM123", "abc", target=mem)
                assert mem.size == 0
            response_context = context
            await api.recording_media("CAM123", "abc", target=mem)
            assert await mem.read(0, mem.size) == b"synthetic mp4"
            assert requests == [None, context, context, context]
        finally:
            mem.close()
