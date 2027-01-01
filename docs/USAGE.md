# Playback, recovery and technical details

## Device settings

From integration 0.8.74, tap the camera name, battery or empty space in
the name row on the Viewer card. The gear opens the same settings. You can
also focus the row and press Enter or Space. The dialog shows the Home
Assistant controls for that camera or doorbell. Choose **Close** or press
Escape to return.

Opening settings stops this card’s live view and ends Talk on every Viewer
card in the same tab. Close other live views and recordings on the same
HomeBase before changing a setting, including on other devices. The HomeBase
cannot apply changes while streaming. Tap the image or **Resume** to watch
again after closing settings.

For the device page, use integration 0.8.73 and bridge 0.8.64 or newer.
Go to **Settings → Devices & services → Eufy Security Viewer**,
open **Devices**, then choose a camera, doorbell or HomeBase. Look under
**Configuration** for settings and **Diagnostics** for readings. No dashboard
edit is needed. You can rename a device in Home Assistant with the pencil on
its device page. That name is local to Home Assistant.

A setting appears when the bridge has a recognized value for that device.
Two cameras on one HomeBase can have different options and limits. Missing
reports, another operation, account permissions and firmware can restrict a
control. Use an owner account, or an account with matching administrator
rights on both the HomeBase 3 and the device. HomeBase 2 needs the owner.
If a camera is offline or turned off, its settings are unavailable. Use the
separate **Camera** switch to turn it on again where supported. After an
edit, wait for the next update before changing a related field.
Check the Eufy app if a request times out. A change may have reached the device.

On the device page, on/off settings have a single toggle. A greyed-out
toggle means the setting is unavailable. The separate **Camera** switch
can show two buttons when the bridge accepts power commands but has no
current state. A single toggle returns when the bridge reports the state.

### Cameras

On a paired eufyCam 3 (T8160), look for motion sensitivity, human detection,
human recognition, vehicle, pet and other motion, anti-theft, power mode,
spotlight brightness, status LED, watermark, night vision, video quality,
microphone, recording audio, speaker and notification style. Keep at least
one detection category on. Human recognition uses the camera's existing
configuration. It does not enroll anyone or change consent.

For custom clips, set **Power mode** to **Custom recording**. Wait until the
camera reports that mode. Then adjust the clip length, interval between
triggers and early stop switch. The limits come from that model. A T8160 can
offer 5–120 second clips and 5–60 seconds between triggers. Other cameras can
use different ranges. Some indoor cameras also report sound detection,
tracking, rotation speed or recording mode.

The T8425 floodlight can report motion activation, brightness, duration
and Smart or Fast mode. Adjust one at a time and wait for a fresh reading.
Scheduled brightness is available only when the device reports it separately
from location and schedule data.

### Doorbells

On the battery Video Doorbell Dual (T8213), the existing **Camera** switch
can turn the doorbell camera on or off. Look for the indoor chime,
HomeBase chime and ringtone, ring and motion alerts, WDR, dual-camera view
and the three LED modes. The radar can offer one sensitivity or eight
sectors (A–H). Additional reports can make loitering, parcel protection,
uncollected parcel alerts and automatic replies available. A shared control
needs a complete local report, including any settings it must preserve.
When the T8213 reports a complete rule, you can set start and end times
for auto replies, loitering responses and package guarding, plus the time
to check for an uncollected package. Use the doorbell's local time to the
nearest minute. A voice name never appears in Home Assistant. The HomeBase
chime tone does not change your phone's notification sound.

**Package Guarding** in the Eufy app appears as **Package protection**
in Home Assistant. Look under **Configuration** on the T8213. The switch
needs its own on or off report. **Delivery Guard** and the two times
can appear without it. If the switch is missing, check **Delivery Guard**
→ **Package Guarding** in the Eufy app. If it is safe to interrupt that
feature, switch it to the other state and back, allowing a minute for
each update. Home Assistant adds the switch automatically when a valid
reading arrives. The voice selection stays in the app.

### HomeBase and storage

Open the HomeBase to see its linked cameras. The count includes paired
cameras that are currently offline. **Diagnostics** can show total, used
and free space for internal storage and a separate SATA disk. Missing or
unready media do not report a capacity. The bridge requests storage on an
idle connection, at most once in ten minutes per HomeBase session. Look
under **Configuration** for voice prompt volume, alarm tone, alarm volume
and the 12/24 hour clock.

HomeBase 2 has its own controls. A T8140-R on a T8010 running 3.4.2.6
can report a motion type selector and automatic night vision instead of the
HomeBase 3 detection categories and color night vision options.

### NAS and RTSP

On models that report the NAS switch, **RTSP stream** controls Eufy's NAS
feature. The Viewer continues to use its own media path. Manage credentials
and authentication in the Eufy app. If an enabled camera reports a local
address matching the connected HomeBase, an optional diagnostic sensor
appears. Enable it on the device page to see the address, port and path
without a username or password. It stays unavailable until a matching
report arrives and clears on disconnect. Home Assistant can retain the
address in Recorder history if you enable the sensor. Treat it as private.

### Settings managed in the Eufy app

