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

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Expose receive time honestly, without inventing capture time."""
        attributes: dict[str, Any] = {
            "snapshot_received_at": self.info.snapshot_received_at
            if self.info
            else None,
            "capabilities": self.info.capabilities if self.info else {},
            "viewer_card": True,
            "viewer_webrtc": self.coordinator.data.webrtc,
            "viewer_late_audio": self.coordinator.data.webrtc,
            # The card offers Talk only with the bridge's talkback route (#434).
            "viewer_talkback": self.coordinator.data.talkback,
            # A recording link names the camera by the serial of its events (#432).
            "serial": self.serial,
        }
        # The card shows the pushed level next to the camera name. A camera
        # without a battery value gets no key, as it gets no battery sensor.
        if self.info and self.info.battery is not None:
            attributes["battery"] = self.info.battery
        return attributes

    async def async_camera_image(
        self, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """Retrieve only the bridge's latest cached picture."""
        if not self.available or (self.info and not self.info.permits("snapshot")):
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
