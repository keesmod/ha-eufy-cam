# Camera events and recognized people

Integration and bridge 0.5.0 add one event entity per camera and the
`eufy_viewer_event` Home Assistant automation event. Update the bridge first,
update the integration, and restart Home Assistant. The push connection is shown
separately by a diagnostic binary sensor.

One camera detection produces one actionable event. The bridge combines Eufy's
parallel push formats and the SDK's derived detector callbacks for 500 ms before
publishing. For example, a recognized person does not also fire a generic motion
event or duplicate metadata notifications. Distinct cameras and separate upstream
event identities stay separate.

## Event fields

| Field | Meaning |
| --- | --- |
| `event_type` | `person`, `ring`, `motion`, or another supported type below |
| `device_name` | Device name from the bridge inventory |
| `serial` | Device serial, usable as a stable automation filter |
| `person_name` | Eufy's recognized name, such as `Peter`, otherwise `null` |
| `recognition` | `known`, `unknown`, `unidentified`, or `not_applicable` |
| `received_at` | UTC time the bridge first received this occurrence |
| `occurred_at` | UTC detection time reported by Eufy, otherwise `null` |
| `id` | Bridge event ID used for delivery deduplication |
| `config_entry_id` | Integration entry which owns the event |
| `source` | `push`, or `device` for a detector-only fallback |
| `eufy_event_type` | Optional original Eufy event code for troubleshooting |

`known` means Eufy recognized a person. The name is included when Eufy supplies
it. `unknown` means Eufy explicitly reported a stranger. `unidentified` means only
person detection was supplied; it does not assert that the person is a stranger.
Names such as the SDK's `Unknown` placeholder are represented as `null`.

