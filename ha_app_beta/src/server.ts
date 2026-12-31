import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type { Credentials, Eufy } from "./eufy.js";
import type { CameraInfo, StationInfo } from "./backend.js";
import { EnableError, LightError, PanTiltError, PresetError, RecordingError, SettingError, SnapshotError, StationError, TalkbackError } from "./errors.js";
import { rtspEnabled, rtspEndpoint, settingRequest } from "./settings.js";
import { TALKBACK_MAX_CHUNK, type TalkbackRelay } from "./talkback.js";
import type { Notification } from "./notifications.js";
import type { Peer } from "./streams.js";
import { MigrationError } from './migration.js';

const TICK_MESSAGE = JSON.stringify({ type: "tick" });
const MEDIA_RE = /^\/v1\/media\/([a-f0-9]{64})(\/audio)?$/;
const STATION_MODE_RE = /^\/v1\/stations\/([A-Za-z0-9_-]{1,64})\/mode$/;
const PRESET_RE = /^\/v1\/cameras\/([A-Za-z0-9_-]{1,64})\/preset$/;
const PAN_TILT_RE = /^\/v1\/cameras\/([A-Za-z0-9_-]{1,64})\/pan_tilt$/;
const LIGHT_RE = /^\/v1\/cameras\/([A-Za-z0-9_-]{1,64})\/light$/;
const ENABLED_RE = /^\/v1\/cameras\/([A-Za-z0-9_-]{1,64})\/enabled$/;
const SETTINGS_RE = /^\/v1\/(cameras|stations)\/([A-Za-z0-9_-]{1,64})\/settings$/;
const RECORDING_RE = /^\/v1\/recordings\/([A-Za-z0-9_-]{1,64})(?:\/([a-f0-9]{32})\/(video|thumbnail))?$/;
const REFRESH_RE = /^\/v1\/snapshot\/([A-Za-z0-9_-]{1,64})\/refresh$/;
const SNAPSHOT_RE = /^\/v1\/snapshot\/([A-Za-z0-9_-]{1,64})$/;
const TALKBACK_RE = /^\/v1\/talkback\/([A-Za-z0-9_-]{1,64})$/;
const LIVE_RE = /^\/v1\/live\/([A-Za-z0-9_-]{1,64})$/;
const SERIAL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COUNTRY_RE = /^[A-Za-z]{2}$/;

function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const supplied = Buffer.from(request.headers.authorization ?? "");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
async function bodyText(request: IncomingMessage, limit: number): Promise<string> {
  let length = 0; const parts: Buffer[] = [];
  for await (const part of request) { length += part.length; if (length > limit) throw new Error("Body too large"); parts.push(part); }
  return Buffer.concat(parts).toString("utf8");
}
async function body(request: IncomingMessage, limit = 8192): Promise<Record<string, unknown>> {
  const result: unknown = JSON.parse(await bodyText(request, limit));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid body");
  return result as Record<string, unknown>;
}
function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); response.end(JSON.stringify(value));
}
/**
 * HA accepts HTTP and WebSocket state below 1 MiB. Reserve the existing frame
 * first, then include complete settings lists in inventory order. Measure one
 * list at a time, never stringify a potentially huge combined inventory.
 */
