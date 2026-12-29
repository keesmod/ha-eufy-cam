# Discovery support diagnostics

Use this guide when cameras or a HomeBase are missing, or when setup fails.
Collect one complete report from the affected installation so support can compare
accepted devices, rejected rows, firmware and HomeBase relationships together.
No live stream or optional debug logging is needed to generate discovery evidence.

## Required versions and update channels

| Collection method | Bridge | Bundled library | HA integration |
|---|---|---|---|
| [Model variant lines](COMPATIBILITY.md#unlisted-model-variants) in the bridge log | 0.8.63 | 0.31.18 | No integration update needed to read bridge logs |
| [Failed downloads](#failed-recordings) with `camera_ref`, `camera_model`, `storage_type` and `transfer_` fields in recording query records | 0.8.57 | 0.31.12 | 0.8.66 for the download, none for the log lines |
| [HomeBase 3 history pages](#homebase-3-history-pages) in `history_pages` of recording query records, and a record for a day read page by page | 0.8.55 | 0.31.10 | 0.8.64 for the download, none for the log lines |
| [Live limit counts](#live-limit-per-camera) in `support.live_max_seconds_cameras` and the `Eufy live bound:` log lines | 0.8.55 | 0.31.9 | 0.8.64 for the download, none for the log lines |
| [Floodlight reports](#floodlight-reports) in `support.light_reports` | 0.8.54 | 0.31.9 | 0.8.63 for the download |
| [Unrouted push lines](#camera-events-that-never-arrive) in the `Eufy discovery:` log | 0.8.47 | 0.31.3 | No integration update needed to read bridge logs |
| [Entry sensor parameters](#entry-sensor-parameters) in `support.entry_sensor_parameters` | 0.8.47 | 0.31.3 | 0.8.56 for the download |
| [Keypad parameters](#keypad-parameters) in `support.keypad_parameters` | 0.8.47 | 0.31.3 | 0.8.56 for the download |
| [HomeBase accessory](#homebase-accessories) rows and `support.accessory_observations` | 0.8.44 | 0.31.0 | 0.8.53 for the download |
| [Key setup fields](#key-setup-fields-of-a-connection-attempt) that say what a station connection attempt saw between `session_open` and the command key | 0.8.40 | 0.30.2 | 0.8.49 for the download |
| [Standalone push counts](#standalone-push-counts) in `support.standalone_pushes` | 0.8.39 | 0.30.1 | 0.8.48 for the download |
| [Standalone recording probe](#standalone-recording-probe) records with `query=probe` and the `standalone_recording_probe` summary field | 0.8.39 | 0.30.1 | 0.8.48 for the download |
| [Recording query records](#failed-recordings) that say how a recording list, calendar, thumbnail or download ended | 0.8.39 | 0.30.1 | 0.8.48 for the download |
| [Lookup fields](#lookup-fields-of-a-connection-attempt) that say what the local lookup of a station connection attempt saw | 0.8.38 | 0.30.0 | 0.8.47 for the download and assessment |
| Beta bridge, library and integration versions such as `0.8.38-beta.1` as received instead of `unavailable` | 0.8.38 | 0.30.0 | 0.8.47 for the download |
| Experimental standalone option state, and a log line for each standalone camera the library keeps at `standalone_transport_unverified` with the option on | 0.8.37 | 0.29.2 | 0.8.46 for the download and assessment, none for the log line |
| Machine error codes without a fixed code list, in logs and download | 0.8.16 | 0.12.2 | 0.8.16 for the download |
| Current startup logs, including rejected-device firmware and parent context | 0.8.5 | 0.12.2 | No integration update needed to read bridge logs |
| One file through HA **Download diagnostics** | 0.8.5 | 0.12.2 | 0.8.5 |
| Earlier structured startup reports, without rejected-device parent/firmware context | 0.8.4 | 0.12.1 | No integration update needed to read bridge logs |
| Earlier unsupported-model/type error lines only | 0.8.3 | 0.12.1 | No integration update needed to read bridge logs |

These are the introduction versions. Later compatible releases retain the
corresponding collection method. The bridge includes its library, so users do
not install the library separately. Check the actual `software` values in the
report rather than inferring them from a release title or the HACS version.

Update the bridge through the HA app store or the documented Docker update path.
The integration updates separately through HACS. A version on `main` does not
mean that its [public integration release](https://github.com/keesmod/ha-eufy-cam/releases)
is available. If integration 0.8.5 is not offered, use the bridge logs. Follow the
[upgrade and recovery guide](MEGA_MIGRATION.md) when upgrading an older setup.

## Collect the startup logs

1. Update the **Eufy Security Viewer Bridge** to 0.8.5 or a later compatible
   release. Leave the optional live-video diagnostics setting disabled.
2. Restart the bridge once. A Home Assistant restart is not needed for this log
   collection. Wait until startup completes or an error appears, and complete
   login verification if prompted.
3. Open the app's **Logs** tab. For Docker, read the bridge container's logs.
4. Copy all lines beginning with `Eufy discovery:`, `Eufy backend:`,
   `Eufy model variant:` and `Eufy experimental standalone:` from that startup
   attempt. Include `summary`, every `device`, `issue` and `accessory` row, the
   matching `end` row, and connection/error records. If authentication fails
   before a summary is produced, include the available diagnostic lines.
5. Review the excerpt using the privacy guidance below, then attach it as a text
   file or paste it in a code block on the existing issue.

Keep the complete bounded report, including accepted devices. A final error line
alone cannot explain whether the parent HomeBase was returned or connected.
A fresh restart produces full rows even if repeated reports had been suppressed.

## Download one file from Home Assistant

With both bridge and integration 0.8.5 or later compatible versions installed:

1. Restart the bridge to obtain fresh startup evidence, then wait for startup or
   the reported failure. Follow the integration's normal restart instructions if
   you have just updated its files.
2. Open **Settings > Devices & services > Eufy Security Viewer**.
3. Open the integration entry's menu and select **Download diagnostics**.
4. Review the file, then attach it to the existing issue.

The file includes HA/integration versions, the complete latest discovery and up
to 100 recent diagnostic events, alongside HA's standard system information.
The integration can request the report even when its setup failed. An unreachable
or older bridge returns an explicit unavailable result. Use its startup logs in
that case. No automatic upload or issue submission takes place.

Bridge-only consumers can use the existing Bearer authentication to request
`GET /v1/diagnostics`. The response reads cached evidence and triggers no cloud
or device requests. HA downloads add `?refresh=homebase2` to request one
read-only camera-info reply per eligible connected, idle HomeBase 2, at most
once every 30 seconds. See [switch diagnostics](USAGE.md#homebase-2-diagnostics).
Never put the token in a shared command or URL.

## Interpret the report

The report covers the public library discovery result. A cloud request failure
with `inventory_available=false` does not prove that the account has no devices.
Ignored non-security rows and data omitted by Eufy are outside this report.

The client maps the C30 as `T8224` with device type `95`, following the pinned
catalogue, and since client 0.18.1 also admits the reported type `96`. The C31
is `T8223` with type `96`, and client 0.31.19 also admits the reported type `95`.
Discovery requires one of those exact model/type pairs, or from bridge 0.8.63 an
[unlisted variant](COMPATIBILITY.md#unlisted-model-variants), the values Eufy
actually returns and the received owner relationship. The report helps
distinguish discovery rejection, parent problems and setup failure. Sections
below that say a suffix or another model stays `unsupported_device` describe the
release they name.

On 2026-09-23 the reporter of
[issue #40](https://github.com/keesmod/ha-eufy-cam/issues/40#issuecomment-5801839459)
shared the report from bridge 0.8.25 with client 0.14.0. Their C30 arrives as
`model=T8224` with `device_type=96`, firmware 3.4.9.2, `parent_status=present`
and a T8030 owner on firmware 3.8.5.2. Discovery rejects it with
`unsupported_device` because type 96 belongs to `T8223` (C31) in the catalogue.
The summary reports `outcome=accepted`, six cameras, one station and three issues.
This is reported, not independently reproduced. Client 0.18.1, included in
bridge 0.8.26, admits exactly this pair with the C30 policy
([eufy-mega-client#183](https://github.com/keesmod/eufy-mega-client/issues/183)).
The reporter has not yet confirmed the C30 on that bridge. The other two issue
rows were not shared.

On 2026-09-25 and 2026-09-27 the reporter of
[issue #129](https://github.com/keesmod/ha-eufy-cam/issues/129) described three
eufyCam 2C cameras that arrive as `T8113-Z` with device type 8 under a T8030 on
firmware 3.8.7.4, and a Floodlight Cam 2K that arrives as `T8424` with type 39 as
its own station. With a local `T8113-Z` profile the cameras were accepted and
snapshots, live view and HomeBase recordings worked for the reporter. Client
0.26.0, included in bridge 0.8.29, admits exactly `T8113-Z` with type 8 and
reports `T8424` as `relationship=standalone` with
`relationship_reason=standalone_transport_unverified` instead of
`unsupported_device`. Standalone cameras have no connection route yet
([eufy-mega-client#142](https://github.com/keesmod/eufy-mega-client/issues/142)).
This is reported, not independently reproduced. Since bridge 0.8.29 and
integration 0.8.37 the report keeps a model code with a short suffix, such as
`T8113-Z`, instead of `unavailable`. Since bridge 0.8.36 and integration 0.8.45
it also keeps an unhyphenated catalogue code such as `T8410C`.

On 2026-10-04 the reporter of
[issue #136](https://github.com/keesmod/ha-eufy-cam/issues/136) shared that a
Wired Cam C31 arrives as `model=T817L` with `device_type=10031`, firmware
2.1.0.3, `parent_status=present` and a T8030 owner on firmware 3.8.5.2, and that
bridge 0.8.29 rejects it with `unsupported_device`, because the client did not
know this pair. This is reported, not independently reproduced. Client 0.28.0,
included in bridge 0.8.30, adds type 10031 and admits exactly this pair in the
indoor family with HomeBase 3 media. A C31 that is its own station reports
`relationship=standalone` with
`relationship_reason=standalone_transport_unverified`.

On 2026-10-05 the same reporter
[ran bridge 0.8.30](https://github.com/keesmod/ha-eufy-cam/issues/136#issuecomment-5993196872)
with integration 0.8.38 on that camera and HomeBase. They saw the C31
discovered under the HomeBase 3, and a snapshot, live video and audio with
NVIDIA live acceleration, recording lists, recording playback and a person event
worked. The live audio row recorded `stop_confirmed: true`. Other event types
were not reported. Recording playback showed a native remux, because this C31's
recordings arrived as H.264 and the bridge only converts H.265 recordings. This
is reported, not independently reproduced.

On 2026-10-09 the [issue #66 reporter][66-update] ran integration 0.8.41 and
bridge 0.8.32 with a T8030 on firmware 3.8.7.4. Snapshots, live and recordings
worked on T8213 firmware 0.2.1.8 and T8161 firmware 3.4.3.0. A T8113-V with
type 8 and firmware 3.0.7.8 under that HomeBase was still rejected as
`unsupported_device`. Client 0.28.2, included in bridge 0.8.33, admits exactly
this pair with the T8113/T8113-Z H3 policy.

On 2026-10-10 the same reporter [ran integration 0.8.42][66-result] and bridge
0.8.33 with client 0.28.2 on that T8113-V and HomeBase. The bridge discovered
the camera, Home Assistant created it as its own camera, and a snapshot, live
view, recording playback and motion events worked. Audio, the live stop,
cancellation and other event types were not reported separately. This is
reported, not independently reproduced.

The 2026-10-09 update describes standalone T84A1 firmware 1.1.0.4 with no
media and `standalone_transport_unverified`. That is the existing missing standalone
route in [client #142](https://github.com/keesmod/eufy-mega-client/issues/142),
not the T8113-V recognition bug. The reporter's model/type/firmware/topology
and feature results are recorded in the client's [model matrix][66-matrix]. The
same reporter's result on the experimental route of 2026-10-17 is below.
T8920/type 20 and T87B0/type 157 are non-camera sensor/tracker products and
remain outside camera discovery.

On 2026-10-10 the [issue #152][152] reporter ran integration 0.8.43 and bridge
0.8.34 with client 0.29.0 as the Home Assistant OS app on amd64, with Home
Assistant 2026.9.4. `experimental_standalone` was on, and the cameras and the
bridge were on the same Wi-Fi subnet. Two standalone Indoor Cam 2K Pan & Tilt
`T8410`/type 31 cameras on firmware 2.3.2.4 and 2.3.1.6, without a HomeBase,
were discovered with a complete `descriptor`. `did`, `license`, `admin_user` and
`lan_address` were all true. `relationship_transport` stayed `null`, the media
rows stayed unsupported with `standalone_transport_unverified`, and the bridge
made no session attempt. The cause is that client 0.29.0 admitted only the
`T84A1` to the experimental route. Client 0.29.1, included in bridge 0.8.35,
also admits a standalone T8410. Reported, not independently reproduced. On
2026-10-13 the same reporter had live video working on the camera with firmware
2.3.2.4. Live video failed on the one with 2.3.1.6, and its event log had
`device_request_timeout`. A [later download][152-lookup] from bridge 0.8.37
with client 0.29.2 and integration 0.8.46 showed its connection ending at
`stage=lookup` with `inventory_address=true`, while the other camera connected.
Bridge 0.8.38 records what that lookup saw, see
[lookup fields](#lookup-fields-of-a-connection-attempt). A report on
2026-10-15, with bridge 0.8.38-beta.1, client 0.30.0-beta.1 and integration
0.8.47-beta.1, gave a failed run of that camera with 38 lookup replies, all from
other devices in the account, and none from the camera or its inventory
address. A later run connected, and both cameras streamed live video. See the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-standalone-t8410-result-2026-10-13).
A report on 2026-10-16, with bridge 0.8.39-beta.1, client 0.30.1-beta.1 and
integration 0.8.48-beta.1, gave two more failed runs of that camera while it
was unpowered, at startup on 2026-10-15 and at its first recordings attempt.
Each had 20 lookup rounds, 37 or 38 replies from other devices in the account,
no own reply and `lookup_inventory_reply=none` ([report][152-records]). After
power was restored it streamed live video. Whether it was unpowered in the
earlier failed runs is not known. Reported, not independently reproduced.

On 2026-10-09 the reporter of [issue #149][149] ran integration 0.8.42 and
bridge 0.8.33 with client 0.28.2 on Home Assistant 2026.10.0, with a T8030 on
firmware 3.8.7.4. Three T8160 cameras on firmware 3.4.3.0 and a T8213 on
firmware 0.2.1.8 were discovered with state, battery and stored snapshots, and
live video worked on one T8160 through the card on the local network. Three
other rows under that HomeBase were rejected as `unsupported_device` with
`parent_status=present`. One arrives as `T8160-C` with type 19, firmware
1.5.8.6 and hardware 0.0.3.7, and the Eufy app shows it as a regular eufyCam 3.
The other two have type 31 and firmware 3.3.4.4 and show `model=unavailable`,
because the received string did not fit the diagnostic bound. The reporter
calls them Indoor Cam Pan&Tilt 2K T8410, but `T8410` with type 31 was already
admitted, so the received string is not exactly `T8410`. This is reported, not
independently reproduced.

Client 0.29.2, included in bridge 0.8.36, admits exactly `T8160-C` with type 19
under the H3 media policy, which checks the actual HomeBase 3 owner and its
firmware. It does not join the closed model-only policy of the original T8160.
The client also admits exactly `T8410C` with type 31 under the HomeBase 3 policy
of `T8410`: the indoor camera route with H3 media and the same owner and
firmware checks. Unlike `T8410`, client 0.29.2 does not admit it to the opt-in
[experimental standalone route](#experimental-standalone-cameras). That admission rests on
public evidence, not on these rows. Eufy's [HomeBase compatibility
guide][149-eufy] lists the Indoor Cam Pan&Tilt 2K as `T8410C`, supported on
HomeBase 3. A [public inventory log][149-mega] shows `T8410C` with type 31 under
a T8030, and an [upstream report][149-upstream] shows `T8410C` with type 31 on
firmware 3.3.3.2 under a T8030. The reporter's 3.3.4.4 fits that firmware line.
Whether their type 31 rows carry exactly `T8410C` was not verified at that
release. The result below points to it. No other type 31 string and no
type-only or prefix match is added. Owners use Pan & Tilt names for both
`T8410` and `T8410C`, so the received model code, not the product name, decides
which route applies. A standalone `T8410C`, with an empty or self parent, is now
reported as `relationship=standalone` with
`relationship_reason=standalone_transport_unverified` instead of
`unsupported_device`, on bridge 0.8.36 and 0.8.37 also with the opt-in. Home Assistant then creates it as a
camera whose snapshot, live view and recordings are unsupported.

On 2026-10-16 the reporter [reported][149-result] that after updating to
integration 0.8.45 and bridge 0.8.36 all devices appeared right away and work
with snapshots, live view, recordings and events. This includes the `T8160-C`
and the two type 31 cameras, although the comment names no device, firmware or
event type separately. Audio, the live stop and cancellation were not reported.
Client 0.29.2 admits type 31 only as exactly `T8410` or `T8410C`, and `T8410`
was already admitted when these rows were rejected, so their appearance points
to exactly `T8410C`. No download shows that code. The reporter also sees
snapshots that are often out of date and live start times that vary a lot on all
devices, and finds the Eufy app similar but a bit more stable. An idle view
shows the latest received snapshot, as described in
[snapshot and streaming limits](USAGE.md#honest-snapshot-and-streaming-limits).
This is reported, not independently reproduced, and is recorded in the client's
[model matrix][149-matrix]. A reported standalone `T8410C` result follows below.

On 2026-10-15 the [issue #152][152] reporter shared the [`device` row][168-row]
of a standalone Indoor Cam Pan&Tilt 2K `T8410C` on firmware 3.3.4.4 without a
HomeBase, from bridge 0.8.38-beta.1 with client 0.30.0-beta.1 and integration
0.8.47-beta.1, with `experimental_standalone` on. It had
`relationship=standalone`,
`relationship_reason=standalone_transport_unverified`, no
`relationship_transport` and a complete `descriptor`, and the bridge made no
session attempt. Client 0.30.0 also admits exactly a standalone `T8410C`/type
31 to the experimental route ([issue #168][168]). The first betas, bridge
0.8.38-beta.1 with client 0.30.0-beta.1, do not include it. That report has
no session result. Reported, not independently reproduced.

In a [report on 2026-10-16][152-records] the same reporter ran integration
0.8.48-beta.1
and bridge 0.8.39-beta.1 with client 0.30.1-beta.1 on that camera, with
`experimental_standalone` on. Its `device` row had
`relationship_transport=experimental`, no `relationship_reason`,
`owner_status=connected` and its snapshot, live and recordings rows available
as experimental. Its startup `station_connection` record was connected after
one lookup round with the camera's own reply (`lookup_rounds=1`,
`lookup_own_replies=1`, `lookup_inventory_reply=own`). Live video worked, and
Home Assistant's camera image returned a current frame. Its recording list was
rejected with `history_rejected` and `result_code=-1100`, see
[failed recordings](#failed-recordings). The camera has no microSD card.
Reported, not independently reproduced.

On 2026-10-17 the issue #66 reporter [reported][84A1-result] a standalone Wall
Light Cam S100 `T84A1` on firmware 1.1.0.4, with integration 0.8.47 and bridge
0.8.38 with client 0.30.0 and `experimental_standalone` on. Its `device` row had
`relationship=standalone`, `relationship_transport=experimental` and a complete
`descriptor`. Its `station_connection` record with `phase=connect` was
connected, with `lookup_own_replies=1`, `lookup_inventory_reply=own` and
`inventory_address_on_subnet=true`. A snapshot and live video with audio worked
over several sessions. Recordings were not tested. The comment has no
diagnostics download attached. Reported, not independently reproduced, and
recorded in the client's [model matrix][84A1-matrix].

On 2026-10-22 the reporter of [issue #198][198] described a Video Doorbell
T8210 under a HomeBase 3 that integration 0.8.47 does not list. The issue has
no discovery report or diagnostics download, so the received model, type and
firmware are not known. The reporter found no obvious
reference to the doorbell in the bridge logs. From bridge 0.8.36 an unsupported
`T8210` or `T8210C` row is logged at each discovery as
`Eufy backend: unsupported_device` with its `device_model` and `device_type`,
so whether their doorbell arrives as such a row is not known. Public reports
show this doorbell arriving as `T8210` or as `T8210C`, both with type 7. Client
0.30.0 and earlier have no profile for either, so such a row is rejected with
`unsupported_device`. Client 0.30.1, included in bridge 0.8.39, admits exactly
`T8210` and `T8210C` with type 7 under the HomeBase 3 policy. This rests on
public evidence, recorded in the client's [model matrix][198-matrix]. Under
another parent, such as a HomeBase 2, its `device` row shows
`relationship=unsupported` with `relationship_reason=unsupported_station`, and
Home Assistant shows it as a camera without media or events. An empty or self parent
gives `relationship_reason=invalid_device_relationship` instead. `T8212`, other
suffixes and other types stay `unsupported_device`. If the doorbell is still
missing, restart the bridge once and [collect the startup
logs](#collect-the-startup-logs). Look for an `issue` row with
`code=unsupported_device`. It shows the received `device_type`, and the
`model` when it fits the bound described below, otherwise `model=unavailable`.
If the report has no row for it at all, check that the doorbell is shared
with the account the bridge uses. Not tested on hardware with this
integration.

On 2026-10-31 the reporter of [issue #236][236] ran integration 0.8.49 and
bridge 0.8.40 with client 0.30.2 on Home Assistant 2026.10.4. The bridge logged
`Eufy backend: unsupported_device device_model=T8142-Z device_type=15`, and the
discovery report shows three rejected rows with `code=unsupported_device` and
`parent_status=present`. The report form names them eufyCam 2C Pro, on camera
firmware 3.3.8 under a T8030 on firmware 3.8.7.4. Only the exact `T8142` was
admitted for type 15. Client 0.30.3, included in bridge 0.8.41, admits exactly
`T8142-Z` with type 15 under the H3 media policy, which checks the actual
HomeBase 3 owner and its firmware. It does not join the closed model-only
policy of `T8142`. Under another parent, such as a HomeBase 2, its `device`
row shows `relationship=unsupported` with
`relationship_reason=unsupported_station`, and Home Assistant shows it as a
camera without media or events. Other suffixes, including `T8142R`, and other
types stay `unsupported_device`. The client's [model matrix][236-matrix] records the
reported tuple. Not tested on hardware with this integration.

On 2026-11-10 the reporter of [issue #252][252] ran integration 0.8.50 and
bridge 0.8.41 with client 0.30.3 on Home Assistant 2026.11.1. The bridge logged
`Eufy backend: unsupported_device device_model=T8215 device_type=97`, and the
discovery report shows the rejected row with `code=unsupported_device` and
`parent_status=present`. The report form names it Video Doorbell S4, on camera
firmware 2.0.1.4 under a T8030 on firmware 3.8.8.0. Type 97 was not known to
the client at all. Client 0.30.4, included in bridge 0.8.42, adds type 97 and
admits exactly `T8215` with type 97 as a HomeBase 3 doorbell under the H3 media
policy, which checks the actual HomeBase 3 owner and its firmware. Under
another parent, such as a HomeBase 2, its `device` row shows
`relationship=unsupported` with `relationship_reason=unsupported_station`, and
Home Assistant shows it as a camera without media or events. An empty or self
parent gives `relationship_reason=invalid_device_relationship` instead. Other
types, suffixes and models with type 97 stay `unsupported_device`. The client's
[model matrix][252-matrix] records the reported tuple and the public evidence.
After the release of integration 0.8.51 with bridge 0.8.42 the reporter saw
the doorbell recognized, with snapshots, live view, the recording list and
events, as [COMPATIBILITY.md](COMPATIBILITY.md) describes. Reported, not
independently reproduced.

On 2026-11-18 the reporter of [issue #275][275] shared a report from
integration 0.8.52 and bridge 0.8.43 with client 0.30.5. Seven rows were
rejected with `code=unsupported_device`: four `T8900` with `device_type=2` and
one `T8960` with `device_type=11` under a T8030 on firmware 3.8.8.0, and two
`T8026` with `device_type=600` whose parent is the row itself
(`parent_status=self`). Client 0.31.0, included in bridge 0.8.44, admits them
as [HomeBase accessories](#homebase-accessories). They then appear as
`accessory` rows instead of `issue` rows, never as cameras or HomeBases. Other
types, neighbour models such as the `T8910` motion sensor, and accessories
outside that topology keep their rejection. Not tested on hardware with this
integration.

On 2026-11-21 the reporter of [issue #283][283] ran bridge 0.8.45 with client
0.31.1 on Home Assistant 2026.11.2. The discovery report shows a rejected row
with `code=unsupported_device`, `model=T8404`, `device_type=314`, camera
firmware 1.0.5.4 and `parent_status=present` under a T8030 on firmware 3.8.8.0.
The report form names it Window Camera E10. Type 314 was not known to the
client at all. Client 0.31.2, included in bridge 0.8.46, adds type 314 and
admits exactly `T8404` with type 314 in the indoor family under the H3 media
policy, which checks the actual HomeBase 3 owner and its firmware. An E10 that
is its own station reports `relationship=standalone` with
`relationship_reason=standalone_transport_unverified`. Other types, suffixes
and models with type 314 stay `unsupported_device`. The client's
[model matrix][283-matrix] records the reported tuple and the public evidence.
Not tested on hardware with this integration.

On 2026-11-24 the reporter of [issue #315][315] ran integration 0.8.57 and
bridge 0.8.48 with client 0.31.4 on Home Assistant OS. The bridge logged
`Eufy backend: unsupported_device device_model=T8142-R device_type=15`, and the
discovery report shows the rejected row with `code=unsupported_device` and
`parent_status=present`, camera firmware 3.0.5.7 under a T8030 on firmware
3.8.8.0. The report form names it eufyCam 2C Pro. Four `T8142-Z` cameras on
the same HomeBase were accepted. Client 0.31.5, included in bridge 0.8.49,
admits exactly `T8142-R` with type 15 under the H3 media policy, which checks
the actual HomeBase 3 owner and its firmware. Under another parent, such as a
HomeBase 2, its `device` row shows `relationship=unsupported` with
`relationship_reason=unsupported_station`. `T8142R` without the hyphen, longer
suffixes such as `T8142-RR` and other types stay `unsupported_device`. The client's
[model matrix][315-matrix] records the reported tuple. After the release of
integration 0.8.58 with bridge 0.8.49 the reporter saw the camera recognized,
with snapshots, live view, recordings and events, as
[COMPATIBILITY.md](COMPATIBILITY.md) describes. Reported, not independently
reproduced.

On 2026-11-29 the reporter of [issue #319][319] ran integration 0.8.58 and
bridge 0.8.49 with client 0.31.5 on Home Assistant OS, with
`experimental_standalone` off. The bridge logged
`Eufy backend: unsupported_device device_model=T8419 device_type=10009`, and
the discovery report shows the rejected row with `code=unsupported_device`,
`parent_status=self` and camera firmware 4.0.9.4. The report form names it
Indoor Cam C210. The same account has a T8030 on firmware 3.8.9.4 that is not
the camera's parent. Client 0.31.6, included in bridge 0.8.50, admits exactly
`T8419` with type 10009. As its own parent its `device` row shows
`relationship=standalone` with
`relationship_reason=standalone_transport_unverified` while the option is off,
and `relationship_transport=experimental` with the
[opt-in](USAGE.md#experimental-standalone-cameras). Behind a HomeBase 3 it uses
the H3 media policy. `T8419N`, `T8W11P` and `T8419` with another type stay
`unsupported_device`. The client's [model matrix][319-matrix] records the
reported tuple. After the release of integration 0.8.59 with bridge 0.8.50 the
reporter wrote that the camera now works, without saying which features, as
[COMPATIBILITY.md](COMPATIBILITY.md) describes. Reported, not independently
reproduced.

On 2026-11-30 the reporter of [issue #327][327] ran integration 0.8.59 and
bridge 0.8.50 with client 0.31.6 on Home Assistant OS. The bridge logged
`Eufy backend: unsupported_device device_model=T8140-Z device_type=14` for two
cameras, and the discovery report shows both rejected rows with
`code=unsupported_device` and `parent_status=present`, camera firmware 4.6.9
under a T8030 on firmware 3.8.9.4. The report form names them eufyCam 2 Pro.
With no other camera on the account, the bridge then logged
`Eufy backend: camera_inventory_empty` and refused the login, and the sign-in
form showed a bridge connection error. Client 0.31.7, included in bridge
0.8.51, admits exactly `T8140-Z` with type 14 under the H3 media policy of
`T8140`. `T8140Z` without the hyphen, longer suffixes and other types stay
`unsupported_device`. From integration 0.8.60 the sign-in form says that Eufy
accepted the account but the bridge found no supported camera, so the bridge
log with its `unsupported_device` lines is the next place to look. The client's
[model matrix][327-matrix] records the reported tuple. After the release of
integration 0.8.60 with bridge 0.8.51 the reporter saw both cameras recognized,
with snapshots, live view, recordings and person events, as
[COMPATIBILITY.md](COMPATIBILITY.md) describes. Reported, not independently
reproduced.

On 2026-12-04 the reporter of [issue #352][352] logged a camera that the issue
names `T8114`, connected through a HomeBase 3. The bridge logged
`Eufy backend: unsupported_device device_model=T8114-Z device_type=9`, and the
camera did not appear in Home Assistant. The report gives no integration,
bridge or client version, no camera or HomeBase firmware and no discovery
report. Client 0.31.8, included in bridge 0.8.53, admits exactly `T8114-Z`
with type 9 under the H3 media policy of `T8114`, which checks the actual
HomeBase 3 owner and its firmware. Under another parent, such as a HomeBase 2,
its `device` row shows `relationship=unsupported` with
`relationship_reason=unsupported_station`. `T8114Z` without the hyphen, longer
suffixes and other types stay `unsupported_device`. The client's
[model matrix][352-matrix] records the reported tuple. After integration
0.8.62-beta.3 and 0.8.62 with client 0.31.8 came out, the reporter wrote
"working perfect" on 2026-12-04, without saying which of the two ran. That
counts as discovery, snapshots, live view, recordings and events working, as
[COMPATIBILITY.md](COMPATIBILITY.md) describes. Reported, not independently
reproduced.

On 2026-12-06 the reporter of [issue #403][403] asked for two Indoor Cam C220
`T8W11C` on a HomeBase 3, with integration 0.8.64-beta.2 and bridge
0.8.55-beta.3. Earlier bridges log each of them as
`Eufy backend: unsupported_device device_model=T8W11C device_type=<type>`. The
request had no such line or discovery report, so the type of these cameras was
unknown then. Public reports from other projects name `T8W11C` with type 10010
and with type 10008. Client 0.31.11, included in bridge 0.8.56, admits exactly
these two pairs. Under a HomeBase 3 the `device` row shows
`relationship=station` with the H3 media policy, which checks the actual
HomeBase 3 owner and its firmware. As its own parent it shows
`relationship=standalone` with
`relationship_reason=standalone_transport_unverified` while the option is off,
and `relationship_transport=experimental` with the
[opt-in](USAGE.md#experimental-standalone-cameras). `T8W11P`, `T8W11C` with
another type and longer suffixes stay `unsupported_device`. The client's
[model matrix][403-matrix] records the public reports. The reporter later
[sent][403-result] that line from bridge 0.8.55-beta.3 with `device_type=10010`
for both cameras, and with bridge 0.8.56 both appeared under the HomeBase 3.
Reported, not independently reproduced.

[152]: https://github.com/keesmod/ha-eufy-cam/issues/152
[152-records]: https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780
[168]: https://github.com/keesmod/ha-eufy-cam/issues/168
[275]: https://github.com/keesmod/ha-eufy-cam/issues/275
[168-row]: https://github.com/keesmod/ha-eufy-cam/issues/168#issuecomment-6189829101
[152-lookup]: https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6152282566
[66-update]: https://github.com/keesmod/ha-eufy-cam/issues/66#issuecomment-6083775017
[66-result]: https://github.com/keesmod/ha-eufy-cam/issues/66#issuecomment-6098838866
[66-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-issue-66-update-0282
[84A1-result]: https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6236984885
[84A1-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-standalone-t84a1-result-2026-10-17
[149]: https://github.com/keesmod/ha-eufy-cam/issues/149
[149-result]: https://github.com/keesmod/ha-eufy-cam/issues/149#issuecomment-6214980737
[149-eufy]: https://service.eufy.com/eu/article-description/eufy-Security-Complete-HomeBase-Compatibility-Guide
[149-mega]: https://github.com/mscodemonkey/eufy-mega-security/issues/7
[149-upstream]: https://github.com/bropat/eufy-security-client/issues/722
[149-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-issue-149-0292
[198]: https://github.com/keesmod/ha-eufy-cam/issues/198
[198-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#public-t8210-and-t8210c-type-7-evidence-0301
[236]: https://github.com/keesmod/ha-eufy-cam/issues/236
[236-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8142-z-0303
[252]: https://github.com/keesmod/ha-eufy-cam/issues/252
[252-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8215-video-doorbell-s4-0304
[283]: https://github.com/keesmod/ha-eufy-cam/issues/283
[283-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8404-window-camera-e10-0312
[315]: https://github.com/keesmod/ha-eufy-cam/issues/315
[315-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8142-r-0315
[319]: https://github.com/keesmod/ha-eufy-cam/issues/319
[319-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8419-indoor-cam-c210-0316
[327]: https://github.com/keesmod/ha-eufy-cam/issues/327
[327-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8140-z-0317
[352]: https://github.com/keesmod/ha-eufy-cam/issues/352
[352-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-t8114-z-0318
[403]: https://github.com/keesmod/ha-eufy-cam/issues/403
[403-matrix]: https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#indoor-cam-c220-t8w11c-03111
[403-result]: https://github.com/keesmod/ha-eufy-cam/issues/403#issuecomment-7460989311

`ref`, `owner_ref` and `device_ref` are anonymous references within a report.
`inventory_row` is a separate zero-based source position. Use the `report` number
and timestamps together, and do not compare references across restarts.

Camera rows use `owner_connected` and `owner_status` for the HomeBase connection.
Their own `station_status` is `not_applicable`, so `station_connected=null` does
not indicate a failed camera connection. Statuses distinguish `not_checked`,
`connected`, `disconnected`, `error` and `not_applicable`. Camera availability is
an observation, and media capabilities describe software admission. Neither is a
fresh playback or reachability test.

Rejected-device firmware and parent fields are included when available and valid.
`parent_status=present` means a unique matching security row, not proof that it
is a supported or connected HomeBase. Other values distinguish `none`, `self`,
`missing`, `ambiguous` and `invalid`. Unknown or invalid output values remain
`null` or `unavailable`. No model or type is inferred from a serial number.
A model appears exactly as received when it is `T` followed by four uppercase
letters or digits, optionally followed by one to three more (`T8410C`) or by a
hyphen and one or two (`T8113-Z`), at most eight characters in total. Anything
else, including a serial number, a lowercase letter or a space, shows as
`unavailable` and is never trimmed or shortened to fit. Bridges before 0.8.36
and integrations before 0.8.45 also show an unhyphenated code such as `T8410C`
as `unavailable`.

### HomeBase 2 Guard Mode

If the selector is missing or unavailable, check the T8010 firmware and
its most recent `station_connection` outcome. A successful connection
alone does not grant writes. Confirm locally that the bridge uses the
owner account and that the paired builds include [Guard Mode](USAGE.md#homebase-2-guard-mode).
For a failed command use the [reported error](PROTOCOL.md#guard-mode-errors-and-bounds-0853).
Keep account details, mode names and the current security state private.
No live change is needed to diagnose a missing selector.

### HomeBase connection timeouts

With bridge and integration 0.8.16, `station_connection.reason` preserves codes
such as `device_request_timeout` instead of replacing them with
`unclassified_error`. The `phase` identifies `connect` or `refresh_state`.
The timeout alone does not establish whether networking, connection negotiation
or a device response is responsible. Include the complete report and firmware.

Since bridge 0.8.29 and integration 0.8.37 a failed `connect` record also says
how far the attempt got:

| `stage` | Meaning |
|---|---|
| `none` | The attempt failed before the bridge looked for the HomeBase |
| `lookup` | No HomeBase answered the local lookup. `inventory_address` says whether Eufy's inventory supplied a LAN address for it |
| `station_found` | The HomeBase answered the lookup but did not complete the P2P handshake |
| `session_open` | The P2P session opened but the command key was not established |

The assessment names the `lookup`, `station_found` and `session_open` stages.
For each HomeBase that failed in the current report it takes the latest failed
`connect` that ran out of time (`device_request_timeout` or
`device_disconnected`) after that HomeBase's last connection in the report, and
names the latest such attempt that reached one of those three stages. Otherwise
it keeps the generic text. A failure that repeats the previous record of the
same HomeBase is not recorded again, so its latest record has the stage and
reason of its latest attempt.

The same client version changes the lookup itself. The first lookup still goes
to the LAN address from the inventory. When that stays silent for a second, the
retries also go to the broadcast address of every external IPv4 interface of
the bridge host, at most 16. Without an inventory address, or an address the
HomeBase last completed a handshake from, the first lookup already broadcasts.
A stale address or a Docker host whose first interface is a container bridge
therefore still finds the HomeBase. Only the HomeBase's own answer ends the
lookup. `lookup` after all of that points at a HomeBase the bridge host cannot
reach on its LAN, for example from a different subnet or on a network that
blocks UDP broadcasts on port 32108. This follows
[issue #130](https://github.com/keesmod/ha-eufy-cam/issues/130), where a
HomeBase 3 on firmware 3.8.7.4 behind a Docker host ended every connection in
`device_request_timeout`. The maintainer's HomeBase 3 on the same firmware
connects, so the firmware alone does not explain that report.

No optional live-video debug setting is needed for these codes. After updating
both components, restart the bridge once, wait for the startup result, then
use **Download diagnostics**. An older integration may replace new codes with
`null`. In that case use the updated bridge's complete startup report until the
integration is updated too. The HAOS app URL is `http://127.0.0.1:8063`.

### Experimental standalone cameras

Since bridge 0.8.34 with client 0.29.0 and integration 0.8.43, every standalone
camera row has `descriptor`. It says whether Eufy's inventory row for that
camera has a P2P device ID (`did`), a P2P license (`license`), an administrator
user (`admin_user`) and a private LAN address (`lan_address`). These are
booleans only. The values themselves are never reported, and a present field
does not prove that it works.

With the [opt-in](USAGE.md#experimental-standalone-cameras), a standalone
`T84A1` row, from bridge 0.8.35 with client 0.29.1 a standalone `T8410` row,
from bridge 0.8.38 with client 0.30.0 a standalone `T8410C` row, from
bridge 0.8.40 with client 0.30.2 a standalone `T8424` row, from bridge
0.8.50 with client 0.31.6 a standalone `T8419` row, from bridge 0.8.53
with client 0.31.8 a standalone `T8400` row, and from bridge 0.8.56 with client
0.31.11 a standalone `T8W11C` row, has
`relationship_transport=experimental` and no `relationship_reason`. Any other
standalone model, a T8410 on bridge 0.8.34, a T8410C on bridge 0.8.36 or
0.8.37, a T8424 before bridge 0.8.40 or a T8400 before bridge 0.8.53 keeps
`relationship_transport=null` and `standalone_transport_unverified` without a
connection attempt, even with the option on.

Since bridge 0.8.37 the `summary` record has `experimental_standalone`, `true`
when the option is on and `false` when it is off. With `true`, such a standalone
row is a camera whose model the bundled library does not admit, not a failed
attempt. The bridge log then has one line per such row, with the model code
only:

```
Eufy experimental standalone: model=T8401 is not admitted to the experimental route. The option is on, but the bundled library allows that route only for specific standalone models, so this camera stays standalone_transport_unverified without a connection attempt.
```

Integration 0.8.46 keeps the field in **Download diagnostics** and reports each
such model as `standalone_admission`. Bridge 0.8.36 or older has neither the
field nor the per-camera log line, so its report and **Download diagnostics**
look the same as with the option off. On bridge 0.8.34 to 0.8.36 only the
startup line beginning with `Eufy experimental standalone cameras enabled:`
shows that the option is on. Update the bridge to 0.8.37 in that case. With
bridge 0.8.37, integration 0.8.45 or older drops the field and shows no
finding. Use the bridge log line in that case. With the option off the field is
`false` and nothing else changes.

The bridge connects each admitted camera at every discovery, normally at
startup. Its `owner_status` and `owner_connected` then describe the camera's
own session, and `recent_events` has its `station_connection` records with the
same `stage` values as a HomeBase. The assessment reports such a camera as
`standalone_connection`, separately from any HomeBase:

| Result | Meaning |
|---|---|
| `owner_status=connected` | The lookup, handshake and command key setup completed. The client sets the key locally once the session answers, or goes on without a command key when `key_without_answer=true`, so this does not yet show that the camera accepts its commands |
| `stage=none` | The attempt stopped before the lookup. The `reason` says why, for example `invalid_connection_credentials` when `descriptor` lacks `did` or `admin_user` |
| `stage=lookup` | The camera did not answer the local lookup |
| `stage=station_found` | The camera answered the lookup but did not complete the P2P handshake |
| `stage=session_open` | The P2P session opened but the command key was not established |

After a connected result, the media rows and a snapshot, live view and recording
attempt show whether the camera answers those commands on its own storage. The
first answered snapshot, recording or live result shows whether the camera
accepts the command key, or commands without one when `key_without_answer=true`.
A live view or snapshot shows that in the viewer. From bridge 0.8.39 with client
0.30.1 the camera's `media.recordings` has
`reason=standalone_recordings_unverified` and no recording request is sent, see
[failed recordings](#failed-recordings). The only exception is the opt-in
[standalone recording probe](#standalone-recording-probe) at login. Include the
complete download in
[client #142](https://github.com/keesmod/eufy-mega-client/issues/142).

### Lookup fields of a connection attempt

Since bridge 0.8.38 with client 0.30.0 and integration 0.8.47, a camera or
HomeBase stuck at `stage=lookup` also shows what its lookup saw. The fields are
on the failed `connect` record in `recent_events` and in the bridge's
`Eufy discovery:` log lines. They are counts, booleans and one reply class,
never an ID or address. The assessment names the first row that applies, in
this order:

| Fields | What they show |
|---|---|
| `lookup_rounds=0` | No lookup request left the bridge |
| `lookup_broadcast_enabled=false` or `lookup_send_errors` above 0 | Some lookup requests could not be sent from the bridge host |
| `lookup_inventory_reply=near` or `lookup_near_replies` above 0 | A reply carried the camera's ID in a different format, and the lookup did not accept it |
| `lookup_inventory_reply=foreign` | The device at the inventory LAN address answered with an ID outside the account |
| `lookup_inventory_reply=account` | The inventory LAN address belongs to another device in the account |
| `inventory_address_shared=true` | The inventory lists the same LAN address for another device in the account |
| `lookup_account_replies` above 0 | Other devices in the account answered the broadcast, but the camera did not |
| `lookup_datagrams=0` | No reply of any kind reached the bridge during the `lookup_rounds` rounds |
| Only `lookup_foreign_replies` above 0 | Only devices outside the account answered |

With a near reply the assessment says that the camera or HomeBase gave no
accepted reply, not that it did not answer, also when a send error comes first.
When another device answered, in the account or outside it, the HomeBase
assessment says that this HomeBase did not answer instead of that no HomeBase
answered.
`inventory_address_on_subnet=false` says the inventory address lies outside
every local subnet of the bridge host. None of these values proves a cause on
its own. With a firewall or NAT between the bridge host and that subnet,
`lookup_datagrams=0` fits a dropped answer, see
[HomeBase behind a firewall](INSTALLATION.md#homebase-behind-a-firewall-or-on-another-subnet).
A connected attempt carries the same fields, on the `connect` record of
a standalone camera and on the `refresh_state` record that follows a HomeBase's
connect. Within one report, a later failed attempt of the same HomeBase with the
same stage, reason and coarse lookup outcome adds no record. The coarse outcome
is whether each count is above 0, plus each boolean, the reply class and the
exact `key_result_code` and `key_other_command_` numbers. The
counts, including the round count the assessment quotes, can then come from the
first such attempt. A standalone camera connects once per report, so its record
is always its latest attempt. Without the fields the bridge, its client or the
integration is older, or the attempt ended before its lookup. Integration 0.8.46
drops them from **Download diagnostics**, so use the bridge log lines in that
case.

### Key setup fields of a connection attempt

Since bridge 0.8.40 with client 0.30.2, an attempt whose session opened also
shows how far the command key got. The fields are on the same `station_connection`
records as the lookup fields and in the bridge's `Eufy discovery:` log lines.
Integration 0.8.48 and older drops them from **Download diagnostics**, so use
the log lines with an older integration. They are counts, booleans, a return
code and command numbers, never an ID, address, cipher ID, key or payload. A
return code and a command number are protocol numbers, not identifiers. The
[client documentation](https://github.com/keesmod/eufy-mega-client/blob/main/docs/API.md#station-key-setup-observation-0302)
describes the observation.

| Field | What it shows |
|---|---|
| `session_open_ms` | Milliseconds from the start of the attempt to `session_open`. The attempt ends after 20000 |
| `key_request_sends` | Command key requests sent, the first and every resend, up to 999 |
| `key_request_acknowledged` | Whether the station acknowledged a key request |
| `key_result_wait_expired` | Whether an acknowledged request waited 5 seconds without an answer |
| `key_answers` | Key answers the session received |
| `key_data_datagrams` | DATA datagrams the session received |
| `key_other_messages` | Complete messages the session received that are not a key answer |
| `key_heartbeats` | PING and PONG datagrams the session received |
| `key_ended` | Whether the station ended the session |
| `key_results` | Command results on the DATA channel matched to the key request. They carry no key and end the answer wait. After return code 503 the session resends the request |
| `key_result_code` | Return code of the latest unencrypted result, absent when none arrived |
| `key_result_encrypted` | Whether a result arrived encrypted, so its return code was not readable |
| `key_control_messages` | Messages of `key_other_messages` on the CONTROL channel. The rest came on the DATA channel |
| `key_other_command_1` to `_3` | The first three distinct command numbers among `key_other_messages` |
| `key_media_datagrams` | VIDEO and BINARY datagrams, not parsed before a stream starts |
| `key_repeated_datagrams` | DATA datagrams the station resent after they were processed |
| `key_signed_messages` | Messages of `key_other_messages` that arrived signed, which means encrypted |
| `key_without_answer` | Whether the session went on without a command key after a successful result without a key answer, so its commands are not encrypted. Only an experimental standalone camera does that |

For an attempt that failed at `stage=session_open`:
`key_request_acknowledged=false` with `key_heartbeats` above 0 means the camera
kept the session alive but did not take the key request.
`key_result_wait_expired=true` with `key_answers=0` means it took the request
and did not answer. `key_other_messages` above 0 means it sent something else
instead. `key_results` above 0 with `key_result_wait_expired=false` means it
answered the key request as a command result without a key. `key_result_code`
shows what it returned, unless `key_result_encrypted=true`. A `session_open_ms`
close to 20000 leaves the key no time. None of these values proves a cause on
its own. The assessment adds no finding for them yet. Include the record in
[client #142](https://github.com/keesmod/eufy-mega-client/issues/142).

With `key_result_code=0` and no key answer within 5 seconds, an experimental
standalone camera goes on without command encryption, and its `connect` record
shows `key_without_answer=true`. Its commands, including the account ID they
carry, then cross the LAN readable. Its first snapshot or live view shows whether
it answers them.

### Failed recordings

Since bridge 0.8.39 with client 0.30.1 and integration 0.8.48, a recording
operation leaves a `recording_query` record in `recent_events` and in the
bridge's `Eufy discovery:` log lines
([issue #152](https://github.com/keesmod/ha-eufy-cam/issues/152)). A HomeBase
gets one for failed operations, interrupted HomeBase 2 paging and, since
bridge 0.8.55, a HomeBase 3 day read
page by page, see [HomeBase 3 history pages](#homebase-3-history-pages). The dialog's text, such as "Recordings
are unavailable for this camera right now. Try again shortly.", does not say
why. The record does.

A camera on the experimental standalone route gets no such record when its
recordings are opened. The opt-in probe at login is described in
[standalone recording probe](#standalone-recording-probe). From bridge
0.8.39 with client 0.30.1 its recordings show as not available with reason
`standalone_recordings_unverified`
([issue #175](https://github.com/keesmod/ha-eufy-cam/issues/175)). The
integration and the bridge refuse each of its recording requests with
`capability_unavailable` before any query, so opening its recordings leaves no
`recording_query` record and sends the camera nothing. Its camera row on the
`Eufy discovery:` log line and in **Download diagnostics** has
`media.recordings` with `available=false`, `status=unsupported` and
`reason=standalone_recordings_unverified`. Bridge 0.8.39-beta.1 with client
0.30.1-beta.1 still sent such a camera's queries and recorded each list,
calendar and download and each failed thumbnail, as in the worked example
below.

When "Show recordings" fails:

1. Check the versions in the app log. The `Eufy discovery:` line with
   `"event":"connection"` shows them in its `software` field.
2. Open the recordings for the day once and wait for the result without
   pressing the button again. Note how many seconds it took. A second press
   while the first load runs cancels it, which closes the camera's session and
   makes the next load connect again.
3. Within 15 minutes, use **Download diagnostics**. Paste `data.integration`,
   `data.support.software`, `data.cameras`, every `data.support.recent_events`
   object whose `event` is `recording_query`, `station_connection` or `fault`
   from those minutes, and `data.assessment`. Without integration 0.8.48, paste
   the app log lines beginning with `Eufy discovery:` that contain
   `"event":"recording_query"`.
4. Say whether the Eufy app shows event clips or only a continuous timeline for
   that day.
5. If a list appears, play one recording and also paste
   `data.support.recording.attempts` and `data.recording_playback.attempts`.
   An attempt's `cause` is the client's code behind its `error`, or `transfer_`
   plus the client's reason when a download's transfer ended incomplete.

The fields that tell the cases apart:

| Fields | What they show |
|---|---|
| `query_stage=admission` with `reason=station_busy` or `client_disconnected` | The bridge or client refused before connecting. Another operation held the camera, or the bridge's client was not connected |
| `query_stage=connect` with `stage` and lookup fields | The camera's connection failed at that `stage`, read as in [lookup fields](#lookup-fields-of-a-connection-attempt). `connection_busy` means another connection was in flight |
| `reason=device_request_timeout` at `query`, `query_answered=false`, `ack_code=null`, `unhandled_replies=0` | The station did not answer within 15 seconds for the initial query or five seconds for a HomeBase 2 continuation |
| The same with a non-zero `ack_code` | The camera refused the query command with that code |
| The same with `ack_code=0` | The camera accepted the query command but sent no database answer within the applicable query timeout |
| The same with `unhandled_reason=unknown_cmd` | The camera answered without a usable inner command, its code is `unhandled_result_code`, for example -6006 |
| The same with `unhandled_reason=parse_error` | The camera answered with something the session could not parse |
| `reason=history_rejected` at `validate` | The station rejected the query or an older HomeBase 2 row was invalid. A database result appears in `result_code` when available |
| `reason=device_disconnected` at `query` | The session closed while the query waited |
| `reason=cancelled` | The request was cancelled, by a second press or after the bridge's 60-second bound |
| `reason=history_completeness_unconfirmed` with `history_pages=0` | For HomeBase 2 the continuation budget or cursor cooldown stopped the read. For full history the larger query repeated rows or hit the 10,000-row bound |
| `history_pages` above 0 | A HomeBase 3 capped the day, and the list read it again page by page, see [HomeBase 3 history pages](#homebase-3-history-pages) |
| `reason=download_timeout` at `transfer` | The download command left, but no media started within 40 s. `camera_model` gives the camera's model. `transfer_result_code`, `transfer_announced_ms` and `storage_type` show how far the HomeBase got, and the counts such as `transfer_binary_datagrams`, with `transfer_discarded`, where the media stopped in the bridge's session, see the [report contract](DEVELOPMENT.md#recording-query-records) |
| `status=completed` with `rows_cipher_id` above 0 | The list worked, but downloads from a standalone camera will be refused with `recording_cipher_unavailable` |

`session_open=false` means the operation had to connect the camera first. A
repeat of the same outcome for the same camera and operation in one report adds
no record. None of these values proves a cause on its own. The field reference
is in the [report contract](DEVELOPMENT.md#recording-query-records).

The [issue #152 report of 2026-10-16][152-records], with bridge 0.8.39-beta.1,
client 0.30.1-beta.1 and integration 0.8.48-beta.1, is a worked example. On two standalone T8410s with firmware 2.3.2.4 and 2.3.1.6, each list on a
powered camera ended at
`query_stage=query` with `reason=device_request_timeout` after about 16
seconds, `ack_code=0`, `query_answered=false` and `unhandled_replies=0`. The
camera acknowledged the query command with result 0, but no answer arrived
within the 15-second page bound. On a standalone T8410C with firmware 3.3.4.4
and no microSD card, each list ended after about a second at
`query_stage=validate` with `reason=history_rejected`, `ack_code=0`,
`query_answered=true`, `result_code=-1100` and `query_rows=0`. The camera
answered and rejected the query. The reporter reads -1100 as missing storage,
which is not proven. The first attempt on the 2.3.1.6 camera, made while it was unpowered, ended at `query_stage=connect` with `stage=lookup` and `lookup_own_replies=0`.
Reported, not independently reproduced.

### HomeBase 3 history pages

Some HomeBase 3 (`T8030`) firmware answers at most 100 recordings for one day.
From bridge 0.8.55 with client 0.31.10 the list then reads the same day again
page by page, 50 recordings per page, and shows it only when it is complete
([issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380)). One owner
reported a day above 100 recordings loading with firmware 3.8.8.0, see
[compatibility](COMPATIBILITY.md#dated-0864-homebase-3-day-above-100-recordings).

Every such list leaves a `recording_query` record, also when it succeeds. Its
`Eufy discovery:` log line has these values among others, with the counts of
that day:

```
"event":"recording_query","model":"T8030","query":"list","owner":"station","status":"completed","pages":4,"history_pages":3,"query_limit":50,"query_rows":22,"returned":200
```

`history_pages` is the number of pages read this way. `query_limit=50` and
`query_rows` describe the last page, which ended the day with fewer than 50
rows. A list that fails during these pages has `status=error` with its
`reason`, such as `history_changed` when the day changed while it was read, and
`returned=503`. The same outcome again in one report adds no record. A day
under 100 recordings on HomeBase 3 leaves no record when the list works. Integration 0.8.63 or older drops `history_pages` from the
download, and the log lines carry it with any integration.

The record is written when the day is read, so later log lines can push it out
of view. Search the full bridge log for `recording_query` after opening such a
day. **Download diagnostics** also keeps it in `support.recent_events`.

### HomeBase 2 history pages

A HomeBase 2 list always warns “Some HomeBase 2 recordings for this day
may be missing.” A short page does not prove complete coverage. A requested
single-page detection summary is a successful read. It does not report an
error when the page fills. Calendar filters omit preview-only counts because
the full list can enable playback after reading the remaining pages.

An interrupted continuation can log `status=error` with `returned=200` because
the list keeps earlier rows. A changed overlap gives `history_changed`.
A lost connection keeps `device_disconnected`. After a five-second cursor
timeout the client skips continuation on that station for 15 minutes.
The next full-page day can retry without signing in again. For page counts
and the end reason see [the read-only paging check](USAGE.md#homebase-2-diagnostics).

With bridge 0.8.63, client 0.31.18 and playback enabled, a list with
**Preview only** recordings produces a `recording_query` record. It counts
each affected entry once by the first check it or another entry for the same
file fails.

| Field | Reason |
|---|---|
| `preview_only_path` | Invalid recording path, conflicting references, oversized page or a file time mismatch on an unreliable list |
| `preview_only_account` | The recording belongs to another account than the owner |
| `preview_only_storage` | Non-local storage or a cloud copy on an unreliable list |
| `preview_only_locked` | The recording is locked |
| `preview_only_key` | The current station key is missing or its ID does not match |

Interrupted paging, missing history or entries from another day make a list
unreliable. The counts contain no clip times, file paths or account identifiers. The bridge
suppresses repeats when only the positive counts change. Integration 0.8.72
keeps the fields in **Download diagnostics**. With an earlier integration, read
them in the bridge log.

### Deleted recordings

On HomeBase 2, bridge 0.8.63 logs the result of a single deletion separately
as `HomeBase 2 recording deletion`. The line gives the outcome, reason, send
count, result code and elapsed milliseconds.

On HomeBase 3, from bridge 0.8.62 with client 0.31.17-beta.1 every delete
from the Eufy Events card that reaches the client leaves a `recording_query` record with
`query=delete`, also when it succeeds. A delete the bridge refuses first, such
as while live view runs, leaves none ([issue #499](https://github.com/keesmod/ha-eufy-cam/issues/499)).
The client first reads the days of the recordings again, then sends delete
commands of at most 20 records. `pages` counts both, at most 4. The last page is
the last delete command: `query_limit` is its number of records,
`query_result_code` its database result and `ack_code` its command result when
that came before the answer. A delete that found a changed or missing recording
has `reason=recording_expired` and a day read as its last page, and deleted
nothing. Integration 0.8.70 or older shows `query=null` for these records in
the download, and the log lines carry them with any integration.

### Standalone recording probe

With the app option `standalone_recording_probe` on, bridge 0.8.39 with client
0.30.1 sends one read-only database query 10017 to each
experimental standalone camera right after its connection in the login
discovery, see [standalone recording probe](USAGE.md#standalone-recording-probe)
([issue #178](https://github.com/keesmod/ha-eufy-cam/issues/178)). Each probe
leaves one `recording_query` record with `query=probe` in the
`Eufy discovery:` log lines and in `recent_events`. A probe that sent its
request has `pages=1` and `query_limit=20`. Its `returned` is always `null`,
because no HTTP request is answered. The `summary` record has
`standalone_recording_probe`, `true` when the option is on. Recordings on the
standalone cards stay "not available" either way.

To collect the result:

1. Update the integration to 0.8.48 and the bridge app to 0.8.39, or to their
   betas with the probe, see [beta testing](INSTALLATION.md#beta-testing).
   Run only one bridge app.
2. In the app's **Configuration**, keep `experimental_standalone` on, turn on
   **Show unused optional configuration options**, turn on
   `standalone_recording_probe` and save. For Docker, add
   `-e EUFY_EXPERIMENTAL_STANDALONE=true -e EUFY_STANDALONE_RECORDING_PROBE=true`.
3. Restart the app. Wait until the `Eufy discovery:` line with
   `"event":"summary"` appears before you open live view or recordings. Each
   standalone camera can add up to about 15 seconds after its connection.
4. From the app log, paste verbatim the `Eufy discovery:` line with
   `"event":"connection"`, the line with `"event":"summary"` and the one line
   with `"query":"probe"` for each standalone camera. A camera without a probe
   line was not probed. Also paste its `"event":"station_connection"` line in
   that case.
5. Turn `standalone_recording_probe` off again and restart. Turn it off before
   you enter your Eufy credentials again in Home Assistant.

How to read a probe record:

| Fields | What they show |
|---|---|
| `status=completed` with `query_rows=0` | The camera answered with an empty page for today. It answers the query, but that does not show that it has no footage. Clips from earlier days are not requested, and continuous footage may not be listed by this query at all |
| `status=completed` with `rows_own` above 0 | The camera listed records of its own for today. `rows_other_day`, `rows_invalid_time` and `rows_cipher_id` count those properties over every row of the page, not only the camera's own. Whether to open recordings for that model is a separate later decision |
| `status=completed` with `rows_other_device` or `rows_station_mismatch` above 0 | The answer has records of another device, or records of the camera with another station serial or without a valid storage path, such as a record with only a picture |
| `reason=history_rejected` at `validate` | The camera answered and rejected the query with the database result in `result_code` and `query_result_code`. Unlike a list, this keeps the camera's session open |
| `ack_code=null` with `query_answered=true` | The session reported no command result before the answer. The command result and the answer arrive as separate messages in no fixed order, and the probe ends with the answer. This shows neither a refusal nor silence |
| `reason=device_request_timeout` at `query` with `ack_code=0` and `unhandled_replies=0` | The camera accepted the command but sent no answer within 15 seconds. The session is closed |
| The same with a non-zero `ack_code` | The camera refused the command with that code |
| The same with `ack_code=null` | The camera sent neither a command result nor an answer |
| The same with `unhandled_reason=parse_error` | The camera sent a reply the client cannot read, most likely its answer to the probe. `unhandled_result_code` is that reply's database result. A reply that names the latest-info query 10013, which every connection sends, is not counted, also when it cannot be read. A reply without a readable inner command counts |
| The same with `unhandled_reason=unknown_cmd` | The camera replied with an inner command the client does not handle, or without one, its code is `unhandled_result_code` |
| `query_stage=connect` with `stage` and lookup fields | The session was gone before the probe and its new connection failed, read as in [lookup fields](#lookup-fields-of-a-connection-attempt) |
| `query_stage=admission` | The client refused before sending, with the reason in `reason`, for example `station_busy`. The bridge itself never refuses a probe |
| `reason=device_request_failed` at `query` with `pages=0` | The request could not be sent, for example because the library does not list the command for this camera type |
| `reason=device_disconnected` at `query` | The session closed while the probe waited |
| `reason=cancelled` | The bridge stopped during the probe, or the probe reached its 60-second bound |

`session_open=true` says that the camera's session was connected when the
probe started, which is normal right after its discovery connection. A probe
that fails after that connection closes the session, for example after the
15-second timeout. A `station_connection` record with `phase=observation` and
`status=disconnected` then comes just before the probe record, and the
camera's device row in that report shows `owner_status=disconnected` and
`owner_connected=false`. The assessment then reports the camera as
`standalone_connection`, connected on the local route with its session later
closed. With the probe option on, that finding comes from the probe's close and
does not show a connection fault. An answer, also one with `history_rejected`,
keeps the session open and the row at `owner_status=connected`. None of these values
proves a cause on its own. Each model's result, a failure included, goes into the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md).

When the summary has `"standalone_recording_probe":true` but a camera has no
probe line, its connection in the login discovery failed or it is not on the
experimental route. The field says that the option is on, not that this
discovery probed. A discovery after a cloud reconnect sends no probe, so in a
download taken after one, `last_discovery` is a newer report than the probe
records. Match a probe record to its discovery by `report`. A camera that was
offline at login and connected in a later discovery shows `status=connected` in
that later report and still has no probe line. The download keeps only the
latest 100 events, so the probe record can be gone from it while the app log
still has it. With `false` or no field the option is off, or the bridge
predates the probe of 0.8.39. Integration 0.8.48 betas from before the probe
show `query=null` for a probe record and drop the summary field, and integration
0.8.47 drops the record. The app log lines carry both in full.

The [issue #178 report of 2026-10-23](https://github.com/keesmod/ha-eufy-cam/issues/178#issuecomment-6372936541),
with bridge 0.8.39, client 0.30.1 and integration 0.8.48, is a worked example.
On a standalone T8410 with firmware 2.3.2.4 the probe ended after 362 ms with
`status=completed`, `query_result_code=0` and `query_rows=0`, an empty page
for that day. On a T8410 with firmware 2.3.1.6 and a microSD card, and on a
T8410C with firmware 3.3.4.4 without one, it ended at `query_stage=validate`
with `reason=history_rejected` and `result_code=-1100`. Both T8410 records have
`ack_code=null` with `query_answered=true`, and the T8410C record has
`ack_code=0`. Every record has `pages=1`, `query_limit=20`,
`unhandled_replies=0`, `session_open=true` and `returned=null`. In an earlier
beta run on 2026-10-19 one T8410 had `status=completed` with `query_rows=1`,
`rows_own=1` and `rows_cipher_id=1`. Its `device_ref` does not say which T8410
it was, because refs follow the order of each report. Reported, not
independently reproduced. The readings are in the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-standalone-recording-probe-results-2026-10-23).

### Standalone push counts

From bridge 0.8.39 with client 0.30.1, an experimental standalone `T84A1`
delivers motion and person events, see
[standalone T84A1 events](USAGE.md#standalone-t84a1-events)
([issue #185](https://github.com/keesmod/ha-eufy-cam/issues/185)). The download
then has `support.standalone_pushes`, the client's count of every push that
names an experimental standalone camera as its device or station, summed over
all such cameras. It holds numbers only, with no serial, DID, address, name,
time or image. It is `null` when the bridge has no client, for example before
the first login, and with an older bridge. Integration 0.8.47 and 0.8.48 betas
from before the push counts drop the key. HomeBase pushes are never counted.

| Field | Meaning |
|---|---|
| `arrived` | Push deliveries that named a standalone camera |
| `admitted` | Of those, passed on as a motion or person event |
| `refused.events_not_enabled` | The camera's model has no standalone events. Every T8400, T8410, T8410C, T8419, T8W11C and T8424 push counts here |
| `refused.owner_unavailable` | The camera was not set up, or it or its session had failed |
| `refused.serial_mismatch` | The device or station serial of the push was not the camera's own, an empty value included |
| `refused.type_mismatch` | The push type was not the camera's inventory device type, 151 for the T84A1. A cloud alarm push of type 10900 or 11000 counts here |
| `refused.unsupported_event` | The push type was the camera's type, but the event code was not 3101 (motion) or 3102 (person), or the camera lacks that detection. A guard mode, alarm or microSD push counts here only when its type is 151 |
| `sources.cloud`, `sources.local` | Deliveries from the Eufy push service, and camera push notifications over an already open session |
| `event_codes` | Rows of `{code, count}` by the push's event code |
| `push_types` | Rows of `{code, count}` by the push's type field. For a local push that is its message type |

A refused push counts once, under the first rule of the table that it failed,
in this order. `arrived` equals `admitted` plus every refusal, the sum of
`sources`, the sum of the `event_codes` counts and the sum of the `push_types`
counts. A `code` is the whole number from 0 to 99999, `none` when the push had
no such field, or `other` for any other value and once 16 numeric codes exist.
Each list has at most 18 rows. Both the bridge and the integration check every
value again, so a count outside 0 to 2147483647 or an unknown row is left out.

How to read the counts:

- `arrived=0`: no push named the camera while events ran. Either Eufy sent the
  account no push for the camera, or the client could not read the serials of
  its payload. Such a push is neither counted nor admitted, so 0 alone does not
  show that Eufy sends nothing. The counts start only when events run, and a
  push over an open session during live view without running events is not
  counted either.
- `admitted` above 0: motion or person pushes reached the event path. Each
  should appear as an event on that camera in Home Assistant.
- `serial_mismatch`: the push names other serials than the camera's own.
- `type_mismatch`: the push type differs from the inventory device type.
  `push_types` shows the value. 10900 or 11000 is an alarm push, not a motion
  or person push. With `sources.local` above 0 it may be the message type of
  local pushes rather than a cloud push shape.
- `unsupported_event`: `event_codes` shows which codes arrived instead of
  3101 or 3102.
- `event_codes` with `none`: a push without a decoded event code.
- `arrived` counts deliveries, not detections. A detection that arrives both
  from the cloud and over an open session counts twice, and it can become one
  event or two.

The counts are kept for the bridge's running client. They survive an event
stream reconnect but start again at 0 when the bridge restarts or when you
enter your Eufy credentials again. Paste `support.standalone_pushes` with `support.software` and the
standalone camera's device row into
[issue #185](https://github.com/keesmod/ha-eufy-cam/issues/185), together with
what the Eufy app and Home Assistant showed. The result goes into the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md).

### Camera events that never arrive

Check the Eufy app first. Camera events come from Eufy push, and each security
mode of the HomeBase, such as Home, Away or Schedule, has its own notification
setting per camera. A camera set to record only, without notification, in the
current mode makes Eufy send no push for it at all. Then no bridge or other
integration receives its detections, and no `unrouted_push` line appears. Turn
notification on for that camera in that mode. Two Indoor Cam C220 `T8W11C` sent
events once their owner did that
([issue #432](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7659805171)).

From bridge 0.8.47 with client 0.31.3, a push that produced no camera event
leaves an `unrouted_push` line in the `Eufy discovery:` log
([issue #283](https://github.com/keesmod/ha-eufy-cam/issues/283)). It holds a
reason, the camera model, routing labels, codes and optional field names, with no serial, DID, address, name,
time or image. Pushes for HomeBase accessories and experimental standalone
cameras are left out, because their own counts cover them, and so is a HomeBase
push without a camera detection, such as a Guard Mode change. A standalone
camera without the experimental option is not admitted, so its pushes show as
`unknown_device`. The line is not in the downloaded diagnostics.

| Field | Meaning |
|---|---|
| `reason` | `no_serial`: the push named no device or station. `unknown_device`: it named no admitted camera. `camera_unavailable`: the camera or its HomeBase was not set up or had failed. `owner_mismatch`: the station it named was not the camera's HomeBase. `unsupported_event`: the camera lacks that detection. `station_detection`: a HomeBase push without a camera carried a camera detection code |
| `source` | `cloud` for the Eufy push service, `local` for a push over the open HomeBase session |
| `model` | The model of the admitted camera the push named, else `null` |
| `station` | The station the push named: the camera's HomeBase (`owner`), the camera itself (`device`), another admitted HomeBase (`station`), something else (`unknown`) or nothing (`missing`) |
| `push_type`, `event_code`, `msg_type` | The push's type field, event code and message type, or `null` |
| `rejection` | First failed HomeBase 2 check. For example, `missing_camera` means the push named only the station, `invalid_time` includes a missing time, and `missing_identity` means no usable session or unique ID. `empty_fetch_id` means a null or empty fetch ID. The client treats neither as motion. |
| `fields` | For a HomeBase 2 camera, allowlisted normalized field names only. Values and unrecognized names are excluded. |
| `repeats` | Identical pushes left out since the previous line of the same values. The count shows on the next line of the same values, and is lost when the bridge drops the record to make room for another |

The bridge writes the same values at most once per 10 minutes, for at most 32
different lines at a time. To report missing events, trigger a detection the
Eufy app shows, wait a minute, and copy the `unrouted_push` lines with the
`summary` line of the last startup. Copy every `unrouted_push` line, also those
with `model` `null`, because a push that names the camera only as its station
carries no model. When the detection gives no event and no new `unrouted_push`
line of any model appears, no push for it reached the bridge, unless a line with
the same values appeared in the 10 minutes before, 32 other records already
filled the 10 minutes or the bridge logged a fault.

### Event pictures that do not update

After a camera event the bridge's client waits 2 seconds, asks the HomeBase for
the latest event row of each camera and downloads the picture at the row's
HomeBase path. That picture becomes the camera's snapshot. It never fetches a
cloud path. From bridge 0.8.47 with client 0.31.3 the download has
`support.snapshot_refresh`, which counts each step by camera model
([issue #293](https://github.com/keesmod/ha-eufy-cam/issues/293)). It holds
model codes, fixed words and counts only, with no serial, path, name, time or
image. It is `null` without a client and with an older bridge.

| Field | Meaning |
|---|---|
| `replies` | Answers to the latest-row query, by what asked: `push` (after an event), `request` (a snapshot without a stored picture), `connect` (the HomeBase session's own query when it opens, and any answer no query was waiting for). `failed`: answers with an error, whose rows are not read |
| `rows` | `{model, trigger, outcome, count}`. Per answer and camera: `no_row` (the answer had no row for the camera), `homebase_path` (a new HomeBase path, its picture was requested), `unchanged_path` (the path of the picture already shown), `cloud_path_only`, `no_path`, `path_absent` (the row had no HomeBase path field) or `invalid_path` |
| `event_counts` | `{model, trigger, change, count}`. How the row's event count compares with the camera's previous row: `first`, `increased`, `unchanged`, `decreased` or `unavailable` |
| `downloads` | `{model, outcome, count}`. Per requested picture: `kept` (it became the snapshot), `not_jpeg`, `too_large` (over 5 MB), `superseded` (a newer path was requested first) or `no_reply` (nothing within 15 seconds) |

Only rows with a count above 0 are listed, at most 96 per list. A model the
bridge does not recognise as a model code shows as `unavailable`, and `other`
collects models after the first 16. The counts start at 0 when the bridge
restarts.

The lists are totals since the start, and they are not paired with each other.
One query answers for every camera on the HomeBase, so an event of any camera
adds a `push` row for each of them. `downloads` also counts the picture of each
camera that the `connect` query fetched at the start, and a repeated request for
the same path shares one download. Whether the snapshot changed is therefore the
result, and `downloads` only explains it. To isolate one camera, restart the
bridge app, wait until the HomeBase is connected, keep the other cameras quiet
and close every live view, trigger one event on the camera and download the
diagnostics a minute later.
`replies.push` is then usually 1. A push that arrives after the first query
went out adds another query. With `replies.push` at 1, the camera's `push` row
reads:

- `homebase_path`: a new picture was requested. If the snapshot did not change,
  `downloads` shows `no_reply`, `not_jpeg`, `too_large` or `superseded` as the
  likely reason. A picture that answers after 15 seconds counts as `no_reply`
  but is still shown.
- `unchanged_path` with a `push` `event_counts` of `unchanged`: 2 seconds after
  the event the HomeBase had not recorded a new row yet.
- `unchanged_path` with `increased`: the HomeBase recorded the event but kept
  an older picture path.
- `cloud_path_only`, `no_path` or `path_absent`: the HomeBase has no picture of
  its own for the camera's latest row.
- `no_row`: the HomeBase answered without a row for the camera.

With `replies.push` above 1 the camera has one `push` row per query. A row the
HomeBase recorded late typically shows `unchanged_path` with `unchanged`,
followed by `homebase_path` with `increased`. Trigger the event again if the
rows do not fit one reading. With `replies.push` at 0 and no `push` row, no
refresh answer arrived: no accepted push reached the bridge, the HomeBase was
not connected 2 seconds after it, a live view, recording or HomeBase command
still held the HomeBase so the refresh kept waiting, the answer was an error
(`failed`) or it came after 15 seconds (counted as `connect`).

Copy `support.snapshot_refresh` with `support.software` into the issue,
together with whether the snapshot changed.

### Floodlight reports

From bridge 0.8.54 with client 0.31.9 the download has `support.light_reports`
([issue #360](https://github.com/keesmod/ha-eufy-cam/issues/360)). It counts the
floodlight reports that the primary HomeBase sessions received, by route. Extra
live sessions are not counted. It holds fixed words, channel numbers and counts
only, with no serial, name or time. It is `null` without a client and with an
older bridge. They show whether and how a HomeBase 3 reports the light of a
Floodlight Cam E340 `T8425`, and from bridge 0.8.59 with client 0.31.14 of a
eufyCam E330 Professional `T8600`, see [floodlight](USAGE.md#floodlight). From
bridge 0.8.55 with client 0.31.10 a report on the camera's own channel also sets
the light's state ([issue #388](https://github.com/keesmod/ha-eufy-cam/issues/388)).

| Field | Meaning |
|---|---|
| `data`, `camera_info`, `hub_notify` | The route: the light message (P2P 1400), parameter 1400 in the HomeBase's device information, or parameter 1400 in a hub notify update (P2P 1829) |
| `targets` | `light_camera` (a camera whose model has the light switch), `other_camera` (another camera of that HomeBase) or `no_camera` (a channel without a camera, such as the HomeBase's own) |
| `values` | `on`, `off` or `other` (a value that reads as neither) |
| `channels` | `{channel, count}` by channel number, at most 16, then `other` |

The counts start at 0 when the bridge restarts. To check one floodlight, restart
the bridge app and wait until the HomeBase is connected. Switch the light once
in the Eufy app and once in Home Assistant, then download the diagnostics. Copy
`support.light_reports` with `support.software` into the issue, together with
what the light did.

### Live limit per camera

From bridge 0.8.55 with integration 0.8.64 the download has
`support.live_max_seconds_cameras`
([issue #381](https://github.com/keesmod/ha-eufy-cam/issues/381)). It counts
the cameras that the app option `live_max_seconds_cameras` lists, see
[own live limit per camera](USAGE.md#own-live-limit-per-camera). It holds
numbers only, never a serial. It is `null` without a backend, for example
before the first login, and with an older bridge. An older integration drops it.

| Field | Meaning |
|---|---|
| `listed` | The cameras the option lists, 0 to 100. 0 when the option is unset |
| `matched` | Of those, the cameras of the latest inventory, 0 to `listed` |

`matched` below `listed` after startup has completed means that some listed
serials are not a camera of this account, for example a mistyped serial. The
camera that was meant keeps its normal limit. The bridge then also logs their
number once after discovery, with the serials left out:

```
Eufy live bound: 1 of the 2 cameras in live_max_seconds_cameras is not a camera of this account and keeps no own limit. Check their serials, see docs/USAGE.md
```

Compare the serials in the option with the eufy Security app, then restart the
bridge app. Each row of `cameras` in the download also has
`live_bound_seconds`, the limit in seconds that Home Assistant applies to that
camera's live view.

### HomeBase accessories

From bridge 0.8.44 with client 0.31.0, the discovery report has one
`accessory` row for each admitted Entry Sensor `T8900` and Keypad `T8960` on a
HomeBase 3 and each recognized Doorbell Chime `T8026`
([issue #275][275]). Home Assistant shows them as described in
[HomeBase accessories](USAGE.md#homebase-accessories). The row holds no serial,
name or reading.

| Field | Meaning |
|---|---|
| `ref` | The row's reference. Accessory references follow the device references |
| `inventory_row` | The row's position in the Eufy inventory, as on an `issue` row |
| `category` | `entry_sensor`, `keypad` or `chime` |
| `model`, `device_type`, `firmware`, `hardware` | As received. An empty firmware reads `unavailable` |
| `has_station` | True for an entry sensor or keypad, false for a chime |
| `owner_ref` | The `ref` of the HomeBase `device` row. A chime has none |

The summary counts these rows in `accessories`. The download also has
`support.accessory_observations`, the client's count of how accessory state
arrived since the bridge's client started. It holds numbers only and is `null`
without a client or with an older bridge.

| Field | Meaning |
|---|---|
| `hub_notify` | Accessory values in a HomeBase hub notify update (P2P 1829) |
| `sensor_status` | Entry sensor values in a legacy sensor status notification (P2P 1550) |
| `push_door_sensor` | Door sensor pushes that set or confirmed an entry sensor value |
| `camera_info` | Keypad and entry sensor values in the HomeBase's device information |
| `cloud_seeded` | Values taken from the inventory at discovery. They are not observations |
| `conflicts` | Older pushes that were dropped, and pushes without a usable time that differed from a P2P value |
| `unknown_channel` | Reports for a channel that is no single accessory of that HomeBase |

How to read the counts after opening and closing a door:

- `hub_notify` or `sensor_status` above 0: the HomeBase reports the contact over
  its local session.
- Only `push_door_sensor` above 0: the state arrives only as a push. Eufy sends
  that push only while the Eufy app's notifications for that sensor are on, see
  [notifications](NOTIFICATIONS.md#homebase-accessories).
- All 0 apart from `cloud_seeded`: no state arrived. The opening entity stays
  unknown until a value is observed.
- `unknown_channel` above 0: a report could not be matched to one accessory.

Paste `support.accessory_observations` with `support.software`, the
`accessory` rows and what the Eufy app showed into [issue #275][275]. The
result goes into the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md).

#### Keypad parameters

From bridge 0.8.47 with client 0.31.3 and integration 0.8.56 the download also
has `support.keypad_parameters`, one row for each admitted Keypad `T8960`, at
most eight ([issue #286][286]). It shows which parameters the keypad sends, so the
battery and charging values can be decoded from evidence. It is `null` without a
client or with an older bridge, missing with an older integration, and an empty
list without a keypad.

| Field | Meaning |
|---|---|
| `inventory_row` | The keypad's position in the Eufy inventory, as on its `accessory` row |
| `cloud` | What the inventory row of the latest discovery carried |
| `camera_info` | What the HomeBase's device information and other session reports carried |
| `hub_notify` | What hub notify updates (P2P 1829) carried |

Each route has `types`, the parameter types it carried, and `codes`, the newest
raw value of the battery keys only: `1101` battery level, `1653` battery state,
`1654` battery temperature state and `1655` charger state. A value that is not
a short integer reads `other`. No other value is kept, so keypad codes and
settings never appear.

Paste `support.keypad_parameters` into [issue #286][286] with what the eufy app
showed for the keypad battery, whether the keypad was plugged in and the colour
of its charging light.

[286]: https://github.com/keesmod/ha-eufy-cam/issues/286

#### Entry sensor parameters

From bridge 0.8.47 with client 0.31.3 and integration 0.8.56 the download also
has `support.entry_sensor_parameters`, one row for each admitted Entry Sensor
`T8900`, at most sixteen ([issue #306][306]). It shows which parameters each
sensor sends, so its battery value can be decoded from evidence. It has the
same fields as the [keypad parameters](#keypad-parameters), except that
`camera_info` holds only the HomeBase's device information, including its
encoded part. Contact notifications and door pushes add nothing here. It is
`null` without a
client or with an older bridge, missing with an older integration, and an
empty list without an entry sensor.

`codes` keeps the newest raw value of `1101` battery level and `1552` battery
state only. A value that is not a short integer reads `other`. No other value
is kept, so contact states, times and settings never appear.

From client 0.31.4 a sensor whose inventory row has no `1552` reads its battery
as normal, the default of the vendored library. Its `sources.battery_low` in
`accessories` then reads `cloud`, like a value from the Eufy account. The
`cloud` route of this section shows the latest inventory row. Without `1552` in
its `codes` the reading is that default or a value kept from an earlier row.

Paste `support.entry_sensor_parameters` into [issue #306][306] with what the
eufy app showed for each sensor battery.

[306]: https://github.com/keesmod/ha-eufy-cam/issues/306

## Privacy and scope

The dedicated report excludes device names, serial numbers, account identifiers,
tokens, private addresses, raw errors, payloads, images and alarm state. Review
both the excerpt and HA's standard diagnostic envelope before sharing them.
Never attach `/data`, HA `.storage`, credentials, session stores, raw captures,
full debug logs, recording paths or identifiable footage. See [safe diagnostics](../.github/SUPPORT.md#safe-diagnostics).

The report is bounded to 99 device rows, 99 issue rows and 99 accessory rows plus summary/end, with
up to 100 recent events in the download. It reduces follow-up questions but cannot
guarantee a diagnosis if Eufy omits the necessary data. Keep unrelated media,
physical-device and hardware acceptance claims separate.

Maintainers should follow the [report contract and change checklist](DEVELOPMENT.md#diagnostic-report-contract)
and [diagnostic release checks](RELEASING.md#diagnostic-release-checks).