Use Eufy for battery health, default night vision, phone alert tones,
[cloud plans](https://www.eufy.com/cloud-storage), NAS credentials, face
management and agreements, and assigning cameras to HomeBase AI. The
integration does not format or clear storage, copy recordings to USB, or
rename a camera in the Eufy account. These operations are separate from
the existing single-record deletion option.

## HomeBase 2 diagnostics

With a bridge containing the updated client, check the device rows for
T8010 and T8140-R, the owner reference and individual media capabilities.
A read-only station has no active [Guard Mode selector](#homebase-2-guard-mode).
The alarm panel reports state when the station reports it.

**Camera switch investigation.** Neither switching nor Talk is enabled.
After the joint beta, obtain explicit permission and arrange alternative
coverage. Close recordings and keep live view closed until all three HA
diagnostics downloads are complete. Wait at least 30 seconds between downloads.
First download with the camera on. After the wait, the owner switches it off
in the Eufy app, downloads again and immediately switches it back on even if
the download fails. Wait at least 30 seconds, download a third time with the
camera on and only then verify live view. Do not restart the bridge.
Compare three successful refreshes with distinct receipt times for the same
owner reference and channel. Only count a parameter that changes and returns
to its initial value while the other camera's parameter values stay unchanged.

In `homebase2_switch_reports`, compare the same `owner_ref` and channel.
Require `refresh: refreshed`, `status: observed` and a new `received_at_ms`
for each reading. The sample counter restarts with the client. A 0 or 1
for 99904, 1035 or 2001 has no established polarity. `other` means present
but unusable and null in an observed row means absent. `not_loaded` means the station or inventory is unavailable,
`no_camera` means a loaded station has no admitted camera, `other_firmware` is outside 3.0.8.6 and `no_reply` means no
reply on the current session. Cached, busy, disconnected, rate-limited
(`limited`) or failed reads cannot confirm a change.

Close live view first. On the camera card open **Recordings** or use
**Eufy Events**. Select a camera and date, press **Show recordings** if
shown and choose a clip with a play button. The calendar indicates
activity anywhere on the station. When a card shows only HomeBase 2 cameras,
and all of them are available, a marked day gets a hollow grey dot once you
open it and its list loads without errors or recordings. The activity mark
stays because the list can miss recordings. The client checks overlapping pages of
20 station records using query `10017` before filtering by camera and local
date. HomeBase 2 always warns that recordings may be missing, even on a
marked day with no rows. The list retains rows up to the first failed
overlap or invalid older entry. Detection summaries use the first page
only. Paging beyond the first page is software-verified.
A mixed view keeps complete HomeBase 3 history checks. No HomeBase 2 entry
can be selected for bulk deletion.

After installing a bridge with the paging client, a bridge administrator
can check one camera and day over the authenticated local connection.
Close live view, then send one
`GET /v1/recordings?cameras=<camera>&date=YYYY-MM-DD&summary=paging`
with the existing bridge authorization header. Keep the URL and header
private. Only share the fields of a successful response. `pages`
counts answered pages, `rows` lists their sizes, `advances` counts extensions
and `end` is `end_reached`, `changed`, `limit`, `timeout` or `rejected`.
From bridge 0.8.65 `classes` counts the rows of the last page. `own` rows
name any known camera of this HomeBase with a stored file, also one that the
request or card does not select. `other_device` rows name no known
camera of this HomeBase and `station_mismatch` rows name another station or
have no usable file, such as a picture without a recording. `invalid_time` and `other_day` count rows
without a valid time or with a start on another day, across those three.
`classes` is absent when the counts do not belong to the last page in `rows`,
for example after a refused reply.
A full first page and at least one advance demonstrate paging beyond 20.
A short page ends the read without proving completeness. The check uses
at most 64 reads with a 20-second continuation budget. After a cursor
timeout, the client skips later pages for that station for 15 minutes.
A later request can retry without a new login.
It requests no thumbnails, footage or recording keys.

Check `media.recordingPreviews` and `media.recordingPlayback` under
`support.last_discovery`. The first allows calendar, day previews and JPEGs.
The second requires [owner opt-in](INSTALLATION.md#homebase-2-playback).
Only eligible entries have a play action. **Preview only** means the
thumbnail can be viewed but the bridge has no playback reference for that
entry. This can happen with locked clips or when the current station key
is missing or does not match. When paging reaches the end and all entries
have history for that day, a local recording can play even if its file time
differs from the start time or it also has a cloud copy.

A conflicting entry for the same file blocks playback, even on a repeated
or discarded page. If the HomeBase changes a recording's start or end
time, reload the list to select the current entry. A page with more than
20 rows exceeds the station's response limit and expires the station's
previous selections. The [diagnostics](DISCOVERY_DIAGNOSTICS.md#homebase-2-history-pages)
count refused entries by reason. If a clip expires, reload the day. If
playback fails, check the EU session, bridge connection and
[available memory](RECORDING_STORAGE.md#homebase-2-playback).
Share only model, firmware, capability states and sanitized result codes.
Keep recording URLs, keys, timestamps and footage private.

For inventory-only configurations, inspect `support.last_discovery`. Find the issue
with model T8010 and type 0. Match its `inventory_row` to each child's
`parent_inventory_row` in the same report. Zero is a valid row. For known
cameras, follow `device_ref` to the device row for model and cloud state.
A missing reading means unknown. Cloud state can be stale.

The bridge also links rejected parent rows with the existing client pin.
With a client providing `stationInventory`, `station_transport: unsupported`
identifies an inventory-only station. No station session is attempted for it.
Do not use the row number as an automation ID or assume a second station's
media capabilities apply.

Return to the [quick start](../README.md). These details explain playback limits,
network requirements and diagnostic behavior. For installation problems, see
the [installation guide](INSTALLATION.md#troubleshooting).

## Events timeline

**Eufy Events** is a second card bundled in the same dashboard resource. It shows all your Eufy Viewer cameras in one timeline, with a camera filter, a [detection type](#detection-types) filter, date selection with previous day, next day and **Today** buttons, a calendar marking HomeBase recording days, existing-event previews, and previous/next playback. Add **Eufy Events** in the card picker, all accessible Viewer cameras are selected by default.

The card has no visual editor. Set its options in the card's code editor:

```yaml
type: custom:eufy-events-card
title: Recordings
entities:
  - camera.front_door
  - camera.garden
auto_load: true
```

| Option | Values | Meaning |
|---|---|---|
| `entities` | a list of up to 100 Eufy Viewer camera entities | Optional. Limits the timeline and the camera filter to these cameras. The default is every Viewer camera whose recordings are available. |
| `title` | text | Optional heading. The default is **Events**, or **Gebeurtenissen** when Home Assistant uses Dutch. |
| `show_title` | `true` or `false` | Set to `false` to hide the heading, including a custom title. The default is `true`. |
| `show_calendar` | `true` or `false` | Set to `false` to hide the recording calendar. The date field, day arrows and **Today** stay available. The default is `true`. |
| `inline_select` | `true` or `false` | Set to `true` to place [**Select**](#delete-recordings) at the end of the filters when you can delete recordings. It wraps on narrow cards. The default is `false`. |
| `auto_load` | `true` or `false` | Optional. `true` loads the chosen day when the view opens, see [load recordings when the view opens](#load-recordings-when-the-view-opens). The default is `false`, which keeps the tap on **Show recordings**. |
| `detection` | a detection type such as `person`, `pet`, `vehicle`, `ring`, `linked` or `motion`, or a list of them | Optional. Opens the card with these types chosen in the type filter, see [detection types](#detection-types). The default shows all types. |
| `detection_styles` | per detection type, or `known_person`, an `icon`, a `color` or both | Optional. Changes the icon and color that each tile shows before a detection type, see [icons and colors of detection types](#icons-and-colors-of-detection-types). |
| `layout` | `grid` or `list` | Optional. `list` shows one recording per row, see [list layout](#list-layout). The default is `grid`, the tiles. |
| `mode_changes` | `true` or `false` | Optional, only for `layout: list`. The list shows the HomeBase guard mode changes, such as Away or Home, between the rows, see [guard mode changes in the list](#guard-mode-changes-in-the-list). Set to `false` to hide them. The default is `true` from integration 0.8.75, and `false` before. |

From integration 0.8.72 you can use these three options independently.
For example, to leave more room for recordings on a tablet, add these lines
to your Eufy Events card in either grid or list layout.

```yaml
show_title: false
show_calendar: false
inline_select: true
```

When you start selecting, the selection count and actions still appear above
the recordings.

From integration 0.8.62 the **‹** and **›** buttons next to the date step one
day back or forward and load that day, like a date change
([issue #358](https://github.com/keesmod/ha-eufy-cam/issues/358)). The next day
button stops at today in the browser's time zone. The date picker still accepts
any day. Quick taps load only the last day, so the HomeBase gets one request.
An open calendar marks the new day. It closes when the month changes or before
its recording days have loaded, and opening it again loads them.

From integration 0.8.67 the **Today** button after them returns to today and
loads it, without the calendar
([issue #463](https://github.com/keesmod/ha-eufy-cam/issues/463)). It is off
while the chosen day is today. With `auto_load` the card then follows today
again, as when it filled in the day itself.

From integration 0.8.67 the **Camera** filter opens a list in which you tick one
or more cameras, and the card shows the recordings of each ticked camera
([issue #463](https://github.com/keesmod/ha-eufy-cam/issues/463)). **All
cameras** clears the choice. A ticked camera that becomes unavailable leaves the
choice. To limit a card to some cameras for good, set `entities`.

From integration 0.8.68 a link to the view can open the recording of one moment
and play it, for example from the **View recording** button of a phone alert
([issue #432](https://github.com/keesmod/ha-eufy-cam/issues/432)). See
[open the recording from a phone alert](NOTIFICATIONS.md#open-the-recording-from-a-phone-alert).

Requests begin with an explicit action, with [`auto_load`](#load-recordings-when-the-view-opens) when the view opens, or with a [recording link](NOTIFICATIONS.md#open-the-recording-from-a-phone-alert). The card fetches at most 12 stored previews per displayed page, keeps at most 24 previews in browser memory and cancels work when hidden, disconnected or removed. From integration 0.8.63 an open recording keeps playing while the page scrolls the card out of view, and stops when the card is hidden. Previews use the thumbnail path from the existing event, no snapshot capture or live recording is used. Calendar marks require access to all cameras on the bridge. When a camera becomes unavailable or returns, the loaded timeline leaves out or adds its recordings without a new request and closes an open recording, so a tap always plays the tapped recording.

On the tested HB3, increasing the SDK's existing query limit retrieved 105 database rows for 5 September, including events beyond the original first 100. These contained 95 files from the four known cameras and 10 zero-byte rows outside that camera inventory. The day list grows through bounded requests instead of silently stopping at 100. If the HomeBase returns an unchanged full prefix, inconsistent IDs or reaches the safety ceiling, the UI reports that completeness could not be confirmed. Some HomeBase 3 firmware answers at most 100 rows. From bridge 0.8.55 the bridge then reads that day again page by page, 50 rows at a time, and shows it only when it is complete ([issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380)). One owner reported a day above 100 recordings loading with firmware 3.8.8.0, see [compatibility](COMPATIBILITY.md#dated-0864-homebase-3-day-above-100-recordings). Firmware outside the tested device may behave differently. See [0.3 validation](VALIDATION_0.3.md).

### Camera tracks

With integration 0.8.76 and bridge 0.8.66, choose **Camera tracks** at the
top of Eufy Events to reload the day with HomeBase 3 tracking links. This
experimental option is off by default. It requires two or more cameras with
full recording history on the same HomeBase. Turn it off to return to the
ordinary day query, including if your firmware cannot answer the extra query.

Each track appears once, with previews, camera names and the time span from
the first start to the last end.
Tap the preview to play from the first clip. Expand the clip count to play
an individual recording. **Select** also reveals the individual clips.

Each camera has a row on the same timeline. Drag the slider to seek, or use
the centre button to pause, resume or replay. The bars use HomeBase times
by default. You can play tracks and switch angles without reading video clocks.

#### Sync using the video clock

If switching cameras repeats part of a movement, turn on **Camera tracks**
and tick **Sync using the video clock** above the filters before opening a
track. Close the player to change this setting. Home Assistant saves it for
your user account. Other devices pick it up the next time you enable
**Camera tracks**. Other users choose separately. If Home Assistant does not
confirm the save, your choice still applies while tracks are open. A delayed
save may still succeed. Check the setting next time you open camera tracks.

With sync on, the browser checks the clock in the upper right of up to six
frames per clip. It reads the digits locally and saves no images. The bars
can shift as clips load. If the clock is missing, inconsistent or takes more
than three seconds to read, that clip keeps its HomeBase times.

The check can delay playback and use more data. The player may prepare
another angle even when the current camera covers the whole interval.
Clear the checkbox to skip both the check and these extra transfers.

Clock reading is experimental for 1920 × 1080 recordings from a T8160 and
1600 × 2300 dual recordings from a T8213. The displayed clock has one-second
precision. Differences between camera clocks and audio delays within the
original clips can remain.

#### Playback and switching angles

The player stays on your chosen camera until its clip ends. Tap a different
camera's segment during an overlap to see the same moment from that angle,
even while paused. Outside the overlap, tapping a segment starts it from
the beginning. When a clip ends, playback continues from that moment on
an available camera. Gaps stay visible and playback skips to the next clip.

In either mode the card can prepare the next clip during playback, one
clip ahead at most. A switch can still take a moment if the clip is not
ready. Closing the player
releases both files. **Download** saves the current clip only. The gear
opens the playback format settings and the native video controls.

The camera and detection filters limit the visible sequence. A hidden or
missing clip breaks the link. Tracks stay within one day and need two visible
cameras. The links describe which recordings the HomeBase associated.
The [Linked event label](#linked-events) is independent of these tracks. See the
[hardware observations](COMPATIBILITY.md#dated-0876-homebase-3-camera-tracks).

### Load recordings when the view opens

From integration 0.8.61 the card option `auto_load: true` loads the recordings
of the chosen day without a tap on **Show recordings**
([issue #338](https://github.com/keesmod/ha-eufy-cam/issues/338)). The default
is `false`, which keeps the tap. The card has no visual editor, so set the
option in its code editor:

```yaml
type: custom:eufy-events-card
auto_load: true
```

The card loads once each time the dashboard attaches it, for example when the
view opens, as soon as the card is in view. It also loads once each time the
page becomes visible again. Scrolling, a new event or a dashboard reconnect
does not load again, and there is no polling. When the cameras become
unavailable, for example while the bridge or Home Assistant restarts, the card
clears its results. It loads once more when the first camera returns, at most
once per opening of the view or return to the page. That load covers the
cameras that are back at that moment. Until you pick another
date, the day is today. **Today** makes the card follow today again. Each load sends the same requests as a tap: the day's
list and up to 12 previews. When no camera has available recordings as the view
opens, the card loads once one becomes available while the view stays open.

From integration 0.8.62 a card with `auto_load: true` hides **Show recordings**
while it loads and after a load that worked
([issue #359](https://github.com/keesmod/ha-eufy-cam/issues/359)). The button
returns when the card asks you to load again: after a day that failed to load,
after "Stopped", after a recording link expired, or after the cameras were
unavailable. From 0.8.75 the button also returns when today's list is empty.
Tap it to check again without changing cameras. Recording links expire 15 minutes after a load. A date change, a
day button or a day in the calendar loads without the button.

The bridge runs one recordings request at a time and no recordings request
while a camera is live. While a camera is live, an automatic load shows "Close
live viewers before loading recordings." A live view is refused while a request
of the load runs, and previews requested after a live view starts show no
preview. Avoid `auto_load` in a view with
[`live_autostart`](#automatic-live-start) cards. Use `auto_load` on one Events
card per view, because two cards that load at the same moment refuse each
other. One card covers every camera through its camera filter.

### Filter recording days

Open **Calendar** on the Events card or in a camera's **Recordings** dialog.
Pick a month and year from the dropdowns. The dots follow the selected
month. The list stays on its current day until you choose a day in the grid.
To reach an older year, select the earliest year shown or enter a date in
the day field.

From integration 0.8.72 with bridge 0.8.63, open **Calendar** and choose
one or more options under **Type** ([#532](https://github.com/keesmod/ha-eufy-cam/issues/532)).
For example, choose **Pet** and **Vehicle** to mark days with either type
on the selected cameras. While the calendar is open you can choose any type,
even one missing from today's recordings. **All types** restores the original
dots for every camera on the HomeBase, regardless of the camera filter.

The first time you pick a type, the card checks recording days one at a time,
newest first. A busy month can take a while. Dots appear as matches arrive.
Changing the filters reuses the days already checked in the open calendar.
If a check stops early, the calendar says so. Reopen it to try again.
The same [detection history limits](#detection-types) apply as in the list.

### Detection types

From integration 0.8.62 each recording in the card shows the detection type of
the Eufy notification that Home Assistant received for its camera while it
recorded, such as **Person**, **Pet**, **Vehicle** or **Doorbell pressed**
([issue #353](https://github.com/keesmod/ha-eufy-cam/issues/353)). The
**Type** filter next to the camera filter shows only the recordings of the
chosen types. To open the card with a type chosen, set `detection` in its code
editor:

```yaml
type: custom:eufy-events-card
detection: person
```

From integration 0.8.67 the **Type** filter opens a list in which you tick one
or more types. The card then shows the recordings that have any of them, and
**All types** clears the choice
([issue #463](https://github.com/keesmod/ha-eufy-cam/issues/463)). The card
does not save a choice made in it. To keep one, give `detection` a list. This
card opens every time with only the **Person** and **Vehicle** recordings of two
cameras, on every device:

```yaml
type: custom:eufy-events-card
entities:
  - camera.front_door
  - camera.driveway
detection:
  - person
  - vehicle
auto_load: true
```

An empty list shows all types. Add one card per set of cameras and types that
you want at hand.

The values are `person`, `stranger`, `pet`, `dog`, `dog_lick`, `dog_poop`,
`vehicle`, `ring`, `linked`, `package_delivered`, `package_taken`, `package_stranded`,
`loitering`, `crying`, `sound`, `radar_motion`, `motion` and `unclassified`.
From integration 0.8.75 the legacy value `none` selects only `unclassified`.
Use `[motion, unclassified]` to see motion recordings too, as before.

From integration 0.8.63 a recording of a person whom Eufy recognized shows the
name after the type, such as **Person: Peter**, on its tile and in the player
title ([issue #372](https://github.com/keesmod/ha-eufy-cam/issues/372)). The
name is the `person_name` of the camera's event, see
[camera events](NOTIFICATIONS.md). Eufy supplies it only for a face it
recognized, so other person recordings show **Person**. The **Type** filter
offers types, not names. From integration 0.8.70 a person whom Eufy recognized
without giving a name shows **Known person**, and every recognized person gets
an [icon and color](#icons-and-colors-of-detection-types) of its own
([issue #502](https://github.com/keesmod/ha-eufy-cam/issues/502)). A person
whom Eufy reported as a stranger shows **Unknown person**, also next to a
recognized person, such as **Person: Peter · Unknown person**. The **Person**
filter includes these recordings, and **Unknown person** shows only them.

From integration 0.8.65 with bridge 0.8.56 a recording that the HomeBase made
for a doorbell press shows **Doorbell pressed**, also without a matching
notification ([issue #400](https://github.com/keesmod/ha-eufy-cam/issues/400)).
Its tile also shows a bell in the top-left corner of the preview, top-right in a
right-to-left language. Choose **Doorbell pressed** under **Type**, or set `detection: ring`, to see
only those recordings. The HomeBase marks a press, a missed press or an answered
press in its own list of recordings. On the tested HomeBase 3 both doorbell
presses of one day carried that mark. The owner of a `T8214`
[reported](https://github.com/keesmod/ha-eufy-cam/issues/400#issuecomment-7462476387)
it working. Not yet confirmed on other doorbells. A
ring notification that came 2 to 30 seconds before such a marked recording of
its camera belongs to it and labels no earlier recording. Without the mark, for
example with an older bridge, the notifications label rings as described below.

From integration 0.8.75, **Unclassified** means there is no visible evidence
of the type. **Motion** requires a recorded motion event. The tiles, player,
type filter and calendar make the same distinction
([issue #578](https://github.com/keesmod/ha-eufy-cam/issues/578)).
To keep the combined results of the 0.8.66–0.8.74 Motion filter, set
`detection: [motion, unclassified]`. For dashboard timestamps, see
[detection history](NOTIFICATIONS.md#detection-history).

Apart from **Doorbell pressed** and [**Linked event**](#linked-events),
the Viewer cannot determine a type from the recording list alone. On a HomeBase 3 with firmware 3.8.9.4 a person
and a pet recording had the same record type, and the HomeBase did not answer
the query that the Eufy app uses for its labels. The other types therefore come
from the history of the camera's event entity in the Home Assistant recorder,
with these limits:

- A recording without a HomeBase marker or a matching detection notification
  shows **Unclassified**, even when Eufy detected something more
  specific. A HomeBase records more events than it notifies, for example in a mode
  without notifications. On the tested HomeBase 3, 18 of the 57 recordings of
  one day had a notification.
- A recording from before the recorder's history, 10 days by default, or from a
  time when Home Assistant or the bridge did not run, shows only HomeBase
  markers or **Unclassified**. This also applies if the recorder excludes the
  event entity or the user has permission to see only the camera.
- Recording times are HomeBase time. Home Assistant reads them in its own time
  zone, so the HomeBase and Home Assistant need the same time zone.
- A notification labels the newest recording of its camera that began at most
  2 seconds after it, when it came no later than 30 seconds after that
  recording ended. For simultaneous starts, the longest clip takes the label.
  If the durations also match, the clip without a doorbell mark takes it.
  A matching doorbell mark takes priority for a ring.
  A more specific type replaces **Motion** and **Radar
  motion**. On the tested HomeBase 3 each notification came 3 to 10 seconds
  after its recording began.

### Linked events

From integration 0.8.77 with bridge 0.8.67, **Linked event** means that
an Eufy automation started the recording. For example, a doorbell can trigger
a garden camera on the same HomeBase 3. The garden clip gets the label even
without a push notification. Other labels such as **Person** can appear
alongside it.

In **Eufy Events**, choose **Type → Linked event** to filter the recordings
and calendar. Set `detection: linked` on the card to start with that filter.
You can select just the camera that recorded the linked event.
[Camera tracks](#camera-tracks) can stay off.

The Viewer uses a marker on the saved recording. It does not expose the
automation name or the device that triggered it, and does not send a live
event. An older bridge or a recording without the marker keeps the usual
labels. See [hardware observations](COMPATIBILITY.md#dated-0877-homebase-3-linked-events).

### Icons and colors of detection types

From integration 0.8.70 each detection type on a tile starts with an icon in
its own color, so you see at a glance what each recording shows
([issue #502](https://github.com/keesmod/ha-eufy-cam/issues/502)). A person
whom Eufy recognized has the icon and color of `known_person`. The text of
the type keeps its color, so it stays readable in light and dark themes. The
player title and the **Type** filter keep plain text, and the bell on the
preview of a doorbell press stays. The **Recordings** dialog of the camera card
shows the default icons and colors. The reporter
[reported](https://github.com/keesmod/ha-eufy-cam/issues/502#issuecomment-7738106041)
the icons and colors working on 2026-12-15. The `known_person` style is not yet
confirmed.

| Type | Icon | Color |
|---|---|---|
| `person` | `mdi:walk` | `red` |
| `known_person` | `mdi:account-check` | `green` |
| `stranger` | `mdi:account-question` | `deep-orange` |
| `pet` | `mdi:paw` | `orange` |
| `dog` | `mdi:dog` | `orange` |
| `dog_lick` | `mdi:dog-side` | `orange` |
| `dog_poop` | `mdi:emoticon-poop` | `brown` |
| `vehicle` | `mdi:car` | `blue` |
| `ring` | `mdi:bell-ring` | `cyan` |
| `linked` | `mdi:link-variant` | `deep-purple` |
| `package_delivered` | `mdi:package-down` | `green` |
| `package_taken` | `mdi:package-up` | `amber` |
| `package_stranded` | `mdi:package-variant-closed` | `brown` |
| `loitering` | `mdi:account-clock` | `purple` |
| `crying` | `mdi:emoticon-cry-outline` | `pink` |
| `sound` | `mdi:volume-high` | `indigo` |
| `radar_motion` | `mdi:radar` | `teal` |
| `motion` | `mdi:motion-sensor` | `blue-grey` |
| `unclassified` | `mdi:help-circle-outline` | `blue-grey` |

To change them, give a type an `icon`, a `color` or both under
`detection_styles` in the card's code editor:

```yaml
type: custom:eufy-events-card
detection_styles:
  person:
    icon: mdi:account
    color: deep-orange
  pet:
    color: "#8bc34a"
  motion:
    icon: none
```

- `icon` takes a Home Assistant icon such as `mdi:dog` from
  [Material Design Icons](https://pictogrammers.com/library/mdi/), an icon of
  another installed icon set such as `local:cameras/doorbell`, or `none` for no
  icon.
- `color` takes a Home Assistant theme color, which follows your theme, or a CSS
  color such as `"#ff9800"`, `rgb(255 152 0)` or `var(--accent-color)`. Quote a
  value that starts with `#`, because YAML reads the rest of the line as a
  comment. The theme colors are `primary`, `accent`, `red`, `pink`, `purple`,
  `deep-purple`, `indigo`, `blue`, `light-blue`, `cyan`, `teal`, `green`,
  `light-green`, `lime`, `yellow`, `amber`, `orange`, `deep-orange`, `brown`,
  `light-grey`, `grey`, `dark-grey`, `blue-grey`, `black`, `white`,
  `primary-text`, `secondary-text` and `disabled`. A color that the browser
  cannot show keeps the default color of that type, such as `light-dark()` or
  `if()` on an older tablet, or a mistake within a color function. A misspelled
  color or function, such as `redd` or `rbg()`, is an error. The browser fills in
  a color with `var()`, or with `if()` where it knows `if()`, only on the tile, so
  if such a color holds a function the browser does not know, or a mistake, the
  icon takes the text color instead.
- A type keeps the default of what you leave out, and the types you do not list
  keep theirs.
- `known_person` styles **Person** on a recording of a person whom Eufy
  recognized, with or without a name. It is a style, not a type, so the
  **Type** filter and the `detection` option keep **Person** for these
  recordings. A style of `person` leaves `known_person` as it is, and the other
  way round.
- In a forced colors mode, such as Windows High Contrast, the icons take the
  text color.

### List layout

From integration 0.8.71 the card option `layout: list` shows the recordings as
a list with one recording per row, as in the Eufy app
([issue #509](https://github.com/keesmod/ha-eufy-cam/issues/509)). Each row
shows the preview at the start, the camera with its detection types below it,
and the time at the end. A tap on a row plays the recording. The default is
`grid`, the tiles. The card has no visual editor, so set the option in its code
editor:

```yaml
type: custom:eufy-events-card
layout: list
```

The rows show the same information as the tiles and work the same way: 12
recordings per page, the player with **Previous recording** and **Next
recording**, **Select** and **Delete**, and recording links. On a narrow card,
such as on a phone, the preview gets smaller and the time moves below the
detection types. The **Recordings** dialog of the camera card keeps the tiles.
On 2026-12-19 the reporter
[confirmed the list layout works](https://github.com/keesmod/ha-eufy-cam/issues/509#issuecomment-7869106626)
without specifying the version.

#### Guard mode changes in the list

With `layout: list` the card shows when a HomeBase switched to Away, Home, Off
or another guard mode
([issue #509](https://github.com/keesmod/ha-eufy-cam/issues/509)).
From integration 0.8.75 this is on by default. Integration 0.8.71 to 0.8.74
needs `mode_changes: true`. To hide the changes, set the option to `false`:

```yaml
type: custom:eufy-events-card
layout: list
mode_changes: false
```

Look for a shield between the recordings. Each row shows the HomeBase, its new
mode and the time Home Assistant recorded the change. For example, **HomeBase 3
· Away** appears as **HomeBase 3 · Afwezig** when Home Assistant uses Dutch.

- The card reads the history of the **Guard Mode** entity from Home Assistant.
  The recorder keeps 10 days by default (`purge_keep_days`). If history is
  unavailable, the recordings still appear. A restart that brings back the
  same mode adds no row, unless its
  [name from the Eufy app](#custom-guard-mode-names) changed.
- From integration 0.8.75 a day without recordings shows its changes too, for
  example on a HomeBase 2 day with a hollow dot. A filter with no matching
  recordings shows none.
- Mode rows cannot be played, selected or deleted. Each page still holds up to
  12 recordings. A change appears on the page of the next recording in the list. Any changes
  below the last recording appear on the last page.
- If Home Assistant has no link between a camera and its HomeBase, the list
  includes changes from all Eufy Viewer HomeBases you can see.
- To see newer changes, choose **Show recordings** or reopen the view if
  you use `auto_load`.

### Download a recording

From integration 0.8.64 the player of the Eufy Events card and of the camera
card's **Recordings** has a **Download** button
([issue #387](https://github.com/keesmod/ha-eufy-cam/issues/387)). It saves the
recording that plays as an MP4 file, named after the camera and the HomeBase
time, such as `front_door_2026-09-05_12-06-33.mp4`.

- The file is the one the player prepared, in the
  [playback format](INSTALLATION.md#recording-playback-format). With **Auto** or
  **Native** in a browser that plays H.265, the file can hold H.265 video,
  which not every video player opens. Choose **H.264** for a file that plays
  almost everywhere.
- Download reads no video from the HomeBase again. The button works once the
  recording plays.
- The link ends five minutes after the recording was prepared. Open the
  recording again to download it after that.
- Where the file goes is up to the browser. On 2026-12-05 one owner reported
  Download working with integration 0.8.64-beta.3 on an iPad, an iPhone and a
  Mac mini ([issue #387](https://github.com/keesmod/ha-eufy-cam/issues/387)).
  Whether that was a browser or the Home Assistant Companion app was not given.

### HomeBase 2 deletion

Experimental, off by default and confirmed for one recording on one
T8140-R. Deletion is permanent. The bridge must use the Eufy owner account.
In the bridge app, enable `homebase2_deletion` under **Configuration**, save and restart.
For Docker set `EUFY_HOMEBASE2_DELETION=true` and recreate the container.
Playback is independent. Turn the option off and restart to disable deletion.

In **Eufy Events**, load the day as a Home Assistant administrator. Choose
**Delete** for one unlocked T8140-R recording on firmware 3.0.8.6.
A cloud copy or duplicate storage path disqualifies an entry. A picture without
history or an entry from an adjacent day prevents deletion from the list.
After a timeout or a paging limit, **Delete** is hidden because unread
rows could share the same storage path. Reaching the end of paging does
not prove the day is complete. Verify the camera, date and time before confirming. The list reloads after the attempt. A confirmed
result requires a successful reply and a fresh read of the same page.
The selected recording must be gone and the other original rows on that
page must remain. This does not verify the entire day. If the station reports success but
still lists the recording, the result is unknown because the list may update later. If the result is unknown, check the Eufy app and do not retry.

### Delete recordings

From integration 0.8.71 with bridge 0.8.62 the Eufy Events card and the camera
card's **Recordings** can delete recordings from the HomeBase
([issue #499](https://github.com/keesmod/ha-eufy-cam/issues/499)). Deleting is
experimental. A HomeBase 3 on the maintainer bench deleted one recording, and
later two at once, see [compatibility](COMPATIBILITY.md#community-results).
Larger deletes are not confirmed on hardware.

- Only a Home Assistant administrator sees **Select** and the player's
  **Delete**. The integration refuses a delete from any other user.
- **Select** above the recordings lets you tick recordings, also across pages.
  **Select all** ticks every recording the filters show. **Delete** then deletes
  the ticked recordings. The player's **Delete** deletes the recording that
  plays.
- A confirmation comes first. **Cancel** or Escape keeps the recordings.
- A deleted recording is gone from the HomeBase storage and cannot be restored.
- Before it deletes, the bridge reads the day again. When a recording changed or
  went since the list loaded, nothing is deleted and the card asks you to check
  the list.
- A failure can leave some recordings deleted. The card then loads the day
  again, so the list shows what remains.
- Like loading recordings, a delete is refused while live view or another
  recording runs on the HomeBase, and the card says why. Nothing is deleted
  then.

## What it does

- UI-only integration setup, reauthentication, endpoint reconfiguration, verification-code and captcha flows.
- Camera entities show Eufy's latest received snapshot, image requests never start a camera.
- A visual-editor Lovelace card starts live video after a click or keyboard activation. Supported clients use WebRTC with optional listen-only audio, clients without WebRTC use JPEG video. The live view opens as a popup dialog, or inside the card with `live_mode: inline`, see [card options](#card-options). Until the first frame arrives, a spinner with the status, such as **Connecting…**, covers the video area.
- Choose **Recordings** to play an existing HomeBase event of the camera in Home Assistant. This reads stored events, it does not record a new live stream.
  - From integration 0.8.63 the dialog shows the [Eufy Events card](#events-timeline) for this camera, without its camera filter: previews, the [detection type](#detection-types) filter and labels, the date with previous day, next day and **Today** buttons, the calendar and the player ([issue #371](https://github.com/keesmod/ha-eufy-cam/issues/371)). It loads today's recordings when it opens. Each opening starts at today, and closing it stops its requests and playback. Close the player before **Close recordings**. With **All types** the calendar marks recording days across the HomeBase. Choose a type to see matches for this camera. Recordings stays open while the page scrolls under it, and closes when the card is hidden.
  - A camera whose recordings are not available, such as a [standalone camera](#experimental-standalone-cameras), has no **Recordings** button ([issue #352](https://github.com/keesmod/ha-eufy-cam/issues/352)).
- Closing the live view, leaving the dashboard, hiding the tab, disconnecting or failing to process frames releases the viewer.
- Multiple viewers of a camera share one upstream stream. Closing one viewer does not interrupt the others.
- By default one camera per HomeBase is live at a time. A second camera on the same HomeBase is refused until the first live view has stopped, and its card says that another camera on this HomeBase is live. The bridge option `live_max_streams_per_station` raises that limit, see [live cameras per HomeBase](#live-cameras-per-homebase).
- The bridge independently expires silent viewers and stops the camera after the last viewer leaves.
- HomeBase alarm and Guard Mode entities with station-confirmed commands and push status.
- Entry sensors and the keypad of a HomeBase 3 as read-only binary sensors, and the doorbell chime as a device, see [HomeBase accessories](#homebase-accessories).
- Push discovery and battery sensors, stable registry IDs, clean unload, English/Dutch UI and allowlisted diagnostics. The card shows the battery level next to the camera name, see [battery level](#battery-level).
- No cloud polling timer: the pinned Eufy client is configured with `pollingIntervalMinutes: 0`. Login, push-triggered refreshes, token renewal and the library's local station communication still occur.

### Card options

The visual editor sets these. Its **Live view** choice offers **Popup dialog
(default)** or **Inside the card, for several live cameras**. The **Start live
automatically** switch appears once the inside option is selected. In YAML:

```yaml
type: custom:eufy-viewer-card
entity: camera.front_door
name: Front door
live_mode: inline
```

| Option | Values | Meaning |
|---|---|---|
| `entity` | a Eufy Viewer camera entity | Required. |
| `name` | text | Optional title. The default is the entity's friendly name. |
| `live_mode` | `dialog` (default) or `inline` | `dialog` opens the live view in a popup dialog that closes on Escape or a tap outside. `inline` plays the live view inside the card with its controls in a toolbar below the video, so several cards can be live at once. |
| `live_autostart` | `true` or `false` (default) | Only with `live_mode: inline`. Starts the live view without a tap when the view opens, up to the bridge's `live_max_streams_per_station`, keeps it while the card is scrolled out of view, and adds pause, resume and stop controls to the card. See [automatic live start](#automatic-live-start). |
| `lens` | `full` (default), `top` or `bottom` | For a camera that sends two lenses stacked in one image, shows one of them on the snapshot and in the live view. `top` shows the top 4:3 lens of a dual-camera doorbell, see [answer the doorbell](#answer-the-doorbell). `bottom` shows the lower half of the image (from integration 0.8.71), see below. |

An inline card follows the same rules as the dialog: one tap starts one live
session, the two-minute cap applies, the sound toggle and late audio work the
same, the diagnostics download stays available to administrators, and the view
stops on close, Escape while it has focus, page hide, navigation, card removal
or disconnection. A card without `live_autostart` also stops when it scrolls
out of view. Status messages appear below the camera name. A card refused by
the HomeBase live limit shows that message there and returns to its snapshot.
Nothing starts automatically unless the card has `live_autostart: true`.

At every card width, in portrait and landscape, the live controls sit in a
compact toolbar directly below the video instead of on it, and the paused bar
of an autostart card sits below the snapshot. The whole camera image stays
visible, including a timestamp the camera draws in a top corner. The popup
dialog keeps its bar above the video.

A SoloCam S340 (`T8170`) with **Display mode** set to double view in the Eufy app sends both lenses stacked in one image, the wide-angle lens on top and the telephoto lens below, for example a 960×1080 snapshot and 1280×1440 live video ([issue #430](https://github.com/keesmod/ha-eufy-cam/issues/430)). `lens: bottom` shows only the telephoto half, in a box of that half's shape, 16:9 on the S340. Not yet confirmed by the reporter. `lens: top` keeps the 4:3 crop made for the doorbell, which on the S340 shows the wide-angle lens with the top third of the telephoto lens below it.

#### Automatic live start

With `live_autostart: true` an inline card starts its live view without a tap
when it comes into view after the view opens, and again when the page becomes
visible again. A card below the fold starts the first time you scroll to it.
Each trigger starts at most one session per card, up to the bridge's
`live_max_streams_per_station`. The card keeps its live session while it is
scrolled out of view and keeps acknowledging frames, so scrolling a long
dashboard does not stop and restart its cameras, and a card that scrolls back
into view is still the same session. A card refused at the limit shows the
station-limit message, returns to its snapshot and does not retry by itself.
When the bridge ends a session, at the two-minute cap or for any other reason,
the card returns to its snapshot and does not restart by itself, scrolling
included. Opening the view again applies autostart again. There is no retry
loop and no keep-alive. A camera that is unavailable when the view opens
starts once it becomes available while the view stays open.

The live view gets two controls next to the sound and close controls.
**Pause** releases the lease and shows the snapshot with a **Resume** control,
which starts a new session with a fresh lease. The next autostart trigger also
resumes a paused card. **Stop** ends the session and disables autostart for
that card until the view is opened again. A tap on the snapshot always starts
a session by hand, and the close control keeps its meaning. Every rule above
still applies: one lease per card with the frame acknowledgement loop, the
two-minute cap, and a stop on close, page hide, navigation, card removal and
disconnection, each confirmed by the bridge. Scrolling the card out of view is
the one exception: an autostart card stays live. The visual editor shows the
switch for inline cards, and the default is stored as an absent key.

#### Battery level

A camera that reports a battery value shows it next to its name on the card:
a battery icon whose fill width follows the percentage and whose colour
follows the Home Assistant theme, green from 50 percent, amber from 20 to 49
and red below 20, with the percentage as text and an accessible label. The
value is the camera entity's `battery` attribute, the same figure as the
camera's battery sensor, delivered by push. The card never requests it and
the display starts nothing. A camera without a battery value, such as a mains
powered camera, shows nothing there, and an unavailable camera hides it.

### Honest snapshot and streaming limits

A sleeping battery camera cannot provide a newly captured photo on every dashboard visit without waking. Idle views show the **latest received snapshot**. The receive time remains available in the camera entity attributes, the card omits snapshot timestamps. If none exists, the card says so. New Eufy image events replace it. The last decoded live frame becomes the snapshot when viewing ends. From bridge 0.8.39 that frame stays the snapshot until a newer image arrives. Earlier bridges could put the older event image back at the next unrelated update.

From integration 0.8.48 with bridge 0.8.39 each camera has a **Refresh snapshot** button ([issue #182](https://github.com/keesmod/ha-eufy-cam/issues/182)). A press starts the camera the way a live viewer does, keeps a frame about one second after the first one, because a battery camera that just woke can still be adjusting its exposure, and then stops the camera with the normal confirmed stop. The card then shows the new snapshot. Each press wakes the camera and costs battery like a short live view, and it can take up to about 20 seconds while the camera starts. A refresh counts against `live_max_streams_per_station` like any live view. It is refused, not queued, for example while the HomeBase is at its live limit, while a recording is being prepared or while a previous live session is still stopping, and Home Assistant then shows an error that says why. When the camera is already live, the refresh joins that session and keeps its newest frame, and the other viewers keep watching. Nothing presses the button by itself. An automation can press it with the `button.press` action, and every such press wakes the camera. The button appears only with bridge 0.8.39 or newer and only for cameras whose snapshot and live capabilities are available, see [camera capabilities](CAMERA_CAPABILITIES.md).

On supported clients, live viewing uses **WebRTC video with listen-only audio** through Home Assistant's managed go2rtc. The bridge converts H.264/H.265 to browser-compatible H.264, up to **1920 pixels wide and 30 fps**, limited by the camera's source frame rate. From bridge 0.8.41 the output is also capped at the pixel count of 1920×1080, so a portrait doorbell such as the `T8213` streams 1200×1726 instead of 1600×2300 ([#186](https://github.com/keesmod/ha-eufy-cam/issues/186)). Earlier bridges cap only the width. Recordings keep their original size except when they [switch from HEVC to H.264](INSTALLATION.md#recording-playback-format). Supported camera audio is converted to Opus. Playback starts muted, tap **Sound on / Geluid aan** to listen. A camera that supplies no supported audio remains video-only.

From bridge 0.8.41 live video and audio play on the camera's own clock with a 0.7 s buffer ([#231](https://github.com/keesmod/ha-eufy-cam/issues/231)). Each camera key frame can take half a second to arrive over P2P, which earlier bridges showed as a short freeze every two seconds ([#230](https://github.com/keesmod/ha-eufy-cam/issues/230)). The buffer adds up to 0.7 s of latency. The app option `live_smoothing: false` (Docker: `EUFY_LIVE_SMOOTHING=false`) keeps the lower latency with those freezes. The Docker variable accepts `true`, the default, or `false`, and other values stop the bridge at startup.

From bridge 0.8.58 live view no longer falls behind on a host that decodes the camera's video slower than the camera sends it ([#430](https://github.com/keesmod/ha-eufy-cam/issues/430)). Earlier bridges collected the frames the host had not decoded yet, so the picture fell further behind with every second, up to about half a minute by the end of a two-minute view. Once the waiting video is more than two seconds late, the bridge now skips to the newest key frame it holds, so the picture stays within a few seconds of the camera. It jumps ahead now and then and plays at the frame rate the host manages, both over WebRTC and in the JPEG fallback. A delayed burst of P2P video can cause one such jump on any host. A camera whose key frames the bridge does not recognise keeps every frame and still falls behind, and the diagnostics then say so. The [live diagnostics](LIVE_DIAGNOSTICS.md#the-bridge-video-row-bridge-0824) count these skips. This needs `live_smoothing` on, the default. On 2026-12-08 a user [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7520506352) the JPEG picture of a `T8170` staying about 1 to 3 seconds behind the camera for a whole two-minute view, with 16 skips, on bridge 0.8.58-beta.6. On 2026-12-19 the same user [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7869431022) WebRTC live view of that `T8170` on a HomeBase 3 in three of three starts, with integration 0.8.70, bridge 0.8.61 and Home Assistant 2026.12.2, in headless Chromium on the Home Assistant host. The video showed after 4.2 to 6.2 seconds and kept playing for the whole view of about 55 seconds, without the JPEG fallback. A live audio track arrived with the video, and after **Enable sound** its level rose with outdoor sounds, without clipping. How the camera sound sounds, and laptop and phone browsers, are not yet reported. Reported, not independently reproduced.

A normal HA camera card/more-info dialog shows snapshots only. Use the companion card for live video. [Talkback](#talkback) other than for the cameras listed there, new live recordings, HLS, permanent RTSP, pan and tilt control other than [preset moves](#preset-positions) and [pan and tilt steps](#pan-and-tilt-steps), and light control other than the [floodlight](#floodlight) switch are not provided. Use **Recordings** on a companion card to choose a date and play an existing HomeBase recording. The date and times are HomeBase-local. Clips are downloaded on demand into private temporary files, then played as MP4. Close or navigation cancels preparation. No Eufy Cloud subscription is required for these local files.

#### Preset positions

From integration 0.8.50 with bridge 0.8.41 a SoloCam S340 (`T8170`) on a HomeBase 3 gets four buttons, **Move to preset 1** to **Move to preset 4** ([issue #229](https://github.com/keesmod/ha-eufy-cam/issues/229)). This is experimental. A press sends one move to a position saved in the Eufy app. Button 1 is meant for the app's preset 1, but that order is not yet confirmed on hardware. Save the positions in the Eufy app first. The integration cannot read their names, and it cannot save, rename or delete them. 360 rotation and other pan and tilt cameras are not provided. From integration 0.8.67 with bridge 0.8.58 the same camera can also turn step by step, see [pan and tilt steps](#pan-and-tilt-steps). From integration 0.8.68 with bridge 0.8.59 a Floodlight Cam E340 (`T8425`) on a HomeBase 3 gets the same four buttons ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)), experimental. On 2026-12-11 the owner of two `T8425` [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7637047054) the four buttons appearing for both, with integration 0.8.68-beta.3 and bridge 0.8.59-beta.2. A move through these buttons is not yet reported. A preset move with index 0, which another integration labels HOME, moved their `T8425` back each time, so the HomeBase accepts preset moves for it. **Move to preset 1** and **Home** send the same index 0. The buttons appear only with bridge 0.8.41 or newer and only for cameras whose preset capability is available, see [camera capabilities](CAMERA_CAPABILITIES.md).

On 2026-11-07 a user [reported the buttons working](https://github.com/keesmod/ha-eufy-cam/issues/229#issuecomment-6703738436) with integration 0.8.50 and bridge 0.8.41, on a `T8170` with firmware 3.3.5.4 under a HomeBase 3 `T8030` with firmware 3.8.8.0. Each of the four buttons moved the camera to a different saved position. A press took about 2 seconds, the first press after a restart 5 seconds, and none of about 15 presses failed. The moves created no motion events in Home Assistant. Whether they create recordings in the Eufy app was not checked.

Know these limits before you use the buttons in an automation:

- The press ends when the HomeBase accepts the move, not when the camera stops. There is no position or completion signal, so no preset shows as the current one.
- The camera does not stay at the preset. In the report it turned back to its default view by itself within 20 seconds of a move. A **Refresh snapshot** 4 seconds after the move still showed the preset, without motion blur.
- A move is refused, not queued, while the HomeBase is busy with live view, a recording or another command. Home Assistant then shows an error that says why. From bridge 0.8.58 a move during the live view of this camera itself goes through, see [pan and tilt steps](#pan-and-tilt-steps). With the default `live_max_streams_per_station` of 1 every live view of another camera on that HomeBase blocks a move until its live session has stopped, or until the client gives up on an unconfirmed stop after about 8 seconds, and so does an inline card with `live_autostart`. With a value of 2 or more each live camera streams on its own session and leaves the HomeBase free for a move, see [live cameras per HomeBase](#live-cameras-per-homebase). A move is also refused while the bridge recovers a HomeBase after a live stop that a camera did not confirm, for at most about 28 seconds, and while such a recovery waits for a move that is still running.
- When the HomeBase does not confirm a move, the camera may still have moved. The bridge never repeats a move by itself.
- Every move wakes a battery camera, like every refresh.
- The buttons move only to the four presets. Save the view you want to return to as one of them as well. The companion card's **Home** button uses preset 1, see [pan and tilt steps](#pan-and-tilt-steps).

This automation follows the flow from issue #229. Every 30 minutes during the day it moves the camera to a sky preset, waits 4 seconds, refreshes the snapshot and keeps a copy for a dashboard. A move back at the end is a safeguard in case the camera does not turn back by itself. Replace the entity IDs with your own.

```yaml
alias: Sky picture for the weather panel
triggers:
  - trigger: time_pattern
    minutes: "/30"
conditions:
  - condition: sun
    after: sunrise
    before: sunset
actions:
  - sequence:
      - condition: not
        conditions:
          - condition: state
            entity_id: button.garden_move_to_preset_2
            state: unavailable
          - condition: state
            entity_id: button.garden_refresh_snapshot
            state: unavailable
      - action: button.press
        target:
          entity_id: button.garden_move_to_preset_2
      - delay:
          seconds: 4
      - action: button.press
        target:
          entity_id: button.garden_refresh_snapshot
      - action: camera.snapshot
        target:
          entity_id: camera.garden
        data:
          filename: /media/garden_sky.jpg
    continue_on_error: true
  - delay:
      seconds: 30
  - action: button.press
    continue_on_error: true
    target:
      entity_id: button.garden_move_to_preset_1
mode: single
```

When the move to the sky or the refresh fails, Home Assistant skips the rest of the group, so it keeps no copy of an old or wrong view. `continue_on_error: true` on the group lets the automation go on after any failure in it. Home Assistant skips a press on an unavailable button without an error, so the group starts with a condition that ends only the group when the sky button or the refresh button is unavailable. The condition checks them once, when the group starts. The 4-second delay lets the camera finish moving, because the answer to a move does not mean that the camera has stopped. Keep it short. The camera turns back by itself, so a refresh 20 seconds after the move already showed the default view in the report.

The move back runs 30 seconds later, also after a failed or skipped group. By then the live session of the refresh has normally stopped. The press can still be refused while another camera on that HomeBase is live with the default limit of 1, or while the bridge recovers a HomeBase. It is skipped without an error while the button is unavailable. It repeats the same absolute position, which is harmless, but wakes a battery camera once more. Remove the last delay and press if your camera always turns back by itself. As a further safeguard, add a second automation that presses **Move to preset 1** at sunset.

The camera entity shows the sky picture only until a newer image arrives, so the automation keeps a copy in the media folder, `/media` on Home Assistant OS, which `camera.snapshot` may write to by default. After the first run, add the **Local file** integration for `/media/garden_sky.jpg` and show its camera on the dashboard. Home Assistant serves it through its authenticated camera proxy. Do not use `/config/www`, which Home Assistant serves at `/local` without login and with a 31-day browser cache.

#### Pan and tilt steps

On the camera's device page, press **Pan left**, **Pan right**, **Tilt up** or **Tilt down** to move one step. You can also use the four arrows in the companion card during live view. A press never starts live view. Continuous movement and 360° rotation are unavailable.

| Connection | Models with experimental pan and tilt steps |
|---|---|
| HomeBase 3 or [experimental standalone](#experimental-standalone-cameras) | Indoor Cam `T8410`, `T8410C`, C210 `T8419`, C220 `T8W11C` |
| HomeBase 3 only | Indoor Cam `T8411`, Mini `T8414`, S350 `T8416`, E30 `T8417`, Wired Cam C31 `T817L` |
| HomeBase 3 only | SoloCam S340 `T8170`, E30 `T8171`, E42 `T8173`, eufyCam S4 `T8172`, 4G LTE Cam S330 `T86P2` in Wi-Fi mode |
| HomeBase 3 only | Floodlight Cam E340 `T8425`, E30 `T8426` |

For all models in the table, use bridge 0.8.63 with client 0.31.18 or newer ([#535](https://github.com/keesmod/ha-eufy-cam/issues/535)). Without a HomeBase, turn on `experimental_standalone` in the bridge app. The buttons require integration 0.8.67 or newer and an available [pan and tilt capability](CAMERA_CAPABILITIES.md). Check the model code in **Download diagnostics**. Unlisted variants do not get controls.

Bridge 0.8.58 introduced steps for the `T8170` and `T8425` on a HomeBase 3 and the standalone `T8410`. Users [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490079059) all four directions working on the `T8170` and [confirmed](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7524276096) the `T8425` and standalone `T8410` kept streaming after a step. Bridge 0.8.60 added the [`T8410` on a HomeBase 3](https://github.com/keesmod/ha-eufy-cam/issues/488). The thirteen models added in 0.8.63 have software tests only.

While the camera's live view is open, the companion card shows four arrows below the video, in the popup and inside the card. Each arrow presses the matching button once. The arrows work once the video shows, and they wait until the HomeBase, or the standalone camera, has answered the previous step. The arrows were [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490560254) showing in the popup on that `T8170`. On 2026-12-08 the same user [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7510512905) one step during live view turning the camera, while the card showed the JPEG fallback. On 2026-12-19 they [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7869431022) one pan step during WebRTC live view turning the camera, which was still in its new position 35 seconds later with the live view running, with integration 0.8.70 and bridge 0.8.61 in headless Chromium on the Home Assistant host. A step that fails shows its message below the video. The card finds the buttons through the entity registry of the camera's device, so it shows no arrow for a button that you disabled, and an arrow for an unavailable button is greyed out.

From integration 0.8.68 a **Home** button follows the arrows for a camera with [preset buttons](#preset-positions), such as the `T8170` and `T8425` ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)). It presses **Move to preset 1** once, so save the view you want as home as preset 1 in the Eufy app. Like the arrows it waits for the video and for the previous step or move, and a failed move shows its message below the video. **Home** shows only while **Move to preset 1** is available. A camera with presets but without steps shows only **Home**. Not yet confirmed on hardware.

- A step, and from bridge 0.8.58 also a [preset move](#preset-positions), goes through during the running live view of this camera itself. With the default `live_max_streams_per_station` of 1 it is refused while another camera on that HomeBase is live and while a live view is starting or stopping, and always while a recording or another command holds the HomeBase, or while the bridge recovers a HomeBase. A standalone camera uses its own connection, so there a live view that is starting or stopping, a recording or another command for that camera refuses a step. A step is refused, never queued.
- The press ends when the HomeBase, or the standalone camera, accepts the step, not when the camera stops. There is no position signal.
- A step is relative. When the HomeBase or the standalone camera does not confirm it, the camera may still have turned. The bridge never repeats a step by itself, but the connection can resend an unanswered step, so a step can occasionally turn the camera one step further. Use a preset to return to an exact view.
- Without live view the camera was reported to turn back to its default view by itself, within 20 seconds after a preset move and within about 45 seconds after a step. During live view a step was [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7520506352) to stay in place for 50 seconds, until the live view ended after 120 seconds. The camera then turned back to its default view.
- Every step wakes a battery camera, like every refresh.

#### Talkback

From integration 0.8.67 with bridge 0.8.58 the companion card shows a **Talk** button in the live view of a SoloCam S340 (`T8170`), eufyCam 3 (`T8160`), Video Doorbell Dual (`T8213`), Video Doorbell E340 (`T8214`), Floodlight Cam E340 (`T8425`) or Indoor Cam C220 (`T8W11C`) on a HomeBase 3 ([issue #434](https://github.com/keesmod/ha-eufy-cam/issues/434), for the last four [issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)). This is experimental. On 2026-12-07 a user [reported](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7490560254) talk from the card working on a `T8170` on a HomeBase 3, in Safari over HTTPS with integration 0.8.67-beta.2 and bridge 0.8.58-beta.2. On 2026-12-08 they [measured](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7510512905) talk from the card in Chromium with a second camera's microphone: every tone of two 20-second talks arrived, the first about 3 seconds after **Talk**, also while the card showed the JPEG fallback. The same day a talk through Home Assistant played speech on a `T8160` on a HomeBase 3 with bridge 0.8.58-beta.4, without the card's microphone. On 2026-12-08 the owner of a `T8214` (firmware 3.2.7.2) on a HomeBase 3 (firmware 3.8.8.0) [reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7531376516) two-way talk working in the Home Assistant Android app over HTTPS with integration 0.8.67-beta.3 and bridge 0.8.58-beta.3, with a slight lag. Reported, not independently reproduced. On 2026-12-09 a talk through Home Assistant played speech on a `T8213` (firmware 0.2.1.8) on a HomeBase 3 (firmware 3.8.9.4) with integration 0.8.67-beta.10, bridge 0.8.58-beta.9 and client 0.31.13-beta.7, without the card's microphone. On 2026-12-11 the owner of a `T8425` and a `T8W11C` on a HomeBase 3 [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7635289200) **Talk** playing their voice on both, in the Home Assistant Android app over HTTPS with integration 0.8.68-beta.1 and bridge 0.8.58. On the `T8425` talk took a few seconds to start, and a word was clipped now and then. The same evening, with integration 0.8.68-beta.3 and bridge 0.8.59-beta.2, they [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7637047054) two-way talk on the `T8W11C`: they heard the room while talking, with a little lag. On 2026-12-12, with integration 0.8.68-beta.4 and bridge 0.8.59-beta.2, they [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7659742503) talk on both of their `T8425`: their voice played about 1.5 seconds after they spoke, and on one camera a high-pitched feedback whistle sounded while talking, so its sound reached the phone at the same time. Reported, not independently reproduced. Press **Talk** and allow the microphone. Speak once the card no longer says that talking starts, on a `T8425` a few seconds later, and press **Stop talking** when you are done. With `layout: answer`, tap **Talk** again instead (from integration 0.8.68). The card sends your microphone through Home Assistant and the bridge to the camera's speaker.

- Browsers and the Home Assistant app allow the microphone only over HTTPS, for example through Home Assistant Cloud or your own certificate. A local `http://` address does not work, not even in the Home Assistant app on iOS or Android. On plain HTTP the card says so and sends nothing.
- Talk works once the live video shows, and it ends when the live view closes. From integration 0.8.68 **Talk** also turns the live sound on in both layouts, so you hear the other side while you talk. The microphone's echo cancellation is meant to keep the camera's sound out of what you send. If you hear an echo or your own voice, use headphones or **Mute sound**, which works during a talk. A high-pitched whistle is feedback: the camera's microphone picks up your voice from its own speaker, and the phone plays it into its microphone again. Lower the phone's volume, use headphones or tap **Mute sound**. The sound stays as it is after the talk. Before 0.8.68 the default layout muted the live sound while you talked. Live video without sound, the JPEG fallback, has no sound to turn on.
- A talk ends after 60 seconds, or when no audio arrives for 3 seconds, for example when the browser pauses the page. Press **Talk** again to continue.
- One talk at a time per bridge. With the default `live_max_streams_per_station` of 1 the HomeBase refuses talking while a recording or another command holds it, and the card then says that the camera is busy.
- When the camera does not confirm the start or the stop of a talk, its live view stops, because the camera may still be in talk mode.
- Talkback needs control of the camera entity. A user who may only view the camera cannot talk.
- Known problem: on a Floodlight Cam E340 `T8425` the live view can switch to live video without sound during a talk. The talk itself goes on. See [issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431).
- A battery camera, such as the doorbell, ends its live view after two minutes by default, and the talk ends with it. [Own live limit per camera](#own-live-limit-per-camera) can give it more time.

#### Answer the doorbell

Home Assistant can tell your phone that someone rang and open the doorbell's live view, so that talking is one more tap away ([issue #431](https://github.com/keesmod/ha-eufy-cam/issues/431)). This combines three parts that already exist:

1. A press of the doorbell arrives as the Home Assistant event `eufy_viewer_event` with `event_type: ring`, see [camera events](NOTIFICATIONS.md).
2. A companion card with `live_mode: inline` and `live_autostart: true` starts the live view as soon as its dashboard view opens, see [automatic live start](#automatic-live-start).
3. A notification of the Home Assistant app opens that view when you tap it.

Put the doorbell's card alone on a dashboard view, for example the view `doorbell` of the dashboard `lovelace`:

```yaml
type: custom:eufy-viewer-card
entity: camera.front_door
live_mode: inline
live_autostart: true
layout: answer
lens: top
```

Both `layout: answer` and `lens: top` are optional and also available in the card editor (from integration 0.8.67):

- `layout: answer` starts WebRTC live view with sound on and shows only **Talk** (which opens the microphone while keeping live sound on for a two-way conversation) and **Hang up** (which ends talk and closes live view without restarting on wake until the view opens again). While you talk, **Talk** stays next to **Hang up** and shows as pressed. Tap it again to stop talking and keep watching (from integration 0.8.68). It hides Pause, Stop, pan and tilt arrows and Recordings, and hides **Enable sound** while sound is on. If the browser blocks unmuted autoplay (for example with `live_autostart: true` before a tap), live video continues muted and **Enable sound** appears until you tap **Enable sound** or **Talk**. On a camera without talkback, the sound button stays visible next to **Hang up**.
- `hangup_action` runs a Home Assistant action after **Hang up**, in the same form as a card's `tap_action` (from integration 0.8.68, only with `layout: answer`). For example, go back to the door view of your dashboard:

  ```yaml
  hangup_action:
    action: navigate
    navigation_path: /eufy-security/front-door
  ```

  Escape and a tap outside the popup hang up as well. Without it the stopped card stays on screen. The card editor offers it as **Action after Hang up**.
- `lens: top` fills the card with the top 4:3 lens of a dual-camera doorbell, such as the `T8214` or `T8213`, cropping out the lower package lens on both the snapshot and the live view. Leave `lens` out (or `full`) for single-lens cameras or to see both lenses.

Then send the notification from an automation. `url` opens the view on iOS, `clickAction` on Android:

```yaml
alias: Someone rang the doorbell
triggers:
  - trigger: event
    event_type: eufy_viewer_event
    event_data:
      event_type: ring
      serial: REPLACE_WITH_DOORBELL_SERIAL
actions:
  - action: notify.mobile_app_REPLACE_WITH_YOUR_PHONE
    data:
      title: Doorbell
      message: Someone is at the door.
      data:
        url: /lovelace/doorbell
        clickAction: /lovelace/doorbell
mode: single
```

Tap the notification and wait for the video. With `layout: answer`, live sound starts on when the browser allows it (otherwise tap **Enable sound** or **Talk**), press **Talk** to answer, and **Hang up** when you are done. In the default layout live view starts muted, so press **Enable sound** to hear who is there, then **Talk** to answer, and **Stop talking** to hear the reply. The card starts talking only on the **Talk** press, because the browser needs a tap on the page before it records audio. Opening the view wakes the doorbell like any live view. The live view stops when you leave the view, and at the live limit above. On 2026-12-07 the owner of a `T8214` [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7496187469) that a press fired the ring event about 0.6 seconds later, and that a notification opened the view with the live view running, on integration 0.8.67-beta.3. On 2026-12-08 the same owner [reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7531376516) two-way talk working on that `T8214` over HTTPS in the Home Assistant Android app. Reported, not independently reproduced. On 2026-12-09 the same owner [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7564298413) `layout: answer` with `lens: top` working on that `T8214` in the Android app over HTTPS, with integration 0.8.67-beta.9, bridge 0.8.58-beta.9 and client 0.31.13-beta.7. The top lens filled the card without the package lens, one **Talk** tap gave two-way sound, and **Hang up** ended talk and live view. Once, on the first live start, the picture showed mostly the sky above the visitor. Later starts were framed correctly, the maintainer's `T8213` did not show it, and the cause is not known. The start with sound on, from integration 0.8.67-beta.11, is not yet confirmed on hardware. On 2026-12-11 the maintainer confirmed `layout: answer` on a `T8213` (firmware 0.2.1.8) on a HomeBase 3 (firmware 3.8.9.4) with integration 0.8.68-beta.1 and bridge 0.8.58, in Safari over HTTPS: **Talk** played the voice at the doorbell, a second tap on **Talk** stopped talking while live view kept running, and **Hang up** ended live view. With a `hangup_action` that navigates, **Hang up** opened the other dashboard view. The same day the owner of the `T8214` [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7634499167) both working in the Android app over HTTPS, with integration 0.8.68-beta.1 and bridge 0.8.58: **Hang up** ended talk and live view and opened their door view, and **Talk** showed as pressed while they talked, without a separate **Stop talking**. Both options stay experimental. Check in **Developer tools** > **Events** that pressing your doorbell fires `eufy_viewer_event` with `event_type: ring`. This does not replace the Eufy app's call screen.

#### Floodlight

From integration 0.8.63 with bridge 0.8.54 a Floodlight Cam E340 (`T8425`) on a HomeBase 3 gets a light entity, **Floodlight** ([issue #360](https://github.com/keesmod/ha-eufy-cam/issues/360)). It switches the floodlight on or off. This is experimental. On 2026-12-04 switching the light on and off was [reported](https://github.com/keesmod/ha-eufy-cam/issues/360#issuecomment-7411625960) working on one HomeBase 3 with several `T8425`, on beta 0.8.63-beta.1, the only build with the light, inferred because the owner named no version. Firmware was not given. Reported, not independently reproduced. Brightness, motion-activated light, light schedules and the app's other light settings are not provided. It appears only with bridge 0.8.54 or newer and only for cameras whose light capability is available, see [camera capabilities](CAMERA_CAPABILITIES.md).

From integration 0.8.68 with bridge 0.8.59 a eufyCam E330 Professional (`T8600`) on a HomeBase 3 gets the same light entity for its spotlight, named **Spotlight** ([issue #475](https://github.com/keesmod/ha-eufy-cam/issues/475)). Everything in this section applies to it. This is experimental. On 2026-12-11 switching the spotlight on and off was [reported](https://github.com/keesmod/ha-eufy-cam/issues/475#issuecomment-7638200613) working on one HomeBase 3 with a `T8600`, on integration 0.8.68-beta.3, which still named the entity **Floodlight**, with bridge 0.8.59-beta.2. Firmware was not given. Reported, not independently reproduced. No other floodlight or spotlight model gets a light entity. An older integration with bridge 0.8.59, such as 0.8.68-beta.3, already shows the light, as **Floodlight**. Integration 0.8.68 then names it **Spotlight**, but Home Assistant keeps the entity ID it created then, such as one ending in `_floodlight`, or `_schijnwerper` in Dutch. You can rename that ID in the entity's settings. On 2026-12-12 the same owner [reported](https://github.com/keesmod/ha-eufy-cam/issues/475#issuecomment-7650152718) that integration 0.8.68-beta.4 with bridge 0.8.59-beta.2 names the light **Spotlight** after a restart of Home Assistant and keeps the entity ID from 0.8.68-beta.3, so their automation needed no change.

Know these limits before you use it in an automation:

- From integration 0.8.64 with bridge 0.8.55 it follows the HomeBase's light reports, also after a restart and after a change made in the Eufy app or by motion ([issue #388](https://github.com/keesmod/ha-eufy-cam/issues/388)). On 2026-12-05 one owner with two `T8425` on a HomeBase 3 [reported](https://github.com/keesmod/ha-eufy-cam/issues/388#issuecomment-7437928810) that it follows a bridge restart, a change made in the Eufy app and [motion](https://github.com/keesmod/ha-eufy-cam/issues/388#issuecomment-7441172623), and that only the switched floodlight changes. That was beta 0.8.64-beta.4, the only build with the state, inferred because the owner named no version. Firmware was not given. Reported, not independently reproduced. Until the HomeBase reports or accepts a command, and after a command it did not confirm unless the HomeBase reported the light by itself since and no later reply changed it, the state is unknown. The light has a single toggle when its state is known. While the state is unknown, the row shows separate on and off buttons if the light can still accept commands.
- A command ends when the HomeBase accepts it. Whether the light stays on or turns itself off after a while is not known yet.
- Home Assistant sends one light command of this bridge at a time. It holds the next light command until the running one ends, then sends it. This covers every floodlight and spotlight of the bridge, also on different HomeBases. A command the HomeBase does not answer can take up to about 50 seconds. A tap on Off right after an On that the HomeBase does not answer can therefore reach the HomeBase almost a minute later. An automation that switches several lights sends them one after another, so one HomeBase that does not answer delays the others.
- The bridge refuses a command, and never queues it, while the HomeBase is busy with live view, a recording or another command, such as a preset move or a guard mode change, and while the bridge recovers a HomeBase. Home Assistant then shows an error that says why. With the default `live_max_streams_per_station` of 1 every live view and every **Refresh snapshot** on that HomeBase blocks the light until its live session has stopped, and so does an inline card with `live_autostart`. With a value of 2 or more the light can switch during live view, see [live cameras per HomeBase](#live-cameras-per-homebase).
- When the HomeBase does not confirm a command, the light may still have switched. The bridge never repeats a command by itself.

**Download diagnostics** counts how the HomeBase reports the light, see [floodlight reports](DISCOVERY_DIAGNOSTICS.md#floodlight-reports). Add that download to a report about the floodlight.

#### Camera switch

From integration 0.8.65 with bridge 0.8.56 some cameras get a switch entity, **Camera** ([issue #396](https://github.com/keesmod/ha-eufy-cam/issues/396)). It turns the camera itself on or off, as the camera switch in the Eufy app does, for example to stop recordings or save battery during an event at home. This is experimental. These cameras get it:

- On a HomeBase 3: eufyCam 2 `T8114-Z`, eufyCam 3 `T8160`, Video Doorbell E340 `T8214` and Floodlight Cam E340 `T8425`.
- Without a HomeBase, on the [experimental standalone route](#experimental-standalone-cameras): Indoor Cam 2K `T8400` and Indoor Cam Pan & Tilt `T8410`.
- From bridge 0.8.60 with client 0.31.15, also on a HomeBase 3: Indoor Cam 2K `T8400` and Indoor Cam Pan & Tilt `T8410` with camera firmware 2.3.1.0 or later ([issue #488](https://github.com/keesmod/ha-eufy-cam/issues/488)). On a HomeBase 3 they use another command than the other models, and their state comes from another value that the HomeBase reports. Not yet confirmed on hardware. Below that firmware, or when the firmware is unknown, they get no switch, and a switch kept from the standalone route stays unavailable.
- From bridge 0.8.64 with client 0.31.19, the battery Video Doorbell Dual `T8213` needs a switch reading from its HomeBase 3 on the current encrypted connection, configuration rights and a unique camera channel. Experimental, not yet confirmed on hardware.

No other model or connection gets the entity. It appears only with bridge 0.8.56 or newer and only for cameras whose camera switch capability is available, see [camera capabilities](CAMERA_CAPABILITIES.md).

- The bridge shows the latest HomeBase report or accepted command. At startup, the T8213 waits for a local report. Other models can show the Eufy cloud value until then. A HomeBase 3 sends no message when a camera is switched in the Eufy app, so from bridge 0.8.56 with client 0.31.11 the bridge asks it for the camera states about every minute, except while live view, a recording or a command keeps it busy. A change made elsewhere, such as in the Eufy app, should therefore show within about a minute on a HomeBase 3. On 2026-12-06 the maintainer bench confirmed this for a `T8160` with integration 0.8.65-beta.2 and bridge 0.8.56-beta.2: a change made through a second HomeBase session showed in Home Assistant after 12 and 31 seconds. A change in the Eufy app itself was not tested on the bench, but the owner of the six models [reported](https://github.com/keesmod/ha-eufy-cam/issues/396#issuecomment-7462483718) that the switch follows the Eufy app, without naming models. After a command that was not confirmed the state is unknown until the next report. During that time the **Camera** switch offers separate on and off buttons if it can still accept commands.
- The switch stays available while the camera is off, so you can switch it on again. While a camera is off, its live view, snapshots and recordings do not work.
- On a HomeBase 3 the **Camera** switch of a `T8160` switched off in about 1 second and on in about 2 seconds on the maintainer bench on 2026-12-06, with integration 0.8.65-beta.1 and bridge 0.8.56-beta.1, see [the client's record](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#t8160-camera-switch-through-home-assistant-2026-12-06). Confirmed on hardware for that camera only. The `T8114-Z`, `T8214` and `T8425` use the same command but have no hardware result yet. Whether a standalone `T8400` or `T8410` accepts it, and reports its state, is unknown. The command of a `T8400` or `T8410` on a HomeBase 3 has no hardware result either.
- The rules of the [floodlight](#floodlight) apply. Home Assistant sends one camera switch command of this bridge at a time. The bridge refuses a command, and never queues it, while the HomeBase or the standalone camera is busy with live view, a recording or another command. A command it does not answer can take up to about 50 seconds. When it does not confirm a command, the camera may still have switched. The bridge never repeats a command by itself.

#### Live cameras per HomeBase

By default one camera per HomeBase streams live at a time. The bridge refuses a second camera on the same HomeBase while the first is live, and that card says that another camera on this HomeBase is live. Close the first live view, then start the other camera.

From bridge 0.8.21 the optional app option `live_max_streams_per_station` (Docker: `EUFY_LIVE_MAX_STREAMS_PER_STATION`, a whole number from 1 to 4) raises that limit. From bridge 0.8.22 with client 0.14.0 every live camera on such a HomeBase streams on its own P2P session, with its own confirmed STOP and cap, and the HomeBase's primary session stays free, so guard mode commands and snapshots work while cameras are live. Recording playback still waits until no camera on that HomeBase is live. Other values stop the bridge at startup.

Three concurrent streams are verified through the bridge on one HomeBase 3 (T8030, firmware 3.8.7.4) with three eufyCam 3 (T8160) cameras. On 2026-09-19 three cameras streamed at the same time through the bridge's own viewer path (JPEG, each acknowledging every frame), staggered and simultaneous, all reaching the first frame with device-confirmed stops and no startup timeout, see [the test record](CONCURRENT_LIVE_2026-09-19.md). Two concurrent streams were verified earlier by the client each at full rate with audio and exercised on the bridge path on 2026-09-18, see [that record](CONCURRENT_LIVE_2026-09-18.md). On 2026-10-06 a user reported four concurrent streams on another HomeBase 3 with NVIDIA live acceleration, not independently reproduced, see [compatibility](COMPATIBILITY.md#dated-0821-concurrent-live-test). Each concurrent camera adds an encoder pipeline on the bridge host (two ffmpeg processes per camera with software transcoding), and three streams saturated the CPU of a 2-core host, so **for a browser dashboard on a low-core host without hardware acceleration, 2 is the recommended value and 3 needs a GPU or ample CPU headroom**. For a dashboard with several live cards at once, set `live_mode: inline` on each card, and `live_autostart: true` to start them when the view opens, see [card options](#card-options). Each card is admitted or refused by the bridge on its own tap or automatic start, up to the limit. Two inline cards played two eufyCam 3 cameras of one HomeBase 3 at the same time in a browser on 2026-09-18 with device-confirmed stops, see [the test record](CONCURRENT_LIVE_2026-09-18.md#two-inline-cards-in-a-browser-2026-09-18). Later that day four autostart cards with the option at 3 played two cameras at the same time while the third admitted camera timed out at startup, which the 2026-09-19 bridge-path test traced to the WebRTC consumer path and host CPU headroom rather than the HomeBase or the bridge, so three concurrent WebRTC streams in a browser on a software-transcoding host remain unverified. Cameras on different HomeBases are admitted independently within the bridge's eight camera slots, but that combination has not been validated on hardware.

Clients without WebRTC or video-frame callback support, including the Home Assistant macOS app, automatically use JPEG live video at up to **8 fps / 960 pixels**, without audio. The same explicit-start and stream cleanup rules apply. Use Safari on the Mac for WebRTC with live audio. If an established WebRTC attempt fails, the viewer can switch once to video-only JPEG. See [automatic fallback](#automatic-live-video-fallback).

WebRTC requires Home Assistant's **go2rtc integration** to be loaded and the browser to have a media route to HA (the managed service uses TCP port **18555**). A dashboard accessible through an HTTPS reverse proxy alone does not establish this media route. The viewer uses Home Assistant's existing [WebRTC ICE configuration](https://www.home-assistant.io/integrations/web_rtc/) for both live video and optional late audio. HA supplies configured STUN/TURN servers and any registered providers, with its default STUN servers when no custom servers are configured. STUN discovers possible routes but cannot relay media. A route blocked by NAT or firewall may require an existing TURN provider or routed LAN/VPN access. This integration does not configure a separate relay service. If HA's ICE provider fails, direct playback is still attempted and the existing video-only JPEG fallback remains available. Do not expose the bridge API to solve WebRTC connectivity. See [0.2 validation](VALIDATION_0.2.md).

Sessions have a **two-minute absolute limit** for battery cameras and by default for every camera. From bridge 0.8.22 the app option `live_max_seconds_mains` (Docker: `EUFY_LIVE_MAX_SECONDS_MAINS`, a whole number of seconds from 120 to 3600, default 120) raises that limit only for cameras the inventory reports without a battery value, verified on 2026-09-19 with one mains powered camera for a full 1800-second session, see [compatibility](COMPATIBILITY.md#dated-0827-mains-powered-live-session). On 2026-12-11 the owner of an Indoor Cam C220 `T8W11C` [reported](https://github.com/keesmod/ha-eufy-cam/issues/431#issuecomment-7637047054) it staying live past two minutes with `live_max_seconds_mains: 600`. From integration 0.8.27 the Home Assistant viewer follows that cap as well, before that it ended every session at 125 seconds. Continuing after the cap requires another tap, also on a card with `live_autostart`. Normal close immediately issues stop. After a network partition or frozen page the bridge expires a viewer within **10 seconds**, plus its 250 ms watchdog tick. Startup without frames expires after 20 seconds. A bridge or host hard failure cannot deliver a stop command, camera firmware/P2P behavior in that case must be verified on the intended hardware. No software can promise instantaneous physical stop across a dead network.

#### Own live limit per camera

From bridge 0.8.55 with integration 0.8.64 the app option `live_max_seconds_cameras` (Docker: `EUFY_LIVE_MAX_SECONDS_CAMERAS`) gives a listed camera its own limit, also a camera that reports a battery, such as a battery doorbell on permanent power ([#381](https://github.com/keesmod/ha-eufy-cam/issues/381)). The value is a comma-separated list of `SERIAL=SECONDS` entries, for example `T8214XXXXXXXXXXX=300,T8214YYYYYYYYYYY=300`, with a whole number of seconds from 120 to 3600 and at most 100 cameras. A listed camera gets exactly its own limit, so a mains powered camera can also get a lower limit than `live_max_seconds_mains`. A camera that is not listed keeps the rules above. The serial number of a camera is shown in the eufy Security app, in the camera's settings with its device information. On 2026-12-04 a listed eufyCam 3 `T8160` with a battery value streamed through Home Assistant until its 300-second limit on the maintainer's HomeBase 3, and the owner of two hardwired Video Doorbell E340 `T8214` reported both streaming for 300 seconds with video and audio, see [compatibility](COMPATIBILITY.md#dated-0864-own-live-limit-per-camera).

A listed battery camera streams from its battery when its power supply cannot keep up with a long live view. List only cameras on permanent power, and keep the value as low as your use needs, for example 300 seconds for a doorbell view after a ring.

Update the bridge and the integration together. An older integration still ends the live view of a listed battery camera after 125 seconds, and an older bridge ignores the option. A malformed value stops the bridge at startup with an error that names the option and the position of the entry, never the value. At startup the bridge log says how many cameras are listed. A listed serial that matches no camera of the account adds one log line with the number of such serials, and **Download diagnostics** counts listed and matched cameras, never their serials.

## HomeBase accessories

From integration 0.8.53 with bridge 0.8.44 the accessories of a HomeBase 3
(`T8030`) and the doorbell chime appear in Home Assistant
([issue #275](https://github.com/keesmod/ha-eufy-cam/issues/275)). They are
read-only. The opening sensor and setting Off are reported working on one
HomeBase 3, where the entry sensor battery and the keypad charging sensor also
show a value. From integration 0.8.56 with bridge 0.8.47 a full keypad battery
shows normal, and charging and not charging are reported right after the bridge
connects to the HomeBase. From the same versions the bridge reads the keypad
again about every 5 minutes while it stays connected, so a plug change shows
without a reconnect within about 5 minutes, or later while that HomeBase is busy
with a live view, a recording or a command. That is reported working on one
HomeBase 3. Before bridge 0.8.48 an entry sensor battery could show unknown
while the eufy app showed it full
([issue #306](https://github.com/keesmod/ha-eufy-cam/issues/306)). From
bridge 0.8.47 the bridge also reads entry sensor values in the encoded part of
the HomeBase's device information, not yet confirmed on hardware. From bridge
0.8.48 with client 0.31.4 an entry sensor without a battery state in the Eufy
account shows normal, as the eufy app does. That is reported working on one
HomeBase 3. The accessories are never cameras, so they get no camera, card,
event or snapshot.

| Device | Model | Entities |
|---|---|---|
| Entry Sensor | `T8900` | An opening sensor named after the device, on when open, and a diagnostic **Battery** sensor, on when the battery is low |
| Keypad | `T8960` | A diagnostic **Battery** sensor, on when the battery is low, and a diagnostic **Charging** sensor |
| Doorbell Chime | `T8026` | None. The chime is recognized only and shows as a device without entities |

An entry sensor and a keypad appear as devices connected through their
HomeBase. They are unavailable while the bridge has no connection to that
HomeBase. The chime connects to Wi-Fi itself, not through a HomeBase. The bridge
never connects to it and no protocol for it is known, so it has no state to
show.

The door state shows only a value that the HomeBase or a Eufy push reported.
The value the Eufy account lists at startup is a cached value and is never shown
as the door state. From bridge 0.8.45 the bridge reads the door states the
HomeBase reports when it connects, and from bridge 0.8.47 again about every 5
minutes while it stays connected. Until the HomeBase reports a door state, or
when it reports none, a door can show unknown after a bridge restart until it
next opens or closes. The opening sensor has the attributes `source` (`p2p` or
`push`), `observed_at` and `live`. After the HomeBase connection closes and
comes back, the sensor keeps its last observed value with `live: false` until
the HomeBase reports a value or the door next changes. The battery and charging
sensors may show the cached account value, with `source: cloud`. From bridge
0.8.48 with client 0.31.4 an entry sensor without a battery state in the Eufy
account shows normal with `source: cloud`, the default of the vendored library.
A low battery then shows once the account or the HomeBase reports it. A low
battery that only the HomeBase reported shows normal after a bridge restart
until the HomeBase reports it again. Eufy pushes for a sensor arrive only while
notifications for that sensor are on in the Eufy app. Which route a HomeBase 3
uses for sensor changes is not yet confirmed.

The keypad's key presses, codes and settings are not available. Arming and
disarming stay on the existing HomeBase alarm and Guard Mode entities. Motion
sensors, other accessories and chime settings are not provided.

A device that has left the Eufy inventory, such as a removed sensor or chime,
can be deleted from its device page. A device the bridge still reports cannot
be deleted.

### HomeBase 2 Guard Mode

On the [supported T8010 profile](COMPATIBILITY.md#homebase-stations), open
**Settings → Devices & services → Eufy Security Viewer** and select the
correct HomeBase. With an owner account, **Guard Mode** offers **Away**,
**Home** and **Disarmed**. The alarm panel provides the corresponding
arm and disarm actions. Mode changes affect the whole station and are
experimental on HomeBase 2. No mode is changed during setup.

Use the selector for **Schedule**, **Geofencing** and any named custom
modes the station offers. Configure the rules and location settings in the
Eufy app first. The selector shows the selected profile. The panel shows
the effective mode, which can differ while a schedule is active. Keypad
**Off** is unavailable on HomeBase 2.

For automations use `select.select_option` on this HomeBase's selector.
Use one of its listed options or a [custom slot name](#custom-guard-mode-names).
Avoid cycling through security modes. If the current profile is no longer
offered, the selector shows **Unknown**. Home Assistant's `select_next` then
chooses the first option and `select_previous` the last, even with cycling
disabled. The last option can be **Disarmed**.
Only issue a command when it is safe to change the site's security mode.
If the station is busy or a change is unconfirmed, check the
[reported state](#when-a-mode-change-fails) before sending another command.
Shared accounts, missing permissions or a failed local connection leave
the selector absent or unavailable. If the owner's Eufy session expires,
the selector becomes unavailable even if the local connection still works.
If you select a mode just as the session expires, the bridge can report
that it is disconnected from Eufy and nothing was sent. Check the bridge
account status before trying again. The playback option is independent.

### Guard mode Off

Off is the mode a keypad sets. When the HomeBase is in Off, **Guard Mode** shows
Off and the alarm panel shows disarmed. On a HomeBase with a keypad, Guard Mode
also offers Off as an option, which the bridge sends as a confirmed command like
the other modes. Without a keypad, HomeBase 3 shows Off only while it is the
current mode. It cannot be selected. Disarm on the alarm panel still sets Disarmed.
Setting Off from Home Assistant is reported working on one HomeBase 3
([report](https://github.com/keesmod/ha-eufy-cam/issues/275#issuecomment-7014332148)).

Before rolling back to bridge 0.8.43 or older, switch the HomeBase away from
Off. Older bridges cannot read Off and keep reconnecting to a HomeBase that is
in Off.

### Custom guard mode names

From integration 0.8.72 with bridge 0.8.63, **Guard Mode** shows a custom mode
under the name you gave it in the Eufy app, such as Night instead of Custom 1
([#538](https://github.com/keesmod/ha-eufy-cam/issues/538)). The
[guard mode rows](#guard-mode-changes-in-the-list) of the Events card then use
that name too. This is read on one HomeBase 3.

- An automation, script or scene that **selects** `Custom 1`, `Custom 2` or
  `Custom 3` keeps working. These names always select the same mode, also after
  you rename it in the Eufy app. A scene saved with such a name asks the HomeBase
  to confirm the mode even when it is already active, so it can fail while the
  HomeBase is busy.
- Do not select the **app name** in an automation, script or scene if you may
  rename the mode later. With an old name, an automation or script fails with an
  error. A scene leaves Guard Mode unchanged and only logs a warning, while the
  rest of the scene still runs. If another custom mode has that name now, that mode
  is selected. A scene saved in Home Assistant holds the app name, so change it to
  `Custom 1`, `Custom 2` or `Custom 3` in the YAML of the scene. The list keeps
  its order. HomeBase 3 lists all three custom slots after Schedule. HomeBase
  2 can omit slots, so do not infer a slot number from its position.
- In triggers, conditions and templates that **compare** the state, use the
  label shown by the **Guard Mode** selector in Home Assistant. For example,
  if you name `Custom 1` “Home” in the Eufy app, compare with `Custom 1`.
  The label `Home` belongs to the built-in mode.
- The states of the alarm panel do not change: `armed_custom_bypass` is Custom 1,
  `armed_night` is Custom 2 and `armed_vacation` is Custom 3. The panel is no exact
  replacement in an automation. It shows the mode that is active under Schedule
  and Geofencing, and arming, pending and triggered instead of the mode.
- After you rename a mode in the Eufy app, restart the bridge app to see the new
  name. The bridge reads the names when it starts or signs in again.
- When a name first appears or changes while its mode is active, Home Assistant
  records a state change. The Events card then shows one row for it.
- A custom mode keeps its standard name when it has no name in the Eufy app, when
  two custom modes share a name, or when its name is that of another mode, such
  as Home.

### When a mode change fails

A mode change from the alarm panel, **Guard Mode** or an automation waits until
the HomeBase confirms it, for at most about a minute. Home Assistant never shows
the requested mode before the HomeBase reports it. From bridge 0.8.53 with
integration 0.8.62 a failure says why
([#349](https://github.com/keesmod/ha-eufy-cam/issues/349)):

- **The HomeBase did not answer**, or the connection to it failed. Nothing
  was sent. When an open connection stopped answering, the bridge already
  reconnected once and read the mode again before it gave up.
- **The HomeBase is busy** with live view, a recording or another command.
  Nothing was sent.
- **A newer request replaced this one**, for example a second automation or a
  tap in the dashboard. The newer request goes ahead with its own read. The
  replaced request may already have changed the mode before it stopped.
- **The HomeBase refused** the mode.
- **The HomeBase did not confirm** the mode. It may still have changed. The
  alarm panel shows the mode the HomeBase reports.
- **Home Assistant could not reach the bridge.** Check the bridge app.

An automation that must not miss a mode change can check the alarm panel state
afterwards and try again once.

## Experimental standalone cameras

Cameras that are not connected to a HomeBase normally show their snapshot, live
and recording features as unsupported with `standalone_transport_unverified`.
From bridge 0.8.34 the app option `experimental_standalone: true` (Docker:
`EUFY_EXPERIMENTAL_STANDALONE=true`) lets a standalone Wall Light Cam S100
`T84A1`, Indoor Cam 2K `T8400`, Indoor Cam 2K Pan & Tilt `T8410`, Indoor Cam
Pan&Tilt 2K `T8410C`, Indoor Cam C210 `T8419`, Indoor Cam C220 `T8W11C` or
Floodlight Cam 2K `T8424` try its own local session. The T8410 needs bridge
0.8.35 or newer, the T8410C bridge 0.8.38 or newer, the T8424 bridge 0.8.40 or
newer, the T8419 bridge 0.8.50 or newer
([issue #319](https://github.com/keesmod/ha-eufy-cam/issues/319), reported
working without details), the T8400 bridge 0.8.53 or newer
([issue #352](https://github.com/keesmod/ha-eufy-cam/issues/352), reported
working for snapshot and live view) and the T8W11C bridge 0.8.56 or newer
([issue #403](https://github.com/keesmod/ha-eufy-cam/issues/403), not yet
confirmed on hardware). The option is off by default. Only these seven models
are included, and no other camera or HomeBase changes. Update the integration
to 0.8.43 or newer before turning it on. See [pan and tilt steps](#pan-and-tilt-steps)
for the four models that also get directional buttons with this option.

Any other standalone camera that the bundled library keeps at
`standalone_transport_unverified` stays there with the option on, because the
library admits only these models to the experimental route. So does a
standalone `T8410C` on bridge 0.8.36 or 0.8.37, whose client 0.29.2 admits
only the T84A1 and T8410. So does a standalone `T8400` before bridge 0.8.53.
From bridge 0.8.37 the app log names its model in a
line beginning with `Eufy experimental standalone:`, and from integration 0.8.46
**Download diagnostics** explains it under `standalone_admission`. That is not
a failed connection attempt. The bridge makes no attempt for such a camera. Two
other cases get neither, with the option on or off. A camera whose model the
library supports only behind a HomeBase, found without one, appears as an
`invalid_device_relationship` issue row. A camera whose model/type pair the
library does not recognize, including a known model code reported with another
type and an [unlisted variant](COMPATIBILITY.md#unlisted-model-variants)
without a HomeBase 3, appears as an `unsupported_device` issue row with its model
code and type
in the `Eufy discovery:` report and in **Download diagnostics**, and as an
`Eufy backend: unsupported_device` line.

With the option on, the bridge connects to each admitted camera at every
discovery, normally at startup, over the same local lookup and command key it
uses for a HomeBase. From bridge 0.8.40 with client 0.30.2, an admitted camera
that answers the key request with a successful result and no key gets its
commands without encryption, so they cross your LAN readable, including the
account ID they carry, see
[key setup fields](DISCOVERY_DIAGNOSTICS.md#key-setup-fields-of-a-connection-attempt).
Each camera that does not answer adds up to 20 seconds to startup. The camera's
snapshot and live view are offered as experimental features and work only if
that session works. From bridge 0.8.39 with client
0.30.1 its recordings show as not available, see below. On
[issue #152](https://github.com/keesmod/ha-eufy-cam/issues/152), live video was
reported working on two standalone T8410s, with firmware 2.3.2.4 and 2.3.1.6.
The camera on 2.3.1.6 first ended its connection at the lookup in several runs,
so a failure is still possible and useful evidence. In a report on 2026-10-16
it ended the same way, with lookup replies only from other devices in the
account, while it was unpowered. Whether it was unpowered in the earlier runs
is not known. The same report had a snapshot and live video working on a
standalone T8410C with firmware 3.3.4.4, another firmware line than the T8410
([issue #168](https://github.com/keesmod/ha-eufy-cam/issues/168),
[report](https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780)).
On 2026-10-17 a standalone T84A1 with firmware 1.1.0.4 was reported with a
snapshot and live video with audio working
([report](https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6236984885)).
On 2026-10-27 a standalone T8424 with firmware 2.1.1.5 was reported with a
snapshot and live video with audio working on bridge 0.8.40, without command
encryption
([report](https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6436025222)).
On 2026-12-04 another owner wrote that a standalone T8400 and a standalone
T8410 work, without firmware or versions
([report](https://github.com/keesmod/ha-eufy-cam/issues/352#issuecomment-7401950253)).
For both cameras that counts as snapshot and live view working.
These results are reported, not independently reproduced.
Recordings that would need a cloud key cannot be downloaded. From bridge 0.8.39
with client 0.30.1 a standalone T84A1 delivers motion and person events, see
[standalone T84A1 events](#standalone-t84a1-events). The T8400, T8410, T8410C,
T8419, T8W11C and T8424 still have no events, and guard mode and alarm state
are not part of this route for any of the seven.

Recordings on a standalone camera are not confirmed to work. On 2026-10-15 the
issue #152 reporter's standalone T8410 on firmware 2.3.2.4 showed live view,
but "Show recordings" failed with "The HomeBase connection is unavailable. Try
again shortly." The cause was not known at the time. From integration 0.8.48
the dialog says "Recordings are unavailable for this camera right now. Try
again shortly." instead. Bridge 0.8.39-beta.1 recorded each list, calendar and
download on a standalone camera and each failed thumbnail as a
`recording_query` record that says how far it got and what the camera
answered, and integration 0.8.48-beta.1 kept these records in **Download
diagnostics**, see [failed recordings](DISCOVERY_DIAGNOSTICS.md#failed-recordings).
A download refused because it would need a cloud key showed
`recording_cipher_unavailable` as the `cause` of its playback attempt.

On 2026-10-16 the same reporter opened the recordings of three standalone
cameras with integration 0.8.48-beta.1, bridge 0.8.39-beta.1 and client
0.30.1-beta.1, with every live view closed
([report](https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780)).
Both T8410s, on firmware 2.3.2.4 and 2.3.1.6 with a microSD card, acknowledged
the list query with `ack_code=0` but never answered it. Each such attempt ended
with `device_request_timeout` after about 16 seconds, twice per camera. The
T8410C on firmware 3.3.4.4, which has no microSD card, answered after about a
second and rejected the list with `history_rejected` and `result_code=-1100`,
twice. In the Eufy app the T8410s show only a continuous timeline and no
separate event clips, and the T8410C shows no recordings. Reported, not
independently reproduced. Recording playback on a standalone T8410 therefore
does not work with the list query 10006 that bridge 0.8.38 sent.

One reading is that a standalone T8410 on firmware 2.3.x accepts the database
query 10006 that the list sent but does not answer it. That fits the public
analog
[bropat/eufy-security-client#963](https://github.com/bropat/eufy-security-client/issues/963),
where a standalone E30 never answered 10006, and the camera's continuous-only
recording. Which request the camera answers for its continuous timeline is not
known. The reporter reads the T8410C's -1100 as the result of missing storage.
Neither reading is proven.

From integration 0.8.48 with bridge 0.8.39 and client 0.30.1
([issue #175](https://github.com/keesmod/ha-eufy-cam/issues/175)), the
recordings of a standalone T84A1, T8400, T8410, T8410C, T8419, T8W11C or T8424 on the experimental route
show as not available, with reason `standalone_recordings_unverified`. From
integration 0.8.62 the camera card hides its Recordings button for such a camera
([issue #352](https://github.com/keesmod/ha-eufy-cam/issues/352)). Integration
0.8.48 to 0.8.61 disables the button and shows "Recordings: not available on the
standalone camera connection", in Dutch "Opnames: niet beschikbaar via de
standalone cameraverbinding". Opening the recordings no longer waits about 15
seconds before it fails, because the bridge refuses each list, calendar,
thumbnail and download before any request reaches the camera. The events card
leaves such a camera out. Snapshot and live view stay available, and HomeBase
cameras and their recordings are unchanged. With integration 0.8.47 the card
shows the generic "Recordings: unavailable for this camera connection"
instead. In **Download diagnostics** and on the `Eufy discovery:` log line, the
camera's device row has `media.recordings` with `available=false`,
`status=unsupported` and `reason=standalone_recordings_unverified`, and no
`recording_query` record appears for the camera when you open its recordings.
Only the opt-in
[standalone recording probe](#standalone-recording-probe) adds one, with
`query=probe`.

No known request lists and plays the recordings of a standalone T8410, so the
client sends none when you open the recordings. The candidates, strongest
first:

1. The database query 10017 in the shape the Eufy app sends it, with start
   time `0` and no device filter. A public report describes an iPhone app
   capture on a standalone T86P2 that answered it with rows, while the same
   camera acknowledged 10006 without answering, like the T8410s
   ([peakwellnv/eufy-bridge](https://github.com/peakwellnv/eufy-bridge/blob/4c21849/docs/RECORDINGS_RESEARCH.md),
   a public report from a repository without a licence, so nothing is copied
   from it). A variant with the camera's own serial as device filter is
   claimed to work on the standalone T8171 and T817L
   ([mscodemonkey/eufy-mega-security](https://github.com/mscodemonkey/eufy-mega-security/tree/603e668),
   `first-party-ppcs.ts`, hardware claim). The app's model descriptions
   declare 10017 for models without an event list command, and the T8410
   description lacks that command
   ([alaraun/python-eufy-home-security](https://github.com/alaraun/python-eufy-home-security/tree/a729675),
   `commands.md`, an app declaration from decompilation, not a hardware
   result). A standalone E30 answered 10017 while it stayed silent on 10006
   ([#963](https://github.com/bropat/eufy-security-client/issues/963),
   reported). None of these public sources covers a T84xx camera. Because the
   reporter's T8410s keep no event clips, an empty list was expected. The
   reported T84xx results, one listed record among them, are under
   [standalone recording probe](#standalone-recording-probe). A list would
   not play either, because no evidenced decryption path exists for a
   standalone camera's recordings. From bridge 0.8.39 the opt-in
   [standalone recording probe](#standalone-recording-probe) sends this
   request once per camera at login, so a tester can report how a camera
   answers it.
2. The count-by-date query 10008 and the latest-info query 10013 have public
   answers from standalone cameras, but they list and play nothing. They are
   diagnostic only.
3. The continuous range query 1700 with 6000, and 6001 for playback, fits a
   continuous timeline. Its only evidence is a HomeBase 3 T8030 with a T8600
   ([ferryhe/eufy-agent-hub](https://github.com/ferryhe/eufy-agent-hub),
   reported). Nothing covers a standalone or T84xx camera.
4. Variants of 10006, with the camera's own serial as device filter, channel
   255 or extra fields, have HomeBase-only evidence. 10006 stays silent on the
   standalone T86P2 and E30.
5. The commands 1041, 1042, 1025 and 1026 are rejected. No public request
   body, reply or capture exists for them, only their names, and neighbouring
   command numbers delete a recording or format the microSD card.

To test it, update the app and the integration, set `experimental_standalone`
to true in the app's configuration, restart the app, wait for the startup
result, try a snapshot and live view, then use **Download diagnostics** as
described in [discovery diagnostics](DISCOVERY_DIAGNOSTICS.md#experimental-standalone-cameras).
Turn the option off again to return to the previous behavior.

### Standalone T84A1 events

From bridge 0.8.39 with client 0.30.1
([issue #185](https://github.com/keesmod/ha-eufy-cam/issues/185)), a standalone
Wall Light Cam S100 `T84A1` on the experimental route fires its event entity
and the `eufy_viewer_event` automation event for motion and person, as a
camera behind a HomeBase does, see [camera events](NOTIFICATIONS.md). It needs
no other option than `experimental_standalone`. Integration 0.8.48 is not
needed for the events, only for the push counts in **Download diagnostics**.

- The client admits a push only when its device and station serial both name
  the camera, its type is 151 and its event code is 3101 (motion) or 3102
  (person). It refuses every other push, including guard mode, alarm, microSD
  and pushes it cannot decode.
- A standalone camera gets no guard mode, alarm or microSD state, and its
  person events have `recognition: unidentified` without a name.
- An event opens no camera connection and loads no image. It brings no new
  event image, and it does not refresh the camera's snapshot. Use **Refresh
  snapshot** or live view for a new picture.
- A standalone `T8400`, `T8410`, `T8410C`, `T8419`, `T8W11C` or `T8424` has no events. Its pushes are
  refused and counted with `events_not_enabled`.
- HomeBase cameras and their events are unchanged.

This is experimental. Its tests use synthetic pushes, and no standalone T84A1
push has been captured yet, so the result on hardware is pending. To report
it, turn on `experimental_standalone`, trigger motion and a person in front of
the camera, check that the Eufy app shows the event and whether Home Assistant
shows the matching event on that camera and on no other camera, then take
**Download diagnostics** and read
`support.standalone_pushes` as described in
[standalone push counts](DISCOVERY_DIAGNOSTICS.md#standalone-push-counts).

### Standalone recording probe

From bridge 0.8.39 with client 0.30.1, the app option
`standalone_recording_probe: true` (Docker:
`EUFY_STANDALONE_RECORDING_PROBE=true`) sends the first candidate above, the
database query 10017 in the shape the Eufy app sends it, to each experimental
standalone camera
([issue #178](https://github.com/keesmod/ha-eufy-cam/issues/178)). It is a
diagnostic that is off by default, and it needs `experimental_standalone` on
as well. With only the probe option on, the bridge logs a note at startup and
probes nothing. The option stays in stable releases as a documented
diagnostic, off by default.

What it sends and when:

- One read-only request per camera, right after the camera's connection in
  the login discovery. That discovery runs when the bridge starts or restores
  its saved session, and when you log in with credentials. A camera whose
  connection failed is not probed. A discovery after a cloud reconnect sends
  no probe, so a camera that was offline at startup is probed at the next
  restart. A login that is retried after a failure probes again.
- The request asks for the newest 20 records of today on channel 0, with start
  time `0` and no device filter. Today is the local date of the bridge host,
  which depends on the time zone of the app or Docker container. Clips from
  earlier days are not requested.
- It only reads. It downloads and deletes nothing, and the integration gets
  no recordings from it. It sends nothing to a HomeBase or to a camera behind
  a HomeBase. All other requests and their payloads are unchanged. Recordings
  on the standalone cards stay "not available" with the option on or off.

What it costs:

- The bridge reports ready only after its login discovery, so each standalone
  camera adds up to about 15 seconds after its connection to startup. Home
  Assistant shows the integration as connecting until then. In a setup that
  also has a HomeBase, its cameras wait too.
- Turn the option off before you enter your Eufy credentials again in Home
  Assistant, for example to reauthenticate. That login waits for the
  discovery, and Home Assistant gives up after about a minute with "Cannot
  communicate with the bridge" while the bridge still finishes.
- When a camera does not answer within 15 seconds, its session is closed, as
  after any timed-out query. Live view connects again when you open it.
  Opening the snapshot does not connect, so it keeps its last picture, if any,
  until a live view replaces it. The app log then shows a `station_connection`
  line with `"phase":"observation"` and `"status":"disconnected"` just before
  the probe line, and the camera's device row in that report shows
  `"owner_status":"disconnected"`. The assessment in **Download diagnostics**
  then lists a `standalone_connection` finding saying that the camera connected
  and its session later closed. That is the probe's close, not a connection
  fault. An answer, also a rejection, keeps the session open.

Each probed camera leaves one `recording_query` line with `"query":"probe"` in
the app log, and the discovery `summary` line has
`"standalone_recording_probe":true`. How to collect and read them is in
[discovery diagnostics](DISCOVERY_DIAGNOSTICS.md#standalone-recording-probe).
Integration 0.8.48 or newer keeps both in **Download diagnostics**.
Integration 0.8.48 betas from before the probe replace the record's `query`
with `null`
and drop the summary field, and integration 0.8.47 drops the record. The app
log shows both in full with any integration.

On 2026-10-23 the issue #152 reporter ran the probe with bridge 0.8.39 on
three standalone cameras ([report](https://github.com/keesmod/ha-eufy-cam/issues/178#issuecomment-6372936541)).
The T8410 with firmware 2.3.2.4 answered with an empty page for that day. The
T8410 with firmware 2.3.1.6, which has a microSD card, and the T8410C without
one rejected it with `result_code=-1100`. In an earlier beta run on
2026-10-19 one of the two T8410s listed one record of its own for that day.
So both T8410s answer this query, where neither answered the list query
10006. One record in three quoted T8410 probes over two runs, with an empty
page and a rejection in the others, is too little evidence to open
recordings, and the client has no playback path for a standalone camera's
records. Their recordings stay not available. Reported, not independently
reproduced. The readings are in the
[model matrix](https://github.com/keesmod/eufy-mega-client/blob/main/docs/MODEL_MATRIX.md#reported-standalone-recording-probe-results-2026-10-23).

## Recovery and maintenance

- Use the integration's **Reconfigure** action when the bridge address or token changes. Its stable bridge ID must match.
- Complete the HA **Reauthenticate** flow if the Eufy account or bridge token requires attention.
- During startup, Home Assistant waits for the bridge to restore its saved Eufy session. Temporary network failures during initialization are retried automatically, they do not require entering your credentials again.
- When the Eufy cloud no longer accepts the saved session, for example after it ended that session early, the bridge signs in once with the saved account. From bridge 0.8.60 this happens at startup and while it runs ([#417](https://github.com/keesmod/ha-eufy-cam/issues/417)). If the cloud refuses that new session too, or rejects the saved password, Home Assistant asks you to reauthenticate instead of staying at "connecting". A refused new session shows in the app log as a `connection` line with `"phase":"authentication"` and `"outcome":"session_refused"`.
- On bridge connection loss, entities become unavailable and all live viewers end. The local push socket reconnects with bounded backoff, media never automatically restarts.
- If a camera does not confirm stopping, the bridge makes at most three stop attempts. Once all viewers and pending starts have left, it makes one attempt to close the HomeBase connection and waits for confirmation before allowing playback again. A failed recovery keeps the affected session blocked. If the recording dialog says the previous live session is still stopping, wait about ten seconds and load the date again. Persistent failures require checking the bridge state, they do not trigger a polling or restart loop.
- A camera removed from Eufy becomes unavailable in HA, its registry entry is preserved so reappearance keeps IDs. Remove obsolete devices through HA's normal UI.
- Snapshot age is normal when there has been no new event. This integration does not wake a camera by itself to make an old snapshot look fresh. Press the camera's **Refresh snapshot** button for a new one, see [snapshot limits](#honest-snapshot-and-streaming-limits).

## Dependencies

| Component | Runtime requirements |
|---|---|
| Integration | Home Assistant ≥ 2026.9.0, built-in `camera`, `http`, `lovelace`, `web_rtc`, `websocket_api`, `go2rtc-client` 0.4.0 or newer (installed automatically), HA-managed `go2rtc` for WebRTC |
| Card | Bundled JavaScript, Home Assistant frontend and a modern browser, no separate frontend runtime package |
| Bridge | Node.js 24, FFmpeg, tini, and Fraunhofer FDK AAC (Debian non-free `libfdk-aac2`) with the bridge's `eufy-eld-decode` helper for AAC-ELD recording and live audio, all included in the app/container. The FDK AAC licence grants no patent licence. |
| Bridge libraries | `@keesmod/eufy-mega-client` from its checksum-pinned GitHub release and `ws`. The release notes name the bundled client version. Mega retains MIT and Apache-2.0 attribution. Dependencies are pinned by `bridge/package-lock.json`. |
| External services | Eufy account with camera access, Eufy cloud/push connectivity and local connectivity to camera/HomeBase |

No MQTT, separately installed RTSP server, existing Eufy integration or `eufy-security-ws` app is required. WebRTC uses HA's managed go2rtc and its FFmpeg audio conversion. Upgrade the bridge and integration together for the new transport. A dedicated shared Eufy account is recommended for ongoing use. Simultaneous operation with another Eufy client using the same account has only been briefly observed, not long-term validated. TypeScript, Playwright and Python test tools are development-only dependencies.

Maintainers use the [validated release flow](RELEASING.md) for both repositories. HACS updates the integration, the app store or Docker updates the bridge. A library release reaches HA only after a separately tested bridge release.

See [architecture and safety](ARCHITECTURE.md), [bridge protocol](PROTOCOL.md), [development](DEVELOPMENT.md) and [validation](VALIDATION.md).

## Existing HomeBase recordings

Previous release hardware evidence covers HomeBase 3 T8030 firmware 3.8.6.0 through Mega 0.10.0. The later 0.8.0 acceptance is recorded in [camera #31](https://github.com/keesmod/ha-eufy-cam/issues/31). The bridge uses the working calendar query `10006` with an empty device filter and `[selected day, next day]`, then filters returned records to the authorized camera. HomeBase 3 does not use the [HomeBase 2 preview query](#homebase-2-diagnostics). Only device-returned paths can be downloaded, the browser receives opaque expiring IDs.

The bridge expands the existing query limit to retrieve the selected day on the tested HB3 firmware. Ambiguous boundaries, inconsistent responses and the final safety ceiling are reported as errors instead of silent truncation. From bridge 0.8.55 a HomeBase 3 day that stays capped at 100 rows is read page by page instead ([issue #380](https://github.com/keesmod/ha-eufy-cam/issues/380)). Firmware-wide pagination and bulk retention/export completeness are not claimed. One query or download runs at a time, close live viewers before loading recordings. The recording operation remains bounded to 60 seconds. Compressed downloads retain the client's 32 MiB limit. Converted output and HA playback use separate storage allowances described in [recording storage](RECORDING_STORAGE.md). No permanent video archive is kept. Failed requests require an explicit retry. See [recording protocol and live evidence](RECORDINGS_PROBE_2026-09-06.md).

### Live-stream diagnostics

In the bridge app configuration, enable `diagnostics: true`, save and restart
that app. The option defaults to false and older saved configurations may omit
it. Reproduce one live-view attempt and copy the lines containing
`"diagnostic":"live"` from the app logs. Disable the option and restart after
collecting the evidence. It applies to the Mega backend.

For Docker, set `EUFY_DIAGNOSTICS=true` and recreate the bridge container with
its existing data volume. Remove it or set it to `false` afterward.

From bridge 0.8.20 the live WebRTC encoder is bounded at 4 Mbit/s. Change it
with the optional app option `live_max_bitrate` (Docker: `EUFY_LIVE_MAX_BITRATE`),
for example `2500k` for a weaker WiFi viewer or `8M` for a wired one. Values
between `200k` and `50M` are accepted. Other values stop the bridge at startup.
The cap applies at the camera's announced frame rate, so a HomeBase that delivers
more frames than it announces uses proportionally more. Live audio no longer
depends on the camera sending audio within three seconds: it is delivered on its
own route whenever it starts, so there is nothing to configure for it.

Each attempt has a temporary number and elapsed milliseconds. `video_input`
and `audio_input` mean input bytes arrived, not that decoding succeeded.
`jpeg_frame` and `media_output` identify output from the two encoders.
`media_reader` means a client requested the media stream, not that it played.
`frame_ack` means the viewer acknowledged a delivered frame. `viewer_timeout`
means that acknowledgement deadline expired. `snapshot_refresh` means a
**Refresh snapshot** press attached to that live session. `video_catch_up`
means the bridge skipped to a key frame because the live encoders had fallen
more than two seconds behind the camera. `camera_timeout`
means the camera frame deadline or the maximum viewing duration expired (120 s, the
configured `live_max_seconds_mains` for a camera without a battery value, or a listed
camera's own value from `live_max_seconds_cameras`), so a
session that reaches the cap ends with `camera_timeout`, `stream_failure` and
`session_end` by design. `stream_failure` is a general termination category. Encoder error, exit, invalid-data and
decode-error categories narrow the failure without exposing raw FFmpeg text.

Diagnostics emit each category once per attempt and never include device
identifiers, tokens, addresses, media grants, images or raw SDK/encoder errors.
Attempt numbers reset when the app restarts. Ordinary logs from other components
are outside this filter, so review any additional logs before sharing them.
This option does not change timeouts, keep cameras awake or enable SDK debug.

### Automatic live-video fallback

When WebRTC signaling, connection or playback fails, the viewer switches once
to live JPEG through the existing authenticated HA connection. The live view
shows **Live video without sound** (below the camera name for an inline card)
and hides its audio button. WebRTC is kept
when it works. The next explicit opening can try WebRTC again.

The bridge initiates fallback five seconds before the initial viewer deadline
(normally after 15 seconds for a new stream, or five seconds when joining an
existing stream), or six seconds without a subsequent playback acknowledgement.
These thresholds leave room to display JPEG within the existing 20/10-second
viewer deadlines. Switching
never extends those deadlines, starts another camera or resets the
maximum session lifetime. Hidden or disconnected viewers still expire.

Each viewer switches independently. Other viewers can continue using WebRTC.
HA logs a fixed fallback reason, and optional bridge diagnostics add matching
`fallback_*` categories. No raw ICE candidates, upstream error text or tokens
are logged. This does not add audio to JPEG or change network-provider terms.
Upgrade the integration and bridge together for this protocol capability.
