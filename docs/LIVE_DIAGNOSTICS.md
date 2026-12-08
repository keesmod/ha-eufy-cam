# Live playback diagnostics

See the [combined playback report](PLAYBACK_REPORT.md) for the player collection
action, loaded-card versions, recording evidence and missing/stale indicators.

For a live view that switches to `Live video without sound`, integration 0.8.9
adds `live_playback` to the Home Assistant integration diagnostic download.
After one attempt, close the view and download diagnostics from the integration's
three-dot menu. This also supplies the integration and HA versions. Since
integration 0.8.47 a beta integration version such as `0.8.47-beta.1` appears
as received. No bridge restart, session reset or repeated login is needed to
collect this report. The card must have loaded the updated integration resource.

The report keeps the last eight WebRTC attempts per integration in memory.
The download includes an attempt for the bridge's longest configured live
session cap plus fifteen minutes after the attempt started (integration 0.8.28 and bridge
0.8.23, fifteen minutes in total before that), so a session that ran to the
cap can still be downloaded for fifteen minutes after its end. The bridge's
live audio rows follow the same window.
Each attempt accepts at most one browser sample at each of five stages: five
seconds after readiness, the first acknowledged presented frame, one second
after unmuted playback is available, fifteen seconds after readiness, and fallback.
Samples are independent of frame acknowledgements and never renew a viewer.
Closing the view cancels its timer. HA restart clears the history.

| Evidence | What it establishes |
| --- | --- |
| `offered`, `answered` | HA dispatched an offer and received a go2rtc answer |
| Browser `offer`, `answer`, `connection`, `ice` | The browser's own signaling and transport state |
| `local_candidate`, `remote_candidate`, `protocol` | Selected ICE route categories, without addresses |
| Relay `source_h264_packets`, `source_aac_packets` | go2rtc received packets from a matching codec source |
| Relay `output_h264_packets`, `output_opus_packets` | go2rtc sent packets to consumers, which may include its internal converter |
| Browser `video_packets`, `video_decoded`, `painted` | Received video, successful decoding and video frame callbacks respectively |
| Browser `ticks`, `acks_sent`, `acks_accepted` | The card's frame confirmation chain |
| Attempt `ticks`, `acks` | HA's forwarded ticks and accepted WebRTC acknowledgements, excluding JPEG acknowledgements |
| Browser `audio_packets`, `audio_samples`, `audio_energy` | Received audio packets, samples and whether decoded energy was nonzero |
| `last_frame_ms`, `ready_state`, `paused`, `muted` | Frame recency and player state at the sample |

Packet counts and nonzero decoded energy do not prove a speaker produced audible
sound. An absent field means unavailable, not zero. No browser samples can mean
an older cached card, direct JPEG selection, failure before readiness, or a
closed connection before the report arrived. Do not infer one of these without
other evidence.

