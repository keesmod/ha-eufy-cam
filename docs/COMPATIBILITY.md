# Compatibility and community testing

You can install ordinary upgrades without a maintainer having tested your exact
hardware. Missing test evidence is not an incompatibility verdict. Actual missing
protocol support and [migration checks](MEGA_MIGRATION.md) still apply, including
the check that existing devices remain present. Reports are voluntary.

We record unconfirmed implementation, reported working, confirmed behavior,
known problems and not implemented per feature. A reproducible community report
can establish confirmed behavior without maintainer ownership of the device.
Keep versions, firmware, topology, date and source with every result. Partial
reports count, and historical evidence keeps its original date after upgrades.
See the [shared policy](https://github.com/keesmod/eufy-mega-client/blob/main/docs/COMMUNITY_VALIDATION.md)
and [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md).
Camera models recognized after the
[dated 0.7.1 acceptance](#dated-071-hardware-acceptance), based on owner reports
or public evidence, are listed under [community results](#community-results).
The model matrix also lists models with software evidence only.

The historical results below come from one maintainer installation. The dated
0.7.1 acceptance now records exact models and firmware. These results do not
certify whole camera families or additional installations.

| Component or feature | Confirmed evidence | Still to confirm |
|---|---|---|
| Home Assistant | 2026.9.0 | Later releases and other installations |
| HomeBase | HomeBase 3, T8030, firmware 3.8.6.0 | Other HomeBase 3 firmware and standalone storage |
| Cameras and snapshots | Four camera entities available. All four snapshots returned successfully | Exact camera models and wider combinations |
| Stored recordings | H.264/AAC and native H.265/AAC `hvc1` playback. T8213 doorbell 1600×2300 clips played to completion in the macOS app, including a 49-second clip and seeking. H.264 compatibility conversion also decoded successfully. | Other HEVC profiles, installations and large archives. Audible output was not independently assessed |
| Events browsing | Date/camera filters, calendar presence, stored previews, previous/next playback. 95 known-camera files on a tested day | Other retention windows and firmware limits |
| Live WebRTC | Hardware video at 1920×1080. Automated video/audio decoding tests | Audible output on each camera, physical iPhone background behavior and remote routes |
| Home Assistant macOS app | App 2026.9.0 build 2026.2874: native H.265 recording playback through both cards. JPEG live playback after client capability detection. 249 decoded frames and confirmed stream cleanup | JPEG has no audio. Other macOS app versions |
| Home Assistant iOS app | Maintainer user report on 2026-09-09: live image starts in about 3 seconds | App/iOS versions and independent reproduction |
| Windows Chrome | Maintainer user report on 2026-09-09: live image starts in about 6 seconds, stored recordings in 3–5 seconds | Browser version, clip details and independent reproduction |
| Bridge app | amd64 tested on hardware | aarch64 hardware acceptance |
| Viewer cleanup | Normal close, cancellation and zero remaining active/quarantined streams in live validation | Long-term battery measurements and physical stop during a hard host/network failure |

HomeBase 2 supports a limited set of local media features. See the
[station comparison](#homebase-stations) and the client’s
[topology inventory](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#topology-inventory).

Detailed evidence: [0.3.0 validation](VALIDATION_0.3.md). Model support in the underlying SDK alone does not count as a successful installation report.

## Experimental device settings

[Viewer #563](https://github.com/keesmod/ha-eufy-cam/issues/563) uses
[the client's existing routes](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#device-settings-03119).
Software tests cover the T8160 and T8213 on T8030 separately from T8140-R
on T8010 firmware 3.4.2.6. Other admitted cameras on T8030 can offer a
subset. An unlisted variant or standalone camera has no settings route.
The T8213 also gains the existing **Camera** switch when the account can
configure the device and the doorbell reports the setting.
Physical changes are unverified. See [device settings](USAGE.md#device-settings)
for privileges, conditional controls and features that stay in the app.

On 2026-12-29 a T8213 (0.2.1.8) on a T8030 (3.8.9.4) supplied the
[Package Guarding](https://github.com/keesmod/ha-eufy-cam/issues/566)
schedule and an unrecognized switch reading. After the owner switched
the feature off and back on in the Eufy app, Viewer 0.8.73-beta.1
displayed both states and the matching times without a restart.
This verifies readback. Commands from Home Assistant were simulated.

## Independent Mega backend in 0.6.0

Tested on T8030 firmware 3.8.6.0, three T8160 cameras on 3.4.3.0 and a T8213
doorbell on 0.2.1.8. Test and production HA checks covered all four snapshots and
WebRTC video/audio, native H.264/H.265 and converted recordings, a complete
138-record day with camera filters, observed Guard Mode and stream cleanup.
Real rings/person/pet events and recognized names reached HA. The existing
fifteen entity identities were preserved.

An agreed overnight observation lasted about 11 hours 26 minutes, with no
unwanted stream starts. HA recorder independently covered gaps caused by an
expired token in the auxiliary observer. This is not a completed 24-hour or
battery-life test. See the library's [full results and limits](https://github.com/keesmod/eufy-mega-client/blob/main/docs/COMPATIBILITY.md).

## Dated 0.7.1 hardware acceptance

On 2026-09-11, camera #20 completed the 0.6.4 to 0.7.1 upgrade and actual rollback
on HA 2026.9.1, amd64 and Node 24.21.0. T8160 firmware 3.4.3.0 and T8213 firmware
0.2.1.8 used T8030 firmware 3.8.6.0. Stored snapshots, decoded live video/audio,
confirmed stop, complete recording queries, decoded recording audio/video and
seeking passed for both tuples. Fifteen HA identities and dashboard/automation
content were preserved. A real T8160 person event reached HA after a fresh
upgrade. Cleanup and recovery passed. See the [full record](CAMERA_UPGRADE_ROLLBACK_2026_09_11.md).

The historical 0.7.2 candidate used bridge 0.7.1 and client 0.10.0 without a new
physical claim. The later [0.8.0 acceptance](https://github.com/keesmod/ha-eufy-cam/issues/31)
covers the declared T8160/T8213/T8030 combinations, migration and retained-release
rollback, including a real doorbell event. Other combinations retain their own
evidence. See the [0.8.0 upgrade guide](MEGA_MIGRATION.md).

## Dated 0.8.21 concurrent live test

On 2026-09-18, after the 0.8.21 bridge deployment on HA OS 2026.9.2 and amd64,
two T8160 (firmware 3.4.3.0) on one T8030 (firmware 3.8.7.4) streamed live at
the same time through the bridge with `live_max_streams_per_station: 2` on the
JPEG transport. Both stops were device-confirmed, a third camera was refused at
the limit before any device command, and station telemetry, push and snapshots
were intact afterwards. Later that day, with integration 0.8.22 and its inline
card mode, two inline cards played the same two T8160 through WebRTC at 1920 by
1080 in Chromium at the same time with the bridge option at 4, and both closed
with device-confirmed stops. Later still, with integration 0.8.23 and four
autostart cards with the option at 3, two cameras played at the same time in
each of two rounds while the third admitted camera timed out at startup and
the fourth card was refused. See the
[test record](CONCURRENT_LIVE_2026-09-18.md).

On 2026-09-19, with the option at 3 and bounded diagnostics, three T8160
(firmware 3.4.3.0) on that T8030 (firmware 3.8.7.4) streamed live at the same
time through the bridge on the JPEG transport, in a staggered round, a
simultaneous round and a simultaneous round that replaced one camera with the
T8213 doorbell (HEVC). All three admitted cameras reached `frame_ack` in every
round, every stop was device-confirmed, and there were no startup timeouts, stop
retries, recovery attempts or quarantine. Software transcoding of three streams
saturated the 2-core host CPU (six ffmpeg processes) while still delivering about
6 to 8 JPEG frames per second per camera. This shows the earlier third-stream
browser timeout was on the WebRTC consumer path and host CPU headroom, not the
HomeBase, the P2P sessions or the bridge encoder. Three concurrent WebRTC streams
in a browser on this software-transcoding host remain unverified. See the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md).

An external tester reported a second HomeBase 3 (T8030 firmware 3.8.5.2) with
T8416, T8417 and T8425 on an NVIDIA T600: three streams reached `frame_ack`
together with the GPU at about 7 percent, with an intermittent third-stream
`fallback_startup_timeout` that a Home Assistant side card-lifecycle change
resolved. Reported, not independently reproduced. Source: comments on
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

On 2026-10-06 the same tester reported four concurrent live streams on that
HomeBase 3, now with four cameras including the Wired Cam C31 T817L (firmware
2.1.0.3), `live_max_streams_per_station: 4` and NVIDIA live acceleration, with
stable playback while all four ran. Their dashboard starts and switches the
cameras one after another rather than at the same moment, which they found
more reliable with the HomeBase. The report does not state the transport, the
versions or whether every stop was device-confirmed. The day before, the tester
ran integration 0.8.38 with bridge 0.8.30 and gave the C31 firmware. Reported,
not independently reproduced. Sources:
[comment on issue #136 of 2026-10-06](https://github.com/keesmod/ha-eufy-cam/issues/136#issuecomment-6018970178)
and, for the firmware and versions,
[comment of 2026-10-05](https://github.com/keesmod/ha-eufy-cam/issues/136#issuecomment-5993196872).

## Dated 0.8.27 mains powered live session

On 2026-09-19 an external tester ran one mains powered T8425 (firmware 1.6.4.6,
reported without a battery value) behind a second HomeBase 3 (T8030 firmware
3.8.5.2) with an NVIDIA T600, bridge 0.8.22 with client 0.14.0, integration
0.8.27, `live_max_streams_per_station: 3` and `live_max_seconds_mains: 1800`,
for one session in the bundled card from a Windows PC that stayed on the page.
The session ended at 1800.156 s with `camera_timeout`, `stream_failure` and
`session_end` and without a `no_viewers`, the stop was device-confirmed 27 ms
after the stop request without a retry, two guard mode changes from Home
Assistant applied during the session without interrupting it, the recovery
counters did not change and nothing was quarantined, and the GPU returned to
idle after the end. That verifies the raised cap, the free primary session for
control and the confirmed stop on this hardware. The session switched from
WebRTC to the JPEG fallback at 18.4 s (`fallback_playback_timeout`, no frame
acknowledgement for 6 s with the page visible), so the 30 minutes ran on the
JPEG transport and a long WebRTC session on this hardware is not verified.

The tester's redacted diagnostics download of that run, taken about three
minutes after the end, holds no `station_connection` event between the start of
the session at 20:37:11 UTC and its end at 21:07:12 UTC, so the HomeBase
connection stayed up for the whole session. After the bridge start at 19:03 UTC
the download holds exactly four HomeBase disconnect and reconnect pairs, all
between 19:55:33 and 19:56:36 UTC during the rapid and concurrent attempts
before the run, each reconnecting within 1.3 s, and the bridge counted four
completed recoveries before and after the run. A completed recovery closes the
station session after the confirmed STOP and reconnects it by design, so those
four pairs are the four recoveries and that download holds no HomeBase
reconnect the bridge does not explain. Seven of the eight pairs in the morning
download recorded in the [2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md)
remain without a bridge explanation.
Reported, not independently reproduced. Source: comments on
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.28 mains powered live session

On 2026-09-20 the same external tester ran the mains powered T8425 (firmware
1.6.4.6) behind the second HomeBase 3 (T8030 firmware 3.8.5.2) with the NVIDIA
T600 again, now with bridge 0.8.23 and client 0.14.0, integration 0.8.28, Home
Assistant 2026.9.3 on Home Assistant OS 18.2 in a VM,
`live_max_seconds_mains: 1800`, `live_max_streams_per_station: 3`,
`live_acceleration: nvidia` and diagnostics on, for one session in the bundled
card from Google Chrome 153 on Windows with the page visible, one camera and no
guard mode change. The session started at 18:48:56 UTC, reached `frame_ack` at
2.3 s and ended at 1800.219 s with `camera_timeout`, `stream_failure` and
`session_end`. The bridge's audio row holds the device-confirmed stop, the
stream ended and destroyed, and AAC arriving until 1800.157 s. No
`station_connection` event occurred after the bridge's start-up connection at
18:39:42 UTC. The redacted diagnostics download, taken 11 s after the end,
holds the attempt's playback report and the bridge's audio row, which is the
0.8.28 retention fix working after an 1800-second session.

The session switched from WebRTC to the JPEG fallback at 54.6 s
(`fallback_playback_timeout`). The tester's Home Assistant core log holds two
go2rtc warnings with `error="unexpected EOF"` for the bridge's media URL at
20:49:51.024 local time, which is 18:49:51.024 UTC. On the bridge's own clock
the fallback event is at 18:49:51.02 UTC, the same moment. The bridge's fallback
revokes the media grant and destroys both HTTP readers of that grant, the
MPEG-TS video and the late audio AAC (`bridge/src/media.ts`, `revoke`), so
go2rtc logs one EOF per reader. The two warnings are the effect of the fallback
and not its cause. The card's four samples in the download locate the break on
the browser's receive side, with the numbers in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md): packets and frames
kept arriving without a lost packet or a NACK, but the average wait per frame
in the browser's jitter buffer grew from 54 ms between 2 and 7 s to 635 ms
between 7 and 17 s and 914 ms between 17 and 55 s against a target of about
45 ms, 68 frames were dropped, the browser sent eight keyframe requests that
go2rtc cannot pass to an HTTP source, and at the fallback 29 frames had left
the jitter buffer without being decoded. The 1800-second cap, the confirmed
stop and the free primary session hold on this hardware. A long WebRTC session
on it remains unverified, and whether the H.264 stream from the T600 or the
decoder and timing of that PC's browser breaks the leg is not decided by this
download. Reported, not independently reproduced. Source: comments on
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.29 attempts with the decoder and the encoder swapped

On 2026-09-22 the same external tester ran the mains powered T8425 (firmware
1.6.4.6) behind the second HomeBase 3 (T8030 firmware 3.8.5.2) with bridge
0.8.23 and client 0.14.0, integration 0.8.29, Home Assistant 2026.9.3 on Home
Assistant OS 18.3 in a VM, `live_max_streams_per_station: 3`, diagnostics on,
one camera, no guard mode change, from Google Chrome 153 on Windows with the
page visible, in the two discriminating configurations asked for on issue #94.
First with the browser's hardware video decoding disabled in `chrome://flags`
and `live_acceleration: nvidia`, where the tester read
`decoderImplementation=FFmpeg` and `powerEfficientDecoder=false` in
`chrome://webrtc-internals`: two attempts switched from WebRTC to the JPEG
fallback (`fallback_playback_timeout`) at 20.8 s and 50.9 s. Then with
hardware decoding restored and `live_acceleration: software`, the bridge
recreated for the option and the value verified in the running container: one
attempt switched at 54.2 s and one ran at least 16.6 s without a fallback and
ended for a reason the download does not carry. Neither the NVIDIA T600 nor
the Windows hardware decoder is needed for the fallback on this installation.
The download confirms the decoder swap by itself, 3.3 to 3.6 ms of decode time
per decoded frame in the two attempts with hardware decoding off and 0.6 to
0.9 ms in the two with it on. The encoder setting is the tester's report,
because the two bridge recreations dropped the bridge's own rows for all four
attempts.

In the attempt that switched at 20.8 s the video stopped before the browser.
At the card's sample 2.1 s after the last painted frame go2rtc had received
204 H.264 packets from the bridge's stream and sent 204, equal to the frames
the browser had received and decoded, and at the fallback sample 3.6 s later
the browser's video counters were unchanged, 204 frames, 4157 RTP packets and
4785975 bytes, while the late audio peer had received 179 further Opus packets
at its normal rate. So go2rtc's video input delivered nothing for at least the
two seconds before that sample and no video reached the browser for 5.75 s,
with the audio of the same camera and P2P session flowing. The tester's
Home Assistant core log holds one go2rtc `unexpected EOF` in that attempt's
window, at the fallback moment, and none before it, so the bridge neither cut
go2rtc's reader nor lost its encoder process before the fallback, see the
test record. In the two attempts
that switched after 50 s the download cannot say whether video was still
arriving during the final gap of more than 6 s, because the fallback sample
carries no go2rtc row when the bridge initiated the fallback and the bridge's
rows are gone. Every sample is in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md). A bridge video row per
attempt and a go2rtc sample at the fallback are in bridge 0.8.24 and
integration 0.8.31 (#114, released in v0.8.31 on 2026-09-23), see
[issue #112](https://github.com/keesmod/ha-eufy-cam/issues/112) and the next
section. The 1800-second cap, the confirmed stop and the free primary session
are not touched by this run. Reported, not independently reproduced. Source:
comments on [issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.31 attempt with the bridge video row

On 2026-09-23 the same external tester ran the mains powered T8425 (firmware
1.6.4.6) behind the second HomeBase 3 (T8030 firmware 3.8.5.2) with bridge
0.8.24 and client 0.14.0, integration 0.8.31, Home Assistant 2026.9.3, Google
Chrome on Windows with the browser's hardware video decoding disabled and
`live_acceleration: nvidia`, diagnostics on, one camera, and downloaded 25 s
after the session's end without a restart or an option change. The attempt
switched from WebRTC to the JPEG fallback (`fallback_playback_timeout`) at
51.1 s. The bridge video row of #114 locates the stop in the bridge's live
encoder process: the P2P video from the HomeBase flowed to the session's end
(973 chunks, the last 66 ms before the end, no gap above 399 ms) and the JPEG
decoder produced frames from the same bytes to the end, while the encoder's
MPEG-TS output stopped at 45.1 s and did not resume in the 21 s to the end,
with the process alive, silent on stderr at error level, and go2rtc's reader
attached without backpressure until the fallback revoked it 6.0 s after the
last chunk. The go2rtc sample at the fallback equals the frames the browser
received, so nothing after the encoder held a frame back. Because the input
count and the JPEG decoder sit on the stream piped into the encoder's stdin,
the encoder kept reading its input, and the stop is inside FFmpeg: the CUDA
HEVC decoder, the VFR sync or the NVENC encoder and the muxer, which the row
cannot separate.
[Issue #116](https://github.com/keesmod/ha-eufy-cam/issues/116) added FFmpeg's
progress counters to the row for that (#118, released in v0.8.32 on
2026-09-23), see the next section. Not yet covered on 0.8.31:
`live_acceleration: software`. Every number is in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md). The 1800-second cap,
the confirmed stop and the free primary session are not touched by this run.
Reported, not independently reproduced. Source: comments on
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.33 attempt with FFmpeg's counters

On 2026-09-24 the same external tester ran the T8425 (firmware 1.6.4.6) behind
the second HomeBase 3 with bridge 0.8.26 and client 0.18.1, integration 0.8.33,
Home Assistant 2026.9.3, Google Chrome on Windows with the browser's hardware
video decoding disabled and `live_acceleration: nvidia`, one camera,
diagnostics on, and downloaded 4.5 s after the session's end without a restart
or an option change. The attempt switched from WebRTC to the JPEG fallback
(`fallback_playback_timeout`) at 52.8 s. FFmpeg's progress counters name the
stage: the video sync dropped every frame. From 47.0 s the P2P video and the
JPEG frames kept flowing to the end, while the encoder's frame count stood
still at 625 and its drop count rose to 429 until 0.6 s before the end, with
the process alive and silent. The cause is the origin of the encoder's
wall-clock stamps. `liveArgs` stamps each decoded frame with the time since
`setpts`'s `RTCSTART`, which FFmpeg sets again whenever it rebuilds the filter
graph, and it rebuilds the graph when a decoded frame's size or pixel format
changes. After a rebuild the stamps restart near 0 and the VFR sync drops every
frame until they catch up with the old clock, which takes as long as the
previous graph had run. The same row shows an earlier rebuild after about
3.5 s that cost 3.5 s of frames and recovered. A local reproduction with a
mid-stream size change gives the same counters, and a stamp origin fixed when
the bridge starts the encoder plays through without a drop.
[Issue #122](https://github.com/keesmod/ha-eufy-cam/issues/122) carried that
fix (#124, released in v0.8.34 on 2026-09-24), see the next section. Which
parameter of the T8425's stream changes is not in the download.
Every number is in the [2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md).
The 1800-second cap, the confirmed stop and the free primary session are not
touched by this run. Reported, not independently reproduced, apart from the
local reproduction of the mechanism. Source: comments on
[issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.34 attempt with the stamp fix

On 2026-09-24 the same external tester ran the T8425 (firmware 1.6.4.6) behind
the second HomeBase 3 (T8030 firmware 3.8.5.2) with bridge 0.8.27 and client
0.18.1, integration 0.8.34, Home Assistant 2026.9.3, Google Chrome on Windows
with the browser's hardware video decoding disabled and `live_acceleration:
nvidia` on the T600, one camera, diagnostics on, and downloaded 4.4 s after
the session's end without a restart or an option change. The attempt played
on WebRTC for 187.6 s until the tester closed the view, without a fallback,
and the bridge video row holds no trace of the sync stall that #122 fixed:
the video sync handed 2790 frames to the encoder and dropped none against
2791 P2P video chunks, and the encoder's output flowed to 10 ms before the end
with no gap above 1306 ms, against 1297 ms in the P2P input. The seven dated
fallbacks of this camera recorded here since 2026-09-19 came between 18.4 s
and 54.6 s. Whether the camera's stream changed its frame size or pixel
format during these 187.6 s is not in the download, so this attempt is a run
far past every earlier stall with nothing dropped, not a rebuild observed and
survived. A WebRTC session up to the 1800-second cap on this hardware remains
unverified.

Before that attempt the same download holds three starts of this camera in
which the HomeBase sent no stream within 14.7, 10.8 and 20.2 s, the third
ending in `fallback_startup_timeout`, although the camera's own P2P session
worked and the HomeBase acknowledged the STOP after each. The tester reports
that nothing else had the camera open live during those starts, neither the
eufy app nor another integration. Client 0.18.1 did not record the HomeBase's
answer to the start command, so the download cannot say whether the HomeBase
refused the start or accepted it and sent nothing.
[eufy-mega-client issue #187](https://github.com/keesmod/eufy-mega-client/issues/187)
added that report in client 0.21.0, which bridge 0.8.28 and integration 0.8.35
carry in the download, released as v0.8.35 on 2026-09-25, see
[live start stages](LIVE_DIAGNOSTICS.md#live-start-stages-bridge-0828). Every
number is in the
[2026-09-19 test record](CONCURRENT_LIVE_2026-09-19.md). The 1800-second cap
and the free primary session are not touched by this run, and the stop at its
end was device-confirmed. Reported, not independently reproduced. Source:
comments on [issue #94](https://github.com/keesmod/ha-eufy-cam/issues/94).

## Dated 0.8.64 own live limit per camera

On 2026-12-04 the maintainer's bench tested the option
`live_max_seconds_cameras` from
[issue #381](https://github.com/keesmod/ha-eufy-cam/issues/381) on one
HomeBase 3 (T8030 firmware 3.8.9.4) with Home Assistant 2026.12.0,
integration 0.8.64-beta.1, bridge 0.8.55-beta.1 and client 0.31.9. The option
listed one eufyCam 3 `T8160` (firmware 3.4.3.0) that reports a battery value,
at 300 seconds. The bridge published `live_max_seconds` 300 for that camera
and 120 for the three other cameras. One JPEG session through Home Assistant's
viewer, which acknowledged every frame, was still streaming at 290 s. It ended
300.2 s after the start request and 296.3 s after the first frame, and the
bridge then had no live camera. After the test the option was removed again.

The same evening the owner of issue #381
[reported](https://github.com/keesmod/ha-eufy-cam/issues/381#issuecomment-7425943621)
two hardwired Video Doorbell E340 behind a HomeBase 3, each with its own limit.
The owner named the product, not the model code. `T8214` is the only Video
Doorbell E340 in the client's model catalogue. Both streamed for 300 seconds
with video and audio throughout, without restarts or interruptions, and the
limit of each camera worked as expected. The report named no versions. The
issue, opened earlier that day, names Home Assistant 2026.12.0 on Home
Assistant OS 18.4. Both betas with the option, integration 0.8.64-beta.1 with
bridge 0.8.55-beta.1 and 0.8.64-beta.2 with bridge 0.8.55-beta.2, have the same
live path. Firmware and the battery levels were not given. The owner keeps an
eye on the battery levels in daily use. Reported, not independently reproduced
on a `T8214`.

## Dated 0.8.64 HomeBase 3 day above 100 recordings

On 2026-12-05 the owner of
[issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380)
[reported](https://github.com/keesmod/ha-eufy-cam/issues/380#issuecomment-7428003243)
that a recording day above 100 recordings loads on a HomeBase 3 (T8030 firmware
3.8.8.0) with integration 0.8.64-beta.2, bridge 0.8.55-beta.2 and client
0.31.10-beta.1. The issue names Home Assistant 2026.12.0 on Home Assistant OS,
and as supported cameras a `T8214` (firmware 3.2.7.2) and two `T8425` (firmware
1.6.5.0). The same HomeBase also records two Indoor Cam `T8W11C` (firmware
2.2.1.7), which the bridge does not support. On 2026-12-04, from about 16:39
local time, every list of that day failed with
`history_completeness_unconfirmed` on integration 0.8.61, bridge 0.8.53 and
client 0.31.8, the versions the issue names. The bridge log showed 100 rows at
a count of 500, 20 of the supported cameras and 80 of other devices. With the
betas that day loads. The camera the issue names as a `T8425` listed 16
recordings, the same as the eufy app, and the three supported cameras 35
together. The owner found no `recording_query` record of that day in the bridge
log, so whether it was read page by page, and with how many pages, was not
seen. Reported, not independently reproduced. The days of the maintainer's
HomeBase 3 stay under 100 recordings.

## Dated 0.8.77 HomeBase 3 linked events

2027-01-01, [issue #583](https://github.com/keesmod/ha-eufy-cam/issues/583).
On one T8030 (3.8.9.4), an automation from a T8213 (0.2.1.8) to a T8160
(3.4.3.0) produced a [Linked event](USAGE.md#linked-events) in the Eufy app.
Both HomeBase lists returned the rule reference and trigger code 1 on the
target recording, without a push or tracking link. The reference was zero
on the source recording and on two earlier recordings of the same target.
Other trigger combinations and HomeBase models are unverified.

## Dated 0.8.76 HomeBase 3 camera tracks

2026-12-31, [issue #584](https://github.com/keesmod/ha-eufy-cam/issues/584).
One T8030 on 3.8.9.4 with T8160 on 3.4.3.0 and T8213 on 0.2.1.8 returned
reciprocal tracking references across cameras. One pair matched the two clips
in the app's Tracking Details. Multiple associations per clip are ambiguous
and the client omits those links. This cannot establish an automation trigger.
The [Events player](USAGE.md#camera-tracks) was tested with synthetic media
in Chromium. Other installations and the mobile app webview are unverified.

The same history also had per-image detection codes without a push flag.
On this installation, codes 1 and 2 coincided with a person in the app.
Two pet notifications matched code 8. Multiple codes can occur on one clip,
including 1 and 8 together. There was insufficient independent evidence for
vehicle, package or identity labels. Tracks do not change detection labels,
notifications or automations.

## Unlisted model variants

From bridge 0.8.63 a camera on a HomeBase 3 with a model code that is not listed,
such as a new regional suffix of the `T8142`, is accepted without a new release
when Eufy reports a camera type that is already supported on a HomeBase 3. It is
treated like the listed model of that type for snapshots, live view, recordings
and events. It gets no presets, pan and tilt, talkback, light or camera switch.

The bridge log names each such model once per discovery in a line beginning with
`Eufy model variant:`. No variant is confirmed on hardware yet. Reports of
working or failing features are welcome, see [below](#report-your-installation).
A camera with another type, without a HomeBase 3 or on HomeBase firmware below
2.0.9.7 still appears as `unsupported_device`. So does an unlisted lock or parcel
box with a camera. See the
[client rules](https://github.com/keesmod/eufy-mega-client/blob/main/docs/DISCOVERY.md#model-variants-03118).

## Report your installation

You do not need to be a developer or complete every check. There is no required
number of reports before a release. Report both successes and failures on the
features you use, with the date and exact known versions.

1. Follow the [installation instructions](../README.md#installation). Record the integration and bridge versions separately.
2. Confirm your cameras appear and show their latest received snapshots. An older snapshot is expected when no new image has arrived.
3. Close live viewers. In **Eufy Events**, choose a date with a recording you already see in the Eufy app, preferably yesterday. Confirm the camera/time is listed and play that existing clip through to the end.
4. Check the camera filter and, if another clip exists, **Next recording** and **Previous recording**. Open the calendar and check a known recording day. Calendar marks describe the whole HomeBase.
5. Close recordings. Open **Watch live**, optionally enable sound, then close it. Confirm you return to the snapshot. Report sound as untested if you could not hear it.
6. If practical, leave the dashboard or background your phone during viewing. Note any continuing playback or failure when returning. Visual closure alone does not prove the physical camera stopped. Report bridge diagnostics if available.
   Also note any supported real event you observed and whether the same devices
   recovered after a normal restart. Do not provoke network or device failures.
7. [Submit a compatibility report](https://github.com/keesmod/ha-eufy-cam/issues/new?template=compatibility.yml) with model numbers, firmware, browser/phone and each outcome. No serial numbers, account details or footage are needed.

For an existing problem, add your results to its original issue. A new problem
that needs investigation can use the [bug form](https://github.com/keesmod/ha-eufy-cam/issues/new?template=bug_report.yml).
The compatibility form also accepts failed and partial results. See
[support guidance](../.github/SUPPORT.md) before optionally sharing diagnostics.
Review every excerpt before submitting it. A maintainer reviews the method and
results before recording the claim, including its limits and source.

## Community results

[Camera #10](https://github.com/keesmod/ha-eufy-cam/issues/10) contains partial
T8134 reporter evidence for discovery, stored snapshots, battery, person events
and recording video/audio. A [later iOS report](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5631252411)
observed working live video with no audio. Its exact app/component versions and
route were not specified. Keep that result alongside the remote Cloudflare
failure. The requested 0.7.1 retest, audio diagnosis and session recovery remain
open. These scoped reports do not establish full T8134 acceptance.

Camera models that later releases recognize after owner reports or public
evidence are listed below with their current status. Exact versions, firmware,
topology and sources are in
[discovery diagnostics](DISCOVERY_DIAGNOSTICS.md#interpret-the-report) and the
Eufy Mega client [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md).

- **Wired Cam C31 `T817L`, type 10031**, recognized from bridge 0.8.30. An owner
  reported a snapshot, live video with audio, recording playback and a person
  event behind a HomeBase 3 on integration 0.8.38. Other event types were not
  reported. Reported, not independently reproduced.
- **eufyCam 2C `T8113-V`, type 8**, recognized from bridge 0.8.33. An owner
  reported a snapshot, live view, recording playback and motion events behind a
  HomeBase 3 on integration 0.8.42. Audio and other event types were not
  reported. Reported, not independently reproduced.
- **eufyCam 2C Pro `T8142-Z`, type 15**, recognized behind a HomeBase 3 from
  bridge 0.8.41 with client 0.30.3, after
  [issue #236](https://github.com/keesmod/ha-eufy-cam/issues/236). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks, not
  the model-only route of `T8142`. The reporter has not yet tested a bridge
  with this change. Another owner, in
  [issue #315](https://github.com/keesmod/ha-eufy-cam/issues/315), reported four
  `T8142-Z` cameras discovered and added to Home Assistant behind a HomeBase 3
  on integration 0.8.57 with bridge 0.8.48. On integration 0.8.58 that owner
  reported snapshots, live view, recordings and push events working on these
  four cameras. Reported, not independently reproduced.
- **eufyCam 2C Pro `T8142-R`, type 15**, recognized behind a HomeBase 3 from
  bridge 0.8.49 with client 0.31.5, after
  [issue #315](https://github.com/keesmod/ha-eufy-cam/issues/315). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks, as for
  `T8142-Z`. The owner reported the camera, snapshots, live video and audio,
  recording playback with audio and motion and person events working behind a
  HomeBase 3 on integration 0.8.58. Events arrived after push was enabled for
  the cameras in the Eufy security modes, as [NOTIFICATIONS.md](NOTIFICATIONS.md)
  describes. Reported, not independently reproduced.
- **eufyCam 2 Pro `T8140-Z`, type 14**, recognized behind a HomeBase 3 from
  bridge 0.8.51 with client 0.31.7, after
  [issue #327](https://github.com/keesmod/ha-eufy-cam/issues/327). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks, as for
  `T8140`. The owner reported both cameras, snapshots, live video and audio,
  recording playback and person events working behind a HomeBase 3 on
  integration 0.8.60 with bridge 0.8.51. Standalone motion events were not
  tested. Reported, not independently reproduced.
- **eufyCam 2 `T8114-Z`, type 9**, recognized behind a HomeBase 3 from
  bridge 0.8.53 with client 0.31.8, after
  [issue #352](https://github.com/keesmod/ha-eufy-cam/issues/352). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks, as for
  `T8114`. On 2026-12-04 the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/352#issuecomment-7410122127)
  the camera "working perfect" behind a HomeBase 3. That counts as discovery,
  snapshots, live view, recordings and events working. The owner did not say
  whether integration 0.8.62-beta.3 or 0.8.62 ran. Both have client 0.31.8 and
  the same runtime. Camera and HomeBase firmware were not given. Reported, not
  independently reproduced.
- **Video Doorbell S4 `T8215`, type 97**, recognized behind a HomeBase 3 from
  bridge 0.8.42 with client 0.30.4, after
  [issue #252](https://github.com/keesmod/ha-eufy-cam/issues/252). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks. The
  owner reported the doorbell, snapshots, live view, the recording list with
  thumbnails, events and the battery level working behind a HomeBase 3 on
  integration 0.8.51. On that release each press gave two ring events and
  recordings did not play. With the beta bridge 0.8.43-beta.1, as its
  `recording_input_adjusted` log line shows, the owner reported one ring event
  per press and recordings that play without sound. The integration version
  was not stated. The bridge logged the audio as type 7 (`aac-eld`) without
  ADTS framing and left it out. From bridge 0.8.43 the bridge decodes that
  audio with FDK AAC
  ([issue #264](https://github.com/keesmod/ha-eufy-cam/issues/264)). With the
  beta bridge 0.8.43-beta.2, as the `audio_decode` fields of its log line show,
  the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/252#issuecomment-6972373625)
  recordings with sound. The log line showed 601 units decoded without errors,
  30 ms per unit at 16 kHz. The integration version and whether the sound stays
  in sync with the picture were not stated. On that bridge live view had no
  sound. From bridge 0.8.44 the bridge decodes the live AAC-ELD audio the same
  way ([issue #269](https://github.com/keesmod/ha-eufy-cam/issues/269)). In
  the owner's first live test its `eld_decode` log line
  [showed](https://github.com/keesmod/ha-eufy-cam/issues/252#issuecomment-7037483555)
  440 units decoded without errors, 30 ms per unit. The card still played live
  view as JPEG without sound, because Home Assistant's go2rtc was not set up on
  the owner's HA Core installation. After setting it up, the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/252#issuecomment-7079188914)
  live view working with sound. The owner called the sync of sound and picture
  mediocre, but no better in the Eufy app. The bridge and integration versions
  of these tests were not stated. Reported, not independently reproduced.
- **Window Camera E10 `T8404`, type 314**, recognized behind a HomeBase 3 from
  bridge 0.8.46 with client 0.31.2, after
  [issue #283](https://github.com/keesmod/ha-eufy-cam/issues/283). Snapshot,
  live view and recordings use the HomeBase 3 owner and firmware checks.
  The client delivers motion, person, pet and vehicle events for it, and no
  battery level, since the camera is mains powered. On bridge 0.8.46 the
  reporter saw the camera under the HomeBase 3, a snapshot, live view with and
  without sound, and the recording list and playback work. Motion and person
  events arrived only after a
  [power cycle of the camera](https://github.com/keesmod/ha-eufy-cam/issues/283#issuecomment-7080211793).
  An E10 event does not change the snapshot to the event picture, unlike the
  other cameras on that HomeBase. Bridge 0.8.47 with client 0.31.3 also accepts
  its detection pushes when they name the camera as its own station, not yet
  confirmed on hardware, and logs pushes that produce no event, see
  [camera events that never arrive](DISCOVERY_DIAGNOSTICS.md#camera-events-that-never-arrive).
  Reported, not independently reproduced.
- **Indoor Cam C210 `T8419`, type 10009**, recognized from bridge 0.8.50 with
  client 0.31.6, after
  [issue #319](https://github.com/keesmod/ha-eufy-cam/issues/319). A C210 that
  is its own parent in the Eufy inventory, as in that report, appears as a
  camera whose snapshot, live view and recordings are unsupported, until
  `experimental_standalone` is on. With the option it tries its own local
  session for snapshot and live view, see the standalone cameras below. Its
  recordings on that route show as not available with
  `standalone_recordings_unverified`, and it gets no events on that route. Behind a HomeBase 3,
  snapshot, live view and recordings use the HomeBase 3 owner and firmware
  checks, not yet tested on hardware. On 2026-11-29, in reply to the steps to
  update to integration 0.8.59 and turn on `experimental_standalone`, the owner
  [wrote](https://github.com/keesmod/ha-eufy-cam/issues/319#issuecomment-7254672558) that the standalone
  camera now works, without saying which features were tested. Reported, not
  independently reproduced.
- **Indoor Cam 2K `T8400`, type 30**, without a HomeBase can try its own
  local session with `experimental_standalone` from bridge 0.8.53 with client
  0.31.8, after [issue #352](https://github.com/keesmod/ha-eufy-cam/issues/352).
  The request came without an inventory row. The route admits only `T8400`
  with type 30, so the working report below implies that pair, but no
  inventory row shows it. Without the option it appears as a camera whose snapshot, live view
  and recordings are unsupported. With it, its recordings show as not
  available with `standalone_recordings_unverified`, and it gets no events,
  guard mode or alarm state. A T8400 behind a HomeBase 3 keeps its HomeBase 3
  route. On 2026-12-04 the owner
  [wrote](https://github.com/keesmod/ha-eufy-cam/issues/352#issuecomment-7401950253)
  that the standalone T8400 works with the option. This was after beta
  integration 0.8.62-beta.2 with bridge 0.8.53-beta.2 and client
  0.31.8-beta.2 came out. The owner named no versions, so these are inferred.
  The route offers only snapshot and live view, so both count as reported
  working. Firmware was not given. Reported, not independently reproduced.
- **Indoor Cam C220 `T8W11C`, type 10010 or 10008**, recognized from bridge
  0.8.56 with client 0.31.11, after
  [issue #403](https://github.com/keesmod/ha-eufy-cam/issues/403). Public
  reports from other projects name the model with both types, so the client
  admits exactly these two pairs, see the client's
  [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#indoor-cam-c220-t8w11c-03111).
  Behind a HomeBase 3, snapshot, live view and recordings use the HomeBase 3
  owner and firmware checks, and the client reads motion, person, pet, sound and
  crying events, like for the other indoor cameras. A C220 that is its own parent appears as a camera whose
  snapshot, live view and recordings are unsupported, until
  `experimental_standalone` is on. With the option it tries its own local
  session for snapshot and live view, see the standalone cameras below. It has
  no Camera switch. Bridge 0.8.63 adds [pan and tilt](USAGE.md#pan-and-tilt-steps)
  on both routes. Behind a HomeBase 3 it gets the card's
  experimental **Talk** button from integration 0.8.67 with bridge 0.8.58 and
  client 0.31.13 ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)),
  not on the standalone route, see [talkback](USAGE.md#talkback), reported
  working on hardware, see the talkback entry below. The issue #403 owner runs two on a
  HomeBase 3, with camera firmware 2.2.1.7 according to
  [issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380). On
  2026-12-06, with integration 0.8.65, bridge 0.8.56 and HomeBase firmware
  3.8.8.0, that owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7460989311)
  both cameras with type 10010 under the HomeBase 3, with a snapshot, live view
  with sound and the recordings list working. Only the first recording played.
  Later ones ended with `download_timeout` after 40 s or with
  `download_cancelled` after about 19 s and 37 s, and recordings of the other
  cameras on that HomeBase then failed until the bridge restarted. With bridge
  0.8.57-beta.1 and client 0.31.12-beta.1, which keep a HomeBase 3 recording
  whose first media arrives after 20 s, the same owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7463593941)
  that the C220 recordings still ended with `download_timeout` after 40 s,
  while recordings of the other cameras kept playing after such a failure, see
  the client's
  [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-c220-playback-with-client-03112-beta1-2026-12-06).
  C220 playback still failed then. From bridge 0.8.57 with
  client 0.31.12 the `recording_query` record of a failed download gives its
  camera model and what the HomeBase answered, in the HA download from
  integration 0.8.66, see
  [failed recordings](DISCOVERY_DIAGNOSTICS.md#failed-recordings). With bridge
  0.8.57-beta.2 the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7465775320)
  that the HomeBase accepted a C220 download and announced its file within
  130 ms, while no media started within 40 s and the same recording starts in
  about 1 s in the Eufy app. From client 0.31.12 the record also counts what
  reached the bridge's session during the transfer. With bridge 0.8.57-beta.3
  the owner [reported](https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7467001894)
  that the whole recording reached the bridge as 849 video frames without
  audio, and the transfer still did not start. From bridge 0.8.57 with client
  0.31.12 a transfer without audio that finishes within the session's 3 s audio
  wait starts at its finish, and a download follows a channel that the HomeBase 3
  announcement moved it to. With bridge 0.8.57-beta.4 the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7478866768)
  on 2026-12-07 that several C220 recordings of both cameras played in a row,
  each starting in about 3 s, that Floodlight Cam recordings still played after
  them, and that these C220 recordings have no sound in the Eufy app either. A
  recording that plays writes no `recording_query` record, so which of the two
  changes applied is not known, see the client's
  [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-c220-playback-with-client-03112-beta4-2026-12-07).
  Reported, not independently reproduced. On 2026-12-11 the owner of two C220
  on a HomeBase 3 [reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7636803358)
  that the C220 event entity never fires, and that another integration gets no
  C220 event either. On 2026-12-12, with integration 0.8.68-beta.4 and bridge
  0.8.59-beta.2, the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7659805171)
  the cause: in the HomeBase's Home mode both C220 were set to record only,
  without notification, so Eufy sent no push. With notification on for one of
  them, its next detection arrived as a `person` event from push within a
  second of its time, with Eufy event type 3102, at the same moment as the
  Eufy app's notification. Reported, not independently reproduced. See
  [camera events that never arrive](DISCOVERY_DIAGNOSTICS.md#camera-events-that-never-arrive).
  The standalone route is not tested on hardware yet.
- **Entry Sensor `T8900`, type 2, and Keypad `T8960`, type 11**, recognized as
  HomeBase 3 accessories from bridge 0.8.44 with client 0.31.0, after
  [issue #275](https://github.com/keesmod/ha-eufy-cam/issues/275). The sensor
  is a read-only opening and battery sensor, the keypad a read-only battery and
  charging sensor, and with a keypad Guard Mode offers Off. They are not
  cameras. See [HomeBase accessories](USAGE.md#homebase-accessories). On a
  HomeBase 3 with firmware 3.8.8.0 the reporter saw the sensor entities change
  when a door or window opened, with open and closed the right way round. The
  keypad showed its charging state, and setting Off from Home Assistant moved
  the status in the eufy app
  ([first report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7011685186),
  [second report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7012460116),
  [third report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7014332148)).
  With bridge 0.8.45 and client 0.31.1 the accessories show their eufy app
  names and an entry sensor battery reads normal
  ([fourth report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7016266715),
  [fifth report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7016932101)). With bridge 0.8.46 and client 0.31.2 the
  same reporter saw the keypad show not charging while it charged, and its
  battery stayed unknown while the eufy app showed it full
  ([issue #286](https://github.com/keesmod/ha-eufy-cam/issues/286)). From
  bridge 0.8.47 with integration 0.8.56 the diagnostics show which parameters the
  keypad sends and its battery values. They showed battery state 2, which reads as normal from bridge 0.8.47
  with client 0.31.3, and charger state 2, which reads as not charging. Two eufy
  app screenshots showed the battery full, one with and one without a charging
  symbol. The report does not say in which state the diagnostics were taken.
  With bridge 0.8.47-beta.4 and client 0.31.3-beta.4 the reporter took one
  download while the keypad charged and one after unplugging it, each after a
  bridge restart ([report](https://github.com/keesmod/ha-eufy-cam/issues/286#issuecomment-7096211834)).
  The HomeBase sent charger state 1 and then 2, and the keypad showed charging,
  then not charging, with a normal battery each time. When the reporter plugged
  the keypad in while the bridge stayed connected, Home Assistant still showed
  not charging ten minutes later, and no update reached the bridge
  ([report](https://github.com/keesmod/ha-eufy-cam/issues/286#issuecomment-7100742982)).
  From bridge 0.8.47 with client 0.31.3 the bridge reads the keypad again about
  every 5 minutes while it stays connected. With bridge 0.8.47-beta.5 and client
  0.31.3-beta.5 the reporter plugged the keypad in and later unplugged it
  without a restart, and Home Assistant followed both changes
  ([report](https://github.com/keesmod/ha-eufy-cam/issues/286#issuecomment-7103334111)).
  With the same versions the reporter saw every entry sensor's battery as
  unknown while the eufy app showed it full, and the diagnostics had a battery
  value for one of four sensors, from the Eufy account
  ([issue #306](https://github.com/keesmod/ha-eufy-cam/issues/306)). From bridge
  0.8.47 with client 0.31.3 the bridge also reads entry sensor values in the
  encoded part of the HomeBase's device information, and from integration
  0.8.56 the diagnostics show which parameters each entry sensor sends. Not yet
  confirmed on hardware. With bridge 0.8.47-beta.6 the diagnostics showed that
  neither the HomeBase nor the Eufy account had a battery state for the three
  sensors that showed unknown
  ([report](https://github.com/keesmod/ha-eufy-cam/issues/306#issuecomment-7110972339)).
  From bridge 0.8.48 with client 0.31.4 such a sensor shows normal, the default
  of the vendored library, as the eufy app does. With bridge 0.8.48-beta.1 the
  reporter saw every entry sensor's battery as normal
  ([report](https://github.com/keesmod/ha-eufy-cam/issues/306#issuecomment-7113118296)).
- **Doorbell Chime `T8026`, type 600**, recognized from bridge 0.8.44 with
  client 0.31.0 as a device without functions, after
  [issue #275](https://github.com/keesmod/ha-eufy-cam/issues/275). No protocol
  for it is known, so the bridge never connects to it.
- **eufyCam 2C `T8113-Z`, type 8**, recognized from bridge 0.8.29. Before that
  release an owner reported snapshots, live view and HomeBase recordings behind
  a HomeBase 3 with a local test profile. Reported, not independently
  reproduced.
- **Video Doorbell C30 `T8224`, type 96**, recognized from bridge 0.8.26 after
  a shared discovery report. The reporter has not yet confirmed the C30 on
  that bridge.
- **Video Doorbell C31 `T8223`, type 95**, recognized behind a HomeBase 3 from
  bridge 0.8.64 with client 0.31.19, after
  [issue #564](https://github.com/keesmod/ha-eufy-cam/issues/564). Earlier
  bridges accept the C31 only with type 96. On 2026-12-29, with bridge 0.8.64
  and integration 0.8.73, the reporter
  [confirmed](https://github.com/keesmod/ha-eufy-cam/issues/564#issuecomment-8196856270)
  discovery, snapshots, live video with audio, doorbell press and person events,
  notifications with a snapshot and remote access over mobile data. The report
  does not mention recordings or doorbell settings. Reported, not independently
  reproduced.
- **Video Doorbell 2K `T8210` and `T8210C`, type 7**, recognized behind a
  HomeBase 3 from bridge 0.8.39 with client 0.30.1, admitted on public evidence
  after [issue #198](https://github.com/keesmod/ha-eufy-cam/issues/198). The
  reporter has not yet tested a bridge with this change, and the code their
  doorbell arrives with is not known.
- **eufyCam 3 `T8160-C`, type 19**, and **Indoor Cam Pan&Tilt 2K `T8410C`,
  type 31**, recognized behind a HomeBase 3 from bridge 0.8.36. `T8160-C` was
  reported. `T8410C` is admitted on public evidence. An owner reported all
  devices, the `T8160-C` and two type 31 Indoor Cam Pan&Tilt 2K included,
  appearing with snapshots, live view, recordings and events behind a HomeBase 3
  on integration 0.8.45. Audio and event types were not reported. Reported, not
  independently reproduced. A standalone
  `T8410C` appears as a camera whose snapshot, live view and recordings are
  unsupported. With `experimental_standalone` on it tries its own local session
  from bridge 0.8.38, and a reported standalone result is listed below. Owners
  use Pan & Tilt names for both `T8410` and `T8410C`, so check the model code
  in **Download diagnostics**, not the product name.
- **Standalone Wall Light Cam S100 `T84A1`, Indoor Cam 2K `T8400`, Indoor Cam
  2K Pan & Tilt `T8410`, Indoor Cam Pan&Tilt 2K `T8410C`, Indoor Cam C210
  `T8419`, Indoor Cam C220 `T8W11C` and Floodlight Cam 2K `T8424`** can try
  their own local session with the opt-in `experimental_standalone` option, the
  T84A1 from bridge 0.8.34, the T8410 from bridge 0.8.35, the T8410C from
  bridge 0.8.38, the T8424 from bridge 0.8.40, the T8419 from bridge 0.8.50, the
  T8400 from bridge 0.8.53 and the T8W11C from bridge 0.8.56. The T8419 owner
  reported the camera working without details, see the C210 entry above. No
  T8W11C result is recorded yet. A reporter had a snapshot and live video
  working on a standalone T8410 with firmware 2.3.2.4 on 2026-10-13, and live video on one
  with firmware 2.3.1.6 on 2026-10-15, after that camera had first ended its
  connection at the lookup
  ([issue #152](https://github.com/keesmod/ha-eufy-cam/issues/152)). On
  2026-10-16, with bridge 0.8.39-beta.1, the same reporter had a snapshot and
  live video working on a standalone T8410C with firmware 3.3.4.4
  ([issue #168](https://github.com/keesmod/ha-eufy-cam/issues/168),
  [report](https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780)).
  In that report no recording list worked on the two T8410s or the T8410C. On
  2026-10-17, with bridge 0.8.38, the issue #66 reporter had a standalone T84A1
  with firmware 1.1.0.4 connect at the first discovery, with a snapshot and
  live video with audio working over several sessions
  ([report](https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6236984885)).
  Its recordings were not tested. On 2026-10-27, with bridge 0.8.40 and no
  local profile entry, the issue #129 reporter had a snapshot and live video
  with audio on a standalone T8424 with firmware 2.1.1.5, assigned to a
  HomeBase 3 as storage only, whose commands go without encryption
  ([report](https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6436025222)).
  On 2026-12-04 the issue #352 owner wrote that a standalone T8400 and a
  standalone T8410 work, without firmware or versions, see the T8400 entry
  above. On this route that counts as snapshot and live view working for both.
  Reported, not independently reproduced. When
  bridge 0.8.39 was released, no known request listed or played the
  recordings of a standalone T8410, and none was confirmed on the T8410C or
  T84A1. From bridge 0.8.39 with client 0.30.1 and integration 0.8.48, the
  recordings of those models on that route therefore show as not
  available, with reason `standalone_recordings_unverified`, and the bridge sends them no recording request when their recordings are
  opened. Snapshot and live view stay experimental
  ([issue #175](https://github.com/keesmod/ha-eufy-cam/issues/175)). Only the
  opt-in [standalone recording probe](USAGE.md#standalone-recording-probe) from
  bridge 0.8.39 sends one read-only 10017 query to each such camera at login
  ([issue #178](https://github.com/keesmod/ha-eufy-cam/issues/178)). With bridge
  0.8.39 on 2026-10-23 the issue #152 reporter's T8410 with firmware 2.3.2.4
  answered it with an empty page, and the T8410 with firmware 2.3.1.6 and the
  T8410C rejected it with `result_code=-1100`. In an earlier beta run on
  2026-10-19 one of the two T8410s listed one record of its own
  ([report](https://github.com/keesmod/ha-eufy-cam/issues/178#issuecomment-6372936541)). One record in three quoted
  T8410 probes over two runs, with an empty page and a rejection in the
  others, is too little evidence to open recordings, and the client has no
  playback path for a standalone camera's records. Their recordings stay not
  available. Reported, not independently reproduced. From bridge 0.8.39 with client 0.30.1 the standalone
  T84A1 also delivers motion and person events on that route
  ([issue #185](https://github.com/keesmod/ha-eufy-cam/issues/185)). This is
  experimental with synthetic coverage only, and the hardware result is
  pending. The T8400, T8410, T8410C, T8419, T8W11C and T8424 have no events,
  and none of the seven gets guard mode or alarm state. From integration 0.8.67
  with bridge 0.8.58 and client 0.31.13 the standalone `T8410` gets the
  experimental pan and tilt buttons and the card's arrows
  ([issue #430](https://github.com/keesmod/ha-eufy-cam/issues/430)), see
  [pan and tilt steps](USAGE.md#pan-and-tilt-steps),
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7524276096)
  working on hardware on 2026-12-08, with versions and firmware not given.
  Reported, not independently reproduced. From bridge 0.8.60 with client
  0.31.15 a `T8410` on a HomeBase 3 gets the same buttons and
  arrows ([#488](https://github.com/keesmod/ha-eufy-cam/issues/488)), not yet
  confirmed on hardware. See
  [experimental standalone cameras](USAGE.md#experimental-standalone-cameras)
  and [standalone T84A1 events](USAGE.md#standalone-t84a1-events).
- **Standalone Floodlight Cam 2K `T8424`, type 39**, is recognized as a
  standalone camera from bridge 0.8.29. From bridge 0.8.40 it can try its own
  local session with `experimental_standalone`, see above. A HomeBase 3 that
  only stores its video does not change that. Without the option, or when the
  inventory lists it under a HomeBase 3 parent, its snapshot, live view and
  recordings stay unsupported.
- **Pan and tilt on 13 additional models** is experimental from bridge
  0.8.63 with client 0.31.18. All have HomeBase 3 steps. The `T8410C`, `T8419`
  and both types of `T8W11C` also join the `T8410` on the experimental
  standalone route. See [models and buttons](USAGE.md#pan-and-tilt-steps).
  On 2026-12-23 the [#535 reporter](https://github.com/keesmod/ha-eufy-cam/issues/535)
  confirmed steps on two standalone `T8410` cameras. Their standalone
  `T8410C` (hardware P0, firmware 3.3.4.4) turned in the Eufy app, with live
  view and snapshots but no buttons in integration 0.8.71 with bridge
  0.8.63-beta.2. The new steps have not yet been confirmed on hardware.
- **SoloCam S340 `T8170`, type 48**, behind a HomeBase 3 gets four preset
  buttons from integration 0.8.50 with bridge 0.8.41 and client 0.30.3
  ([issue #229](https://github.com/keesmod/ha-eufy-cam/issues/229)). They are
  experimental. On 2026-11-07 a user reported all four buttons moving a
  `T8170` on firmware 3.3.5.4 under a HomeBase 3 on firmware 3.8.8.0, without
  errors or motion events in Home Assistant. The camera turned back to its
  default view by itself within 20 seconds. Whether button 1 is the app's
  preset 1 and whether a move starts a recording in the Eufy app are not known.
  No other pan and tilt camera gets preset buttons. See
  [preset positions](USAGE.md#preset-positions). From integration 0.8.67
  with bridge 0.8.58 and client 0.31.13 the same camera also gets **Pan left**,
  **Pan right**, **Tilt up** and **Tilt down** buttons and arrows in the
  companion card's live view
  ([issue #430](https://github.com/keesmod/ha-eufy-cam/issues/430)). They are
  experimental. On 2026-12-07 a user
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490079059)
  all four buttons turning a `T8170` on firmware 3.3.6.0 under a HomeBase 3 on
  firmware 3.8.9.4 the way they say, without live view, with integration
  0.8.67-beta.2 and bridge 0.8.58-beta.2. One pan step turned the camera roughly
  15 degrees, and the camera was back in its default view 45 seconds after a
  step. The same user
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490560254)
  the arrows showing below the video in the card's popup. The same user
  reported a step during live view turning the camera, on 2026-12-08
  [in the JPEG fallback](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7510512905)
  and on 2026-12-19 [over WebRTC](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7869431022).
  See [pan and tilt steps](USAGE.md#pan-and-tilt-steps).
  In that 2026-12-19 report, with integration 0.8.70 and bridge 0.8.61 in
  headless Chromium on the Home Assistant host, WebRTC live view worked in
  three of three starts and a live audio track arrived with the video. How the
  camera sound sounds, and laptop and phone browsers, are not yet reported.
  With **Display mode** set to double view the camera stacks both lenses in
  one image, and the card's `lens: bottom` shows the telephoto lens (from
  integration 0.8.71), not yet confirmed by the reporter. See
  [card options](USAGE.md#card-options).
  It also gets the card's experimental **Talk** button, see
  [talkback](USAGE.md#talkback), reported working on the same `T8170`.
  Reported, not independently reproduced.
- **Floodlight Cam E340 `T8425`, type 47**, behind a HomeBase 3 gets a
  **Floodlight** light from integration 0.8.63 with bridge 0.8.54 and client
  0.31.9 ([issue #360](https://github.com/keesmod/ha-eufy-cam/issues/360)). It
  switches the light on or off. On 2026-12-04 an owner with several `T8425`
  on one HomeBase 3
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/360#issuecomment-7411625960)
  the light "working perfect" on beta 0.8.63-beta.1 with bridge
  0.8.54-beta.1, the only build with the light, inferred because the owner
  named no version. That counts as switching on and off working. Firmware was not
  given. Reported, not independently reproduced. From integration 0.8.64 with
  bridge 0.8.55 and client 0.31.10 the light shows the state the HomeBase
  reports ([issue #388](https://github.com/keesmod/ha-eufy-cam/issues/388)).
  On 2026-12-05 the same owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/388#issuecomment-7437928810)
  that the state follows a bridge restart, a change made in the Eufy app and
  [motion](https://github.com/keesmod/ha-eufy-cam/issues/388#issuecomment-7441172623),
  and that only the switched floodlight of the two changes, on beta
  0.8.64-beta.4, inferred because the owner named no version. Firmware was
  not given. Reported, not independently reproduced. Whether the light stays
  on is not known. The
  Floodlight Cam E30 `T8426` and other floodlight and spotlight models get no
  light, except the `T8600` below. See [floodlight](USAGE.md#floodlight).
  From integration 0.8.67 with bridge 0.8.58 and client 0.31.13 the `T8425`
  also gets the card's experimental **Talk** button
  ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)), see
  [talkback](USAGE.md#talkback), reported working on hardware, see the
  talkback entry below. With the same
  versions it gets the experimental **Pan left**, **Pan right**, **Tilt up**
  and **Tilt down** buttons and the card's arrows
  ([issue #430](https://github.com/keesmod/ha-eufy-cam/issues/430)), see
  [pan and tilt steps](USAGE.md#pan-and-tilt-steps),
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7524276096)
  working on hardware on 2026-12-08, with versions and firmware not given.
  Reported, not independently reproduced. From integration 0.8.68 with bridge
  0.8.59 and client 0.31.14 it also gets the experimental **Move to preset 1**
  to **Move to preset 4** buttons and the card's **Home** button
  ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)), see
  [preset positions](USAGE.md#preset-positions). On 2026-12-11 the owner of two
  `T8425` [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7637047054) the four buttons appearing for both, with integration
  0.8.68-beta.3 and bridge 0.8.59-beta.2. A move through them is not yet
  reported. A preset move with index 0 through another integration, labelled
  HOME there, moved their `T8425` back each time. Reported, not independently
  reproduced.
- **eufyCam E330 Professional `T8600`, type 24**, behind a HomeBase 3 gets a
  **Spotlight** light from integration 0.8.68 with bridge 0.8.59 and client
  0.31.14 ([issue #475](https://github.com/keesmod/ha-eufy-cam/issues/475)). It
  switches the spotlight on or off. On 2026-12-11 its owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/475#issuecomment-7638200613)
  switching on and off working on integration 0.8.68-beta.3, which still named
  the light **Floodlight**, with bridge 0.8.59-beta.2. Firmware was not given.
  Reported, not independently reproduced. On 2026-12-12 the owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/475#issuecomment-7650152718)
  that integration 0.8.68-beta.4 names the light **Spotlight** and keeps the
  entity ID from 0.8.68-beta.3. See [floodlight](USAGE.md#floodlight).
- **Talkback**: from integration 0.8.67 with bridge 0.8.58 and client 0.31.13
  the SoloCam S340 `T8170`, eufyCam 3 `T8160`, Video Doorbell Dual `T8213`,
  Video Doorbell E340 `T8214`, Floodlight Cam E340 `T8425` and Indoor Cam C220
  `T8W11C` behind a HomeBase 3
  get the companion card's **Talk** button during their live view
  ([issue #434](https://github.com/keesmod/ha-eufy-cam/issues/434), for the last
  four [issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)).
  Experimental. On 2026-12-07 a talk through Home Assistant's talkback relay
  played speech on a `T8160` (firmware 3.4.3.0) under a HomeBase 3 (firmware
  3.8.9.4) with integration 0.8.67-beta.3, bridge 0.8.58-beta.4 and client
  0.31.13-beta.4. The card's own microphone was not used in that test. The
  same day a user
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490560254)
  talk from the card's microphone working on a `T8170` (firmware 3.3.6.0) under
  a HomeBase 3 (firmware 3.8.9.4), in Safari over HTTPS with integration
  0.8.67-beta.2 and bridge 0.8.58-beta.2. Reported, not independently
  reproduced. That user also found that the Home Assistant app on iOS blocks
  the microphone on a local `http://` address, and the owner of a `T8214`
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7496187469)
  the same for the Android app. The same `T8214` owner reported its ring event
  arriving about 0.6 seconds after a press, and a notification opening the
  view with the live view running, on integration 0.8.67-beta.3, see
  [answer the doorbell](USAGE.md#answer-the-doorbell). On 2026-12-08 the same
  owner [reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7531376516)
  two-way talk working on that `T8214` (firmware 3.2.7.2) under a HomeBase 3
  (firmware 3.8.8.0) after switching the Home Assistant Android app to HTTPS,
  still on integration 0.8.67-beta.3 and bridge 0.8.58-beta.3. Reported, not
  independently reproduced. On 2026-12-09 the same owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7564298413)
  the card's `layout: answer` and `lens: top` working on that `T8214`, with one
  **Talk** tap for two-way sound, on integration 0.8.67-beta.9, bridge
  0.8.58-beta.9 and client 0.31.13-beta.7, see
  [answer the doorbell](USAGE.md#answer-the-doorbell). On 2026-12-09 a talk
  through Home Assistant played speech on a `T8213` (firmware 0.2.1.8) under a
  HomeBase 3 (firmware 3.8.9.4) with integration 0.8.67-beta.10, bridge
  0.8.58-beta.9 and client 0.31.13-beta.7, confirmed on hardware without the
  card's microphone. On 2026-12-11 the owner of the `T8214`
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7635289200)
  **Talk** playing their voice on their `T8425` and `T8W11C` in the Home
  Assistant Android app over HTTPS, with integration 0.8.68-beta.1 and bridge
  0.8.58. On the `T8425` talk took a few seconds to start, and a word was
  clipped now and then. Room audio stopped while talking, because the card's
  standard layout muted its live sound, which integration 0.8.68 no longer
  does. Firmware was not given. Reported, not independently reproduced. The
  same evening, with integration 0.8.68-beta.3 and bridge 0.8.59-beta.2, they
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7637047054) two-way talk on the `T8W11C`, hearing the room while talking
  with a little lag. Reported, not independently reproduced. On 2026-12-12,
  with integration 0.8.68-beta.4 and bridge 0.8.59-beta.2, they
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7659742503)
  talk on both of their `T8425`, with their voice playing about 1.5 seconds
  after they spoke, and a feedback whistle on one of them while talking, so
  that camera's sound reached the phone at the same time. Each of those `T8425`
  live sessions switched to the JPEG fallback (`fallback_playback_timeout`)
  after 10 to 28 seconds. Home Assistant
  [logged](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7660005303)
  "Live video switched to JPEG without audio: playback_timeout" four times that
  evening, once per fallback. The picture then kept moving as JPEG stills
  without sound, so the other camera's sound was not heard during the talk. The
  sessions ended early, once after the bridge's JPEG encoder exited
  (`jpeg_encoder_exit`). Later that evening the same tester
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7660884172)
  that only sessions with Talk dropped to JPEG, after 10, 20, 28 and 33
  seconds, on a mini PC with Home Assistant OS 18.4 and the bridge's software
  encoder. A `T8425` session without Talk played 2 min 55 s without a drop,
  and its diagnostics show 2592 encoded frames with none dropped and 1373 of
  1374 pictures confirmed by the card. On the maintainer bench HomeBase 3 the
  Video Doorbell Dual `T8213`, which starts talkback with the same
  `CMD_START_TALKBACK` as the `T8425`, kept WebRTC live video through a 40 s
  talk on 2026-12-12 with bridge 0.8.59-beta.2, so the bridge's talk path
  alone does not stop the video. Whether the `T8425`'s reaction to talkback or
  the phone with its microphone open stops it is not known yet. Reported, not
  independently reproduced. See [talkback](USAGE.md#talkback).
- **Camera switch**: from integration 0.8.65 with bridge 0.8.56 and client
  0.31.11 the eufyCam 2 `T8114-Z`, eufyCam 3 `T8160`, Video Doorbell E340
  `T8214` and Floodlight Cam E340 `T8425` behind a HomeBase 3, and the standalone
  Indoor Cam 2K `T8400` and Indoor Cam Pan & Tilt `T8410` on the experimental
  route, get a **Camera** switch that turns the camera itself on or off
  ([issue #396](https://github.com/keesmod/ha-eufy-cam/issues/396)). Experimental.
  On 2026-12-06 a HomeBase 3 on firmware 3.8.9.4 accepted the client's command
  off and on for a `T8160` on the maintainer bench and then reported the
  camera's state. The same day the **Camera** switch of that `T8160` switched
  it off and on through Home Assistant with integration 0.8.65-beta.1 and
  bridge 0.8.56-beta.1, confirmed on hardware. With integration 0.8.65-beta.2
  and bridge 0.8.56-beta.2 the switch of that `T8160` then followed a change
  made through a second HomeBase session after 12 and 31 seconds, confirmed on
  hardware. A change in the Eufy app itself was not tested on the bench. The
  owner of the six models
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/396#issuecomment-7457692831)
  that switching in Home Assistant turns the cameras on and off in the Eufy
  app, without naming models or a version. Later that day the same owner
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/396#issuecomment-7462483718)
  that the switch works in both directions, so it also follows a change made
  in the Eufy app, again without naming models, a version or a delay. Reported,
  not independently reproduced. The other models have no hardware result of
  their own. From bridge 0.8.60 with client 0.31.15 the `T8400` and `T8410`
  behind a HomeBase 3 get the switch too, with camera firmware 2.3.1.0 or later
  and another command
  ([#488](https://github.com/keesmod/ha-eufy-cam/issues/488)), not yet
  confirmed on hardware. See [camera switch](USAGE.md#camera-switch).
- **Doorbell pressed**: from integration 0.8.65 with bridge 0.8.56 and client
  0.31.11 a recording that the HomeBase marked as a doorbell press shows
  **Doorbell pressed** and a bell, and the **Type** filter offers it
  ([issue #400](https://github.com/keesmod/ha-eufy-cam/issues/400)). On the
  maintainer bench the mark matched each ring notification of a doorbell
  `T8213` over 17 days, see the
  [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#t8213-doorbell-ring-mark-2026-12-06),
  confirmed on hardware. The owner of a Video Doorbell E340 `T8214` behind a
  HomeBase 3
  [reported](https://github.com/keesmod/ha-eufy-cam/issues/400#issuecomment-7462476387)
  it working on 2026-12-06, without naming a version. Reported, not
  independently reproduced. See [detection types](USAGE.md#detection-types).
- **Delete recordings**: from integration 0.8.71 with bridge 0.8.62 and client
  0.31.17 an administrator can delete recordings from the HomeBase in the Eufy
  Events card ([issue #499](https://github.com/keesmod/ha-eufy-cam/issues/499)).
  Experimental. On 2026-12-17 the maintainer bench HomeBase 3 `T8030` with
  firmware 3.8.9.4 deleted one recording of a `T8160` through the bridge, and
  later two recordings, of a `T8213` and the `T8160`, with one request through
  Home Assistant, with integration 0.8.71-beta.1, bridge 0.8.62-beta.1 and
  client 0.31.17-beta.1. The deleted recordings were gone from the next list of
  that day and from the Eufy app, see the
  [model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#t8030-recording-delete-2026-12-17),
  confirmed on hardware for those cameras. A delete of more than two recordings
  at once and other HomeBase models are not confirmed. See
  [delete recordings](USAGE.md#delete-recordings).

## HomeBase stations

Status on 2026-12-28. Hardware validated refers only to the combinations
documented above, including T8030 firmware 3.8.6.0 with T8160 and T8213.
Unsupported describes Viewer behavior. Unknown means the hardware or account
has not supplied evidence.

An [authorized client inventory](https://github.com/keesmod/eufy-mega-client/issues/410)
confirmed one T8010/type 0 with three T8140-R/type 14 cameras on channels
0, 1 and 2, all on camera firmware 3.0.8.6. The station reported
firmware component 3.4.2.6. In [client #412](https://github.com/keesmod/eufy-mega-client/issues/412), the development client and bridge
received a stored JPEG and decoded 1080p H.264 and AAC on one online camera.
The station confirmed stop. Two other cameras were offline. Guard and current
modes were readable. The isolated HAOS installation also confirmed manual
refresh, WebRTC video and audio, JPEG fallback and stop on that camera.
Alarm actions were not tested.

For [#554](https://github.com/keesmod/ha-eufy-cam/issues/554), software tests
cover the owner's [Guard Mode selector and alarm panel](USAGE.md#homebase-2-guard-mode)
on this T8010 profile, including a mixed account. Viewer 0.8.72-beta.7 with
bridge 0.8.63-beta.7 and client 0.31.18-beta.6 confirmed Home and then
Disarmed within two seconds each on one T8010. Shared accounts remain read-only.
The same installation confirmed deletion of one selected recording in
under a second. A fresh read of both marked days showed only that clip missing.

For [#550](https://github.com/keesmod/ha-eufy-cam/issues/550) the same site
ran Home Assistant Core 2026.12.3 on HAOS with [Viewer 0.8.72-beta.6](https://github.com/keesmod/ha-eufy-cam/releases/tag/v0.8.72-beta.6),
bridge 0.8.63-beta.6 and client 0.31.18-beta.5. With playback off, HA
returned a calendar marker, four rows and a JPEG thumbnail for the selected
clip. No row offered playback. In this beta the JPEG dimensions were
incorrect and the card showed strips. That beta showed at most the newest 20 records per day
across the station, before camera filtering.

With [EU owner playback](INSTALLATION.md#homebase-2-playback) enabled, HA
served one local type-8 recording from one T8140-R. Signed byte ranges
worked. The MP4 contained 144 H.264 frames at 2304×1296 and 138 AAC frames.
An isolated Chromium test loaded the shipped Events card with anonymized
row details and the actual HA media in memory. It decoded video and audio,
resumed after seeking and closed the player. The bridge confirmed source
cleanup and HA released the temporary file. The client also confirmed an
early stop in a separate test. The owner confirmed playback in HA.
Audible output, mobile playback and other
camera and firmware combinations remain unverified.

On 2026-12-28 the same site ran [Viewer 0.8.72-beta.8](https://github.com/keesmod/ha-eufy-cam/releases/tag/v0.8.72-beta.8)
with bridge 0.8.63-beta.8 and client 0.31.18-beta.7. All three dashboard
snapshots decoded at 640×360. Only the dimensions had changed on the
previously distorted snapshot. A 3.5-second JPEG live view returned three
960×540 frames and closed with zero viewers. Read-only switch diagnostics
returned observations for all three cameras.

Across two marked days eight recordings offered playback, up from five.
The three previously preview-only clips returned 640×360 thumbnails
and decoded as 2304×1296 H.264 with AAC. Signed range reads matched
the corresponding MP4 bytes. Each test took under nine seconds, including
cleanup. The bridge confirmed source cleanup and HA closed all three
temporary files. Days with more than 20 recordings were tested in software.

| Feature | HomeBase 2 T8010 | HomeBase 3 T8030 |
|---|---|---|
| Mega account login at the site | Hardware validated | Hardware validated |
| Cloud discovery and child ownership | Hardware validated | Hardware validated |
| Mixed T8010 and T8030 inventory | Implemented, hardware test required | Implemented, hardware test required |
| Camera cloud availability and battery when present | Hardware validated | Hardware validated |
| Station connection and recovery | Experimental | Hardware validated |
| Stored snapshots | Hardware validated | Hardware validated |
| Manual snapshot refresh | Hardware validated | Experimental |
| Local H.264 video and AAC audio | Hardware validated | Hardware validated |
| Live video and WebRTC audio | Hardware validated | Hardware validated |
| JPEG fallback without audio | Hardware validated | Hardware validated |
| Motion and person events | Experimental Mega pushes for T8140-R 3.0.8.6 on T8010 3.4.2.6, not yet confirmed on hardware | Hardware validated |
| Doorbell events | Unsupported | Hardware validated |
| Calendar and limited history | Hardware validated | Hardware validated |
| JPEG thumbnails | Hardware validated | Hardware validated |
| Complete day history | Unsupported, paging is experimental | Hardware validated |
| Recording playback in HA | Hardware validated (T8140-R clips, EU owner opt-in) | Hardware validated |
| Recording deletion | Hardware validated ([one T8140-R clip](USAGE.md#homebase-2-deletion), owner opt-in) | Hardware validated |
| Read Guard Mode and current mode | Hardware validated | Hardware validated |
| Select Away, Home and Disarmed | Hardware validated for Home and Disarmed (owner), Away hardware test required | Hardware validated for mode changes, individual modes not recorded |
| Select Schedule, Geofencing and named custom modes | Experimental (owner) | Implemented, hardware test required for each mode |
| Select keypad Off | Unsupported | Hardware validated |
| Alarm state | Unknown | Experimental |
| Entry sensor and keypad | Unsupported | Experimental |
| Dashboard media cards | Hardware validated (Events player in isolated Chromium) | Hardware validated |
| Event automations | Experimental for T8140-R motion and person pushes, not yet confirmed on hardware | Implemented, hardware test required |

See [inventory instructions](INSTALLATION.md#homebase-2-inventory) and
[diagnostic fields](USAGE.md#homebase-2-diagnostics).
