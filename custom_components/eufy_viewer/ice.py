"""Resolve Home Assistant's ICE configuration for one peer negotiation."""

from __future__ import annotations

import logging

from homeassistant.components.web_rtc import async_get_ice_servers
from homeassistant.core import HomeAssistant
from webrtc_models import RTCIceServer

_LOGGER = logging.getLogger(__name__)


def ice_configuration(hass: HomeAssistant) -> tuple[list[RTCIceServer], str]:
    """Refresh provider credentials per peer, without retaining them in diagnostics."""
    try:
        return (
            [
                RTCIceServer.from_dict(server.to_dict())
                for server in async_get_ice_servers(hass)
            ],
            "home_assistant",
        )
    except Exception:
        # A provider failure must not prevent direct LAN playback. Exception
        # strings can contain relay credentials, so retain only this category.
        _LOGGER.warning(
            "Home Assistant ICE configuration unavailable, trying direct ICE"
        )
        return [], "unavailable"


def go2rtc_ice_servers(servers: list[RTCIceServer]) -> list[RTCIceServer]:
    """Give go2rtc's own peer only the plain STUN URLs of its browser's servers.

    go2rtc's ICE agent waits for each TURN permission of its own relays. With
    Home Assistant Cloud's relays, that delayed its answers to the browser's
    checks and its DTLS start by seconds, or stalled the peer when a permission
    went unanswered, and live view fell back to JPEG (#430). The browser keeps
    every relay, and its relay reaches go2rtc's server-reflexive candidate,
    which a plain stun: URL provides. go2rtc gathers none from stuns:, so a
    list without a plain stun: URL stays complete and keeps go2rtc's relay.
    """
    stun = []
    for server in servers:
        urls = [server.urls] if isinstance(server.urls, str) else server.urls
        kept = [url for url in urls if url.lower().startswith("stun:")]
        if kept:
            # STUN needs no credentials, so none reach go2rtc.
            stun.append(RTCIceServer(kept))
    return stun or servers
