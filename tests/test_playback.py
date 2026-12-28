"""Native playback retains authentication, range support and bounded lifetime."""

import asyncio
from unittest.mock import ANY, AsyncMock, Mock, PropertyMock, patch

import aiohttp
import pytest

from custom_components.eufy_viewer.playback import PlaybackView, download_name
from custom_components.eufy_viewer.recording_file import RecordingFile

from .test_recordings import BASE, CLIP, file_download
from .test_viewers import viewer_setup as _viewer_setup

viewer_setup = _viewer_setup
PREPARE = BASE + "/" + CLIP + "/playback"


async def test_signed_playback_ranges_permissions_and_close(
    hass, hass_client, hass_client_no_auth, viewer_setup
):
    client = await hass_client()
    native = await hass_client_no_auth()
    body = b"0123456789"
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        AsyncMock(side_effect=file_download(body)),
    ) as download:
        assert (await native.post(PREPARE)).status == 401
        response = await client.post(PREPARE)
        assert response.status == 200
        assert response.headers["Cache-Control"] == "no-store"
        data = await response.json()
        assert (await native.get(data["path"])).status == 401
        assert (await native.get(data["url"] + "x")).status == 401
        response = await native.get(data["url"])
        assert response.status == 200
        assert await response.read() == body
        assert response.headers["Accept-Ranges"] == "bytes"
        assert response.headers["Cache-Control"] == "no-store"
        assert (await native.head(data["url"])).headers["Content-Length"] == "10"
        for value, expected, content_range in (
            ("bytes=0-1", b"01", "bytes 0-1/10"),
            ("bytes=4-", b"456789", "bytes 4-9/10"),
            ("bytes=-3", b"789", "bytes 7-9/10"),
            ("bytes=8-99", b"89", "bytes 8-9/10"),
        ):
            response = await native.get(data["url"], headers={"Range": value})
            assert response.status == 206
            assert response.headers["Content-Range"] == content_range
            assert await response.read() == expected
        for value in ("bytes=10-", "bytes=4-2", "bytes=0-1,3-4", "invalid"):
            response = await native.get(data["url"], headers={"Range": value})
            assert response.status == 416
            assert response.headers["Content-Range"] == "bytes */10"
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            assert (await native.get(data["url"])).status == 403
        other = await hass.auth.async_create_user("Other user")
        token = await hass.auth.async_create_refresh_token(
            other, client_id="http://localhost/"
        )
        headers = {
            "Authorization": "Bearer " + hass.auth.async_create_access_token(token)
        }
        assert (await native.get(data["path"], headers=headers)).status == 403
        assert (await native.delete(data["path"], headers=headers)).status == 403
        assert (await native.delete(data["url"])).status == 401
        assert (await client.delete(data["path"])).status == 204
        assert (await native.get(data["url"])).status == 404
        download.assert_awaited_once_with(
            "CAM123", CLIP, target=ANY, output_format="h264", hevc_supported=False
        )


async def test_download_saves_the_prepared_file_with_the_same_access(
    hass, hass_client, hass_client_no_auth, viewer_setup
):
    """#387: a signed attachment URL for the prepared file, nothing more."""
    client = await hass_client()
    native = await hass_client_no_auth()
    body = b"0123456789"
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        AsyncMock(side_effect=file_download(body)),
    ) as download:
        data = await (await client.post(PREPARE)).json()
        assert data["expires_in"] == 300
        save = data["path"] + "/download"
        assert data["download_url"].startswith(save + "?authSig=")
        response = await native.get(data["download_url"])
        assert response.status == 200
        assert await response.read() == body
        assert (
            response.headers["Content-Disposition"]
            == f'attachment; filename="front_door_{CLIP}.mp4"'
        )
        assert response.headers["Content-Type"] == "video/mp4"
        assert response.headers["Cache-Control"] == "no-store"
        response = await native.get(data["download_url"], headers={"Range": "bytes=4-"})
        assert response.status == 206
        assert await response.read() == b"456789"
        # The player's signature covers only the player's path.
        signature = data["url"].removeprefix(data["path"])
        assert (await native.get(save + signature)).status == 401
        assert (await native.get(save)).status == 401
        assert (await native.post(data["download_url"])).status == 405
        # The player's URL stays inline.
        response = await native.get(data["url"])
        assert "Content-Disposition" not in response.headers
        permissions = Mock()
        permissions.check_entity.return_value = False
        with patch(
            "homeassistant.auth.models.User.permissions",
            new_callable=PropertyMock,
            return_value=permissions,
        ):
            assert (await native.get(data["download_url"])).status == 403
        other = await hass.auth.async_create_user("Other user")
        token = await hass.auth.async_create_refresh_token(
            other, client_id="http://localhost/"
        )
        headers = {
            "Authorization": "Bearer " + hass.auth.async_create_access_token(token)
        }
        assert (await native.get(save, headers=headers)).status == 403
        assert (await client.delete(data["path"])).status == 204
        assert (await native.get(data["download_url"])).status == 404
        # Downloading never asks the bridge for the recording again.
        download.assert_awaited_once()


