# Architecture and ownership

This is an architecture change built independently in a new directory. The old integration and live Home Assistant instance are outside the scope.

```mermaid
sequenceDiagram
    participant Card
    participant HA
    participant Bridge
    participant Camera
    Card->>HA: Load cached snapshot
    HA->>Bridge: GET cached picture
    Note over Bridge,Camera: No camera stream starts
    Card->>HA: User tap: authenticated watch subscription
    HA->>Bridge: Open viewer WebSocket
    Bridge->>Camera: Start once for first viewer
    loop Visible viewer processes frames
        Camera-->>Bridge: H264/H265
        Bridge-->>Card: H264/Opus via HA-managed go2rtc WebRTC
        Bridge-->>HA: One pending readiness tick
        HA-->>Card: Tick + sequence
        Card->>HA: Decoded + painted frame acknowledgement
        HA->>Bridge: Acknowledge that frame
    end
    Card->>HA: Close / unsubscribe
    HA->>Bridge: Close viewer socket
    Bridge->>Camera: Stop after last viewer
```

## Invariants

- Native camera image access performs only a read from bridge memory. No start action is exposed as a generic camera stream source, and the only one exposed as a service is the explicit **Refresh snapshot** button through `button.press`.
- Starting a live view requires a camera-specific authenticated HA WebSocket subscription. HA checks camera platform, availability and per-user entity read permission. Frame acknowledgements are scoped to the same connection and subscription, and matched to a monotonically increasing sequence.
- The card disables automatic resubscription. It releases late subscription results if the original live view has closed and cancels on pagehide, visibility loss, removal, Escape, close or disconnection, and on intersection loss unless the card is an inline card with `live_autostart`. The inline live mode reuses the same elements and rules inside the card instead of the modal dialog, and one card still owns one lease. The optional `live_autostart` of an inline card is explicit configuration: the card coming into view after it is attached or a return to page visibility starts at most one session per card, the session and its acknowledgement loop continue while the card is scrolled out of view, and a session that ended, was refused, paused or stopped never restarts by itself, scrolling included.
- At most one unacknowledged readiness tick (or legacy JPEG) travels per viewer. WebRTC acknowledgements require a fresh requestVideoFrameCallback from the video element. Duplicate/unsolicited acknowledgements cannot renew a lease. An inactive browser cannot be kept alive by a HA-generated heartbeat.
- The bridge owns reference counting, start/stop, the 10-second lease and the hard session cap independently of Home Assistant. The cap is 120 seconds, raised only for cameras without a battery value when `live_max_seconds_mains` is set. A camera that `live_max_seconds_cameras` lists gets exactly its own cap instead, with or without a battery value, and only that explicit list can raise the cap of a battery camera. No HTTP or viewer parameter can raise a cap. The same value is passed to the client, which sends the STOP at the bound, and each camera row of `/v1/state` publishes it as `live_max_seconds`. Home Assistant's relay bounds itself by the same cap for the camera plus five seconds, so a bridge socket that neither sends nor closes still ends, and HA never ends a session the bridge still permits. A slow viewer cannot create an unbounded queue. Video buffers and parser output have hard limits.
- One bridge FFmpeg process per viewed camera produces the WebRTC-compatible MPEG-TS feed, while a second MJPEG FFmpeg process runs only on demand when a viewer needs JPEG (legacy JPEG viewer, WebRTC fallback or snapshot refresh), and go2rtc converts AAC to Opus on demand. Cameras that stream AAC-ELD audio add a streaming `eufy-eld-decode` helper and an FFmpeg process that transcodes PCM to AAC-LC ADTS for the late-audio route. Unsupported audio is drained, and all subprocesses are killed when the last viewer leaves or a decoder or transport error occurs. The newest live frame (or a one-shot keyframe grab at the end of a WebRTC-only session) is retained as the idle snapshot. An explicit snapshot refresh (`POST /v1/snapshot/{serial}/refresh`, the HA **Refresh snapshot** button) is an internal viewer of the same hub, so admission, timeouts and the confirmed stop stay unchanged, and it keeps a frame about one second after the first one before it leaves.
- Ownership is inserted before `client.startLive` is invoked. Late starts after cancellation are stopped again. A stop command returning does **not** unlock the camera: the library's confirmed stop event does. New viewers are rejected while stopping. After three stop requests, a missing confirmation permits one transport-reset attempt (`ensureLiveStopped`) only when no viewers or pending starts remain. Until that confirmation, or if recovery fails, quarantine remains. New live starts are also blocked during recovery. A start that fails before the library reports `start_issued`, such as a camera that never connects, sent nothing that a stop could confirm. That camera is released at once instead. Bounded stop retries are local device actions, not cloud polling.
- HA unload closes listeners and viewers. Local bridge reconnect never restores media. Bridge shutdown closes sockets and requests camera stops.
- HomeBase accessories, the Entry Sensor `T8900`, the Keypad `T8960` and the recognized Doorbell Chime `T8026`, are a separate list in `/v1/state` ([#275](https://github.com/keesmod/ha-eufy-cam/issues/275)). They are never cameras or stations, have no media, accept no command and get no session of their own. Their readings come from the HomeBase's existing session and the push stream. A changed reading sends one state frame, with no added cloud request or polling. Guard mode Off (6) is settable only on a HomeBase for which the client reports it, a HomeBase with an admitted keypad.
- Bridge token checks use constant-time equality. JSON/HTTP/WebSocket sizes are bounded. No URL, serial number, account, token, snapshot or raw event is included in diagnostics. Redirects are not followed for HTTP data requests.

## Boundaries and residual risks

A decoded-frame acknowledgement is a cooperative client signal, not proof a human is looking at the screen. No remote controller can guarantee physical stop through network partition or total power/process failure. The local watchdog bounds an absent viewer while the bridge is alive; firmware/P2P teardown behavior needs hardware acceptance testing. The session cap in the SDK timer is process-local, not a camera-firmware guarantee. A HomeBase 3 kept a ten-minute stream running on the library's bench, so the cap protects battery cameras and viewer discipline, not the station.

The bridge runs on `@keesmod/eufy-mega-client`, pinned by exact release tarball URL and SHA-512 integrity hash, with no legacy `eufy-security-client` runtime dependency. Session persistence uses atomic `0600` files in the bridge data directory, and no periodic cloud polling is performed while connected. HA itself uses async aiohttp exclusively, and FFmpeg and `eufy-eld-decode` work runs in separate subprocesses.

This custom integration intentionally couples its live feature to a custom card. Core inclusion would need maintainer agreement about that frontend/API boundary and the unofficial protocol dependency, as well as published/stable library ownership and broader device evidence. The repository does not claim an official integration quality-scale tier.

## WebRTC boundary

HA creates a uniquely named ephemeral go2rtc stream for each viewer, relays SDP/ICE on the authenticated, permission-checked HA connection and removes that stream on cleanup. The bridge grants a random 256-bit media URL tied to the authenticated viewer socket. A media GET only consumes an existing stream: it cannot start a camera or renew a lease. Closing/expiring the viewer revokes the URL and closes its HTTP readers. No long-lived bridge token is embedded in a media URL. At most eight bounded HTTP readers share each camera feed; slow consumers are disconnected.

The browser connects to HA-managed go2rtc for media, never directly to the bridge. HA owns the go2rtc session, and this integration closes only its own signaling socket and ephemeral stream registration. The implementation uses the go2rtc session exposed by Home Assistant (`>=2026.9`, tested on `2026.11`), gives the browser Home Assistant's ICE servers from `async_get_ice_servers` and go2rtc only their STUN servers ([ICE configuration](WEBRTC_ICE.md#relays-stay-in-the-browser)), and creates no persistent stream registration.