Since integration 0.8.31 a `fallback` has a relay row of its own. When the
bridge's `fallback` message arrives, HA samples go2rtc's counters for the
video stream and the late audio stream before it switches the viewer to JPEG
and before cleanup deletes the streams, and stores the row with trigger
`fallback`. Its `source_h264_packets` against the last browser sample says
whether go2rtc's input had stopped, and its Opus counters whether the late
audio kept flowing. A relay that does not answer within the one-second
timeout leaves no row and never delays the switch. Before 0.8.31 the switch
came first and `record_browser_report` in
`custom_components/eufy_viewer/webrtc.py` skipped the sample, so the go2rtc
counters at a bridge-initiated fallback were known only when an earlier
sample fell inside the gap, as in the 20.8 s attempt of 2026-09-22 in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md). The bridge's own
row for such an attempt is [the bridge video row](#the-bridge-video-row-bridge-0824).
Bridge rows disappear on a bridge restart, so download before restarting the
bridge for an option change.

For example, an installed answer with no packets and unconnected ICE points to
the media route. Packets without decoded video require checking loss, complete frames and decoding. Decoded video
with no advancing frame callbacks points to presentation. Advancing callbacks
without ticks or accepted acknowledgements points to the confirmation chain.
Compare the early sample with fallback to distinguish startup from a later
stall. EOF after fallback can result from intentional stream cleanup.

Reports contain only fixed categories and bounded scalar counters. They omit
SDP, addresses, URLs, credentials, track IDs, camera identifiers and media.
Relay requests have a one-second timeout and 64 KiB response limit. Diagnostic
failure does not stop playback. Review the download before sharing it.

## Issue 10 evidence boundary

The T8134 / 3.3.6.0 / T8030 / 3.8.5.2 reporter confirmed failure over local IP as
well as the external route. The 14 September bridge capture proves incoming
A/V and media output before the 15-second fallback. It does not contain browser
packet, decoder or presentation evidence. Earlier reports also include a
playback timeout after at least one accepted WebRTC acknowledgement.

Synthetic FFmpeg/go2rtc/Chromium tests pass for continuous A/V, video-only, silent
AAC, three-second audio delay and batched audio. Linux tests use the same FFmpeg
5.1.9 version as the bridge. A simulated audio interruption stalls the joint
encoder, which can lead to fallback, but the reporter's capture does not prove
such an interruption. Changing the MPEG-TS interleave limit did not resolve
that simulation and was not retained.

Local camera observations use T8160/T8213 with T8030. They do not establish T8134
hardware acceptance. Issue #10 remains open pending an instrumented attempt from
the affected installation. No new camera compatibility or audio-fix claim is
made by this diagnostic change.

## Bounded video candidate for issue 10

The unpublished integration/card 0.8.10 and bridge 0.8.9 candidate adds the
following scalar evidence. Missing fields still mean unavailable.

| Evidence | Meaning |
| --- | --- |
| Attempt `audio_expected` | The bridge admitted AAC at initial stream setup |
| Browser `audio_negotiated` | The current peer connection has a receiving audio transceiver |
| `video_lost`, `audio_lost` | RTP packet loss counters, which can be negative after duplicates |
| `video_received`, `video_decoded`, `painted` | Complete received frames, decoded frames and presented callbacks |
| `video_nack`, `video_pli`, `video_fir` | Retransmission and keyframe requests |
| `video_jitter_ms`, `audio_jitter_ms` | RTP jitter in milliseconds |
| Per-kind `buffer_delay_ms`, `buffer_target_delay_ms`, `buffer_min_delay_ms`, `buffer_emitted` | Cumulative jitter-buffer delays and emitted counts |

Dividing a cumulative buffer delay by its corresponding emitted count gives
an average delay for that sample. Compare changes between samples when examining
a stall. Packet receipt without decoding can also mean incomplete frames or
loss, including frame damage that does not leave sequence gaps.

The software encoder uses its original libx264 ultrafast/zerolatency defaults,
without an explicit video bitrate or VBV limit. The 4 Mbit/s software cap added
in PR #59 was withdrawn because the reporter's failure was not attributed to
bitrate and its image-quality cost was not measured. The existing NVIDIA
settings and the added playback diagnostics are unchanged.

The following comparison records the experiment, not a deployed fix.

Twenty-four comparisons used identical prerecorded synthetic H.264 sources and
identical AAC input through FFmpeg 5.1.9, go2rtc 1.9.14 and Chromium 152 on Linux.
They compared current transcoding, bounded transcoding and H.264 stream copy.
H.265 retained its H.264 conversion in all three configurations.

| Synthetic input | Current transcode | Bounded transcode | H.264 stream copy |
| --- | --- | --- | --- |
| Moderate, approximately 8.6 Mbit/s | 320 decoded, no loss | 320 decoded, 3.96 Mbit/s, no loss | 320 decoded, no loss |
| Extreme complexity | 16 decoded, 5141 lost, fallback | 315 decoded, 4.00 Mbit/s, no loss | 205 decoded, 939 lost, final frame 4.1 s old |
| Two-second moderate bursts, video-only | 298 decoded, no loss | 297 decoded, no loss | 159 decoded, 253 lost |
| Deliberate RTP gaps | Fallback | Fallback | Fallback |

Ordinary A/V, actual video-only and H.265 conversion remained operational. With
AAC deliberately delayed five seconds but declared present, all routes waited
roughly 5.5 seconds for their first presented frame. All 24 attempts passed the
single-owner, stop and cleanup assertions. Fault-injection binaries were used
only for the deliberate-gap cases and never for normal tests or deployment.

Browser RTP estimated playout clocks were also sampled. For ordinary A/V, the
median absolute audio/video clock difference was 51/75/79 ms for current,
bounded and copy, respectively. Moderate input measured 72/132/66 ms. Initial
transients reached 547 ms across the tests. These are clock estimates from
independently paced inputs, not physical lip-sync or speaker measurements.

The cap prevented overload in the extreme synthetic case. This does not
establish a suitable default or prove that bitrate caused the reporter's
failure. Approximately 8.6 Mbit/s traffic was healthy in the loss-free synthetic
controls. No objective before/after image-quality measurement was performed.
Issue #10 remains open for diagnosis and reporter validation.

## Separate late-audio boundary

Library PR [138](https://github.com/keesmod/eufy-mega-client/pull/138) keeps actual
codec discovery open after the three-second video startup deadline. AAC at
900, 2999, 3001 and 5000 ms is classified with one start event, and current live
metadata reflects its codec. The no-audio deadline is unchanged. This library
candidate is not part of the bridge's still-pinned 0.12.2 dependency.

A separate real browser test started a video-only mux, then supplied AAC after
five seconds. Video continued for 322 decoded/presented frames without fallback,
but the connection had no audio track. This proves the remaining consumer
boundary: initial metadata chooses the mux streams, go2rtc sources and SDP once.
Corrected library discovery alone cannot add audio to that existing connection.
A late-track implementation must explicitly coordinate mux admission and peer
negotiation while preserving video progress, one camera owner and bounded stop.
Increasing the initial wait merely moves the cutoff and is not a solution.

## Audio admission observations

Bridges with audio observation support include up to eight recent attempts in
`support.live_audio`. The matching `live_playback.audio_attempt` identifies the
same stream without exposing a camera identifier. Older bridges omit these fields.

Each attempt reports the camera and owner model/firmware, initial codec metadata
and audio admission. Data observations include first and last data times, largest
inter-chunk gap, chunk-size range and total bytes. Buffered bytes at admission and
at the latest observation distinguish pending data from an empty library stream.
Stream end/destruction and device stop confirmation are separate fields. Missing
first-data fields mean no data was consumed by this observation.

`format` inspects at most 128 ADTS frames or 256 KiB per attempt. It uses a rolling
seven-byte window and skips frame payloads without retaining them. The first and
latest recognized ADTS headers report MPEG version, audio object type, sample rate,
channel configuration, CRC presence, frame length and raw-data-block count. Object
type 2 denotes AAC-LC. Channel configuration is not always a channel count, notably
0 requires a program configuration element. Frame counts, configuration changes,
multi-block frames, skipped bytes, pending frame bytes and the inspection-limit
flag show incomplete framing or changes within the inspected prefix. Trailing
header bytes count an unfinished header search, not decoded samples.

`format_hint` recognizes initial ADTS, LOAS, ADIF, Ogg and RIFF signatures. These
are transport/container hints. Unknown data is not assigned an invented codec.
`first_adts` and `adts` may identify headers after an unrecognized initial prefix.
Structural frame completion does not validate payload decoding, CRC or an AAC
extension such as SBR. This observation is not a universal codec detector.

`pipeline` records each named media/input/output/reader/error/cleanup event at
most once, with at most 48 events. Encoder stderr is classified into fixed
categories, including `media_audio_error`, without copying its contents into the
report. This cached evidence does not require debug logging to be enabled. The
JSON contains no audio payload, raw header bytes or raw encoder messages.
Observations expire from the bounded history or disappear on bridge restart.
From bridge 0.8.39 the event `snapshot_refresh` means a **Refresh snapshot**
press joined that live session while it was already running. A refresh that
starts the session marks the event before this row exists, so this row lacks
it and only the session's `support.live_video` row has it. Integration 0.8.48
keeps the event in the download, and an older integration's allowlist drops it.
From bridge 0.8.58 the event `video_catch_up` marks the first skip to a key
frame, see `catch_up` in [the bridge video row](#the-bridge-video-row-bridge-0824).

Times are milliseconds since the bridge requested the stream, capped at 3600000.
`first_data_after_metadata_ms` starts when the library returns its stream metadata.
These are library stream consumption times, not raw network arrival times. The
observer does not start or consume the stream independently of the existing player.
The format inspection limit does not stop continuity counters or playback.

`initial_codec=none` with `admission=excluded` and later ADTS data exposes a mismatch
between audio admission and the bytes observed. It does not prove those bytes were
absent before admission, because the library may already have buffered them. In
library 0.12.2, metadata can remain `none` after the audio deadline, including
`first_data_codec` and `latest_codec`. Header parsing is independent of that value.
The library may already have normalized the data. No raw protocol audioType,
sequence number or camera timestamp is available from this bridge observation.

The browser's `audio_check` sample runs fifteen seconds after readiness. It adds
actual received-track state, volume, negotiated audio codec/clock rate/channels,
and the existing packet, sample, concealment and energy counters. HA also samples
the matching go2rtc stream. Compare these with bridge admission and output events
using `audio_attempt`. An existing relay packet count does not prove the browser
played it, and decoded energy does not prove a physical speaker emitted sound.

For one collection attempt, install the matching integration and bridge, restart
both, refresh the viewer, enable sound and leave the view open for about 25 seconds
after readiness when possible. Close it, then use Settings > Devices & services >
Integrations > Eufy Security Viewer > integration entry menu > Download diagnostics.
Download before restarting HA or the bridge. If playback fails earlier, download
that attempt as it is instead of requiring it to reach the late sample.

Local tests compare parsed 16 kHz mono and 48 kHz stereo AAC-LC generated by FFmpeg
against FFprobe. Fragmentation, unknown prefixes, CRC/header fields, configuration
changes, incomplete frames, inspection limits, privacy, stream preservation and
browser timer cleanup have regression coverage. Exact T8134 hardware validation
remains open. These observations do not themselves change playback.

## Audio always via the late route, 0.8.20

The T8134 reports in issue #10 showed first AAC 3.96-5.15 s after startup
metadata on a cold camera and 39-41 ms on a warm one, continuous once started
(chunk 160-300 bytes, `max_gap_ms` under one second). The 3-second library
deadline therefore excluded audio on every cold start, and admitted audio was
muxed into the video encoder, which emits nothing until its first AAC frame and
holds video for every audio gap. Bridge 0.8.20 never muxes audio: `ready`
always carries `audio: false`, so `audio_expected` is always `false` for this
bridge and describes nothing about the camera. Read the audio state instead:

| Evidence | Meaning |
| --- | --- |
| Attempt `audio_late` | Furthest late-audio stage HA reached: `announced`, `ready`, `offered`, `answered` |
| Attempt `audio_late_end` | First fixed reason audio ended before video: `unavailable`, `setup_failed`, `signaling_failed`, `upstream_error`, `stopped`; absent when audio outlived the session |
| Relay row `audio_late: true` | The row also includes the late-audio go2rtc stream, so `source_aac_*` and `output_opus_*` describe late audio |
| Browser `audio_late` | The card's audio peer state: `none`, `connecting`, `attached`, `ended` |
| Bridge `audio_supported`, `audio_absent` | Observational only: the library's startup classification no longer selects a pipeline |
| Bridge `audio_input`, `audio_late` | Any audio data arrived; the first complete ADTS frame was offered to the viewer |

The same release stamps encoder output with arrival time instead of the
announced frame rate. The 0.8.11 report of a working local attempt showed the
browser's average jitter-buffer delay per frame growing from 48 ms to 238 ms in
four seconds with zero loss because the HomeBase delivered 16-17.5 frames per
second against a 15 fps header. Encoder output is also bounded (`4M` default,
`EUFY_LIVE_MAX_BITRATE`); the same reports measured 9.8-12.4 Mbit/s unbounded
output with ~96 KB frames, and the failed local attempt showed packets arriving
at ~8 Mbit/s while decoded frames fell from 12 to 1.5 per second.

## Late audio admission, 0.8.17

The [September 15 issue #10 report](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5676491961)
contains complete AAC arriving after startup excluded audio. Client 0.12.2 can
retain metadata `none` throughout that attempt. The bridge now recognizes complete
ADTS frames from the existing audio drain and offers them to an opted-in viewer
without restarting its video or camera session. See [the protocol](PROTOCOL.md#late-live-audio-0817).

`audio_expected` still describes the initial A/V route. A later `audio_late`
pipeline event changes bridge audio admission to `forwarded`. Browser audio
counters include the optional audio peer. Video ICE fields and go2rtc relay
counters continue to describe the original stream, so absence of audio in those
relay counters does not exclude playback through the late audio peer.

Regression tests use real AAC starting six seconds after video. They verify
decoded audio, advancing video, one camera start and stop, and video continuity
when the audio answer is lost. Exact T8134 playback still needs reporter evidence.
The report's external ICE connection failure is a separate acceptance gap.

## Decoder identity and freeze counters, 0.8.29

The 2026-09-20 run on [issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94)
reached the 1800-second cap on an NVIDIA T600 but dropped to the JPEG fallback
at 54.6 s with zero packet loss, a jitter-buffer wait per frame growing from
54 ms to 914 ms, 68 dropped frames and eight PLI, see the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md). Those samples could
not tell an H.264 stream the browser's decoder rejects from decoding or timing
on the PC. Card and integration 0.8.29 add the following scalar evidence to
every browser sample, from the inbound video `getStats` row. Missing fields
still mean unavailable, and an older integration's allowlist drops them.

| Evidence | Meaning |
| --- | --- |
| `video_decoder` | The browser's `decoderImplementation`, a product name such as `FFmpeg` or `ExternalDecoder`, kept only when it is 1 to 64 characters of letters, digits, spaces and `. _ ( ) / : , -` |
| `video_decoder_power_efficient` | The browser's `powerEfficientDecoder`, true for a hardware decoder |
| `video_freezes`, `video_freeze_ms` | `freezeCount` and `totalFreezesDuration` in whole milliseconds, the presentation stalls the browser itself counted |
| `video_pauses`, `video_pause_ms` | `pauseCount` and `totalPausesDuration` in whole milliseconds |
| `video_decode_ms` | `totalDecodeTime` in whole milliseconds, summed over decoded frames |
| `video_processing_ms` | `totalProcessingDelay` in whole milliseconds, from the first packet of a frame to its decoded output |
| `video_assembled`, `video_assembly_ms` | `framesAssembledFromMultiplePackets` and `totalAssemblyTime` in whole milliseconds |

Dividing `video_decode_ms` or `video_processing_ms` by `video_decoded` gives
the average per decoded frame for a sample, and the difference between two
samples gives the average over that interval. A `video_freeze_ms` that grows
between samples while `video_lost` and `video_nack` stay at zero places the
stall after the packets arrived. A `video_decoder` that differs between the
samples of one attempt is a decoder change inside the browser.

`video_decoder` and `video_decoder_power_efficient` exist only when the browser
is allowed to expose hardware capabilities. The WebRTC statistics
specification makes both members absent unless the page's context capturing
state is true, that is the page itself has captured a microphone or camera,
because the decoder name is a fingerprinting vector. A Home Assistant
dashboard page does not capture, so a normal download carries the counters
and not the decoder name, and `chrome://webrtc-internals`, which shows the
native statistics, stays the place to read it. Verified on the maintainer's
bench on 2026-09-21 with integration 0.8.29 and bridge 0.8.23: two popup
attempts on a T8160 with software transcoding from Chromium 152 on macOS
carry `video_freezes`, `video_freeze_ms`, `video_pauses`, `video_pause_ms`,
`video_decode_ms`, `video_processing_ms`, `video_assembled` and
`video_assembly_ms` in all three samples of each attempt (for example 6
freezes of 1800 ms in total, 468 ms of decode time and 36126 ms of processing
delay over 224 decoded frames at 18.7 s), no `video_decoder`, camera and
microphone permission denied for the origin, and the live peer's inbound video
statistics row held no `decoderImplementation` member. Both attempts ended
with `no_viewers` and a device-confirmed stop.

## The bridge video row, bridge 0.8.24

Bridge 0.8.24 keeps one row per live session in `support.live_video`, next
to the audio row of `support.live_audio`. The row has its own random
`attempt` below 2^48 and carries the audio row's attempt as `audio_attempt`,
which is also the `audio_attempt` of HA's `live_playback` row, so one
download places the three rows of one attempt side by side. Integration
0.8.31 projects the row with an allowlist and bounds. An older bridge sends
no rows and an older integration drops them.

| Field | Meaning |
| --- | --- |
| `model`, `codec`, `state` | Camera model, `h264` or `hevc`, and `starting`, `streaming`, `ended`, `failed` or `closed` |
| `input`, `output`, `jpeg` | The P2P video readable from the library, the live encoder's MPEG-TS output and the JPEG frames of the fallback decoder, each with `chunks`, `bytes`, `first_data_ms`, `last_data_ms`, `last_data_age_ms` and `max_gap_ms` |
| `encoder` | `mode` is `software` or `nvidia`, `exits` counts encoder process exits, `stderr_chunks` counts data events on the encoder's stderr at `-loglevel error` (since bridge 0.8.25), and `software_fallback_ms` is the hardware to software transition |
| `encoder`: `frames`, `dropped`, `duplicated`, `out_time_ms`, `bytes` | FFmpeg's own counters from the live encoder's latest progress block since bridge 0.8.25, see [FFmpeg's progress counters](#ffmpegs-progress-counters-bridge-0825) |
| `encoder`: `last_progress_ms`, `last_progress_age_ms`, `last_frame_ms`, `last_drop_ms` | When the latest progress block arrived and its age, and the blocks in which `frames` and `dropped` last rose |
| `readers`, `audio_readers` | The grant's MPEG-TS and AAC readers: `attached`, `backpressure` (destroyed by the bridge because more than 1 000 000 bytes of video or 256 000 bytes of audio were queued for it), `closed` (closed by the client or its connection), `revoked` (destroyed at a grant revoke, an audio stop or the session's end) and `last_destroy_ms` |
| `catch_up` | Since bridge 0.8.58 with integration 0.8.67, for paced video: `skips` counts jumps to the newest waiting key frame after the live encoders fell more than two seconds behind the camera, `frames` the video frames left out, and `max_behind_ms` the furthest the oldest waiting frame was past its slot while the encoders had not taken the bytes already written ([#430](https://github.com/keesmod/ha-eufy-cam/issues/430)) |
| `pipeline` | The session's named events with their elapsed time, each at most once and at most 48, as in the audio row |
| `duration_ms`, `age_ms` | The session's length and the row's age at the download |

Times are milliseconds since the bridge requested the stream, capped at
3600000. `last_data_age_ms` is the time since the last chunk at the moment
of the download while the session streams, and is frozen at the session's
end, so for a finished row it says how long before the end that point
stopped. A missing `first_data_ms` means that point never received data, not
zero. The observation listens on the existing streams and callbacks. It never
starts, pauses or consumes a stream on its own and it changes neither the
fallback timing nor the encoder.

Many `skips` in one session mean the host decoded the camera's video slower
than it arrived. A single skip can also follow a delayed burst of P2P video.
Without the skips the live view falls further behind for the whole session,
as the JPEG fallback of a SoloCam
S340 `T8170` did on bridge 0.8.58-beta.2: 1760 P2P video chunks and 1284
encoded frames in a two-minute session, and a lag behind the camera's own
clock that grew by about 20 seconds in a minute ([#430](https://github.com/keesmod/ha-eufy-cam/issues/430)).
A host where this happens often plays live view at a lower frame rate.
`skips` 0 with `max_behind_ms` above 2000 means the encoders fell behind but
no newer key frame waited to skip to. Either the bridge does not recognise the
camera's key frames, so the view fell behind as before, or the session ended
before the next key frame arrived. The assessment names both cases.

A session started by a **Refresh snapshot** press from bridge 0.8.39 is a
normal live session with a normal `support.live_video` row. Its `pipeline`
has `snapshot_refresh`, and a refresh that joined a running session adds that
event to the existing row. A refresh that was the only viewer ends with
`no_viewers` and `session_end` about one second after its first frame.

Read the row from the source forward. If `input.last_data_age_ms` at the end
covers the gap that produced the fallback, the P2P video from the HomeBase
stopped. If the input kept flowing and `output` stopped, the live encoder
stalled, `encoder.exits` says whether its process ended, and since bridge
0.8.25 FFmpeg's counters say which stage inside it stopped. If the output
kept flowing and `readers.backpressure` rose, the bridge dropped go2rtc's
reader because go2rtc stopped reading. If the output kept flowing with the
reader attached, the stall is in go2rtc's input or later, and the `fallback`
relay row places it against go2rtc's counters. The `jpeg` point follows the
input through a separate decoder with its own buffering, so it dates the
input less precisely than `input` itself. `assessment.findings` adds a
`video_stall` finding for a finished row whose input, output or JPEG frames
stopped more than 6 s before the end, naming each point with its age.

Bridge rows live in the bridge's memory: the last eight sessions, each kept
for the longest configured live cap plus fifteen minutes, and a bridge restart drops
them all. Download before restarting the bridge for an option change. The
row contains no URLs, serials, encoder text or media bytes. Local tests cover
the counters against real FFmpeg output, the gap measurement, the frozen age
at the end, the reader classification, the retention, the bounds and the
privacy of the row, and the integration's fallback sample.

The first field row, on 2026-09-23 from the external tester of issue #94 with
NVIDIA transcoding on a T8425, read exactly as the paragraph above describes:
the input and the JPEG frames flowed to the session's end, the encoder output
stopped 21268 ms before it with the process alive, no stderr and no
backpressure, and the relay row at the fallback equalled the browser's frame
count. That places the stall inside the encoder process, which a bridge
0.8.24 row cannot split further. Bridge 0.8.25 adds FFmpeg's progress
counters for that, see the next section. The numbers are in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md).

## FFmpeg's progress counters, bridge 0.8.25

Bridge 0.8.25 starts the live encoder with `-progress pipe:3 -stats_period 1`.
Once its output is set up, FFmpeg writes a block of key=value lines to a
fourth pipe about once a second, also while it emits no output, and the row
keeps the counters of the latest block in `encoder`. The bridge always drains that pipe,
keeps only whole numbers of the five keys below, caps them at 2^31 - 1 and
drops every other line, so no FFmpeg text enters the row. Integration 0.8.32
projects the fields with the same allowlist and bounds. Media flow, the
fallback timing and every other encoder argument are unchanged.

| Field | FFmpeg key | Meaning with the FFmpeg 5.1 of the bridge images |
| --- | --- | --- |
| `frames` | `frame` | Frames the video sync handed to the encoder |
| `dropped` | `drop_frames` | Frames the video sync dropped, which FFmpeg logs at verbose level only |
| `duplicated` | `dup_frames` | Frames the sync duplicated, zero with the encoder's `-fps_mode vfr` |
| `out_time_ms` | `out_time_us` | The time of the last packet the muxer wrote, on the wall-clock stamps, in milliseconds |
| `bytes` | `total_size` | Bytes the MPEG-TS muxer wrote, including its not yet flushed buffer |

`last_progress_ms` is when the latest block arrived, and `last_frame_ms` and
`last_drop_ms` are when a block showed `frames` or `dropped` higher than the
block before it, in milliseconds since the bridge requested the stream.
`last_progress_age_ms` is frozen at the session's end like the ages of the
three points, so for a finished row it says how long before the end FFmpeg
last reported. A missing field means FFmpeg has not reported it, not zero.
After a hardware to software fallback the counters are those of the
replacement process.

The Docker and app images install Debian Bookworm's FFmpeg 5.1, where
`frame` counts the frames handed to the encoder. FFmpeg 6.1 and later count
the packets the muxer wrote instead, so with a newer FFmpeg a stop of
`frames` covers the encoder as well as the decoder.

When the encoder output stopped more than 6 s before the end, the input
flowed more than 6 s past that stop and FFmpeg kept reporting more than 6 s
past it, the `video_stall` finding names the stage inside FFmpeg:

- `frames` rose more than 2 s after the last output chunk: frames reached
  the encoder, and the encoder or the muxer emitted nothing. `bytes` against
  `output.bytes` shows whether the muxer wrote them.
- `frames` stopped and `dropped` rose more than 2 s after the last output
  chunk: the video sync dropped the frames, which happens when their
  wall-clock stamps fall behind the last output.
- Neither rose: the decoder delivered no frames.

Otherwise the finding stays as it was. The 2 s margin covers two one-second
blocks, because the first block after the last chunk can still count frames
from before it. Local tests cover the parser against split, overlong and
non-numeric lines, the drained pipe and the replaced or stopped process, real
FFmpeg blocks during a paced encode, the frozen age at the end, the software
fallback, the projection and the three findings.

The first field row with these counters, on 2026-09-24 from the external
tester of [issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94) with
NVIDIA transcoding on a T8425, gave the sync case: `frames` stood still at 625
from 47.4 s while `dropped` rose to 429 until 0.6 s before the end. The stamps
fell behind because FFmpeg rebuilt the filter graph mid-stream, which it does
when a decoded frame's size or pixel format changes. `setpts` then sets
`RTCSTART` again, the stamps restart near 0, and the sync drops every frame
until they catch up with the old clock, which takes as long as the previous
graph had run. Bridge 0.8.27 stamps from the moment it starts the encoder
process instead, so a rebuild keeps the clock and the sync drops nothing
([issue #122](https://github.com/keesmod/ha-eufy-cam/issues/122)). The numbers
are in the [2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md).

The same tester's next NVIDIA attempt on the T8425, with bridge 0.8.27 on
2026-09-24, played 187.6 s on WebRTC until the view was closed: `frames` rose
to 2790 in the last block, `dropped` stayed 0 and the output flowed to 10 ms
before the end with no gap above 1306 ms. The row cannot show whether a
rebuild happened during that attempt. The numbers are in the same record.

## Live start stages, bridge 0.8.28

Bridge 0.8.28 with client 0.21.0 adds a `start` object to every
`support.live_video` row. It says how far the library's live start got, in
milliseconds since the bridge requested the stream, on the bridge's clock like
the rest of the row:

| Field | Stage |
| --- | --- |
| `session_ready_ms` | The camera's P2P session is connected, and encrypted unless an experimental standalone camera went on without a command key. With `live_max_streams_per_station` above 1 this is the camera's own session |
| `issued_ms` | START was handed to that session |
| `result_ms` and `return_code` | The station answered START, with its numeric return code, 0 for success |
| `no_data_end_ms` | The P2P library ended the stream because no media followed, 5 s after the station's answer or 20 s after START without one |
| `metadata_ms` | The stream's metadata arrived, just before `hevc` or `h264` |

The object exists from the row's first moment, so an empty object means no
stage yet, and a row without it comes from an older bridge. Each field is kept
once, only the first answer to START counts, and a return code outside a
32-bit integer is omitted. Integration 0.8.35 projects the fields with the
same bounds. Media flow, the fallback timing and every other row field are
unchanged.

When a finished row received no P2P video, the `live_start` finding in
`assessment` names how far the start got: the session never became ready,
START went out without an answer, the station refused START with its return
code, or the station answered and sent no stream, each with its time and, when
it happened, the moment the P2P library gave the stream up.

On 2026-09-24 the tester of
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94) had three T8425
starts in which the HomeBase sent no stream within 10.8 to 20.2 s although
the camera's P2P session answered commands. The client then dropped the
station's answer to START
([eufy-mega-client issue #187](https://github.com/keesmod/eufy-mega-client/issues/187)),
so those rows could not say which of these it was. The numbers are in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md).

## AAC-ELD live audio, bridge 0.8.44

A Video Doorbell S4 `T8215` sends live audio type 7 (`aac-eld`) as raw AAC-ELD
units, one per P2P audio message, without ADTS headers
([#269](https://github.com/keesmod/ha-eufy-cam/issues/269)). Its recordings
carry the same audio, which bridge 0.8.43 decodes, see
[recording conversion](NVIDIA.md). Until bridge 0.8.44 the late audio reader
stopped at the first header that was not ADTS, so live view had no sound.

From bridge 0.8.44 a decoding stage takes the place of the live audio stream.
When the first audio bytes arrive and the client names their codec `aac-eld`,
the stage splits the audio into units at the client's frame timing, also after
pacing on the camera clock. The helper `/usr/local/bin/eufy-eld-decode` decodes
them in its stream mode under the recording config `f8f03000`, 16 kHz mono
with 480 samples per unit, and writes each unit's PCM at once. FFmpeg encodes
that PCM to ADTS AAC-LC at 64 kbit/s, which reaches the `/audio` route and
go2rtc like the audio of other cameras. ADTS audio that the client names at
the start keeps its previous path. When the codec is only known with the first
audio frame, the stage passes audio other than AAC-ELD on unchanged.

The stage never pauses the camera's audio stream and video never waits for it.
When the decoder or FFmpeg cannot start or ends, more than one unit in ten
fails to decode from the 50th unit on, a unit is impossible, or a unit waits
more than two seconds for its PCM or 4,096 units wait at once, the stage stops
both processes and ends only the audio. Live video then plays on without
sound, as before. A burst of units after a P2P stall passes, because the
helper decodes it well within those two seconds. A stalled FFmpeg ends the
audio only after the pipes in between are full, about six seconds in all.
Unlike recordings, live audio has no check of the camera clock against the
config's 30 ms per unit, because units lost on the way would disturb it. The
log line shows the measured step as `frame_ms` instead.

Each live session whose audio went through the decoder writes one line to the
bridge log when it ends, as information after a normal end and as a warning
otherwise. It has numbers and fixed values only:

| Field | Meaning |
| --- | --- |
| `outcome` | `ended` when the stream ended or the viewer left. Otherwise why the audio ended early: `decoder_unavailable`, `decoder_failed`, `decode_errors`, `encoder_unavailable`, `encoder_failed`, `frames_size`, `frames_overflow` or `backlog` |
| `units` | Units written to the decoder |
| `errors` | Units the decoder could not decode, from its report every 100 units or its exit with code 7. Missing before its first report, so in sessions under about three seconds |
| `frame_ms` | The mean step of the camera clock per unit, 30 for the config's 480 samples at 16 kHz. Lost units lengthen it, a camera clock that jumps can move it either way, and it is missing unless the step is above 0 and below 1,000 ms |
| `exit_code` | The exit code of the process that ended the decoding, `7` for too many decode errors |
| `output_bytes`, `first_output_ms` | ADTS bytes handed to the late audio reader, and when the first arrived after the first unit |
| `duration_ms`, `skipped_bytes` | How long the stage decoded, and audio bytes without frame timing that it dropped |
| `stop_confirmed` | Both processes exited within a second of their stop |

This line is in the bridge log only, like the recording lines. The HA
diagnostics download shows the live audio row of the attempt, whose `header`
is `other` for this audio, but not the decoding.