@pytest.mark.parametrize(
    ("start", "name"),
    [
        ("2026-09-05T12:06:33", "front_door_2026-09-05_12-06-33.mp4"),
        ("", f"front_door_{CLIP}.mp4"),
        ("2026-09-05 12:06:33", f"front_door_{CLIP}.mp4"),
        ('2026-09-05T12:06:33"; x=', f"front_door_{CLIP}.mp4"),
        ("٢٠٢٦-٠٩-٠٥T١٢:٠٦:٣٣", f"front_door_{CLIP}.mp4"),
    ],
)
async def test_download_is_named_after_camera_and_time(
    hass, hass_client, viewer_setup, start, name
):
    """An unknown time names the file after the recording and never refuses it."""
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        side_effect=file_download(b"mp4"),
    ):
        response = await client.post(PREPARE, params={"start": start})
        assert response.status == 200
        data = await response.json()
    response = await client.get(data["path"] + "/download")
    assert response.headers["Content-Disposition"] == f'attachment; filename="{name}"'
    assert await response.read() == b"mp4"
    await client.delete(data["path"])


def test_download_name_stays_ascii():
    """HA admits other Unicode digits in an entity ID."""
    name = download_name("camera.front_٣", CLIP, "2026-09-05T12:06:33")
    assert name == "front___2026-09-05_12-06-33.mp4"
    assert name.isascii()


@pytest.mark.parametrize("download", [False, True])
async def test_download_has_its_own_transfer_bound(
    hass, hass_client, viewer_setup, download
):
    """A whole-file download may take longer than one player range response."""
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        side_effect=file_download(b"mp4"),
    ):
        data = await (await client.post(PREPARE)).json()

    async def complete(path: str) -> bool:
        # An expired bound fails the response, or cuts it off after its headers.
        try:
            response = await client.get(path)
            return response.status == 200 and await response.read() == b"mp4"
        except aiohttp.ClientPayloadError:
            return False

    read = RecordingFile.read

    async def slow_read(self, offset: int, size: int) -> bytes:
        await asyncio.sleep(0.05)
        return await read(self, offset, size)

    bound = "DOWNLOAD_SECONDS" if download else "RESPONSE_SECONDS"
    with (
        patch(f"custom_components.eufy_viewer.playback.{bound}", 0.01),
        patch.object(RecordingFile, "read", slow_read),
    ):
        assert await complete(data["path"]) is download
        assert await complete(data["path"] + "/download") is not download
    await client.delete(data["path"])


async def test_expiry_and_capacity_release_memory(hass, hass_client, viewer_setup):
    client = await hass_client()
    with (
        patch.object(
            viewer_setup.runtime_data.api,
            "recording_media",
            side_effect=file_download(b"mp4"),
        ),
        patch("custom_components.eufy_viewer.playback.PLAYBACK_SECONDS", 0.1),
        patch("custom_components.eufy_viewer.playback.MAX_RECORDING_FILES", 1),
    ):
        response = await client.post(PREPARE)
        first = await response.json()
        assert response.status == 200
        assert (await client.post(PREPARE)).status == 409
        await asyncio.sleep(0.15)
        assert (await client.get(first["path"])).status == 404
        assert (await client.get(first["path"] + "/download")).status == 404
        response = await client.post(PREPARE)
        assert response.status == 200
        assert (await client.delete((await response.json())["path"])).status == 204


async def test_prepare_denial_errors_and_cancel(hass, hass_client, viewer_setup):
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api, "recording_media", AsyncMock()
    ) as api:
        assert (await client.post(PREPARE.replace(CLIP, "bad"))).status == 400
        api.assert_not_awaited()
        for body in (b"", b"1234"):
            api.side_effect = file_download(body)
            with patch(
                "custom_components.eufy_viewer.recording_file.RECORDING_BYTES", 3
            ):
                assert (await client.post(PREPARE)).status == 502
    started, cancelled = asyncio.Event(), asyncio.Event()

    async def pending(*_, **kwargs):
        started.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    with (
        patch.object(
            viewer_setup.runtime_data.api, "recording_media", side_effect=pending
        ),
        patch.object(PlaybackView, "add") as add,
    ):
        task = asyncio.create_task(client.post(PREPARE))
        await asyncio.wait_for(started.wait(), 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.wait_for(cancelled.wait(), 2)
        add.assert_not_called()


async def test_unload_releases_prepared_recordings(hass, hass_client, viewer_setup):
    from custom_components.eufy_viewer.const import DOMAIN

    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        side_effect=file_download(b"mp4"),
    ):
        data = await (await client.post(PREPARE)).json()
    cache = hass.data[DOMAIN]["playback"]
    assert len(cache.sessions) == 1
    await hass.config_entries.async_unload(viewer_setup.entry_id)
    assert not cache.sessions
    assert (await client.get(data["path"])).status == 404


