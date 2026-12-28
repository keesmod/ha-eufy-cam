# Run the bridge in Docker

Eufy Security Viewer needs this bridge as well as the HACS integration. This guide installs the bridge on a Docker host. After it is running, return to [step 2 in the installation guide](../README.md#2-install-and-connect-the-hacs-integration).

If you use Home Assistant OS, you can run the bridge on the same machine through the [HAOS app](../README.md#1-install-the-bridge-on-home-assistant-os). Use Docker on another machine if you want to move video processing off your HA host, including a Raspberry Pi. Run the commands below on that Docker machine.

## Requirements

- Docker Engine, Git and OpenSSL on a machine that Home Assistant can reach over your LAN.
- Access from that machine to Eufy's internet services and your cameras/HomeBase.
- Enough CPU to convert live video. Raspberry Pi performance has not been verified. See [hardware compatibility](COMPATIBILITY.md).
- A dedicated Eufy account with shared access to your devices. You will enter its credentials later in the Home Assistant integration.

The container includes Node.js 24, FFmpeg, tini and Fraunhofer FDK AAC (Debian non-free `libfdk-aac2`), which decodes the AAC-ELD audio of some recordings and live views. The build installs it from Debian, and its licence grants no patent licence. Each bridge manages one Eufy account. Do not use this bridge with another system that starts or stops camera streams.

The independent Mega backend is tested with T8030 HomeBase 3, T8160 cameras and
the T8213 doorbell on the same LAN. It requires host networking. See
[Mega migration and rollback](MEGA_MIGRATION.md) before updating an existing
installation. Mega is the only backend. The command below selects it explicitly.

## 1. Download and build

These commands check out a release and build its Docker image locally. The example uses release 0.8.46, which contains bridge 0.8.37. Use the tag of the [latest release](https://github.com/keesmod/ha-eufy-cam/releases/latest) instead, and the same version for the image tag:

```sh
git clone --branch v0.8.46 --depth 1 https://github.com/keesmod/ha-eufy-cam.git
cd ha-eufy-cam
docker build -t eufy-viewer-bridge:0.8.46 ./bridge
```

Stay in this directory for the remaining commands. The first build may take several minutes.

## 2. Create the bridge token

For a new installation, create a private environment file:

```sh
umask 077
printf 'EUFY_BRIDGE_TOKEN=%s\n' "$(openssl rand -hex 32)" > bridge.env
```

Keep `bridge.env` private. Copy the value after `EUFY_BRIDGE_TOKEN=` into your password manager; Home Assistant will ask for it during setup. It is separate from your Eufy password. When updating an existing bridge, keep its existing file and token instead of generating another one.

## 3. Start the bridge

Replace `YOUR_LAN_IP` with this Docker machine's LAN address, such as `192.168.1.10`:

```sh
docker run -d --name eufy-viewer-bridge \
  --restart unless-stopped \
  --env-file bridge.env \
  --network host --stop-timeout 20 \
  -e EUFY_BACKEND=mega -e BIND_ADDRESS=YOUR_LAN_IP \
  -v eufy-viewer-data:/data \
  eufy-viewer-bridge:0.8.46
```

Port 8080 on that address must be free. Host networking uses the chosen bind address directly; do not add Docker `-p` mappings. If HA shares the host network, you can bind to `127.0.0.1` and use that address in HA instead. Home Assistant connects to `http://YOUR_LAN_IP:8080`. Use the Docker host's LAN address even if Home Assistant also runs in Docker; `localhost` inside HA points to HA's own container.

Optional settings: `-e EUFY_LIVE_MAX_BITRATE=2500k` caps the live encoder (default `4M`), `-e EUFY_LIVE_MAX_STREAMS_PER_STATION=2` lets that many cameras on one HomeBase stream live at the same time (a whole number from 1 to 4, default 1), `-e EUFY_LIVE_MAX_SECONDS_MAINS=1800` raises the live session cap only for cameras without a battery value (120 to 3600 seconds, default 120, verified with one mains powered camera for a full 1800-second session), `-e EUFY_LIVE_MAX_SECONDS_CAMERAS=T8214XXXXXXXXXXX=300` gives each listed camera its own live session cap, also a battery camera on permanent power (comma-separated `SERIAL=SECONDS` entries, 120 to 3600 seconds, at most 100 cameras, unset by default, from bridge 0.8.55 with integration 0.8.64, verified with one battery camera for a 300-second session and reported working on two Video Doorbell E340 `T8214`, see [own live limit per camera](USAGE.md#own-live-limit-per-camera)), `-e EUFY_EXPERIMENTAL_STANDALONE=true` lets a standalone Wall Light Cam S100 `T84A1`, Indoor Cam 2K `T8400`, Indoor Cam 2K Pan & Tilt `T8410`, Indoor Cam Pan&Tilt 2K `T8410C`, Indoor Cam C210 `T8419`, Indoor Cam C220 `T8W11C` or Floodlight Cam 2K `T8424` try its own local session (off by default, the T8410 from bridge 0.8.35, the T8410C from bridge 0.8.38, the T8424 from bridge 0.8.40, the T8419 from bridge 0.8.50, the T8400 from bridge 0.8.53 and the T8W11C from bridge 0.8.56, reported working for live view on all but the T8W11C, the T8419 without details, not independently reproduced, see [experimental standalone cameras](USAGE.md#experimental-standalone-cameras)), `-e EUFY_STANDALONE_RECORDING_PROBE=true` sends one read-only recording query to each experimental standalone camera at login and logs how it answered (`true` or `false`, off by default, needs `EUFY_EXPERIMENTAL_STANDALONE=true`, delays startup by up to about 15 seconds per standalone camera after its connection, see [standalone recording probe](USAGE.md#standalone-recording-probe)), `-e EUFY_LIVE_SMOOTHING=false` turns off live playback on the camera's clock, which brings back a short freeze at each camera key frame and saves about 0.7 s latency (`true` or `false`, on by default from bridge 0.8.41, see [#231](https://github.com/keesmod/ha-eufy-cam/issues/231)), `-e EUFY_LOCAL_P2P_PORTS=40100-40109` binds every HomeBase and camera connection to a free UDP port of that range, for a HomeBase behind a firewall or NAT (at least two ports from 1024 to 65535, unset by default, reported working behind pfSense, not independently reproduced, see [HomeBase behind a firewall](INSTALLATION.md#homebase-behind-a-firewall-or-on-another-subnet)), and `-e EUFY_DIAGNOSTICS=true` adds bounded live diagnostics to the log. See [playback and recovery](USAGE.md#honest-snapshot-and-streaming-limits).

Allow Home Assistant to reach the published port. Keep it on a trusted LAN or protect it with a TLS reverse proxy; plain HTTP exposes the token and login credentials on an untrusted network. Do not forward this port from the internet. Your browser connects through Home Assistant and does not need direct access to the bridge.

If login works but the HomeBase cannot connect, check that the Docker host is
on the HomeBase LAN. Routed VLAN and relay-only Mega connections have not been
validated. A firewall or NAT between the host and the HomeBase needs
[fixed local ports](INSTALLATION.md#homebase-behind-a-firewall-or-on-another-subnet). Remove any old `EUFY_BACKEND=legacy` setting. Use the migration guide before updating.

## 4. Check startup and connect Home Assistant

```sh
docker ps --filter name=eufy-viewer-bridge
docker logs --tail 50 eufy-viewer-bridge
```

The container should remain running. A restarting container needs attention; check its logs, including whether the token has at least 32 characters. The bridge has no setup web page, and cameras will not appear until you complete Eufy login through Home Assistant.

Return to [step 2: install and connect the HACS integration](../README.md#2-install-and-connect-the-hacs-integration). Use `http://YOUR_LAN_IP:8080` and the token from `bridge.env`.

## Keep the bridge data

The named volume `eufy-viewer-data` holds the bridge's identity, Eufy credentials and session under `/data`. Keep this volume and `bridge.env` when recreating or updating the container. Back them up privately. An empty volume creates a different bridge identity, which the existing HA integration will not accept as the same bridge.

Never attach the data volume or environment file to a support report.

## Update the Docker bridge

Update the bridge first with these steps, then update and restart the HA integration, as in the [upgrade steps](../README.md#upgrading). Integration 0.8.72 and its betas are an exception: update the integration and restart Home Assistant first, then update the bridge to 0.8.63. An older integration rejects the longer HomeBase 2 recording lists of that bridge. A bridge older than 0.8.0 is another exception: update and restart the integration first and wait for its migration-ready notification, or without HA run the migration helper from [the short guide](MEGA_MIGRATION.md). These steps update the Docker bridge to the release in the example. Run them from your existing checkout and keep the original `bridge.env`. If you used a different container name, volume name, image tag or port mapping, use those values instead of the examples below.

1. Close all live viewers and recording dialogs.
2. Download and build the new release while the old container is still available:

   ```sh
   git fetch origin tag v0.8.46
   git checkout v0.8.46
   docker build -t eufy-viewer-bridge:0.8.46 ./bridge
   ```

3. Stop the bridge, then back up its named volume and `bridge.env` using your Docker host's backup tools:

   ```sh
   docker stop eufy-viewer-bridge
   ```

4. Once the backup is complete, remove the old container. This command keeps the named data volume:

   ```sh
   docker rm eufy-viewer-bridge
   ```

5. Run the command in [step 3](#3-start-the-bridge) with your original token file, volume and LAN address. Check startup as described above.
6. The already-updated HA integration transfers the saved device list. Complete a new Mega login if requested, then check the cameras.

If the replacement fails, stop and remove that container and recreate the previous image with the same settings. Keep the previous image and private backup until you have verified the update.

## Optional NVIDIA acceleration

Software transcoding remains the default. For an existing compatible NVIDIA GPU
on a Linux Docker host, see the [experimental setup and fallback guide](NVIDIA.md).
The HAOS app has no GPU requirement.
