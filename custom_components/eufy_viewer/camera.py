"""Snapshot-only native cameras; live media requires a companion viewer lease."""

from __future__ import annotations

from typing import Any

from homeassistant.components.camera import Camera
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import BridgeError, CameraInfo
from .coordinator import EufyConfigEntry, EufyCoordinator
from .entity import EufyEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: EufyConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Discover existing and newly pushed cameras."""
    known: set[str] = set()

    @callback
    def discover() -> None:
        new = [
            info
            for serial, info in entry.runtime_data.data.cameras.items()
            if serial not in known
        ]
        if not new:
            return
        known.update(info.serial for info in new)
        async_add_entities(EufyCamera(entry.runtime_data, info) for info in new)

    entry.async_on_unload(entry.runtime_data.on_forget(known.discard))
    discover()
    entry.async_on_unload(entry.runtime_data.async_add_listener(discover))


class EufyCamera(EufyEntity, Camera):
    """Never wake a camera from image, preload, more-info or stream_source."""

    _attr_name = None
    _attr_use_stream_for_stills = False

    def __init__(self, coordinator: EufyCoordinator, info: CameraInfo) -> None:
        Camera.__init__(self)
        EufyEntity.__init__(self, coordinator, info)
        self._attr_unique_id = f"{info.serial}_camera"

    def _state_snapshot(self) -> Any:
        data = self.coordinator.data
        return (
            self.coordinator.last_update_success,
            data.auth == "connected",
            data.webrtc,
            data.talkback,
            data.recording_delete,
            self.info,
        )

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Expose receive time honestly, without inventing capture time."""
        info = self.info
        data = self.coordinator.data
        attributes: dict[str, Any] = {
            "snapshot_received_at": info.snapshot_received_at if info else None,
            "capabilities": info.capabilities if info else {},
            "viewer_card": True,
            "viewer_webrtc": data.webrtc,
            "viewer_late_audio": data.webrtc,
            # The card offers Talk only with the bridge's talkback route (#434).
            "viewer_talkback": data.talkback,
            # The card offers Delete only with the bridge's delete route (#499).
            "viewer_recording_delete": bool(
                data.recording_delete
                and info
                and info.permits("recordings")
                and not info.bounded_recordings
            ),
            # A recording link names the camera by the serial of its events (#432).
            "serial": self.serial,
        }
        # The card shows the pushed level next to the camera name. A camera
        # without a battery value gets no key, as it gets no battery sensor.
        if info and info.battery is not None:
            attributes["battery"] = info.battery
        return attributes

    async def async_camera_image(
        self, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """Retrieve only the bridge's latest cached picture."""
        info = self.info
        if (
            not self.available
            or info is None
            or info.snapshot_received_at is None
            or not info.permits("snapshot")
        ):
            return None
        try:
            image = await self.coordinator.api.snapshot(self.serial)
            if image:
                self.content_type = (
                    "image/png"
                    if image.startswith(b"\x89PNG\r\n\x1a\n")
                    else "image/jpeg"
                )
            return image
        except BridgeError:
            return None