async def test_native_preparation_is_explicit_and_validated(
    hass, hass_client, viewer_setup
):
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        AsyncMock(side_effect=file_download(b"mp4")),
    ) as download:
        assert (await client.post(PREPARE + "?format=unknown")).status == 400
        download.assert_not_awaited()
        response = await client.post(PREPARE + "?format=native")
        assert response.status == 200
        download.assert_awaited_once_with(
            "CAM123", CLIP, target=ANY, output_format="native", hevc_supported=False
        )
        data = await response.json()
        assert await (await client.get(data["path"])).read() == b"mp4"
        assert (await client.delete(data["path"])).status == 204


@pytest.mark.parametrize("supported", [False, True])
async def test_auto_older_bridge_uses_browser_capability(
    hass, hass_client, viewer_setup, supported
):
    client = await hass_client()
    with patch.object(
        viewer_setup.runtime_data.api,
        "recording_media",
        side_effect=file_download(b"mp4"),
    ) as download:
        response = await client.post(
            PREPARE + f"?format=auto&hevc_supported={str(supported).lower()}"
        )
        assert response.status == 200
        data = await response.json()
        assert "media" not in data
        download.assert_awaited_once_with(
            "CAM123",
            CLIP,
            target=ANY,
            output_format="native" if supported else "h264",
            hevc_supported=False,
        )
        await client.delete(data["path"])


async def test_new_bridge_preparation_returns_own_media(
    hass, hass_client, viewer_setup
):
    from dataclasses import replace

    coordinator = viewer_setup.runtime_data
    coordinator.async_set_updated_data(
        replace(coordinator.data, recording_playback=True)
    )
    client = await hass_client()
    media = {
        "source": "hevc",
        "output": "h264",
        "processing": "software",
        "fallback": True,
    }
    with patch.object(
        coordinator.api, "recording_media", side_effect=file_download(b"mp4", media)
    ) as download:
        for query in ("?format=auto&hevc_supported=1", "?format=bad"):
            assert (await client.post(PREPARE + query)).status == 400
        download.assert_not_awaited()
        response = await client.post(PREPARE + "?format=auto&hevc_supported=true")
        assert response.status == 200
        data = await response.json()
        assert data["media"] == media
        download.assert_awaited_once_with(
            "CAM123", CLIP, target=ANY, output_format="auto", hevc_supported=True
        )
        assert await (await client.get(data["path"])).read() == b"mp4"
        await client.delete(data["path"])


async def test_opt_in_recording_uses_memory_and_rechecks_access_before_ranges(
    hass, hass_client, viewer_setup, tmp_path
):
    import os
    from dataclasses import replace
    from tempfile import TemporaryFile

    cameras = viewer_setup.runtime_data.data.cameras
    camera = cameras["CAM123"] = replace(cameras["CAM123"], recording_context="f" * 32)
    camera.capabilities.update(
        recordings={"available": False},
        recordingPreviews={"available": True},
        recordingPlayback={"available": True},
    )
    client = await hass_client()

    def memory(name):
        # A synthetic descriptor on macOS, where memfd_create is unavailable.
        with TemporaryFile(dir=tmp_path) as file:
            return os.dup(file.fileno())

    with (
        patch.object(os, "memfd_create", memory, create=True),
        patch(
            "custom_components.eufy_viewer.recording_file.tempfile.TemporaryFile",
            side_effect=AssertionError,
        ),
        patch.object(
            viewer_setup.runtime_data.api,
            "recording_media",
            side_effect=file_download(b"mock-mp4"),
        ) as media,
    ):
        playable = await client.post(PREPARE)
        assert playable.status == 200
        data = await playable.json()
        partial = await client.get(data["path"], headers={"Range": "bytes=2-4"})
        assert partial.status == 206
        assert await partial.read() == b"ck-"
        assert media.await_args.kwargs["target"].context == "f" * 32
        cameras["CAM123"] = replace(camera, recording_context="e" * 32)
        assert (await client.get(data["path"])).status == 503
        assert (await client.head(data["path"])).status == 503
        assert (await client.get(data["path"] + "/download")).status == 503
        cameras["CAM123"] = camera
        camera.capabilities["recordings"]["available"] = True
        assert (await client.get(data["path"])).status == 503
        assert (await client.get(data["path"] + "/download")).status == 503
        camera.capabilities["recordings"]["available"] = False
        camera.capabilities["recordingPlayback"]["available"] = False
        assert (await client.get(data["path"])).status == 503
        assert (await client.post(PREPARE)).status == 503
        assert (await client.delete(data["path"])).status == 204
        assert (await client.get(data["path"])).status == 404
        media.assert_awaited_once()
    camera.capabilities["recordingPlayback"]["available"] = True
    with patch.object(os, "memfd_create", None, create=True):
        assert (await client.post(PREPARE)).status == 503