Person names are available in HA events, entity attributes and recorder history,
and the [Eufy Events card](USAGE.md#detection-types) shows them on recordings.
Credentials, account details, PINs, verification codes, raw message text and signed
image URLs are excluded. This integration does not perform face recognition;
it forwards Eufy's result.

## Automate a recognized person

In Developer Tools > Events, listen to `eufy_viewer_event`, then walk past a
camera to identify its serial and the exact recognition name from Eufy.

```yaml
alias: Eufy recognizes Peter
triggers:
  - trigger: event
    event_type: eufy_viewer_event
    event_data:
      event_type: person
      serial: REPLACE_WITH_FRONT_CAMERA_SERIAL
      recognition: known
      person_name: Peter
conditions: []
actions:
  - action: persistent_notification.create
    data:
      title: Person recognized
      message: "{{ trigger.event.data.person_name }} was detected by {{ trigger.event.data.device_name }}."
mode: queued
```

For all people, remove the `recognition` and `person_name` filters. For explicitly
unknown people use `recognition: unknown`. For the doorbell use `event_type: ring`
and its serial. No additional `notification` or `motion` action is necessary for
the same recognized-person occurrence.

Camera event entities show the most recent event with translated event-type
labels. Use the event bus trigger above to avoid triggering on unavailable or
restored entity states.

Other types include `vehicle`, `pet`, `crying`, `sound`, `package_delivered`,
`package_taken`, `package_stranded`, `loitering`, `radar_motion`, `dog`, `dog_lick`
and `dog_poop`. Unclassified device/HomeBase alerts use `notification` with the
Eufy code. Models and security-mode settings determine available event types.
Account-only notifications without a known device are excluded.

## A detection as a binary sensor

The integration delivers detections as events, not as binary sensors
([issue #432](https://github.com/keesmod/ha-eufy-cam/issues/432)). A
[trigger-based template binary sensor](https://www.home-assistant.io/integrations/template/)
turns an event into one. This example in `configuration.yaml` turns on when a
camera detects a person and turns off 30 seconds later:

```yaml
template:
  - triggers:
      - trigger: event
        event_type: eufy_viewer_event
        event_data:
          event_type: person
          serial: REPLACE_WITH_CAMERA_SERIAL
    binary_sensor:
      - name: Front door person
        device_class: occupancy
        state: "true"
        auto_off: "00:00:30"
```

Add one sensor per camera and type, such as `pet`, `vehicle` or `motion`. One
detection fires one event with its most specific type, so a person does not
turn on a `motion` sensor. Remove the `event_type` line for a sensor that turns
on at any event of the camera. A new event within the 30 seconds starts them
again. Restart Home Assistant or reload **Template entities** in **Developer
tools** > **YAML** after the change.

## Open the recording from a phone alert

From integration 0.8.68 the [Eufy Events card](USAGE.md#events-timeline)
opens the recording of one moment from a link and plays it
([issue #432](https://github.com/keesmod/ha-eufy-cam/issues/432)). Put the card
on a dashboard view and add two parameters to the address of that view:

| Parameter | Value |
| --- | --- |
| `eufy_play` | The `serial` of the event, or the camera entity, such as `camera.driveway` |
| `eufy_at` | The moment, such as the `occurred_at` of the event, as an ISO 8601 time with `Z` or an offset |

This automation sends a phone alert with a **View recording** button when a
camera detects a person. Replace the view address, the serial and the phone's
notify action:

```yaml
alias: Person on the driveway
triggers:
  - trigger: event
    event_type: eufy_viewer_event
    event_data:
      event_type: person
      serial: REPLACE_WITH_CAMERA_SERIAL
actions:
  - variables:
      at: "{{ trigger.event.data.occurred_at or trigger.event.data.received_at }}"
  - action: notify.mobile_app_REPLACE_WITH_PHONE
    data:
      title: Person on the driveway
      message: "{{ trigger.event.data.device_name }} detected a person."
      data:
        actions:
          - action: URI
            title: View recording
            uri: "/dashboard-cameras/events?eufy_play={{ trigger.event.data.serial }}&eufy_at={{ at | urlencode }}"
mode: queued
```

The button opens the view. The card ticks that camera, shows the day of the
moment with all types, and plays the newest recording of the camera that
started at most 2 seconds after the moment and did not end more than 2 seconds
before it. A moment in the first 5 minutes of a day also finds a recording that
started the day before. A moment in the last minute of a day does not find a
recording that started after midnight.
**Previous** and **Next** then step through the recordings of that camera on
that day, and the previews of the day load when the player closes. The card
reads the moment in Home Assistant's time zone, which must match the
HomeBase's. Each camera entity also has the `serial` attribute from integration
0.8.68.

A recording that the camera is still making is not on the HomeBase yet. The
player then shows "Waiting for the recording to finish…", and the card asks the
HomeBase again every 15 seconds, until 5 minutes after the moment, or after now
for a moment still to come. A recording that ended earlier counts as the one
before, so the card keeps waiting. The wait ends early once the camera has a
later recording on the HomeBase, because a camera records one clip at a time.
After the wait, and for an older link, the moment may come up to 30 seconds
after the recording ended, the same rule that gives a recording its
[detection type](USAGE.md#detection-types). That way the link plays the
recording that the card labels with the alert. Without such a recording, the
card plays the nearest recording of the camera that starts at most 60 seconds
after the moment or ended at most 60 seconds before it. That helps when the
moment comes from another sensor, a few seconds before the camera starts
recording. Without a recording that near, the player shows "No recording of
this camera at that moment." with the day of the moment under it. Closing the
player stops the wait. The link loads the day like **Show recordings**, so it
needs the HomeBase free of live view.

A phone app that opens the link from an alert may refuse to start a recording
with sound before a tap. The player then starts it muted, says "Playing without
sound." and shows **Enable sound** in its top bar. A tap turns the sound on. The
next recording tries sound first again.

On 2026-12-11 the owner of a Floodlight Cam E340 `T8425`, a Video Doorbell
E340 `T8214` and an Indoor Cam C220 `T8W11C` on a HomeBase 3
[reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7636803358)
that **View recording** opened and played the right recording on all three in
the Home Assistant Android app, with integration 0.8.68-beta.2 and bridge
0.8.59-beta.1. On the `T8425` the card waited about 19 seconds for a recording
the camera was still making. On the `T8W11C`, whose event entity did not fire then,
only a time inside the recording played it, which led to the nearest recording
above. The app needed a tap to play with sound. Reported, not independently
reproduced. On 2026-12-12, with integration 0.8.68-beta.4 and bridge
0.8.59-beta.2, the same owner
[reported](https://github.com/keesmod/ha-eufy-cam/issues/432#issuecomment-7659805171)
that a `T8W11C` link 10 seconds before a recording played that recording
after about 5 seconds of loading, without a wait, and that a link about 4
minutes after a recording, with no later recording yet, showed "Waiting for the
recording to finish…". In the Home Assistant Android app the recording started
muted with "Playing without sound." and **Enable sound**, and one tap gave
sound. Reported, not independently reproduced.

The card removes both parameters from the address when it opens the player, so
a reload does not open the recording again. The first Events card on the view
that shows the camera takes the link. The Recordings dialog of the camera card
ignores it. A link whose time is missing or not valid opens nothing, and the
card shows "This recording link has no valid time." until it loads a day.

## Detection history

From integration 0.8.75, open **Developer tools** → **Actions** and run
**Eufy Security Viewer → Get detection history**. Choose one or more cameras
and an optional date. The default is today in Home Assistant's time zone.
The HomeBase should use the same time zone.

```yaml
action: eufy_viewer.get_detection_history
data:
  entity_id:
    - camera.front_door
    - camera.driveway
  date: "2026-12-03"
```

The response has `source: history`, the selected `date` and a `cameras` map
keyed by entity ID. Times are UTC. A missing observation returns `null`.

| Field per camera | Meaning |
| --- | --- |
| `last_recording` | Latest start of a listed recording, even with alerts off. |
| `last_unclassified` | Latest start without a visible matching type, doorbell press or [linked event](USAGE.md#linked-events) marker. |
| `last_motion`, `last_person`, `last_vehicle` | Latest event of that type in HA Recorder, even without a clip. A stranger counts as a person. Motion means an explicit motion event. |
| `recorder_read` | The event entity was readable and the history query succeeded. Recorder exclusions and retention still apply. |
| `recordings_complete` | False for a HomeBase 2 first page or when a start cannot be dated reliably, including an ambiguous clock change. Those ambiguous times are skipped. |

The action needs camera read access. Detection times also need read access to
the camera's event entity. They use `occurred_at` when available, otherwise the
event entity's timestamp. The query reads 15 minutes either side of local
midnight to allow for delayed delivery. Longer delays across midnight can
still miss the selected day. A silent recording alone cannot establish what
the camera detected. Duplicate rows with the same camera, time window
and doorbell mark count once.

The action never updates an event entity, fires `eufy_viewer_event` or triggers
an alarm. Keep live alerts on the [event trigger](#automate-a-recognized-person).

### Optional dashboard sensor

This example in `configuration.yaml` checks every 15 minutes. It keeps the
newest recording time across days. An extra check at 00:17 picks up clips
that finished after midnight and delayed events from yesterday.
Replace `camera.front_door` in both places. For a person timestamp, use
`last_person` in place of `last_recording`. Add further sensors to the same
block so they share the query.

```yaml
template:
  - triggers:
      - trigger: time_pattern
        minutes: "/15"
      - trigger: time
        at: "00:17:00"
        id: yesterday
    actions:
      - action: eufy_viewer.get_detection_history
        data:
          entity_id: camera.front_door
          date: >-
            {{ (trigger.now.date() - timedelta(days=1 if trigger.id == 'yesterday' else 0)).isoformat() }}
        response_variable: history
    sensor:
      - name: Front door last recording
        device_class: timestamp
        state: >-
          {% set new = history.cameras['camera.front_door'].last_recording %}
          {% set old = this.state if this is defined else none %}
          {{ new if as_timestamp(new, 0) > as_timestamp(old, 0)
             else as_datetime(old, none) }}
```

No periodic requests run unless you configure them. Group up to 100 cameras
in one call. Each bridge accepts one history action per minute, including
failed attempts. A busy bridge can refuse the query during live view or
playback. Let the next interval try again. A template sensor has its own
access permissions, so share it only with people allowed to see the activity.

## All alerts in HA, selected notifications on the phone

Keep Eufy push enabled for the desired cameras in every relevant security mode.
A camera set to record only, without notification, in the HomeBase's current
mode sends no push. The bridge can also forward device callbacks, but
`source: device` does not prove a separate local feed. On the T8410C with
HomeBase 3 there is no verified independent live feed for motion, person
or vehicle detections with Eufy alerts off. See
[camera events that never arrive](DISCOVERY_DIAGNOSTICS.md#camera-events-that-never-arrive).
The dedicated HA account needs shared access. Camera notification settings and
snooze can affect HA's source messages too. Independent Eufy filters per account
have not been established.

Use HA Companion notifications to apply phone-specific rules: for example, always
notify for `ring`, and only notify for `person` when the intended person or
household is away. Choose the correct presence entity and phone service yourself;
the integration does not install personal notification rules automatically.

After testing delivery, Eufy app notifications can be suppressed in the phone's
OS settings to avoid duplicate phone alerts. This may also affect the native
Eufy doorbell call notification; HA notification handling does not implement
Eufy's two-way calling UI.

## Connection and delivery limits

Receiving events does not start camera streams or poll cameras. The push sensor
reports SDK push registration separately from cloud login. A connected socket
still needs a real detection test to prove delivery for an account.

The bridge uses bounded five-minute in-memory upstream identity deduplication.
Companion formats without a common identity are correlated within 500 ms when
their device/type and occurrence timestamps agree. Late companions with no shared
identity cannot always be recognized. Separate IDs in the same format are never
merged just because they arrive close together.

The SDK-only fallback merges detector flags within 500 ms and ignores reset
callbacks. Its property-state model may coalesce repeat detections; upstream push
messages retain separate occurrence identities when available. No event backlog
is replayed on reconnect. Events during an outage may be missed; this is not a
guaranteed alarm channel.

A saved v6 session can be rejected by Eufy even before its recorded expiry. The
initial live test needed a fresh session before push registration worked. This
feature reports connectivity; it does not claim to fix upstream authentication
recovery for every account.

## HomeBase accessories

From bridge 0.8.44 with client 0.31.0, an Entry Sensor `T8900` on a HomeBase 3
updates its opening sensor from the HomeBase's local session and from the Eufy
door sensor push ([issue #275](https://github.com/keesmod/ha-eufy-cam/issues/275)).
It is not an event entity and creates no notification of its own. Use the
opening sensor's state changes in an automation instead.

Eufy sends the door sensor push only while the Eufy app's notifications for that
sensor are on. If the HomeBase does not report the contact over its local
session, turning those notifications off leaves the sensor unknown or at its
last value. The phone's own notification settings can still silence the Eufy
app. Whether a HomeBase 3 on your firmware reports the contact locally shows in
the [accessory counts](DISCOVERY_DIAGNOSTICS.md#homebase-accessories). Neither
route is confirmed on hardware yet. The keypad and the doorbell chime send no
events to Home Assistant.

