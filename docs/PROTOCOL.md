# Local bridge protocol, version 1

Control routes require `Authorization: Bearer <bridge token>`. The media-only route uses an ephemeral, unguessable grant issued to an authenticated viewer, revoked when its lease ends. Tokens are never accepted in query strings. Bridge WebSockets reject browser Origin headers. Put TLS in front of the bridge if the LAN is not trusted.

| Endpoint | Meaning | Camera side effect |
|---|---|---|
| `GET /v1/state` | Protocol version, stable bridge ID, account state, cached camera inventory with each camera's live cap, HomeBase accessories, configured live limit per HomeBase | None |
| `POST /v1/login` | Account credentials or verification/captcha response | Login/discovery only |
| `GET /v1/snapshot/{serial}` | Cached JPEG/PNG; 404 if absent | None |
| `POST /v1/stations/{serial}/mode` | Changes the HomeBase guard mode, body `{"mode": N}` with `N` from 0 to 5, 47 or 63, the HomeBase's `modes` in `/v1/state`, or a mode in its `extra_modes`, see [HomeBase accessories](#homebase-accessories-and-guard-mode-off-0844). Returns `{"accepted": true}` once the HomeBase confirmed it. A due HomeBase recovery refuses it, see [preset moves](#preset-moves-0841). Error codes and bounds: [guard mode errors](#guard-mode-errors-and-bounds-0853) | None |
| `POST /v1/cameras/{serial}/preset` | Moves the camera to a saved preset, body `{"preset": 0..3}`, returns `{"accepted": true}` once the HomeBase accepted it, see [preset moves](#preset-moves-0841) | Moves the camera. Never starts live view |
| `POST /v1/cameras/{serial}/pan_tilt` | Turns the camera one step, body `{"direction": "left"}`, `"right"`, `"up"` or `"down"`, returns `{"accepted": true}` once the HomeBase or standalone camera accepted it, see [pan and tilt steps](#pan-and-tilt-steps-0858) | Turns the camera. Never starts live view |
| `POST /v1/cameras/{serial}/light` | Switches the camera's floodlight, body `{"on": true}` or `{"on": false}`, returns `{"accepted": true}` once the HomeBase accepted it, see [floodlight](#floodlight-0854) | Switches the light. Never starts live view |
| `POST /v1/cameras/{serial}/settings`, `POST /v1/stations/{serial}/settings` | Change [one advertised device setting](#device-settings-0873) | One user request to the connected HomeBase |
| `POST /v1/cameras/{serial}/enabled` | Switches the camera itself on or off, body `{"enabled": true}` or `{"enabled": false}`, returns `{"accepted": true}` once the HomeBase or the standalone camera accepted it, see [camera switch](#camera-switch-0856) | Switches the camera. Never starts live view |
| `POST /v1/snapshot/{serial}/refresh` | Stores a fresh live frame as the snapshot and returns `{snapshot_received_at}`, see [snapshot refresh](#snapshot-refresh-0839) | Wakes the camera as an internal live viewer with the same admission, limits and confirmed stop. Joins a running session without starting or stopping it |
| `WS /v1/events` | Initial state followed by push updates | None |
| `GET /v1/media/{grant}` | Existing MPEG-TS feed, 256-bit grant | Cannot start or renew; closes when owning viewer ends |
| `GET /v1/media/{grant}/audio` | Complete late AAC ADTS frames under the same viewer grant | Cannot start or renew; closes when owning viewer ends |
| `WS /v1/live/{serial}?transport=webrtc` | `ready` with grant path, then one pending `tick`; client text `ack` | Same lease and start/stop rules |
| `WS /v1/live/{serial}` | Viewer lease, binary JPEG frames; text `ack` after each processed frame | First viewer starts; last close/expiry stops |
| `WS /v1/talkback/{serial}` | Talkback during the camera's own live view: `ready`, then binary PCM; text `stop` or the close ends it, see [talkback](#talkback-0858) | Plays audio through the camera's speaker. Never starts live view |

The HA-side `eufy_viewer/watch` subscription accepts `entity_id` and optional `transport` (`jpeg`, the compatibility default, or `webrtc`). Frames carry the subscription ID, sequence and base64 JPEG. `eufy_viewer/ack` accepts the subscription and sequence, bound to the requesting HA connection. HA's normal `unsubscribe_events` releases the viewer.

Limits: 5 MB cached snapshot, 1 MB state message, 256 KB live JPEG, 4 viewers per camera, `live_max_streams_per_station` live cameras per HomeBase (default 1, up to 4, one client P2P session per concurrent camera), 8 camera slots at the bridge (including quarantined stops), 40 bridge sockets, 4 watches per HA connection and 16 per HA config entry. No media auto-reconnect. Watchdog tick 250 ms; first-frame timeout 20 s; processed-frame lease 10 s; absolute cap 120 s, or `live_max_seconds_mains` (120 to 3600 s, default 120) for a camera without a battery value, or a listed camera's own value from `live_max_seconds_cameras`, see [live limit per camera](#live-limit-per-camera-0855). The HA relay bounds itself by the same cap for the camera plus 5 s. Live audio rows in `/v1/diagnostics` and the HA download's playback reports stay for the longest configured cap plus 15 minutes after the attempt started.

Upstream references used independently:

- [Eufy Mega client](https://github.com/keesmod/eufy-mega-client), pinned by exact release tarball URL and SHA-512 integrity hash in `bridge/package-lock.json`. Its permitted protocol adaptation retains MIT and Apache-2.0 attribution. No eufy-security-client runtime package is shipped.
- [Eufy WebSocket protocol](https://github.com/bropat/eufy-security-ws/tree/master/docs), inspected during architecture selection; this project does not require that server.
- [Home Assistant camera entity](https://developers.home-assistant.io/docs/core/entity/camera/).
- [Home Assistant WebSocket extension API](https://developers.home-assistant.io/docs/frontend/extending/websocket-api/).
- [HA frontend WebSocket client](https://github.com/home-assistant/home-assistant-js-websocket/blob/master/lib/connection.ts), including `resubscribe: false`.

`/v1/state` advertises `transports: ["jpeg", "webrtc"]`. WebRTC watch events contain `ready`, `answer`, `candidate`, `tick` or `ended` (optionally with `reason`). The browser sends `eufy_viewer/signal` with its subscription and `offer` or `candidate`, bound to the original connection and current entity permission. Only one offer is accepted, SDP is bounded at 65,536 characters and ICE candidates at 2,048. The card uses trickle ICE after sending its offer, forwards Home Assistant's configured ICE servers, queues early remote candidates, and never reconnects media automatically. Each fresh painted video frame can acknowledge at most one pending tick through `eufy_viewer/ack`. Merely receiving control messages does not renew the camera lease.


## Late live audio, 0.8.17

The card requests `late_audio: true` only when the camera advertises
`viewer_late_audio`. HA forwards this as `late_audio=1` on the existing WebRTC
lease. Older cards retain the original control messages and playback behavior.

If startup metadata excluded audio, the bridge observes its existing audio drain.
The first complete valid ADTS frame makes the same grant's `/audio` route available
and emits `audio_ready`. It retains at most one incomplete frame of 8191 bytes,
with no replay cache. Readers join at complete frame boundaries. Unknown data or
an ended source closes only the audio feed. Video and audio share the eight-reader
limit per camera and the audio response has a 256,000-byte backpressure limit.

From bridge 0.8.44 live AAC-ELD audio reaches the same route as ADTS AAC-LC
([#269](https://github.com/keesmod/ha-eufy-cam/issues/269)). The bridge decodes
it as a stream with FDK AAC and encodes it with FFmpeg, see
[AAC-ELD live audio](LIVE_DIAGNOSTICS.md#aac-eld-live-audio-bridge-0844).

HA validates the route against this viewer's original grant, then prepares a
separate managed go2rtc AAC-to-Opus stream. The browser attaches its audio-only
peer's track to the existing video element, retaining mute and volume settings.
Normal audio present at startup keeps the existing A/V route. Video, its encoder,
camera ownership and processed-frame acknowledgements do not change.

Audio signaling uses the existing connection-owned `eufy_viewer/signal` command
with `audio: true` and one offer, candidates or `stop: true`. Events are
`audio_ready`, `audio_answer`, `audio_candidate` and `audio_ended`. HA bounds stream
setup at five seconds and signaling sends at ten seconds. The browser abandons
audio after fifteen seconds without arriving media. Audio setup or connection
failure closes only audio. Navigation, viewer close, JPEG fallback and session
expiry release both peers and both go2rtc streams. Audio never renews the camera
lease. External ICE reachability and JPEG's video-only behavior remain unchanged.

## Audio always on its own route, 0.8.20

The 0.8.17 late-audio route is now the only live audio route. The bridge never
muxes AAC into the MPEG-TS at `/v1/media/{grant}`: a joint encoder emits nothing
until its first audio frame exists and holds video for the length of every audio
gap, which a HomeBase 3 relaying a sleeping SoloCam produces (first AAC 4-5 s
after the first video frame on a cold start, 40 ms on a warm start). `ready`
therefore always carries `audio: false`, and the integration must not add an
audio source to the main go2rtc stream. Whenever the first complete ADTS frame
arrives, before or after the browser peer plays, the bridge emits `audio_ready`
for the same grant once per lease, still only when HA opened the lease with
`late_audio=1`. The library's startup classification survives only as the
observational `audio_supported`/`audio_absent` diagnostic marks; `audio_input`
now records any arriving audio data and `audio_late` the first forwarded frame.

HA opens the audio stream only for a ready, opted-in viewer that owns the route.
An `audio_ready` it cannot use (video setup failed or was downgraded to JPEG, or
an older bridge that reported `audio: true`) and a repeated `audio_ready` are
ignored and recorded, never fatal; a missing opt-in or a foreign path still ends
the lease. Older bridges reporting `audio: true` keep their joint go2rtc audio
source. An audio transport error on the bridge closes only the audio feed. The
browser makes one audio attempt per live view; a failed or timed-out attempt
gets audio again only after closing and reopening the view.

The video encoder stamps each frame with its arrival time rather than counting
frames at the camera's announced rate, so WebRTC playback no longer accumulates
delay when a HomeBase delivers more frames than the header announces. Its
output is bounded by a VBV cap, `EUFY_LIVE_MAX_BITRATE` (default `4M`; add-on
option `live_max_bitrate`), which limits keyframe bursts on WiFi viewers.


## Live cameras per HomeBase, 0.8.21

The bridge admits a first viewer for a camera while the number of live and
starting cameras on its HomeBase is below `EUFY_LIVE_MAX_STREAMS_PER_STATION`
(app option `live_max_streams_per_station`, a whole number from 1 to 4, default
1), mirroring the bundled client's `maxLiveStreamsPerStation` before a start is
issued. The same camera is never admitted twice, and recording preparation still
requires that no camera on the HomeBase is live. A viewer refused by the limit
is closed with WebSocket code `4013` and reason `HomeBase live limit reached`;
every other refusal keeps `1013 Camera busy or stopping`. The integration
forwards `4013` as `reason: "station_limit"` on its `ended` event and omits
`reason` otherwise, so older cards and integrations keep their generic
behaviour. `/v1/state` reports the configured limit as
`live_max_streams_per_station`.

Three concurrent cameras were verified on hardware through the bridge's own
viewer path on 2026-09-19 (one HomeBase 3, three eufyCam 3, device-confirmed
stops, no startup timeout), see the [test record](CONCURRENT_LIVE_2026-09-19.md).
Software transcoding of three streams saturated a 2-core host, so the option
value that a given host and transport can sustain is a capacity question, not a
protocol limit. Three concurrent WebRTC streams in a browser on a
software-transcoding host remain unverified.

## Snapshot refresh, 0.8.39

`/v1/state` advertises `snapshot_refresh: 1`, and integration 0.8.48 offers its
**Refresh snapshot** button only then
([issue #182](https://github.com/keesmod/ha-eufy-cam/issues/182)).
`POST /v1/snapshot/{serial}/refresh` needs no body. The bridge attaches an
internal viewer to the camera, which starts a live session when none runs or
joins the running one, so admission, the per-HomeBase live limit, the
first-frame and stall timeouts, the confirmed STOP, quarantine and recovery stay
the same as for any viewer. It acknowledges frames until about one second after
the first one, stores the latest frame as the snapshot, pushes the state change
and detaches. When it was the only viewer, the session ends with the normal
confirmed STOP. Other viewers of the camera keep their session. A joining
viewer has 10 seconds for its first frame, also while the camera still starts.
A refresh without a frame rejoins when that deadline lapses, so a second press
or a refresh beside a starting live view waits for the session's first-frame
timeout like the viewer that started it. A
refresh gives up after 30 seconds, keeping a frame if one arrived, and a client
that closes the request detaches the viewer. Success is HTTP 200 with
`{"snapshot_received_at": "<ISO time>"}`. `GET /v1/snapshot/{serial}` is
unchanged.

A refresh that cannot run is refused, never queued. Failures use allowlisted
JSON error codes:

| Status | Code | Meaning |
|---|---|---|
| 404 | `not_found` | The camera is not in the inventory |
| 409 | `recording_busy` | A recording is being prepared |
| 409 | `live_stopping` | The camera's previous session is still stopping, or the bridge is recovering a HomeBase connection |
| 409 | `station_limit` | The HomeBase is at `live_max_streams_per_station` |
| 409 | `camera_busy` | Any other refusal by the live session, such as the viewer or camera slot limits |
| 502 | `refresh_failed` | The session ended without a frame for another reason, such as a failed start |
| 503 | `capability_unavailable` | The camera's snapshot or live capability is unavailable |
| 503 | `not_connected` | The Eufy account or backend is not connected |
| 504 | `refresh_timeout` | No frame arrived before the session's first-frame or stall timeout, or the 30-second bound |

`stream_metrics` in `/v1/state` counts `snapshot_refresh_requests`,
`snapshot_refresh_completed` and `snapshot_refresh_failed`. Live diagnostics
mark the session with the `snapshot_refresh` event.

## Preset moves, 0.8.41

`/v1/state` advertises `preset_move: 1`, and integration 0.8.50 offers its
preset buttons only then
([issue #229](https://github.com/keesmod/ha-eufy-cam/issues/229)).
`POST /v1/cameras/{serial}/preset` takes `{"preset": N}`, where `N` is the wire
index 0 to 3. The Eufy app labels its presets 1 to 4, so app preset 1 is index
0. That mapping is not yet confirmed on hardware. The bridge accepts only a JSON
integer from 0 to 3. A string such as `"1"` or `"PRESET_1"` is refused. A body
that is not a JSON object or is larger than 8192 bytes gets 400
`request_failed`, as on the other routes.

Only a camera whose `presets` capability is available can move, see
[camera capabilities](CAMERA_CAPABILITIES.md). With client 0.30.3 that is only
the SoloCam S340 `T8170` on a HomeBase 3. A user reported moves working on
that camera, see [preset positions](USAGE.md#preset-positions). The bridge
hands a move to the client once. It never retries or queues a move. Success is
HTTP 200 with `{"accepted": true}`. It means that the HomeBase accepted the
move. It does not mean that the camera finished moving or reached the position.
There is no position or completion signal, and preset names cannot be read. In
the report the moves caused no motion events. Recordings were not checked. The
bridge forwards every event unchanged.

The client refuses a move with `station_busy` while a command, a recording
operation, or a live start or stream on the primary session holds the HomeBase.
With the default `live_max_streams_per_station` of 1, live view uses the primary
session. A move during live view on any camera of that HomeBase is then refused.
So is a move right after a snapshot refresh, until the refresh's live session
stopped or the client gave up on its stop after about 8 seconds. Above 1, live
views use their own sessions and a move can run during live view. From bridge
0.8.58 with client 0.31.13 a move during the running live view of the moving
camera itself goes on the same session, see
[pan and tilt steps](#pan-and-tilt-steps-0858). A starting or stopping live
view, and the live view of another camera, still refuse it.

The bridge also refuses a move with `station_busy`, before any client call,
while it recovers a HomeBase after a live stop that the camera did not confirm.
That recovery takes at most about 28 seconds. A recovery waits for a move or a
guard mode change in flight and starts after it ends, so neither can make the
other fail. While a due recovery waits, new moves and guard mode changes,
`POST /v1/stations/{serial}/mode`, are refused too, with 409 `station_busy` from
bridge 0.8.41, so they cannot postpone it without bound. The bridge does not
track which HomeBase it recovers, so these refusals apply to every camera and
HomeBase. A guard mode change during a running recovery goes to the client,
which refuses it with the same code only on the HomeBase it recovers. Once the
client gave up on a stop, a camera that the bridge still keeps stopping does not
block a move or a guard mode change, also not after a failed recovery.

The client waits at most 40 seconds for the HomeBase after the send. The bridge
bounds the whole move, the connection included, at 50 seconds. A client that
closes the request does not cancel the move, because a sent move cannot be
recalled. When the client's own bound or an abort ended the wait, or the
session closed or failed, the client closes the HomeBase session so that no queued copy is sent
later. The bridge reconnects an idle HomeBase within about a minute while no
live view or recording runs.

A 409 or 503 refusal came before the send. It moved nothing and can be
retried. After a 502 or 504 the camera may have moved. Failures use allowlisted JSON error codes:

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_preset` | `preset` is not an integer from 0 to 3 |
| 404 | `not_found` | The camera is not in the inventory |
| 409 | `station_busy` | A command, a recording or a live session holds the HomeBase, or its connection is busy, or the bridge recovers a HomeBase after an unconfirmed live stop or such a recovery is due |
| 502 | `preset_rejected` | The HomeBase answered with a non-zero code |
| 503 | `capability_unavailable` | The camera's `presets` capability is unavailable |
| 503 | `not_connected` | The Eufy account or backend is not connected |
| 503 | `preset_not_sent` | The client could not send the move, for example because the HomeBase connection failed |
| 504 | `preset_unconfirmed` | No acceptance arrived after the send. The camera may still have moved |

`preset_metrics` in `/v1/state` counts the `commands` that reached the client
and their outcomes `accepted`, `rejected`, `unconfirmed` and `refused`. A
refusal by the bridge itself is not counted.

## Pan and tilt steps, 0.8.58

`/v1/state` advertises `pan_tilt: 1`, and integration 0.8.67 offers its pan and
tilt buttons only then
([issue #430](https://github.com/keesmod/ha-eufy-cam/issues/430)).
`POST /v1/cameras/{serial}/pan_tilt` takes `{"direction": D}`, where `D` is the
JSON string `"left"`, `"right"`, `"up"` or `"down"`. Any other value, such as
`"LEFT"`, `1` or `"rotate360"`, is refused with 400 `invalid_direction`. A body
that is not a JSON object or is larger than 8192 bytes gets 400
`request_failed`, as on the other routes.

Only a camera whose `panTilt` capability is available can turn, see
[camera capabilities](CAMERA_CAPABILITIES.md). Client 0.31.18 extends the
[model list](USAGE.md#pan-and-tilt-steps) to 16 exact models on a HomeBase 3,
four of which also qualify on the experimental standalone route. The bridge hands a
step to the client once. It never retries or queues a step.
Success is HTTP 200 with `{"accepted": true}`. It means that the HomeBase, or
the standalone camera, accepted the step, not that the camera finished turning.
A step is relative. The client's session can resend a step that was not
answered, so one request can occasionally turn the camera more than one step.

The busy, recovery and bound rules of [preset moves](#preset-moves-0841) apply,
with one difference that client 0.31.13 also gives preset moves: a step during
the running live view of the same camera goes on that live session instead of
being refused. With the default `live_max_streams_per_station` of 1 the live
view of another camera on that HomeBase, a starting or stopping live view, a
recording operation or another command refuses it with `station_busy`. This
lets the companion card show its arrows during live view.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_direction` | `direction` is not one of the four strings |
| 404 | `not_found` | The camera is not in the inventory |
| 409 | `station_busy` | Another camera's live session, a starting or stopping live session, a recording or a command holds the HomeBase or standalone camera, or its connection is busy, or the bridge recovers a HomeBase after an unconfirmed live stop or such a recovery is due |
| 502 | `pan_tilt_rejected` | The HomeBase or the standalone camera answered with a non-zero code |
| 503 | `capability_unavailable` | The camera's `panTilt` capability is unavailable |
| 503 | `not_connected` | The Eufy account or backend is not connected |
| 503 | `pan_tilt_not_sent` | The client could not send the step, for example because the connection to the HomeBase or standalone camera failed |
| 504 | `pan_tilt_unconfirmed` | No acceptance arrived after the send. The camera may still have turned |

`pan_tilt_metrics` in `/v1/state` counts the `commands` that reached the client
and their outcomes `accepted`, `rejected`, `unconfirmed` and `refused`. A
refusal by the bridge itself is not counted.

## Talkback, 0.8.58

`/v1/state` advertises `talkback: 1` and `talkback_metrics`, and integration
0.8.67 offers the card's Talk button only then
([issue #434](https://github.com/keesmod/ha-eufy-cam/issues/434)). The socket
`/v1/talkback/{serial}` takes the bridge token like `/v1/live`. It accepts a
camera whose `talkback` capability is available, with client 0.31.13 the
SoloCam S340 `T8170`, eufyCam 3 `T8160`, Video Doorbell Dual `T8213`, Video
Doorbell E340 `T8214`, Floodlight Cam E340 `T8425` and Indoor Cam C220 `T8W11C`
on a HomeBase 3, while the hub plays that camera's live view. On 2026-12-07 a talk through Home
Assistant and bridge 0.8.58-beta.4 played speech on a bench `T8160`, and users
reported talk from the companion card working on a `T8170` and a `T8214`, see
[talkback](USAGE.md#talkback). At
most four talkback sockets are open, and the client runs one talkback at a
time.

On open the bridge asks the client once to start talkback. A started session
sends the text `{"type":"ready"}`. Each binary message after it is one PCM
chunk: signed 16-bit little-endian, 16 kHz, mono, an even number of bytes, at
most 8192. A larger message closes the socket with code 1009 and no reason.
Audio before `ready` is dropped. FFmpeg encodes the PCM into AAC-LC
ADTS frames of 64 ms, and the bridge hands each frame to the client once. The
text `stop` or the socket's close ends the session: the encoder gets its input
end and sends its last frames, then the bridge stops talkback once.

The bridge ends a session itself after 60 seconds, after 3 seconds without a
PCM chunk, for invalid audio, when the encoder fails or holds more than about
4 seconds of input, and when the client ends talkback, for example because the
live view ended. It then closes the socket with code 4000 and the reason, or
1000 `stopped` for a stop. A refused start closes the socket with code 4000 and
the reason before `ready`:

| Reason | Meaning |
|---|---|
| `stopped` | The caller stopped the session |
| `max_duration` | 60 seconds passed |
| `idle` | No PCM for 3 seconds |
| `live_ended` | Talkback ended with the camera's live stream |
| `invalid_audio` | A chunk was empty or odd, or text other than `stop` |
| `backpressure` | The encoder fell behind |
| `encoder_failed` | FFmpeg failed or ended |
| `capability_unavailable` | The camera's `talkback` capability is unavailable |
| `not_connected` | The Eufy account or backend is not connected |
| `live_not_running` | The hub does not play the camera's live view, or it stops |
| `talkback_busy` | Another talkback runs |
| `station_busy` | A command or a recording holds the HomeBase, or the bridge recovers a HomeBase |
| `talkback_rejected` | The camera refused the start |
| `talkback_unconfirmed` | The camera did not confirm the start. The client stopped the live view |
| `talkback_not_started` | The start failed before it was sent |

`talkback_metrics` counts the `sessions` whose start reached the client, how
many `started`, were `rejected`, `unconfirmed` or `refused`, and the `frames`
handed to the client.

## Floodlight, 0.8.54

`/v1/state` advertises `light_switch: 1`, and integration 0.8.63 offers its
floodlight only then
([issue #360](https://github.com/keesmod/ha-eufy-cam/issues/360)).
`POST /v1/cameras/{serial}/light` takes `{"on": true}` or `{"on": false}`. The
bridge accepts only a JSON boolean. A value such as `1`, `"on"` or `"true"` is
refused. A body that is not a JSON object or is larger than 8192 bytes gets 400
`request_failed`, as on the other routes.

Only a camera whose `light` capability is available can switch, see
[camera capabilities](CAMERA_CAPABILITIES.md). With client 0.31.9 that is only
the Floodlight Cam E340 `T8425` on a HomeBase 3. This is experimental.
Switching on and off was reported working on one HomeBase 3 on 2026-12-04, see
[floodlight](USAGE.md#floodlight). From client 0.31.14 it is also the eufyCam
E330 Professional `T8600` there, for its spotlight
([#475](https://github.com/keesmod/ha-eufy-cam/issues/475)). Switching it on
and off was reported working on one HomeBase 3 on 2026-12-11. The client sends
the command of the vendored `Station.switchLight`, see its
[floodlight light](https://github.com/keesmod/eufy-mega-client/blob/main/docs/API.md#floodlight-light-0319).
The bridge hands a command to the client once. It never retries or queues a
command. Success is HTTP 200 with `{"accepted": true}`. It means that the
HomeBase accepted the command. It does not prove that the light switched.

Each camera row whose `light` capability is available also has `light`, `true`
or `false`, or `null` while unknown. From bridge 0.8.55 with client 0.31.10
([issue #388](https://github.com/keesmod/ha-eufy-cam/issues/388)) it is the
client's `Device.light`: whichever came last of a light report from the HomeBase
on the camera's own channel and a command the HomeBase accepted, see the client's
[light state](https://github.com/keesmod/eufy-mega-client/blob/main/docs/API.md#light-state-03110).
It is `null` until the HomeBase reports or accepts a command. A command that
the client ends with `light_switch_unconfirmed`, which the bridge answers with
`light_unconfirmed`, makes it `null` again, unless a light message or hub notify
from the HomeBase came after the send and no later device information reply
changed the value. A refusal and a `light_rejected` failure keep it. The bridge
never writes a requested value itself. A new discovery keeps the value. When
the client replaced the camera, for example because its HomeBase or channel
changed, the bridge's read of the camera's row makes it `null`. When that read
fails, the previous value stays until the client's next `device` event. On
2026-12-05 one owner reported that the value follows a change made in the Eufy
app or by motion on a HomeBase 3, see [floodlight](USAGE.md#floodlight). Rows of
other cameras have no `light` field. Older integrations ignore the field and the
flag.

The busy and recovery rules of [preset moves](#preset-moves-0841) apply, without
the exception for the camera's own live view that preset moves have from bridge
0.8.58. The client refuses a command with `station_busy` while a command, a
recording operation, or a live start or stream on the primary session holds the
HomeBase. With the default `live_max_streams_per_station` of 1, a command during
live view on any camera of that HomeBase is therefore refused. The bridge also
refuses a command, before any client call, while a HomeBase recovery runs or is
due. A recovery waits for a command in flight.

The client waits at most 40 seconds for the HomeBase after the send. The bridge
bounds the whole command, the connection included, at 50 seconds. A client that
closes the request does not cancel the command, because a sent command cannot be
recalled. After an unconfirmed command the client closes the HomeBase session,
so that no queued copy is sent later.

A 409 or 503 refusal came before the send. It switched nothing and can be
retried. After a 504 the light may have switched. Failures use allowlisted JSON
error codes:

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_light` | `on` is not a JSON boolean |
| 404 | `not_found` | The camera is not in the inventory |
| 409 | `station_busy` | A command, a recording or a live session holds the HomeBase, or its connection is busy, or the bridge recovers a HomeBase after an unconfirmed live stop or such a recovery is due |
| 502 | `light_rejected` | The HomeBase answered with a non-zero code |
| 503 | `capability_unavailable` | The camera's `light` capability is unavailable |
| 503 | `not_connected` | The Eufy account or backend is not connected |
| 503 | `light_not_sent` | The client could not send the command, for example because the HomeBase connection failed |
| 504 | `light_unconfirmed` | No acceptance arrived after the send. The light may still have switched |

`light_metrics` in `/v1/state` counts the `commands` that reached the client
and their outcomes `accepted`, `rejected`, `unconfirmed` and `refused`. A
refusal by the bridge itself is not counted. The support download has
`light_reports`, see
[floodlight reports](DISCOVERY_DIAGNOSTICS.md#floodlight-reports).

## Device settings, 0.8.73

Bridge 0.8.64 adds `device_settings: 1` to v1 state and event frames.
Cameras can name a verified owner with `station_serial`. A camera or station
can carry a `settings` array. The list replaces the previous one, including
when absent. Near the frame limit, omit complete lists to preserve the rest
of the inventory. Omitted settings cannot be written. Older integrations
can ignore these fields. Older bridges provide no settings.

Each entry has a stable `key`, a `type`, a boolean `writable` and a `value`.
A switch carries a boolean, a number an integer with `min`, `max` and
`step` (1), and a select one ID from its string `options`. A time is a
device-local 24-hour `HH:MM` string at minute precision. Read-only storage
sensors use whole MiB. A null value means unknown. A local `rtsp_endpoint`
can contain only a private IPv4 `host`, integer `port` and `path` such as
`/live2`, while the NAS switch is on and the session is verified. Never
include credentials or forward a device URL.

Send an authenticated `POST /v1/cameras/{serial}/settings` or
`POST /v1/stations/{serial}/settings` with a single JSON object such as
`{"key":"recording_clip_length","value":30}` (at most 1,024 bytes).
Only the advertised setting on that exact device can be written. The
bridge and client recheck the grant and limits. Cameras reported offline
or switched off keep their readings with `writable: false`. After signing
in again, settings and the T8213 camera switch wait for verified discovery
and an encrypted HomeBase connection. A 200 response with
`{"accepted":true}` confirms command acceptance. Read the next full state
for the value. No automatic retries.

Bad input returns 400, an unknown target 404, a busy owner 409, a refusal
or other command failure 502, an unavailable control or session 503 and a
device timeout 504. An ambiguous timeout can follow a partial write. Error
objects contain a fixed `error` code. Never publish payloads or credentials
in diagnostics. See [settings in Home Assistant](USAGE.md#device-settings).

## Camera switch, 0.8.56

`/v1/state` advertises `camera_switch: 1`, and integration 0.8.65 offers its
**Camera** switch only then
([issue #396](https://github.com/keesmod/ha-eufy-cam/issues/396)).
`POST /v1/cameras/{serial}/enabled` takes `{"enabled": true}` or
`{"enabled": false}`. The bridge accepts only a JSON boolean, as for the
[floodlight](#floodlight-0854).

Only a camera whose `enable` capability is available can switch, see
[camera capabilities](CAMERA_CAPABILITIES.md). With client 0.31.11 that is the
`T8114-Z`, `T8160`, `T8214` and `T8425` on a HomeBase 3 and the `T8400` and
`T8410` on the experimental standalone route. This is experimental. Client
0.31.15 adds the `T8400` and `T8410` on a HomeBase 3 with camera firmware
2.3.1.0 or later, not yet confirmed on hardware. Client 0.31.19 adds the
`T8213` on a HomeBase 3 with a switch reading, configuration rights and
a unique channel. At startup, after reconnecting and after a device is
rebuilt, this model needs a switch reading on the current encrypted
connection. A cloud value or chime report cannot restore power state.
The client sends the command
of the vendored `Station.enableDevice`, see its
[camera switch](https://github.com/keesmod/eufy-mega-client/blob/main/docs/API.md#camera-switch-03111).
A HomeBase 3 accepted it for a `T8160` on the maintainer bench on 2026-12-06,
also through this route with bridge 0.8.56-beta.1.
The other models have no hardware result. Success is HTTP 200 with
`{"accepted": true}`. It means that the HomeBase, or the standalone camera
itself, accepted the command. It does not prove that the camera switched.

Each camera row whose `enable` capability is available also has `enabled`,
`true` or `false`, or `null` while unknown. It is the client's
`Device.enabled`: whichever came last of the camera's enabled parameter in the
connection owner's device information and an accepted command, and before
either the value in the Eufy cloud's device list, see the client's
[camera state](https://github.com/keesmod/eufy-mega-client/blob/main/docs/API.md#camera-state-03111).
A command that ends with `enable_unconfirmed` makes it `null` until the next
report. A new discovery keeps the known value until the bridge reads the
client's row. Rows of other cameras have no `enabled` field. Older
integrations ignore the field and the flag.

The busy, recovery, bound and retry rules of the
[floodlight](#floodlight-0854) apply unchanged. For a standalone camera the
camera itself is the connection that must be free. Failures use the same
statuses with these codes:

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_enabled` | `enabled` is not a JSON boolean |
| 404 | `not_found` | The camera is not in the inventory |
| 409 | `station_busy` | A command, a recording or a live session holds the connection, or it is busy, or the bridge recovers a HomeBase or such a recovery is due |
| 502 | `enable_rejected` | The HomeBase or the camera answered with a non-zero code |
| 503 | `capability_unavailable` | The camera's `enable` capability is unavailable |
| 503 | `not_connected` | The Eufy account or backend is not connected |
| 503 | `enable_not_sent` | The client could not send the command, for example because the connection failed |
| 504 | `enable_unconfirmed` | No acceptance arrived after the send. The camera may still have switched |

`enable_metrics` in `/v1/state` counts the `commands` that reached the client
and their outcomes `accepted`, `rejected`, `unconfirmed` and `refused`. A
refusal by the bridge itself is not counted.

## Live limit per camera, 0.8.55

Every camera row of `/v1/state` carries `live_max_seconds`, the cap in whole
seconds from 120 to 3600 that the bridge enforces for that camera
([issue #381](https://github.com/keesmod/ha-eufy-cam/issues/381)). The
top-level `live_max_seconds_mains` stays unchanged. The bridge decides the cap
per camera:

| Camera | Cap |
|---|---|
| Listed in `EUFY_LIVE_MAX_SECONDS_CAMERAS` (app option `live_max_seconds_cameras`) | Exactly its listed seconds, with or without a battery value |
| Not listed, with a battery value | 120 s |
| Not listed, without a battery value | `live_max_seconds_mains` |
| A serial that is no camera of the inventory | 120 s |

The option is a comma-separated list of `SERIAL=SECONDS` entries, at most 100,
each with a serial of `[A-Za-z0-9_-]{1,64}` and a whole number of seconds from
120 to 3600. A malformed value stops the bridge at startup with an error that
names the entry's position, never the value. The client's `liveUpperBoundMs`
is the highest of `live_max_seconds_mains` and every listed value, and each
start passes the camera's own cap as `maxDurationMs`. The live hub, the client
STOP and the published `live_max_seconds` use the same number. A caller can
only lower a camera's cap, and no HTTP parameter can raise it.

Integration 0.8.64 bounds its relay by `live_max_seconds` plus 5 s. Without the
field, from an older bridge, it keeps the earlier rule: 120 s for a camera with
a battery value and `live_max_seconds_mains` for one without. An older
integration ignores the field, so it still ends the relay of a listed battery
camera after 125 s. Update both together.

`/v1/diagnostics` adds `live_max_seconds_cameras`, `{"listed": N, "matched": M}`
with the number of listed cameras and how many of them are a camera of the
latest inventory, each from 0 to 100, or `null` without a backend. When some
listed serials match no camera, the bridge logs their number once after
discovery. Neither carries a serial.

## HomeBase accessories and guard mode Off, 0.8.44

From bridge 0.8.44 with client 0.31.0, `/v1/state` reports the accessories of
a HomeBase 3 and the recognized doorbell chime
([issue #275](https://github.com/keesmod/ha-eufy-cam/issues/275)). They are
not cameras and not stations. Nothing in this section is confirmed on hardware
yet. `protocol` stays 1. Both additions are new top-level or row keys, which
older integrations ignore.

A new top-level list `accessories` holds at most 100 rows:

```json
{
  "serial": "SYNTHSENS001",
  "name": "Front door",
  "model": "T8900",
  "hardware": "0.0.1",
  "software": "",
  "category": "entry_sensor",
  "station": "SYNTHHB30001",
  "readings": {
    "open": {"value": true, "source": "p2p", "observed_at": "2026-11-19T10:00:00.000Z", "live": true},
    "battery_low": {"value": false, "source": "cloud", "observed_at": "2026-11-19T09:00:00.000Z", "live": false}
  }
}
```

| Field | Meaning |
|---|---|
| `serial` | `[A-Za-z0-9_-]{1,64}`, never the serial of a camera or station in the same frame |
| `name`, `model`, `hardware`, `software` | Strings of at most 256 characters. An unknown version is an empty string |
| `category` | `entry_sensor` (Entry Sensor `T8900`), `keypad` (Keypad `T8960`) or `chime` (Doorbell Chime `T8026`) |
| `station` | The serial of the HomeBase in `stations` for `entry_sensor` and `keypad`. `null` for `chime` |
| `readings` | `open` and `battery_low` for an entry sensor, `battery_low` and `charging` for a keypad, none for a chime. A missing or `null` reading is unknown |

Each reading is `{value, source, observed_at, live}`. `value` is a boolean.
`source` is `p2p` for a value the HomeBase reported on its local session,
`push` for a value from a Eufy push and `cloud` for a value from the account
inventory at discovery. A cloud value is a cached start value, never an
observation. `observed_at` is an ISO 8601 time with zone. `live` is true when
the value was observed during the current HomeBase session. After a HomeBase
session closes, the bridge keeps the last observed value and reports
`live: false` until the next observation. A chime has no readings, because no
protocol for it is known. The bridge never connects to a chime.

The bridge sends a state frame on `/v1/events` when a reading changes. It does
not poll the HomeBase or the Eufy cloud for accessories.

Integration 0.8.53 checks each accessory row on its own. A malformed row, a
duplicate serial, a serial of a camera or station, a sensor or keypad without
a HomeBase in `stations`, or a chime with a HomeBase drops that row only. A
malformed reading drops that reading only. More than 100 rows, or a value that
is not a list, count as no accessories. Camera and station rows stay
all-or-nothing as before.

Each station row gains `extra_modes`, a list of settable guard modes outside
the legacy `modes` list. Today it is `[6]`, Off, on a HomeBase with a paired
keypad, and `[]` otherwise. Off is the mode a keypad sets. `modes` never
contains 6, because integration 0.8.52 refuses a whole frame whose `modes`
holds an unknown value. `guard_mode` and `current_mode` may be 6 on any
HomeBase 3, also without a keypad in the inventory. The integration ignores
unknown values in `extra_modes`. `POST /v1/stations/{serial}/mode` accepts
`{"mode": 6}` only for a HomeBase whose `extra_modes` holds 6, and refuses it
otherwise with 400 `invalid_mode`, before anything is sent.

| Bridge | Integration | Result |
|---|---|---|
| 0.8.44 | 0.8.53 | Accessory devices and entities, Off shown and settable with a keypad |
| 0.8.44 | 0.8.52 | No accessories and no Off option. Off as the current mode shows disarmed on the alarm panel and unknown in Guard Mode. Everything else unchanged |
| 0.8.43 | 0.8.53 | No accessories and no Off option. Everything else unchanged |

## Station-specific guard modes, 0.8.63

For a station with an explicit client control flag, the bridge intersects
the station's own `availableModes` with the recognized standard modes. It
requires a positive flag and a matching connected station with command
encryption. Missing or empty capabilities yield `modes: []`. The same
check applies to a direct mode request before calling the client. The
T8010 route offers no `extra_modes`. A shared account cannot change modes.
With `listed_modes_only: true`, the selector displays only the offered
modes, even when the station reports a different profile. The alarm panel
still reports the effective mode. The flag is absent on older bridges and
the original HomeBase 3 profile, which keeps its keypad Off display.

## Custom guard mode names, 0.8.63

From bridge 0.8.63 with client 0.31.18, each station row in `/v1/state` has
`mode_names`, an object with the names from the Eufy app of the custom modes, for
example `{"3": "Night"}`
([issue #538](https://github.com/keesmod/ha-eufy-cam/issues/538)). A key is the mode
number `3`, `4` or `5` as text. A name has at most 64 characters. A mode without
a name has no key, and without any name the object is empty. `protocol` stays 1.

The client reads the names from the account inventory at discovery, so a new name
appears after a bridge restart or a new sign-in. `POST /v1/stations/{serial}/mode` still
takes only the number. The names are private text and stay out of the log and the
diagnostics download.

Integration 0.8.72 ignores a malformed name or key and keeps the row. Older
integrations ignore `mode_names`. With an older bridge, or without names, the
integration shows Custom 1, 2 and 3 as before.

## Guard mode errors and bounds, 0.8.53

From bridge 0.8.53 with client 0.31.8, a guard mode change recovers from a
HomeBase session that stays open but answers nothing
([issue #349](https://github.com/keesmod/ha-eufy-cam/issues/349)). The client
reads the mode first. When that read gets no answer, it reconnects once and
reads again before it sends anything. The client bounds the change at 45
seconds, the bridge at 50 seconds and the integration's request at 62 seconds.
A newer change for the same HomeBase replaces an older one that is still
running. The bridge never repeats a change.

`POST /v1/stations/{serial}/mode` answers a failure with one of these codes:

| Code | Status | Sent | Meaning |
|---|---|---|---|
| `invalid_mode` | 400 | No | The HomeBase does not accept this mode. |
| `station_unavailable` | 503 | No | The bridge is not connected to Eufy or does not know this HomeBase. |
| `station_unreachable` | 503 | No | The HomeBase did not answer, or the connection to it failed. A silent first read gets one reconnect first. From 0.8.53. |
| `station_busy` | 409 | No | Live view, a recording, another command or a recovery holds the HomeBase. |
| `station_superseded` | 409 | Maybe | A newer change for this HomeBase replaced this one. From 0.8.53. |
| `station_rejected` | 503 | Yes | The HomeBase refused the change. |
| `station_unconfirmed` | 503 | Yes or unknown | No confirmation within the bound, or a failure the bridge cannot classify. The mode may still have changed. |

Bridges before 0.8.53 report `station_unconfirmed` for every failure without
its own code. Integrations before 0.8.62 show every failure as "HomeBase did
not confirm the command".

The client also checks every new HomeBase session, including one that the
protocol layer reopened on its own. A session without an answer to its state
request within 10 seconds is closed. The bridge then logs the fault
`station_unresponsive`, and its idle refresh reconnects the HomeBase within a
minute.

## Existing recordings

- `GET /v1/recordings/{serial}?date=YYYY-MM-DD`: authenticated on-demand P2P calendar query. Returns `{recordings: [{id,start,end,bytes}], returned}`. Dates/times retain the HomeBase calendar values. `returned` is the station response count before camera filtering, not a verified total. No raw device paths or account fields cross the bridge boundary.
- `GET /v1/recordings/{serial}/{id}/video`: downloads one previously enumerated existing file and prepares finite `video/mp4`. Optional `?format=native` preserves H.265 as `hvc1`; the default `h264` converts H.265 for compatibility. H.264 video and AAC audio are copied. From bridge 0.8.66 a [switch from HEVC to H.264](https://github.com/keesmod/ha-eufy-cam/issues/593) within a recording produces one 1080p H.264 track in every mode. The source field names the initial codec. From bridge 0.8.43 the parameter sets in the video decide whether it is read as H.264 or H.265, and audio without ADTS framing is left out, so the MP4 has video only ([#252](https://github.com/keesmod/ha-eufy-cam/issues/252)). AAC-ELD audio with the client's unit boundaries is decoded and encoded as AAC-LC instead, and is left out only when that fails ([#264](https://github.com/keesmod/ha-eufy-cam/issues/264)). Unknown formats are rejected. Output is a seekable MP4 with its metadata moved to the front, preserving complete duration, AAC discovery and native Apple seeking. IDs expire after 15 minutes, are bound to the camera and vanish on restart/reauthentication. The request socket owns cancellation.
- HA exposes authenticated `GET /api/eufy_viewer/recordings/{entity_id}?date=…` and `GET /api/eufy_viewer/recordings/{entity_id}/{id}`. Both enforce entity read permission before reaching the bridge. A browser disconnect cancels the upstream request. These legacy binary routes remain available.
- Preparation is globally serialized against other recording operations and live streams. The operation has a 60-second deadline including response transfer. The client retains its 32 MiB compressed-source limit. The bridge uses a separate 256 MiB temporary output allowance and rejects incomplete output at that limit. Closing the card, changing date, hiding the page or navigating cancels pending work and releases prepared playback. The bridge sends download cancellation on interrupted transfers. No camera livestream is used to produce a recording.
- Native playback uses authenticated `POST /api/eufy_viewer/recordings/{entity_id}/{id}/playback`. Optional `?format=native` is forwarded to the bridge after the same access checks. Both cards request it only when the native video element reports HEVC support, with one H.264 retry for a codec/decode error before or during playback. Recovery preserves the playback position and paused state; both cards show preparation progress or a terminal error. Closing or changing recordings cancels recovery and releases late responses. Network errors, a stalled load and cancellation do not trigger a compatibility retry. It prepares one MP4 and returns a playback path plus a five-minute HA-signed URL. The signature is tied to the requesting refresh token and exact path; it is not a long-lived access token.
- `GET`/`HEAD /api/eufy_viewer/playback/{id}` require HA authentication, the original user and current camera read permission. Full and single-range responses use `Cache-Control: no-store`. Seeking never repeats the HomeBase download. HA uses anonymous files in its configuration volume with one shared 256 MiB allowance, at most eight prepared or pending files and at most eight response readers. In-flight writes and files held by readers after expiry still count toward the allowance. Files expire automatically. See [recording resource ownership](RECORDING_STORAGE.md). Authenticated `DELETE` on that path releases media on close; integration unload/shutdown also releases its entries. Do not share or log signed playback URLs.
- From integration 0.8.64 the preparation also returns `download_url`, a second five-minute HA-signed URL for `GET /api/eufy_viewer/playback/{id}/download`, and `expires_in`, the lifetime in seconds ([#387](https://github.com/keesmod/ha-eufy-cam/issues/387)). That path serves the same prepared file with the same owner, permission and expiry checks and `Content-Disposition: attachment` with a file name. The card sends the recording's HomeBase start as the optional `start` query of the preparation. The name is the entity's object ID and that time, such as `front_door_2026-09-05_12-06-33.mp4`, or the recording ID when `start` is missing or not `YYYY-MM-DDTHH:MM:SS` in ASCII digits. Characters outside `[0-9a-z_]` in the object ID become `_`, so the name stays ASCII. An unknown `start` never refuses playback. Each signature covers only its own path. A download response may take up to 300 seconds, a player response up to 65 seconds. Downloading never repeats the HomeBase download.
- `/v1/state` adds `recording_metrics` (`queries`, `downloads`, `completed`, `remuxed`, `transcoded`, `cancelled`, `active`), separate from the existing live stream counters.

Recording failures use allowlisted JSON error codes: HTTP 409 `live_busy`, `live_stopping` or `recording_busy`; HTTP 410 `recording_expired`; HTTP 503 `recording_unavailable` or `recording_storage_unavailable`. HA forwards only these known codes and the card translates them. Other upstream details remain redacted. Stream metrics additionally count bounded recovery attempts, completions and failures.

## Events timeline (0.3.0)

- `GET /v1/recordings?cameras=SERIAL,SERIAL&date=YYYY-MM-DD` queries each distinct HomeBase. Full-history stations return `{recordings, returned, complete:true}`. A recording includes `id`, `serial`, `start`, `end`, `bytes`, and `thumbnail`. Camera serials must belong to the current inventory. Paths remain private. For full history, failure to establish the bounded complete day is HTTP 503 `history_incomplete`, never a successful partial page. From bridge 0.8.55 with client 0.31.10, a HomeBase 3 (`T8030`) day whose answer stays capped, as some firmware caps it at 100 rows, is read again page by page with 10011, 50 rows per page, and is still returned only when complete ([issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380)). One owner reported a day above 100 recordings loading with firmware 3.8.8.0, not reproduced on the bench, see [compatibility](COMPATIBILITY.md#dated-0864-homebase-3-day-above-100-recordings).
- From bridge 0.8.67 with client 0.31.21, full HomeBase 3 recording rows can include `linked: true` for a recording started by an Eufy automation. This applies to single-camera lists, timelines and type summaries. The rule ID stays private. Integration 0.8.77 includes `linked` in the Events detections and calendar types even without Recorder history. This [recording label](USAGE.md#linked-events) is independent of tracking and never fires an HA event.
- From bridge 0.8.66 with client 0.31.20, append `&tracking=1` to this day query for [camera tracks](USAGE.md#camera-tracks). The HA Events route accepts the same parameter. For two or more requested full-history cameras on one HomeBase 3, a row may include `track_next_id`, the opaque ID of a later recording in this same response, possibly on the same camera. Only reciprocal links with unique references are used. Camera filters and HA permissions still apply. Calendar, summary and preview queries omit links. Private image references and identity fields stay inside the client.
- A list including HomeBase 2 always returns `complete:false`, `preview_cameras` and `truncated`. Home Assistant maps authorized preview cameras to `preview_entities`. `previews_ended` is true only when every HomeBase 2 query stopped with `end_reached`, so a timeout is not read as an empty day. HA forwards a true value. It does not prove a complete day. A partial day may include more than 20 recordings. The bridge reads full-history stations first and still requires complete HomeBase 3 results. Preview IDs only authorize thumbnails. Eligible playback uses a separate handle.
- Authenticated bridge administrators can request `GET /v1/recordings?cameras=SERIAL&date=YYYY-MM-DD&summary=paging` for one HomeBase 2 camera. Only `pages`, `rows` (station counts per answered page), `advances`, `end` and, from bridge 0.8.65, the row counts in `classes` are returned. This read-only diagnostic has no HA entity route. See [paging limits and end reasons](USAGE.md#homebase-2-diagnostics).
- From bridge 0.8.63, adding `&summary=types` to the timeline request keeps the row format but the bridge does not retain those IDs for playback or deletion. HomeBase 2 summaries read only the first page and keep `complete:false` and `preview_entities` in HA. For full history, from integration 0.8.72 the same option on the dated HA events route returns only `{complete:true, types:{"camera.one":["person","ring"]}}`, grouped by camera. It uses the day list's notification matching and, from integration 0.8.75, returns `unclassified` for unlabelled recordings. The full list still returns an empty `detections` array for them. The card requests summaries serially for days from the authorized month while a type filter is active ([#532](https://github.com/keesmod/ha-eufy-cam/issues/532)).
- `GET /v1/recording-days?cameras=SERIAL,SERIAL&month=YYYY-MM` uses SDK `databaseCountByDate`/10008 and returns `{days:[YYYY-MM-DD]}`. The firmware's count flags mark presence, not the number of recordings.
- `GET /v1/recordings/{serial}/{id}/thumbnail` uses only that reference's stored `thumb_path`. It accepts only the matching SDK `image download` event, checks JPEG bytes, caps the response at 2 MiB and waits at most 8 seconds. Missing/malformed previews use HTTP 503 `thumbnail_unavailable`. No frame is captured from a live camera.
- HA exposes `/api/eufy_viewer/events?entities=camera.one,camera.two&date=…` or `&month=…`, mapping bridge serials to entity IDs and dropping non-public fields. Every requested entity is authorized before any bridge call. HomeBase calendar markers additionally require read access to every current bridge camera, since the firmware does not support camera-filtered day presence. Restricted users can still browse their own cameras' dated events.
- HA thumbnail URL: `/api/eufy_viewer/recordings/{entity_id}/{id}/thumbnail`, with the same authenticated entity permission checks as video. All replies have `Cache-Control: no-store`.
- With HomeBase 2 deletion enabled, an eligible list row may include a one-use `deletion_id`. An administrator sends only `{entity_id,deletion_id}` to `POST /api/eufy_viewer/events/delete`. HA checks camera access and sends `{serial,id}` to `POST /v1/recordings/delete-selected`. The response contains `outcome` (confirmed, rejected or unknown) and an optional fixed `reason`. The bridge logs the outcome, reason, numeric result code when available, elapsed milliseconds and send count. Never retry a lost response. Preview and playback IDs are ineligible.
- `POST /v1/recordings/delete` with `{recordings:[{serial,id}]}`, 1 to 100 listed recordings, deletes them from the HomeBase with client `deleteRecordings` and returns `{deleted}` ([issue #499](https://github.com/keesmod/ha-eufy-cam/issues/499)). From bridge 0.8.62 with client 0.31.17-beta.1, and only when the state carries `recording_delete: 1`. The client reads each day again first and deletes nothing when a listed recording changed or went, HTTP 410 `recording_expired`. A failure after a delete command was sent is HTTP 503 `recording_delete_failed`, because some recordings may be gone. A delete is never cancelled by a closed request and never repeated. Each delete that reaches the client is recorded in the diagnostics. Experimental, not yet confirmed on hardware.
- HA exposes `POST /api/eufy_viewer/events/delete` with `{recordings:[{entity_id,id}]}` to administrators only. Every entity is authorized before any bridge call, and the camera's `viewer_recording_delete` attribute tells the card whether its bridge offers the route.
- Event JSON is limited to 4 MiB and 10,000 records across a request; preview memory in the card is capped at 24 images. The list uses 12 visual tiles per page. SDK query limits expand 100 → 500 → 2,000 → 10,000; the final full limit is rejected. A capped HomeBase 3 day uses the 10011 pages above instead. This is verified prefix expansion on the pinned HB3 firmware, not a claimed universal Eufy continuation cursor. The SDK's `start_time` did not act as a cursor on the tested device.

## Migration admission

0.8.0 advertises `migration.version: 1` in authenticated state. The integration prepares its expected camera/station IDs against the previous connected bridge and sends that private baseline to `POST /v1/migration`. The endpoint requires the existing bridge token and matching bridge identity. It writes an immutable allowlisted inventory, accepts identical retries, and rejects replacement or busy-owner writes. No sessions or credentials belong in the request.

The bridge validates the expected inventory before accepting Mega discovery. Existing shared credentials require a prepared baseline. A legacy baseline requires new user-entered Mega credentials. Old credentials and sessions are retained for rollback. Authenticated state exposes fixed migration error codes, never raw errors or private paths.