function boundedSettings<T extends { auth: string; device_settings: number; cameras: CameraInfo[]; stations: StationInfo[] }>(frame: T) {
  const cameras: CameraInfo[] = frame.cameras.map(({ settings, rtsp_endpoint, ...row }) => row);
  const stations: StationInfo[] = frame.stations.map(({ settings, ...row }) => row);
  let room = 1_048_575 - Buffer.byteLength(JSON.stringify({ ...frame, cameras, stations }));
  if (room < 0) {
    // Even the new links or flag would overflow a previously valid frame.
    const { device_settings, ...legacy } = frame;
    return { ...legacy, cameras: cameras.map(({ station_serial, ...row }) => row), stations };
  }
  function reserve(key: 'settings' | 'rtsp_endpoint', value: object): boolean {
    const bytes = (',"' + key + '":').length + Buffer.byteLength(JSON.stringify(value));
    if (bytes > room) return false;
    room -= bytes;
    return true;
  }
  const connected = new Set<string>();
  for (const [i, { serial, connected: online, settings }] of frame.stations.entries()) {
    if (online === true) connected.add(serial);
    if (settings && reserve('settings', settings)) stations[i]!.settings = settings;
  }
  for (const [i, { settings, rtsp_endpoint }] of frame.cameras.entries()) {
    if (!settings || !reserve('settings', settings)) continue;
    const camera = cameras[i]!;
    camera.settings = settings;
    // Neither a trimmed switch nor a pending login may leave an address behind.
    const owner = camera.station_serial;
    if (!rtsp_endpoint || frame.auth !== 'connected' || !owner || owner === camera.serial ||
        !connected.has(owner) || !rtspEnabled(settings)) continue;
    const endpoint = rtspEndpoint(rtsp_endpoint);
    if (endpoint && reserve('rtsp_endpoint', endpoint)) camera.rtsp_endpoint = endpoint;
  }
  return { ...frame, stations, cameras };
}
export function createBridge(eufy: Eufy, token: string, bridgeId: string, heartbeatMs = 20_000) {
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  // Talkback carries PCM chunks of up to 256 ms, so it has its own larger message limit (#434).
  const talkSockets = new WebSocketServer({ noServer: true, maxPayload: TALKBACK_MAX_CHUNK, perMessageDeflate: false });
  /**
   * One talkback session per socket (#434). The socket opens it, binary
   * messages carry PCM, a text "stop" or the socket's close ends it, and the
   * relay's own end closes the socket with its reason. A refused start closes
   * the socket with the fixed code as its reason.
   */
  const talkback = (ws: WebSocket, serial: string) => {
    let relay: TalkbackRelay | undefined, closed = false;
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { closed = true; void relay?.close("stopped"); });
    ws.on("message", (data, binary) => {
      // Audio before the start is dropped. The integration sends it only after ready.
      if (!relay) return;
      if (!binary) { void relay.close(data.toString() === "stop" ? "stopped" : "invalid_audio"); return; }
      relay.pcm(Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer));
    });
    eufy.startTalkback(serial).then(started => {
      relay = started;
      if (closed || ws.readyState !== WebSocket.OPEN) { void started.close("stopped"); return; }
      ws.send(JSON.stringify({ type: "ready" }));
      void started.ended.then(reason => { if (ws.readyState === WebSocket.OPEN) ws.close(reason === "stopped" ? 1000 : 4000, reason); });
    }, error => {
      if (ws.readyState === WebSocket.OPEN) ws.close(4000, error instanceof TalkbackError ? error.code : "talkback_not_started");
    });
  };
  const state = () => boundedSettings({ protocol: 1, device_settings: 1, recording_playback: 1, recording_delete: 1, snapshot_refresh: 1, preset_move: 1, pan_tilt: 1, talkback: 1, light_switch: 1, camera_switch: 1, migration: { version: 1, error: eufy.migrationError }, backend: eufy.backendName, transports: ["jpeg", "webrtc"], live_max_streams_per_station: eufy.liveStreamsPerStation, live_max_seconds_mains: eufy.liveMaxSecondsMains, bridge_id: bridgeId, auth: eufy.auth.state, notification_metrics: eufy.notifications?.metrics, cameras: eufy.inventory(), stations: eufy.stations?.inventory() ?? [], accessories: eufy.accessories(), alarm_metrics: eufy.stations?.metrics, preset_metrics: eufy.presets?.metrics, pan_tilt_metrics: eufy.panTilts?.metrics, talkback_metrics: eufy.talkbacks?.metrics, light_metrics: eufy.lights?.metrics, enable_metrics: eufy.enables?.metrics, recording_metrics: eufy.recordings ? { ...eufy.recordings.metrics, active: eufy.recordings.busy } : undefined, stream_metrics: { ...eufy.metrics, ...eufy.hub.recoveryMetrics, active_cameras: eufy.hub.active, quarantined: eufy.hub.quarantined } });
  const eventClients = new Set<WebSocket>();
  const notificationClients = new Set<WebSocket>();
  const sendEventFrame = (ws: WebSocket, payload: string) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1_000_000) ws.terminate();
    else ws.send(payload);
  };
  const onChange = () => {
    if (!eventClients.size) return;
    const payload = JSON.stringify(state());
    for (const ws of eventClients) sendEventFrame(ws, payload);
  };
  const onNotification = (event: Notification) => {
    if (!notificationClients.size) return;
    const payload = JSON.stringify({ type: "notification", bridge_id: bridgeId, ...event });
    for (const ws of notificationClients) sendEventFrame(ws, payload);
  };
  const capabilitiesOf = (serial: string) =>
    eufy.cameraCapabilities ? eufy.cameraCapabilities(serial) : eufy.inventory().find(c => c.serial === serial)?.capabilities;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://bridge");
    const media = MEDIA_RE.exec(url.pathname);
    if (request.method === "GET" && media) {
      if (!(media[2] ? eufy.media.serveAudio(media[1]!, response) : eufy.media.serve(media[1]!, response))) json(response, 404, { error: "not_found" });
      return;
    }
    if (!authorized(request, expectedAuth)) { json(response, 401, { error: "unauthorized" }); return; }
    void (async () => {
      if (request.method === "GET" && url.pathname === "/v1/diagnostics") {
        response.setHeader('Content-Disposition', 'attachment; filename="eufy-diagnostics.json"');
        json(response, 200, url.searchParams.get('refresh') === 'homebase2'
          ? await eufy.downloadDiagnostics() : eufy.supportReport()); return;
      }
      if (request.method === "GET" && url.pathname === "/v1/state") { json(response, 200, state()); return; }
      if (request.method === "POST" && url.pathname === "/v1/migration") {
        await eufy.acceptMigration(await body(request, 32768));
        json(response, 200, { accepted: true }); return;
      }
      const station = STATION_MODE_RE.exec(url.pathname);
      if (request.method === "POST" && station) {
        const input = await body(request);
        await eufy.setMode(station[1]!, input.mode);
        json(response, 200, { accepted: true }); return;
      }
      const preset = PRESET_RE.exec(url.pathname);
      if (request.method === "POST" && preset) {
        if (!eufy.hasCamera(preset[1]!)) { json(response, 404, { error: "not_found" }); return; }
        // A sent move cannot be recalled, so a client that leaves does not cancel it, like /mode (#229).
        await eufy.movePreset(preset[1]!, (await body(request)).preset);
        json(response, 200, { accepted: true }); return;
      }
      const panTilt = PAN_TILT_RE.exec(url.pathname);
      if (request.method === "POST" && panTilt) {
        if (!eufy.hasCamera(panTilt[1]!)) { json(response, 404, { error: "not_found" }); return; }
        // A sent step cannot be recalled, so a client that leaves does not cancel it, like /preset (#430).
        await eufy.panTiltStep(panTilt[1]!, (await body(request)).direction);
        json(response, 200, { accepted: true }); return;
      }
      const light = LIGHT_RE.exec(url.pathname);
      if (request.method === "POST" && light) {
        if (!eufy.hasCamera(light[1]!)) { json(response, 404, { error: "not_found" }); return; }
        // A sent command cannot be recalled, so a client that leaves does not cancel it, like /preset (#360).
        await eufy.setLight(light[1]!, (await body(request)).on);
        json(response, 200, { accepted: true }); return;
      }
      const enabled = ENABLED_RE.exec(url.pathname);
      if (request.method === "POST" && enabled) {
        if (!eufy.hasCamera(enabled[1]!)) { json(response, 404, { error: "not_found" }); return; }
        // A sent command cannot be recalled, so a client that leaves does not cancel it, like /light (#396).
        await eufy.setEnabled(enabled[1]!, (await body(request)).enabled);
        json(response, 200, { accepted: true }); return;
      }
      const settings = SETTINGS_RE.exec(url.pathname);
      if (request.method === "POST" && settings) {
        let command;
        try {
          command = settingRequest(await bodyText(request, 1024));
        } catch {
          json(response, 400, { error: "invalid_request" }); return;
        }
        try {
          // A sent edit cannot be recalled. The backend owns its timeout.
          const kind = settings[1] === "cameras" ? "camera" : "station";
          const serial = settings[2]!;
          const { key, value } = command;
          // Check the same in-memory frame as GET and WebSocket immediately before dispatch.
          // A list dropped to stay under 1 MiB cannot grant a write by direct POST.
          await eufy.setDeviceSetting(kind, serial, key, value, () => {
            const rows: (CameraInfo | StationInfo)[] = state()[kind === "camera" ? "cameras" : "stations"];
            const setting = rows.find(row => row.serial === serial)?.settings?.find(item => item.key === key);
            return setting?.writable === true && setting.value !== null;
          });
        } catch (error) {
          const failure = error instanceof SettingError ? error : new SettingError("setting_failed");
          json(response, failure.status, { error: failure.code }); return;
        }
        json(response, 200, { accepted: true }); return;
      }
      if (request.method === "POST" && url.pathname === "/v1/login") {
        const input = await body(request);
        let credentials: Credentials | undefined;
        if (typeof input.username === "string" && typeof input.password === "string" && typeof input.country === "string" && COUNTRY_RE.test(input.country)) {
          credentials = { username: input.username, password: input.password, country: input.country.toUpperCase() };
        } else if (input.username !== undefined || input.password !== undefined) throw new Error("Invalid credentials");
        const options = typeof input.verifyCode === "string" ? { force: false, verifyCode: input.verifyCode } : typeof input.captcha === "string" && typeof input.captchaId === "string" ? { force: false, captcha: { captchaCode: input.captcha, captchaId: input.captchaId } } : undefined;
        json(response, 200, await eufy.login(credentials, options)); return;
      }
      if (request.method === "GET" && (url.pathname === "/v1/recordings" || url.pathname === "/v1/recording-days")) {
        const serials = [...new Set((url.searchParams.get("cameras") ?? "").split(","))];
        if (!serials.length || serials.length > 100 || serials.some(s => !SERIAL_RE.test(s) || !eufy.hasCamera(s))) throw new Error("Invalid cameras");
        const cancel = new AbortController(); const abort = () => { if (!response.writableFinished) cancel.abort(); }; response.once("close", abort);
        try {
          if (url.pathname === "/v1/recordings" && url.searchParams.get("summary") === "paging") {
            if (serials.length !== 1 || !eufy.recordings.previewPaging) throw new Error("Invalid preview diagnostic");
            const report = await eufy.recordings.previewPaging(serials[0]!, url.searchParams.get("date") ?? "", cancel.signal);
            if (!response.destroyed) json(response, 200, report);
            return;
          }
          const data = url.pathname === "/v1/recording-days"
            ? await eufy.recordings.calendar(serials, url.searchParams.get("month") ?? "", cancel.signal)
            : await eufy.recordings.timeline(serials, url.searchParams.get("date") ?? "", cancel.signal, url.searchParams.get("summary") === "types", url.searchParams.get("tracking") === "1");
          if (!response.destroyed) json(response, 200, data);
        } finally { response.off("close", abort); }
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/recordings/delete-selected") {
        const input = await body(request, 1024);
        if (Object.keys(input).length !== 2 || typeof input.serial !== 'string' || !SERIAL_RE.test(input.serial) ||
            !eufy.hasCamera(input.serial) || typeof input.id !== 'string') throw new Error("Invalid recording");
        const started = performance.now();
        const result = await eufy.recordings.deleteSelected?.({ serial: input.serial, id: input.id }, new AbortController().signal);
        const { outcome, reason, sends, resultCode } = result ??
          { outcome:'rejected', reason:'changed', sends:0, resultCode:null };
        try {
          console.info('HomeBase 2 recording deletion', {
            outcome, reason, sends, resultCode, durationMs: Math.round(performance.now()-started),
          });
        } catch { /* Logging must not obscure the station outcome. */ }
        json(response, 200, { outcome, reason }); return;
      }
      if (request.method === "POST" && url.pathname === "/v1/recordings/delete") {
        // #499: { recordings: [{ serial, id }] } of bridge lists. A sent delete cannot be recalled,
        // so a client that leaves does not cancel it, like /preset. The operation keeps its own bound.
        const input = (await body(request, 16384)).recordings;
        if (!Array.isArray(input) || input.some(item => !item || typeof item !== "object" || typeof item.serial !== "string" || !SERIAL_RE.test(item.serial) || !eufy.hasCamera(item.serial) || typeof item.id !== "string"))
          throw new Error("Invalid recordings");
        const items = input.map(item => ({ serial: item.serial as string, id: item.id as string }));
        json(response, 200, await eufy.recordings.delete(items, new AbortController().signal)); return;
      }
      const recording = RECORDING_RE.exec(url.pathname);
      if (request.method === "GET" && recording && eufy.hasCamera(recording[1]!)) {
        const cancel = new AbortController();
        const abort = () => { if (!response.writableFinished) cancel.abort(); }; response.once("close", abort);
        try {
          if (recording[2]) {
            const format = url.searchParams.get("format") ?? "h264";
            if (format !== "h264" && format !== "native" && format !== "auto") throw new Error("Invalid recording format");
            const hevc = url.searchParams.get('hevc_supported');
            if (hevc !== null && hevc !== 'true' && hevc !== 'false') throw new Error('Invalid HEVC support');
            if (recording[3] === 'video') {
              const context = request.headers['x-eufy-recording-context'];
              if (context !== undefined && (typeof context !== 'string' || !/^[a-f0-9]{32}$/.test(context)))
                throw new Error("Invalid recording context");
              await eufy.recordings.video(recording[1]!, recording[2], cancel.signal, async (result, signal, binding) => {
                signal.throwIfAborted();
                response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': result.size,
                  'Cache-Control': 'no-store', 'X-Eufy-Recording-Media': JSON.stringify(result.media),
                  ...(binding ? { 'X-Eufy-Recording-Context': binding } : {}) });
                await pipeline(createReadStream(result.path), response, { signal });
              }, format, hevc === 'true', attempt => response.setHeader('X-Eufy-Recording-Attempt', String(attempt)), context);
            } else {
              const data = await eufy.recordings.thumbnail(recording[1]!, recording[2], cancel.signal);
              if (!response.destroyed) { response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length, 'Cache-Control': 'no-store' }); response.end(data); }
            }
          } else {
            const data = await eufy.recordings.list(recording[1]!, url.searchParams.get("date") ?? "", cancel.signal);
            if (!response.destroyed) json(response, 200, data);
          }
        } finally { response.off("close", abort); }
        return;
      }
      const refresh = REFRESH_RE.exec(url.pathname);
      if (request.method === "POST" && refresh) {
        if (!eufy.hasCamera(refresh[1]!)) { json(response, 404, { error: "not_found" }); return; }
        // A client that leaves cancels the refresh, so its viewer never keeps the camera awake.
        const cancel = new AbortController(); const abort = () => { if (!response.writableFinished) cancel.abort(); }; response.once("close", abort);
        try {
          const picture = await eufy.refreshSnapshot(refresh[1]!, cancel.signal);
          if (!response.destroyed) json(response, 200, { snapshot_received_at: picture.received });
        } finally { response.off("close", abort); }
        return;
      }
      const match = SNAPSHOT_RE.exec(url.pathname);
      if (request.method === "GET" && match?.[1]) {
        if (capabilitiesOf(match[1])?.snapshot.available === false) { json(response, 503, { error: "capability_unavailable" }); return; }
        const picture = eufy.pictures.get(match[1]);
        if (!picture) { json(response, 404, { error: "no_snapshot" }); return; }
        response.writeHead(200, { "Content-Type": picture.mime, "Content-Length": picture.data.length, "Cache-Control": "no-store" }); response.end(picture.data); return;
      }
      json(response, 404, { error: "not_found" });
    })().catch(error => { if (error instanceof MigrationError && !response.headersSent) { json(response, 409, { error: error.code }); return; } const known = error instanceof RecordingError || error instanceof StationError || error instanceof SnapshotError || error instanceof PresetError || error instanceof PanTiltError || error instanceof LightError || error instanceof EnableError; if (!response.headersSent) json(response, known ? error.status : 400, { error: known ? error.code : "request_failed" }); else response.destroy(); });
  });
  server.requestTimeout = 60_000; server.headersTimeout = 10_000;
  server.on("upgrade", (request, socket, head) => {
    if (!authorized(request, expectedAuth) || request.headers.origin || sockets.clients.size + talkSockets.clients.size >= 40) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); socket.destroy(); return;
    }
    const url = new URL(request.url ?? "/", "http://bridge");
    const path = url.pathname;
    const talk = TALKBACK_RE.exec(path);
    if (talk) {
      if (!eufy.hasCamera(talk[1]!) || eufy.auth.state !== "connected" || talkSockets.clients.size >= 4) { socket.destroy(); return; }
      talkSockets.handleUpgrade(request, socket, head, ws => talkback(ws, talk[1]!));
      return;
    }
    const live = LIVE_RE.exec(path);
    if (path !== "/v1/events" && (!live?.[1] || !eufy.hasCamera(live[1]) || eufy.auth.state !== "connected")) { socket.destroy(); return; }
    sockets.handleUpgrade(request, socket, head, ws => {
      ws.on("error", () => ws.terminate());
      if (path === "/v1/events") {
        eventSocketAlive.set(ws, true);
        ws.on("pong", () => eventSocketAlive.set(ws, true));
        if (eventClients.size === 0) eufy.on("change", onChange);
        eventClients.add(ws);
        // Opt in so older integrations continue receiving only state frames.
        if (url.searchParams.get("notifications") === "1") {
          if (notificationClients.size === 0) eufy.on("notification", onNotification);
          notificationClients.add(ws);
        }
        ws.on("close", () => {
          eventClients.delete(ws);
          if (eventClients.size === 0) eufy.off("change", onChange);
          notificationClients.delete(ws);
          if (notificationClients.size === 0) eufy.off("notification", onNotification);
        });
        sendEventFrame(ws, JSON.stringify(state())); return;
      }
      const serial = live![1]!;
      if (capabilitiesOf(serial)?.live.available === false) { ws.close(1008, "capability_unavailable"); return; }
      let webrtc = url.searchParams.get("transport") === "webrtc";
      const lateAudio = url.searchParams.get("late_audio") === "1";
      let audioSent = false;
      const grant = webrtc ? eufy.media.grant(serial) : null;
      let ready = false;
      const audioReady = (camera: string) => {
        if (camera !== serial || !lateAudio || audioSent || !ready || !webrtc ||
          ws.readyState !== WebSocket.OPEN || eufy.hub.remaining(serial, peer) <= 0 ||
          !eufy.media.lateAudioSupported(serial)) return;
        audioSent = true;
        eufy.off('audio-ready', audioReady);
        ws.send(JSON.stringify({ type: 'audio_ready', path: `/v1/media/${grant}/audio` }));
      };
      let downgraded = false;
      let pendingFrame: Buffer | undefined;
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
      let fallbackReason: 'startup_timeout' | 'playback_timeout' | undefined;
      let fallbackDelay: number | undefined;
      const clearFallback = () => {
        if (fallbackTimer) clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
        fallbackReason = undefined;
        fallbackDelay = undefined;
      };
      const mediaReady = (camera: string) => {
        if (camera !== serial || ready || !webrtc || ws.readyState !== WebSocket.OPEN || eufy.hub.remaining(serial, peer) <= 0) return;
        if (!eufy.media.active(serial)) return;
        ready = true;
        eufy.off('media-ready', mediaReady);
        // Metadata is available at encoder start. JPEG decoding must not gate
        // reader attachment and discard the first encoded video/keyframe.
        // The main stream is always video-only; audio follows in audio_ready
        // once its first frame exists, so the integration must not add an
        // audio source to the main stream.
        ws.send(JSON.stringify({ type: "ready", path: `/v1/media/${grant}`, audio: false, audio_attempt: eufy.audioAttempt?.(serial), fallback: true, fallback_after_ms: Math.max(1, Math.ceil(eufy.hub.remaining(serial, peer) - 5000)) }));
        audioReady(serial);
      };
      const fallback = (reason: 'startup_timeout' | 'playback_timeout' | 'connection_failed' | 'signaling_error' | 'playback_error') => {
        if (!webrtc || ws.readyState !== WebSocket.OPEN) return;
        webrtc = false;
        downgraded = true;
        clearFallback();
        eufy.off('media-ready', mediaReady);
        eufy.off('audio-ready', audioReady);
        if (grant) eufy.media.revoke(grant);
        eufy.diagnostics?.mark(serial, `fallback_${reason}`);
        ws.send(JSON.stringify({ type: 'fallback', reason }));
        // Re-deliver the outstanding frame in JPEG form when one exists, or
        // request the on-demand JPEG encoder so the next decoded frame arrives
        // without extending the lease, resetting its lifetime or starting
        // another camera.
        const hasPending = pendingFrame !== undefined;
        if (pendingFrame) ws.send(pendingFrame, { binary: true });
        pendingFrame = undefined;
        eufy.hub.requestJpeg?.(serial, peer, hasPending);
      };
      const scheduleFallback = (delay: number, reason: 'startup_timeout' | 'playback_timeout') => {
        if (fallbackTimer && fallbackReason === reason && fallbackDelay === delay) {
          fallbackTimer.refresh();
          return;
        }
        clearFallback();
        fallbackReason = reason;
        fallbackDelay = delay;
        fallbackTimer = setTimeout(() => fallback(reason), delay);
        fallbackTimer.unref();
      };
      const peer: Peer = {
        get needsJpeg() { return !webrtc; },
        send: frame => {
          if (!webrtc) { ws.send(frame, { binary: true }); return; }
          pendingFrame = frame;
          ws.send(TICK_MESSAGE);
        },
        sendTick: () => {
          if (!webrtc) return;
          ws.send(TICK_MESSAGE);
        },
        close: (code, reason) => { clearFallback(); eufy.off('media-ready', mediaReady); eufy.off('audio-ready', audioReady); pendingFrame = undefined; ws.close(code, reason); setTimeout(() => ws.terminate(), 500).unref(); },
        get bufferedAmount() { return ws.bufferedAmount; },
      };
      ws.on("close", () => { clearFallback(); eufy.off('media-ready', mediaReady); eufy.off('audio-ready', audioReady); pendingFrame = undefined; if (grant) eufy.media.revoke(grant); eufy.hub.detach(serial, peer); });
      ws.on("message", (data, binary) => {
        const command = binary ? '' : data.toString();
        if (command === 'ack' && downgraded) return; // Ignore in-flight WebRTC acknowledgements.
        if (command === 'ack' || command === 'ack:jpeg' && downgraded) {
          if (eufy.hub.ack(serial, peer)) {
            pendingFrame = undefined;
            if (webrtc) scheduleFallback(6000, 'playback_timeout');
          }
        } else if (command === 'fallback:connection_failed' || command === 'fallback:signaling_error' || command === 'fallback:playback_error') {
          fallback(command.slice(9) as 'connection_failed' | 'signaling_error' | 'playback_error');
        } else ws.close(1008, "Invalid acknowledgement");
      });
      if (webrtc) eufy.on('media-ready', mediaReady);
      if (webrtc && lateAudio) eufy.on('audio-ready', audioReady);
      if (eufy.hub.attach(serial, peer) && webrtc) {
        scheduleFallback(Math.max(0, eufy.hub.remaining(serial, peer) - 5000), 'startup_timeout');
        mediaReady(serial); // A second viewer joins an encoder already running.
      }
    });
  });
  const eventSocketAlive = new WeakMap<WebSocket, boolean>();
  const watchdog = setInterval(() => eufy.hub.tick(), 250);
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (eventSocketAlive.has(ws)) {
        if (!eventSocketAlive.get(ws)) { ws.terminate(); continue; }
        eventSocketAlive.set(ws, false);
      }
      ws.ping();
    }
  }, heartbeatMs);
  const cleanup = () => {
    clearInterval(watchdog);
    clearInterval(heartbeat);
    eufy.off("change", onChange);
    eufy.off("notification", onNotification);
    eventClients.clear();
    notificationClients.clear();
    for (const ws of [...sockets.clients, ...talkSockets.clients]) ws.terminate();
    sockets.close();
    talkSockets.close();
  };
  server.once("shutdown", cleanup);
  server.once("close", cleanup);
  return server;
}
