# Detailed installation and troubleshooting

## HomeBase 2 inventory

Local media requires a bridge with the [updated client](COMPATIBILITY.md#homebase-stations).
Run the bridge on the station LAN. There is no separate HomeBase 2 app.
Keep standalone mode off for these paired cameras.

For [HomeBase 2 Guard Mode](USAGE.md#homebase-2-guard-mode), use matching
bridge and integration builds that include [#554](https://github.com/keesmod/ha-eufy-cam/issues/554).
The station owner must already be signed in on the bridge. No playback
setting, extra login or second bridge is needed. A shared account can read
the reported state. Check which HA users and automations have control of
the selector and alarm panel before using them.

For a separate test site, first verify the HomeKit model locally. Keep the
site's account, storage, session, network and backups separate. Obtain separate
approval for account access, installation, deployment and any physical action.
No HACS or bridge installation is needed for the initial client inventory.

With authorized access to a dedicated account limited to this site, use the
[client](https://github.com/keesmod/eufy-mega-client) on Node 24. Call
`connect()`, then `discoverDevices()` once after successful authentication,
and `close()` in a finally block. Stop on a login challenge or unexpected site.
Do not start the bridge for this step. Normal startup may connect other owners
and register events.

Record only model, numeric firmware, type, anonymous parent row, channel if
observed and available state fields. Compare with the app. Keep raw data private.
For an already authorized private device array, run
`node scripts/inspect-camera-transport.mjs /private/devices.json` offline in the
client checkout. Review its output before sharing. Leave streams, alarm, mode
changes and recording commands untouched. See [diagnostics](USAGE.md#homebase-2-diagnostics).

Return to the [quick start](../README.md). To update an existing installation,
follow the [upgrade steps](../README.md#upgrading). Installations from before
0.8.0 follow the [upgrade and recovery guide](MEGA_MIGRATION.md) before changing
the bridge.


Choose **one** bridge installation method, then install the integration and cards.
The HAOS app provides amd64 and aarch64 builds, with no 32-bit ARM build.
Raspberry Pi hardware validation is still pending. See [compatibility](COMPATIBILITY.md).

| Your setup | Where to install the bridge |
|---|---|
| Home Assistant OS, including a 64-bit Raspberry Pi | Use the HAOS app below to run it on your HA machine. See the hardware limits above. |
| Home Assistant Container | Follow the [Docker instructions](DOCKER.md). |
| Home Assistant OS with the bridge on another machine | Follow the [Docker instructions](DOCKER.md) on that machine, then return to step 2. |

### 1. Install the bridge on Home Assistant OS

The bridge comes from the Home Assistant **app store**, separate from HACS. Older HA versions call apps "add-ons".

1. Open **Settings → Apps → Install app** to open the app store.
2. Open the three-dot menu, select **Repositories**, paste this URL and select **Add**:

   ```text
   https://github.com/keesmod/ha-eufy-cam
   ```

3. Find **Eufy Security Viewer Bridge** in the new repository and select **Install**. The first installation builds the container and can take several minutes. The repository can also list **Eufy Security Viewer Bridge (beta)**, marked **Experimental**. Install it only for [beta testing](#beta-testing).
4. Open the app's **Configuration** tab. Set `token` to a unique, randomly generated secret of at least 32 characters, then save. A password manager can generate one. This token connects Home Assistant to the bridge, it is separate from your Eufy password. Keep it for step 2. A `!secret` reference also works. Home Assistant replaces it with the value from `secrets.yaml` before the app starts, so that value needs at least 32 characters. From Supervisor 2026.09.3 the Configuration tab and the app info in the Supervisor API show the reference, not that value. Saving the Configuration tab with Supervisor 2025.09.2 to 2026.09.2 replaced a `!secret` reference with its value. If the token field, revealed with its eye icon or in **Edit in YAML**, shows the token itself instead of `!secret name`, enter the reference again and save.
5. Start the app and enable **Start on boot**. Check its **Logs** tab if it fails to start.
6. The current HAOS app uses the bridge URL `http://127.0.0.1:8063`. It shares the HA host network and listens only on loopback. Older apps used `http://HOSTNAME:8080`, reconfigure the existing integration entry when upgrading.

Optional shortcut: [add the bridge app repository](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fkeesmod%2Fha-eufy-cam). This opens My Home Assistant, which forwards you to your own HA instance. If it opens the wrong instance or fails, use the manual steps above. Home Assistant also documents [adding an app repository](https://www.home-assistant.io/common-tasks/os/#installing-a-third-party-app-repository).

Continue to step 2. Enter your Eufy email and password during integration setup, not in the bridge app configuration.

### 2. Install and connect the HACS integration

If Home Assistant offers [Marketplace](#marketplace), install Viewer there
and continue at step 3 below. Use one integration manager per installation.

Eufy Security Viewer is listed in HACS. You do not need to add a custom repository.

1. Open **HACS** in Home Assistant and search for **Eufy Security Viewer**. It is not the same as the separate **Eufy Security** integration. If HACS cannot find it, see [troubleshooting](#troubleshooting).
2. Open **Eufy Security Viewer**, select **Download** and restart Home Assistant.
3. Open **Settings → Devices & services → Add integration** and search for **Eufy Security Viewer**.
4. Enter the bridge URL and token from your bridge installation:

   | Bridge installation | URL to enter |
   |---|---|
   | Current HAOS app on this HA machine | `http://127.0.0.1:8063` |
   | Older HAOS app through 0.5.1 | `http://HOSTNAME:8080`, using the app's hostname |
   | Docker | `http://DOCKER_HOST_LAN_IP:8080`, using the Docker host's LAN address |

   For Docker, use an address Home Assistant can reach. `localhost` would point at Home Assistant itself.

5. Enter the dedicated Eufy account's email, password and two-letter country code, such as `NL`, `GB` or `US`. Complete verification or captcha if prompted.
6. Check that your cameras appear under the integration. They show the latest received snapshot, which may be old or absent until a new image arrives.

Optional shortcut: [open this integration in HACS](https://my.home-assistant.io/redirect/hacs_repository/?owner=keesmod&repository=ha-eufy-cam&category=integration). This opens My Home Assistant, which forwards you to your own HA instance. If HACS asks to add it as a custom repository, select **Add**.

Added this repository to HACS as a custom repository before? You do not need to change anything. HACS now treats it as a listed repository and keeps offering its updates.

If you install integrations manually, copy `custom_components/eufy_viewer` from this repository into your HA configuration's `custom_components` folder and restart. You still need the bridge.

#### Marketplace

The HomeBase 2 test site used Marketplace on Home Assistant Core 2026.12.3
without a separate HACS install. The bridge still comes from the app store
or Docker.

1. In **Settings → Marketplace**, find **Eufy Security Viewer**. If it is
   missing, use **Add from link** with `https://github.com/keesmod/ha-eufy-cam`
   and select **Integration** if prompted.
2. Select **Install** for the stable version. For a beta, follow the
   [Marketplace beta steps](#integration-beta-through-marketplace) instead.
3. If setup opens, enter the bridge details from the
   [connection steps](#2-install-and-connect-the-hacs-integration). Otherwise
   add the integration under **Settings → Devices & services**.

See the [Home Assistant Marketplace guide](https://www.home-assistant.io/integrations/marketplace/)
for GitHub access and updates.

### 3. Add the dashboard cards

The cards are included with the integration. You do not need another HACS download.

From version 0.4.2, the integration registers the shared JavaScript resource automatically when it loads. It updates the cache version on upgrades and removes duplicate entries for this card. Other card resources are preserved.

1. Reload the browser after installing or updating the integration.
2. Edit a dashboard and select **Add card → Eufy Security Viewer**. Pick a camera and save.
3. To browse recordings across cameras, add an **Eufy Events** card too. It uses the same resource and selects all accessible Viewer cameras by default. Its options, such as `auto_load`, are in [Events timeline](USAGE.md#events-timeline).
4. Open a live view, then close it. To check recordings, choose a date with a clip you can already see in the Eufy app and play that clip.

If automatic registration fails, enable **Advanced mode** in your HA profile and open **Settings → Dashboards → three-dot menu → Resources**. Add `/eufy_viewer/eufy-viewer-card.js?v=0.8.0` as a **JavaScript module** before adding the cards. Edit an existing entry instead of adding a duplicate. Releases up to 0.4.1 also need this manual step. Use your installed integration version after `?v=`. This value refreshes the browser cache, it does not select an older copy of the card.

If you manage resources in YAML, the integration leaves that configuration untouched. Add the module to your existing `lovelace.resources` list and update the version after upgrades:

```yaml
lovelace:
  resource_mode: yaml
  resources:
    - url: /eufy_viewer/eufy-viewer-card.js?v=0.8.0
      type: module
```

Keep any other resources already in the list. Reload YAML resources through Home Assistant, then reload the browser. A YAML dashboard can still use automatically managed resources when `resource_mode` is `storage`.

A standard Home Assistant camera card shows snapshots only. Use the included Eufy cards for live video and recording playback. No YAML, automation or stream preload setting is needed.

Live WebRTC video uses Home Assistant's [go2rtc integration](https://www.home-assistant.io/integrations/go2rtc/). HAOS and HA Container set it up automatically when using `default_config`. Your browser must also be able to reach HA's media service on TCP port **18555**. An HTTPS dashboard connection alone may not provide that route. Check [streaming requirements](USAGE.md#honest-snapshot-and-streaming-limits) if snapshots work but live video does not.

## Troubleshooting

| Problem | What to check |
|---|---|
| The bridge repository shortcut fails | Use the URL and manual app-store steps in step 1. Check that My Home Assistant points to your HA instance. |
| There is no Apps menu | The app instructions require Home Assistant OS. Use Docker for a Home Assistant Container installation. |
| The bridge app does not appear | Confirm you added the repository to the HA app store. Refresh the page and check your machine's architecture against the supported builds above. |
| The bridge will not start | Check its logs. The token must contain at least 32 characters. From bridge 0.8.39 the log line says what the app received, for example an empty token or a token of 20 characters, without showing the token. A `!secret` reference counts with its value from `secrets.yaml`. Supervisor rereads that file at most once a minute, so wait a minute after editing it before you start the app again. |
| HACS cannot find Eufy Security Viewer | Restart Home Assistant so HACS reloads its repository list, then search again. If it is still missing, open the three-dot menu in HACS and select **Custom repositories**. Add `https://github.com/keesmod/ha-eufy-cam` as type **Integration** and select **Add**. See [HACS custom repository help](https://hacs.xyz/docs/faq/custom_repositories/). |
| Integration setup cannot connect | Start the bridge first. The current HAOS app uses `http://127.0.0.1:8063`, older apps use their hostname on port 8080. For Docker, use the configured address reachable from HA. |
| Integration setup rejects the bridge token | Copy the same token configured in the app or in Docker's `bridge.env`. Do not enter the Eufy password in this field. |
| Eufy login succeeds but cameras are missing | Check device-sharing access in the Eufy app with the dedicated account, then collect a [complete discovery report](DISCOVERY_DIAGNOSTICS.md). |
| The bridge log keeps showing `Eufy backend: device_request_timeout` | The bridge could not finish its local connection to a HomeBase or camera within 20 seconds. The bridge token is not involved, so changing it does not help. Check that the HomeBase is online in the Eufy app, then restart the HomeBase. Home Assistant, or the Docker host of the bridge, should be on the same LAN and subnet as the HomeBase. There the network must pass UDP broadcasts on port 32108, which a VLAN, guest network or firewall can block. Docker needs host networking. A HomeBase on another subnet, behind a firewall or NAT, needs [fixed local ports](#homebase-behind-a-firewall-or-on-another-subnet). If it persists, add **Download diagnostics** to your report. Its `stage` field says how far the connection got, see [HomeBase connection timeouts](DISCOVERY_DIAGNOSTICS.md#homebase-connection-timeouts). An occasional timeout that recovers within a minute needs no action. |
| The bridge log shows `Eufy backend: local_port_unavailable` | Every port of `local_p2p_ports` is in use, by other connections of the bridge or by another program on the host. Choose a larger range or another one, see [HomeBase behind a firewall](#homebase-behind-a-firewall-or-on-another-subnet). |
| Live view fails immediately in the macOS app | Update the integration, restart Home Assistant and refresh the dashboard in the app. Live video uses JPEG without audio. Use Safari for live audio. |
| Recordings stay black in the macOS app | Update the integration, restart Home Assistant and refresh the app. Open Events, load the date and select a recording. Follow the upgrade guide when updating the bridge. |
| The cards do not appear | Check the resource URL and module type, then reload the browser. |

For missing devices or failed setup, follow the [diagnostic collection guide](DISCOVERY_DIAGNOSTICS.md) for required versions, a complete startup excerpt or one HA download, and privacy checks.

If the problem remains, [report a bug](https://github.com/keesmod/ha-eufy-cam/issues/new?template=bug_report.yml) with your HA installation type, both component versions and the error. Follow the [support guidance](../.github/SUPPORT.md) before sharing logs.

## HomeBase behind a firewall or on another subnet

The bridge finds a HomeBase or camera with a UDP lookup to port 32108 of its LAN
address. The HomeBase answers from another UDP port, which changes with every
connection. A stateful firewall or NAT between the bridge host and the
HomeBase, such as pfSense between two subnets, has no state for that answer and
drops it. The connection then ends in `device_request_timeout` at
`stage=lookup` with `lookup_datagrams=0`
([#323](https://github.com/keesmod/ha-eufy-cam/issues/323)).

From bridge 0.8.51 the `local_p2p_ports` option makes the bridge's side of every
HomeBase and camera connection use a fixed range of UDP ports. Without the
option nothing changes. It is reported working behind pfSense, see the example
after the steps.

1. Choose a range of free UDP ports on the bridge host, at least two, from 1024
   to 65535, for example `40100-40109`.
2. In the bridge app's **Configuration** tab, set `local_p2p_ports` to that
   range and restart the app. In Docker, add `-e EUFY_LOCAL_P2P_PORTS=40100-40109`.
   The log then shows `Eufy local P2P ports: 40100-40109`.
3. In the firewall, allow UDP from the HomeBase's address, from any source
   port, to that port range on the bridge host. In pfSense the rule belongs on
   the interface of the HomeBase's network, where its answer enters. With
   `experimental_standalone` on, add the same rule for each standalone camera
   behind the firewall. The bridge also needs to send UDP to port 32108 of the
   HomeBase and of each such camera. A stateful firewall such as pfSense passes
   the rest of the connection on the state that the allowed answer created.
4. When NAT sits between them, keep the source port of the bridge's outgoing
   UDP (static-port outbound NAT in pfSense), and forward the range to the
   bridge host.

On 2026-11-30 a reporter had a HomeBase 3 on firmware 3.8.8.0 with two cameras
connect this way behind pfSense, with bridge 0.8.51-beta.1
([report](https://github.com/keesmod/ha-eufy-cam/issues/323#issuecomment-7280562912)).
pfSense used hybrid outbound NAT with static port for UDP from the Home
Assistant host to the HomeBase, and a port forward of UDP `40100-40109` to the
Home Assistant host, restricted to the HomeBase's address as source. It needed
no virtual IP or 1:1 NAT. Live view took 10 to 15 seconds to start, about as long
as in the eufy app, and the recordings view worked
([second report](https://github.com/keesmod/ha-eufy-cam/issues/323#issuecomment-7282380931)).

Count one port for each HomeBase, and for each standalone camera when
`experimental_standalone` is on. With `live_max_streams_per_station` above 1,
add one for each live camera on a HomeBase. A new connection moves to the next
free port, so give the range at least one port more than that. Ten ports leave
room for a few HomeBases. When no port of the range is free, a connection that
the bridge starts to a HomeBase or camera fails at once. The log then shows
`Eufy backend: device_connection_failed` followed by
`Eufy backend: local_port_unavailable`. A reconnect that starts on its own logs
only the first line, and a further live camera on a HomeBase fails to start
without either line.

UDP broadcasts do not cross a router, so the bridge uses the HomeBase's LAN
address from the Eufy account. That address must be private and reachable from
the bridge host.

## HomeBase 2 playback

1. Back up the installation. Update the integration to 0.8.72 or newer,
   restart Home Assistant, then update the bridge to 0.8.63 or newer and
   refresh the dashboard.
   In **Recordings**, check the calendar and thumbnails first. They work
   without the playback option. See [the tested models](COMPATIBILITY.md#homebase-stations).
2. On an EU owner account, open **Eufy Security Viewer Bridge →
   Configuration**, show optional settings, enable `homebase2_playback`,
   save and restart the bridge. Docker users set
   `EUFY_HOMEBASE2_PLAYBACK=true` and recreate the Linux container with
   its existing data volume. Keep the existing account and station pairing.
3. Close live view and open **Recordings** or the **Eufy Events** card.
   Choose a date, press **Show recordings** if shown, then select an entry
   with a play button. See [day limits and diagnostics](USAGE.md#homebase-2-diagnostics).
   The option covers eligible cameras on the bridge. HA camera read
   permissions still apply. Leave it off on shared accounts.
4. To disable playback, turn the option off or remove the environment
   variable, restart the bridge and reload the dashboard. Previews remain.

Playback makes an authenticated request to `security-app-eu.eufylife.com`
for the selected clip's key using the existing EU session. There is no
second login, key cache or fallback to another region. Video and audio
come from the local HomeBase. The bridge needs a memory-backed `/dev/shm`
and HA needs Linux anonymous memory files. See [storage limits](RECORDING_STORAGE.md#homebase-2-playback).

## Beta testing

Betas are prereleases such as `v0.8.47-beta.1` for opt-in testing before a stable release. They can still contain faults. Their [release notes](https://github.com/keesmod/ha-eufy-cam/releases) name the issues they address and the bridge version they need. Make sure you have a recent backup before installing a beta.

### Integration beta through Marketplace

Open the [Viewer listing](#marketplace), choose **⋮ → Install another version**
and select the exact beta tag paired with your bridge. Restart Home Assistant
after updating and reload the dashboard. For ongoing beta updates, enable
the **Pre-release** entity on the Viewer device in Marketplace and turn it on.
To leave the beta, turn it off and wait for the next stable update or restore
your pre-beta backup. See [Marketplace version selection](https://www.home-assistant.io/integrations/marketplace/#installing-another-version).

### Integration beta through HACS

1. Open **HACS**, find **Eufy Security Viewer**, open its three-dot menu and select **Redownload**.
2. Open **Need a different version?**, select the pre-release tag and download it. Restart Home Assistant.

Alternatively, enable the **Pre-release** switch entity. HACS creates it disabled on the repository's device in the HACS integration. While it is on, HACS offers betas as updates. HACS can take a day or longer to show a new beta. To see it sooner, select **Update information** in the repository's three-dot menu.

To return, first turn off the **Pre-release** switch if you turned it on, so HACS stops offering betas. Turning it off does not downgrade an installed beta. Then redownload and select the stable tag, or wait for the stable release, which HACS offers as an update. A beta that changes only the integration works with the stable app. When its notes name a newer bridge, use the beta app below.

### Beta bridge app

The app store repository can also offer **Eufy Security Viewer Bridge (beta)**. It is a separate app with its own `/data`, Eufy session and bridge identity. It updates when a beta brings a new bridge version, and at a stable release that brings a new bridge. After a stable release it runs that stable bridge until the next beta with a new bridge. Both apps listen on `127.0.0.1:8063`, so never run both. Install the beta integration together with the beta app.

The existing integration entry does not accept the beta app. It fails with "Cannot connect", and **Reconfigure** reports that the endpoint belongs to a different bridge. The beta app gets its own integration entry instead.

To switch to the beta app:

1. Back up Home Assistant, including the stable app.
2. In the stable app, turn off **Start on boot** and select **Stop**.
3. Open **Settings → Devices & services → Eufy Security Viewer**. In the three-dot menu of the existing entry, select **Disable**. Do not delete it. It is your way back.
4. Install **Eufy Security Viewer Bridge (beta)**. Give it the same configuration as the stable app, including the same `token`. Start it and turn on **Start on boot**.
5. Install the beta integration through [Marketplace](#integration-beta-through-marketplace)
   or [HACS](#integration-beta-through-hacs) and restart Home Assistant.
6. Select **Add integration → Eufy Security Viewer**. Enter `http://127.0.0.1:8063` and the token, then sign in with your Eufy account. Your camera entities keep their entity IDs.

To return to the stable app:

With Marketplace, restore the pre-beta backup or wait until the matching
stable version is available before following the steps below.

1. In the beta app, turn off **Start on boot** and select **Stop**.
2. Disable the beta integration entry.
3. Turn off **Pre-release** if enabled. Apply the stable update in Marketplace
   or redownload the stable tag in HACS, then restart Home Assistant.
4. Start the stable app and turn on **Start on boot**.
5. Enable the original entry. Reauthenticate with Eufy if Home Assistant asks.

### Docker beta

A Docker bridge keeps its data volume and identity, so the existing integration entry stays. For a 0.8.72 beta, update the integration and restart Home Assistant first. Then follow the [Docker update steps](DOCKER.md#update-the-docker-bridge) with the beta tag, or start from a new checkout:

```sh
git clone --branch v0.8.47-beta.1 --depth 1 https://github.com/keesmod/ha-eufy-cam.git
```

Keep the previous image and the volume backup to return to the stable bridge.

If you build from the release zip files instead of a Git checkout, build without the layer cache, for example `docker build --no-cache -t eufy-viewer-bridge:<version> ./bridge` or `docker compose build --no-cache`. Every file in those zips carries the same fixed timestamp, so Docker may reuse the layers of the previous beta. Afterwards check the bridge version with `docker exec eufy-viewer-bridge cat /app/package.json`.



## Recording playback format

The camera and events players share an **Auto / Native / H.264** selector.
The choice is remembered in this browser for this Home Assistant address.
When browser storage is unavailable, the choice lasts until the page reloads.
Changing the mode prepares the selected recording again and restores its
position and paused state.

- **Auto**, the default, keeps H.264 recordings without video re-encoding.
  HEVC converts to H.264 when the bridge is configured with
  `EUFY_RECORDING_ACCELERATION=nvidia` or when the browser reports no HEVC
  support. Otherwise HEVC is offered natively, with one H.264 fallback for
  codec or decoding errors.
- **Native** preserves the source video codec. If this browser cannot decode
  it, choose H.264 manually.
- **H.264** converts HEVC using the configured acceleration and existing bounded
  software fallback. An H.264 source still only remuxes.

Some T8160 recordings start in HEVC and switch to H.264. From bridge 0.8.66,
all three modes convert these recordings to a single 1080p H.264 video so
you can seek and switch camera angles throughout the clip.

The media indicator reports how the selected recording was prepared: Native
remux, Software transcode or NVIDIA transcode. It also identifies software used
after a NVIDIA failure. This describes completed preparation, not ongoing GPU
load. It never guesses the result from the configured acceleration.

This behavior requires integration/card 0.8.12 and bridge 0.8.11. With an older
bridge, Auto uses browser compatibility alone and processing is shown as unknown.
Follow the [upgrade order for the current release](../README.md#upgrading).
Back up both components first and retain their previous files for rollback.
No credential or entity migration is required.

A community reporter confirmed the Auto selection, NVIDIA indicator, playback
and GPU cleanup on a T600/T8030/T8425 setup with these versions. See the
[hardware validation record](NVIDIA.md#auto-playback-validation-on-2026-09-14)
for the exact environment, measurements and scope of the confirmation.

The bridge advertises `recording_playback: 1` in its authenticated state.
Recording requests accept `format=auto` and `hevc_supported=true|false` in
addition to the existing formats. Successful MP4 responses include
`X-Eufy-Recording-Media` with `source`, `output`, `processing` and `fallback`.
HA forwards validated metadata as the optional `media` object alongside the
existing signed playback URL. Missing or invalid metadata leaves playback usable
and shows processing as unknown.
