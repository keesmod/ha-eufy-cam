# Camera capabilities in Home Assistant

## Station admission

A camera may appear in cloud discovery even when its station is unavailable.
With the updated client, a T8010 on firmware 3.4.2.6 can own T8140-R
cameras with stored snapshots and live video/audio. Use the same camera
cards. Manual refresh and WebRTC need a working live stream. A T8030
sibling keeps its own capabilities. See the [matrix](COMPATIBILITY.md#homebase-stations).

Check `media.homeBase2Detections.available` in the support report for a
T8140-R on firmware 3.0.8.6. True means its motion and person pushes are
eligible for the camera event entity. An absent field gives no evidence of
admission. Delivery is not yet confirmed on hardware. Stored snapshot checks
wait for the primary live session, but live streams on extra sessions with
`live_streams_per_station` above one do not block them.

HomeBase 2 keeps `recordings.available` false. Two optional capabilities
control previews and playback. A missing field grants no new access.
[Single-record deletion](USAGE.md#homebase-2-deletion) requires its own
opt-in and a separate one-use handle. Neither preview nor playback grants it.

- `recordingPreviews` admits calendar, day list and thumbnails. A preview
  bridge response has `complete: false`, `preview_cameras` and `truncated`.
  The client may return multiple pages without proving day coverage.
  HA checks the exact camera set and sends `preview_entities` with the list.
  A short page does not guarantee completeness. Each preview ID opens only
  the thumbnail. See [day limits](USAGE.md#homebase-2-diagnostics).
- `recordingPlayback` requires [explicit opt-in](INSTALLATION.md#homebase-2-playback).
  A matching unlocked local recording also needs its own opaque `playback_id`.
  Calendar summaries grant no media rights. The bridge checks the camera and
  station again before each operation. Access expires within 15 minutes.
  A private `recording_context` binds temporary HA media to the current
  camera and station. Only a memory-backed reader can request this route.
  A changed owner or mismatched context invalidates the prepared session.
  This capability grants no deletion and no accessory control.
  Deletion has its own [opt-in](USAGE.md#homebase-2-deletion).

[Guard Mode](USAGE.md#homebase-2-guard-mode) is a station capability.
On the T8010 route the bridge needs an explicit owner grant from the client,
an encrypted local connection and the station's own list of allowed modes.
An empty list disables changes. The camera's media capabilities and the
playback option do not grant any station controls.

Camera story [#19](https://github.com/keesmod/ha-eufy-cam/issues/19) adds optional
`capabilities` to each camera in the existing bridge protocol 1. Snapshot, live and
recordings each contain `available`, `status` and `reason`. The HA camera exposes
the same validated fields as state attributes. Existing entity unique IDs,
configuration entries, card resources and automation names are preserved.

The Mega adapter uses the client's `getCameraCapabilities()` introduced in
[client PR #94](https://github.com/keesmod/eufy-mega-client/pull/94). That method
projects the existing camera media and actual owner guards without opening a
device connection. It does not derive media support from a camera model name.
An admitted operation is experimental software. It does not establish hardware
support, reachability, fresh imagery, decoded video, audible audio or successful
stop/cancel. Runtime operation guards remain authoritative.

The camera card displays useful reasons for unavailable operations. The generic
experimental software status remains in HA attributes. It is not a per-camera
hardware verdict and does not produce a warning on every card.
An unavailable live button is disabled. The camera card hides **Recordings**
when neither full history nor previews are available. Unsupported snapshots are not requested. HA rejects direct viewer and
recording requests before contacting the bridge. The bridge also refuses
unsupported live sessions, cached snapshot routes, history/calendar and
recording downloads/thumbnails. Cleanup remains available for already owned
streams. The event card omits unavailable recording cameras and explains when
none remain. Unknown optional fields are ignored and older bridge messages
without capabilities preserve existing behavior.

The **Refresh snapshot** button of integration 0.8.48 with bridge 0.8.39
requires both the snapshot and the live capability, because a refresh wakes the
camera through a live session. The button appears once both are available and
the bridge advertises the refresh, and it is unavailable while either is not.
The bridge refuses a refresh for such a camera with `capability_unavailable`.

Bridge 0.8.41 with client 0.30.3 adds an optional `presets` capability with the
same `available`, `status` and `reason` fields
([#229](https://github.com/keesmod/ha-eufy-cam/issues/229)). The client reports
it available only for the SoloCam S340 `T8170` on a HomeBase 3, and from bridge
0.8.59 with client 0.31.14 also for the Floodlight Cam E340 `T8425` there
([#431](https://github.com/keesmod/ha-eufy-cam/issues/431)). This is
experimental. A user reported moves working on the `T8170`, see
[preset positions](USAGE.md#preset-positions). The `T8425` has no hardware
result yet. Every other camera reports
it unsupported, with reason `operation_outside_hardware_scope` or an earlier
failure. An older client omits the field. A missing field means unavailable, so
HA must not treat it as permitted. Integration 0.8.50 shows the preset buttons
only for an available capability on a bridge that advertises `preset_move: 1`.
The bridge refuses a move for any other camera with `capability_unavailable`
before the client is called, see [preset moves](PROTOCOL.md#preset-moves-0841).

Bridge 0.8.58 with client 0.31.13 adds an optional `panTilt` capability with
the same fields ([#430](https://github.com/keesmod/ha-eufy-cam/issues/430)). See
[pan and tilt steps](USAGE.md#pan-and-tilt-steps) for the exact models,
required bridge versions and hardware reports. From bridge 0.8.63 with
client 0.31.18 it covers 16 models on a HomeBase 3. Four also qualify on the
experimental standalone route (`T8410`, `T8410C`, `T8419` and `T8W11C`).
Every other camera reports it unsupported, with reason
`operation_outside_hardware_scope` or an earlier failure. An older client omits
the field. A missing field means unavailable. Integration 0.8.67 shows the pan
and tilt buttons, and the
companion card its arrows, only for an available capability on a bridge that
advertises `pan_tilt: 1`. The bridge refuses a step for any other camera with
`capability_unavailable` before the client is called, see
[pan and tilt steps](PROTOCOL.md#pan-and-tilt-steps-0858).

Bridge 0.8.58 with client 0.31.13 also adds an optional `talkback` capability
with the same fields ([#434](https://github.com/keesmod/ha-eufy-cam/issues/434)).
The client reports it available only for the SoloCam S340 `T8170`, the
eufyCam 3 `T8160`, and since
[#431](https://github.com/keesmod/ha-eufy-cam/issues/431) the Video Doorbell
Dual `T8213`, Video Doorbell E340 `T8214`, Floodlight Cam E340 `T8425` and
Indoor Cam C220 `T8W11C`, on a HomeBase 3.
This is experimental. Talk was confirmed on hardware for the `T8160` and `T8213`
and reported working on the `T8170`, `T8214`, `T8425` and `T8W11C`, see
[talkback](USAGE.md#talkback). A missing
field means unavailable. Integration 0.8.67 shows the
card's Talk button only for an available capability on a bridge that
advertises `talkback: 1`, see [talkback](PROTOCOL.md#talkback-0858).

Bridge 0.8.54 with client 0.31.9 adds an optional `light` capability with the
same fields ([#360](https://github.com/keesmod/ha-eufy-cam/issues/360)). With
client 0.31.9 the client reports it available only for the Floodlight Cam E340
`T8425` on a HomeBase 3. This is experimental. Switching on and off was
reported working on one HomeBase 3 on 2026-12-04, see
[floodlight](USAGE.md#floodlight). Every other camera reports it unsupported,
with reason `operation_outside_hardware_scope` or an earlier failure. An older
client omits the field. A missing field means unavailable. Integration 0.8.63
shows the floodlight only for an available capability on a bridge that
advertises `light_switch: 1`. The bridge refuses a
command for any other camera with `capability_unavailable` before the client is
called, see [floodlight](PROTOCOL.md#floodlight-0854). From bridge 0.8.59 with
client 0.31.14 the client also reports it available for the eufyCam E330
Professional `T8600` on a HomeBase 3
([#475](https://github.com/keesmod/ha-eufy-cam/issues/475)), reported working
on hardware, see [floodlight](USAGE.md#floodlight). Integration 0.8.68 names
that light **Spotlight**.

Bridge 0.8.56 with client 0.31.11 adds an optional `enable` capability with the
same fields ([#396](https://github.com/keesmod/ha-eufy-cam/issues/396)). The
client reports it available only for the `T8114-Z`, `T8160`, `T8214` and
`T8425` on a HomeBase 3 and the `T8400` and `T8410` on the experimental
standalone route. This is experimental. From bridge 0.8.60 with client 0.31.15
the client also reports it available for the `T8400` and `T8410` on a
HomeBase 3 with camera firmware 2.3.1.0 or later
([#488](https://github.com/keesmod/ha-eufy-cam/issues/488)), not yet confirmed
on hardware. Bridge 0.8.64 with client 0.31.19 also supports the battery
Video Doorbell Dual `T8213` on a HomeBase 3 with a switch reading from the
current encrypted connection, configuration rights and a unique channel.
This model has software tests only.
Every other camera reports it unsupported, with reason
`operation_outside_hardware_scope` or an earlier failure. An older client omits
the field. A missing field means unavailable. Integration 0.8.65 shows the
**Camera** switch only for an available capability
on a bridge that advertises `camera_switch: 1`. The bridge refuses a command for
any other camera with `capability_unavailable` before the client is called, see
[camera switch](PROTOCOL.md#camera-switch-0856).

Standalone connection owners remain camera devices. Only actual station devices
produce HomeBase inventory. A failed station connection does not prevent camera
inventory setup. Camera credentials, sessions and lifecycle remain separate from
mowers. The camera bridge adds no mower routes or configuration and requires no
mower integration. Existing legacy selection is unchanged by this story and its
removal remains required by [#24](https://github.com/keesmod/ha-eufy-cam/issues/24).

## Validation and remaining acceptance

Software regressions cover unknown optional fields, unsupported controls without
upstream calls, standalone inventory, owner connection failure, unchanged entity
IDs and experimental card rendering. Existing software media/lifecycle tests
remain required. These fixtures establish no new physical model support.

[Client #95](https://github.com/keesmod/eufy-mega-client/issues/95) owns the verified
0.10.0 artifact used by the consumer pin. It is separate from client #63's
mower acceptance dependency, which remains open. Release run 34577433886 published client 0.10.0 from commit
`41690f73f1ed4397f378a6eb9ba6612fc41d998a`. The downloaded manifest and
package hashes match the validated workflow output, and the bridge lockfile
checks the downloaded package with SHA512. Camera #19 passed full software CI
against that published package in [PR #25](https://github.com/keesmod/ha-eufy-cam/pull/25),
with [merged-main validation](https://github.com/keesmod/ha-eufy-cam/actions/runs/34578769443).
Its acceptance includes 69 bridge tests, 85 HA tests at 96.21% coverage and 38
browser tests. Synthetic media decoding does not establish physical support.

Physical acceptance for the exact T8160/T8030 and T8213/T8030 tuples passed in
client #55/#58. Camera #20 passed the bounded upgrade/rollback and real T8160
event rehearsal. Read the [dated evidence](CAMERA_UPGRADE_ROLLBACK_2026_09_11.md)
for firmware, versions, feature outcomes and cleanup. These results do not extend
to every model or topology in either family.

SoloCam client #21/#22/#56 and [camera #10](https://github.com/keesmod/ha-eufy-cam/issues/10)
retain T8134 live/recovery obligations. Legacy retirement remains camera #24.
The [0.7.2 candidate](CAMERA_RELEASE_CANDIDATE_0_7_2.md) consolidates release
preparation in #21. E6 and the programme remain open for the remaining models
and validation. This documentation adds no runtime or hardware-support claim.
