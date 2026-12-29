# Eufy Security Viewer

View snapshots, watch live video with optional sound, and browse existing
HomeBase recordings in Home Assistant, for Eufy cameras connected to a
HomeBase 3 (T8030) or [selected HomeBase 2 setups](docs/COMPATIBILITY.md#homebase-stations) (T8010).
This is an independent project, not affiliated with Eufy or
Anker.

[Install](#installation) · [Upgrade](#upgrading) · [Compatibility and help](#compatibility-and-help)

![Home Assistant dashboard with Eufy recordings, private areas obscured](docs/media/ha-dashboard-demo.gif)

## What you get

- A camera entity for each supported Eufy camera, showing the latest received
  snapshot. The integration never wakes a camera by itself to refresh it. Its
  **Refresh snapshot** button wakes the camera for a new snapshot when you
  press it.
- Live video after a tap on the **Eufy Security Viewer** card, through WebRTC
  with optional sound. When WebRTC is unavailable or fails, the card shows JPEG
  video without sound.
- The **Eufy Events** card to browse and play existing HomeBase recordings
  across your cameras.
- Camera event entities, battery sensors, and HomeBase alarm and Guard Mode
  entities for automations. See [events and notifications](docs/NOTIFICATIONS.md).
- Experimental read-only sensors for the Entry Sensor (`T8900`) and Keypad
  (`T8960`) of a HomeBase 3, and the Doorbell Chime (`T8026`) as a device
  without functions, see [HomeBase accessories](docs/USAGE.md#homebase-accessories).

Sixteen camera models on a HomeBase 3 get experimental buttons and live view
arrows that turn the camera one step. The `T8410`, `T8410C`, `T8419` and `T8W11C`
also get them with `experimental_standalone` enabled without a HomeBase.
See [pan and tilt steps](docs/USAGE.md#pan-and-tilt-steps) for the model list.
The SoloCam S340 (`T8170`) and Floodlight Cam E340 (`T8425`) on a HomeBase 3
also get buttons for [preset positions](docs/USAGE.md#preset-positions) saved in the Eufy app.
The S340, the
eufyCam 3 (`T8160`), Video Doorbell Dual (`T8213`), Video Doorbell E340
(`T8214`), Floodlight Cam E340 (`T8425`) and Indoor Cam C220 (`T8W11C`) on a
HomeBase 3 get an experimental **Talk** button in the companion card's live
view, see
[talkback](docs/USAGE.md#talkback) and
[answer the doorbell](docs/USAGE.md#answer-the-doorbell).
A Floodlight Cam E340 (`T8425`) on a HomeBase 3 gets an experimental light that
switches its floodlight on or off, and a eufyCam E330 Professional (`T8600`)
there gets one that switches its spotlight, see [floodlight](docs/USAGE.md#floodlight).
Talkback for other cameras, other pan and tilt control, other light control,
recording live video, HLS and permanent RTSP streams are not provided.
See [snapshot and streaming limits](docs/USAGE.md#honest-snapshot-and-streaming-limits).

The [beta](docs/INSTALLATION.md#beta-testing) adds [device settings](docs/USAGE.md#device-settings)
on Home Assistant device pages. The controls depend on the camera, its HomeBase,
your account and the settings the devices actually report.

## Before you start

- Home Assistant **2026.9.0 or newer** with
  [Marketplace](docs/INSTALLATION.md#marketplace) or [HACS](https://hacs.xyz/docs/use/download/download/).
- Eufy cameras connected to a HomeBase 3 (T8030) for snapshots, live view and
  recordings. Entry sensors and a keypad need to be paired with that
  HomeBase 3. [HomeBase 2](docs/COMPATIBILITY.md#homebase-stations) has
  experimental snapshots, live audio/video and recording previews on
  T8140-R cameras from integration 0.8.72 with bridge 0.8.63.
  The EU account owner can [enable playback](docs/INSTALLATION.md#homebase-2-playback).
  See [day coverage](docs/USAGE.md#homebase-2-diagnostics). HomeBase Mini and NVR setups
  are unsupported. Cameras without a HomeBase normally show these
  features as unsupported, but seven models can try an
  [experimental standalone option](docs/USAGE.md#experimental-standalone-cameras).
- A Eufy account that can see your cameras in the Eufy app. Use a dedicated
  shared account where possible. HomeBase 2 playback requires the EU owner
  account. Experimental [Guard Mode on HomeBase 2](docs/USAGE.md#homebase-2-guard-mode)
  also requires the station owner. The tested HomeBase recordings need no cloud
  recording subscription.
- A 64-bit Intel/AMD (amd64) or 64-bit ARM (aarch64) machine for the Home
  Assistant OS app. Only amd64 is tested on hardware. Testing on a 64-bit
  Raspberry Pi is pending, and there is no 32-bit ARM build.
  [Check compatibility](docs/COMPATIBILITY.md).

Install both parts:

- **Eufy Security Viewer Bridge** connects to your cameras. Run it as a Home
  Assistant OS app or in Docker on your local network.
- **Eufy Security Viewer** adds the integration and dashboard cards through
  Marketplace or HACS. Install and update the bridge separately.

## Installation

Already installed? Follow the [upgrade guide](#upgrading) instead.

### 1. Install the bridge on Home Assistant OS

Using Home Assistant Container or a separate bridge machine? Follow the
[Docker instructions](docs/DOCKER.md), then continue with step 2.

1. Open **Settings → Apps → Install app → ⋮ → Repositories** and add:

   ```text
   https://github.com/keesmod/ha-eufy-cam
   ```

2. Install **Eufy Security Viewer Bridge**.
3. In its configuration, set `token` to a unique random secret of at least
   32 characters. A password manager can generate one. Keep it for the next
   step. This is not your Eufy password.
4. Start the app and enable **Start on boot**.

### 2. Install and connect the HACS integration

If you have **Settings → Marketplace**, follow the
[Marketplace instructions](docs/INSTALLATION.md#marketplace), then continue
at step 3 below. Otherwise use the HACS listing.

1. Open **HACS** and search for **Eufy Security Viewer**. It is not the same as
   the separate **Eufy Security** integration. If HACS cannot find it, see
   [troubleshooting](docs/INSTALLATION.md#troubleshooting). The button below
   opens it directly. If HACS asks to add it as a custom repository, select
   **Add**.

   [![Open Eufy Security Viewer in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=keesmod&repository=ha-eufy-cam&category=integration)

2. Open it, select **Download** and restart Home Assistant.
3. Open **Settings → Devices & services → Add integration → Eufy Security Viewer**.
4. Enter `http://127.0.0.1:8063` for the Home Assistant OS app, or the bridge
   address from your Docker setup. Enter the token you saved above.
5. Sign in with your Eufy email, password and two-letter country code, such as
   `NL`. Complete any verification step and check that your cameras appear.

[Detailed installation and troubleshooting](docs/INSTALLATION.md)

### 3. Add the dashboard cards

Reload your browser, edit a dashboard and select **Add card → Eufy Security
Viewer**. Pick a camera. Add **Eufy Events** to browse recordings across cameras.
The cards are included with the integration. See
[Events timeline](docs/USAGE.md#events-timeline) for the Events card options,
such as loading the day's recordings when the view opens.

Tap a camera to watch live video and enable sound if wanted. Close the viewer
when finished.

By default the live view opens as a popup and one camera per HomeBase is live
at a time. To watch several cameras at once:

- Set **Live view** to **Inside the card** in each card's editor.
- For cameras on the same HomeBase, also raise the bridge option
  `live_max_streams_per_station` (default 1). See
  [live cameras per HomeBase](docs/USAGE.md#live-cameras-per-homebase) for the
  value that suits your host.

See [card options](docs/USAGE.md#card-options) for YAML and automatic live start.

<details>
<summary>Cards missing or resources managed in YAML?</summary>

The current card resource is `/eufy_viewer/eufy-viewer-card.js?v=0.8.72`.
See [manual card setup](docs/INSTALLATION.md#3-add-the-dashboard-cards).

</details>

## Upgrading

<!-- Keep this section to the current release pair. Version history belongs in CHANGELOG.md and the GitHub release notes. -->

The current release is integration **0.8.72** with bridge **0.8.63**, which
bundles the [Eufy Mega client](https://github.com/keesmod/eufy-mega-client)
library **0.31.18**. HomeBase 2 playback and deletion are separate opt-ins.
After upgrading, check any automation that compares a custom guard mode state.
Use the [label shown by the Guard Mode selector in Home Assistant](docs/USAGE.md#custom-guard-mode-names).
Duplicate or reserved names keep their standard labels, such as `Custom 1`. The
[release notes](https://github.com/keesmod/ha-eufy-cam/releases/latest) list
the changes and any version-specific steps. Earlier versions are described in
the [GitHub releases](https://github.com/keesmod/ha-eufy-cam/releases) and the
integration [CHANGELOG.md](CHANGELOG.md).

**Upgrading from before 0.8.0?** Follow the
[migration and recovery instructions](docs/MEGA_MIGRATION.md) instead of the
steps below. That upgrade removes the old backend, and the integration must be
updated before the bridge.

For installations already on 0.8.0 or newer:

1. Close live viewers and recordings. Back up Home Assistant and the bridge's
   private data.
2. Update **Eufy Security Viewer** through Marketplace or HACS and restart
   Home Assistant.
3. In **Settings → Apps**, update **Eufy Security Viewer Bridge** to the
   version named in the release notes. For Docker, follow the
   [Docker update steps](docs/DOCKER.md#update-the-docker-bridge).
4. Reload your dashboard and check snapshots, live video, recordings and events.
   If you manage card resources in YAML, use the resource URL under
   [3. Add the dashboard cards](#3-add-the-dashboard-cards).

Keep your existing integration, token, bridge data and backup. Do not run two
Eufy Security Viewer bridges for the same installation at once.

The stable bridge app updates with a stable release, together with the
integration in Marketplace or HACS. Want to test a fix before its release? See
[beta testing](docs/INSTALLATION.md#beta-testing).

## Compatibility and help

You can install or upgrade without maintainer test results for your exact
camera. Available functions still depend on the model and connection. The
[known results and limitations](docs/COMPATIBILITY.md) separate confirmed
behavior, owner reports and models recognized in software only.

- **Something does not work?** Check
  [troubleshooting](docs/INSTALLATION.md#troubleshooting). For failed setup or
  missing devices, collect a [complete diagnostic report](docs/DISCOVERY_DIAGNOSTICS.md).
- **Live video falls back without sound?** Check the WebRTC requirements under
  [snapshot and streaming limits](docs/USAGE.md#honest-snapshot-and-streaming-limits).
  Then follow [live playback diagnostics](docs/LIVE_DIAGNOSTICS.md) to download
  the integration diagnostics after one attempt.
- **Recording or player error?** Use **Download diagnostics** at the error or in
  the integration menu. See [the playback report](docs/PLAYBACK_REPORT.md).
- **Share your experience:** [report working or failing features](https://github.com/keesmod/ha-eufy-cam/issues/new?template=compatibility.yml).
  Partial results help. Reporting is voluntary.
- **Found a bug?** Add your results to a matching existing issue, or
  [report a bug](https://github.com/keesmod/ha-eufy-cam/issues/new?template=bug_report.yml).
  [Remove private information](.github/SUPPORT.md#safe-diagnostics) before sharing logs.

## Documentation

For users:

- [Playback, recovery and technical details](docs/USAGE.md)
- [Detailed installation and troubleshooting](docs/INSTALLATION.md)
- [Run the bridge in Docker](docs/DOCKER.md)
- [Camera events and recognized people](docs/NOTIFICATIONS.md)
- [Compatibility and community testing](docs/COMPATIBILITY.md)
- [Experimental NVIDIA acceleration for the Docker bridge](docs/NVIDIA.md)

For contributors: [architecture](docs/ARCHITECTURE.md),
[development](docs/DEVELOPMENT.md) and [release process](docs/RELEASING.md).

## Support this project

If this project is useful to you, consider
[buying me a coffee](https://buymeacoffee.com/keesmod) to support its maintenance
and development. Contributions are optional.
