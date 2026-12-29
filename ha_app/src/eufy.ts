import { DiscoveryDiagnostics, diagnosticSoftware, type SupportReport } from './discovery-diagnostics.js';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { GopBuffer } from './gop-buffer.js';
import { JpegFramer } from './jpeg.js';
import { StartNotIssued, StreamHub, STATION_LIMIT_CLOSE_CODE, type Peer } from './streams.js';
import { EnableError, LightError, PanTiltError, PresetError, SettingError, SnapshotError, StationError, TalkbackError, enabledValue, guardMode, lightValue, panTiltDirection, presetIndex } from './errors.js';
import type { SettingValue } from '@keesmod/eufy-mega-client';
import { TalkbackRelay, type TalkbackRelayOptions, type TalkbackTarget } from './talkback.js';
import { StreamDiagnostics } from './diagnostics.js';
import { MediaRelay } from './media.js';
import { LiveVideoDiagnostics, type LiveVideoObservation } from './live-video-diagnostics.js';
import { Storage } from './storage.js';
import { MegaBackend, liveCeilingSeconds } from './mega-backend.js';
import { migrationInventory, MigrationError, parseMigrationInventory } from './migration.js';
import type {
  AccessoryInfo,
  Backend,
  BackendName,
  BackendRecordings,
  Credentials,
  LoginOptions,
  AuthState,
  CameraCapabilities,
  CameraInfo,
  LiveMedia,
  Picture,
} from './backend.js';
export type { Credentials, AuthState, CameraInfo } from './backend.js';

const unavailable = async (): Promise<never> => {
  throw new Error('Recording backend unavailable');
};
// The hub's reasons for a camera or viewer that ran out of time. An unfinished
// refresh only sees 'Viewer closed' when the hub lets its deadline lapse, and
// it rejoins instead while the session still lives.
const refreshTimeouts = new Set(['Viewing time limit or stalled camera', 'Viewer closed']);
const MEDIA_TICK_INTERVAL_MS = 125;
const END_SNAPSHOT_TIMEOUT_MS = 2000;

interface LiveSession {
  codec: 'h264' | 'hevc';
  video: Readable;
  row?: LiveVideoObservation;
  gop: GopBuffer;
  onVideoData: (chunk: unknown) => void;
  lastMediaTick: number;
  lastJpegAt: number;
}

export type JpegSpawner = typeof spawn;
export class Eufy extends EventEmitter {
  migrationError: string | null = null;
  private backend?: Backend;
  private failedSupportReport?: SupportReport;
  private failedSupportAt = 0;
  private readonly setupDiagnostics = new DiscoveryDiagnostics(line => this.emit('discovery_diagnostic', line));
  private loginBusy = false;
  private migrationBusy = false;
  private restoring = false;
  private restoreTask?: Promise<void>;
  private restoreRetryAbort = new AbortController();
  private readonly restoreAbort = new AbortController();
  private encoders = new Map<string, ChildProcessWithoutNullStreams>();
  private liveSessions = new Map<string, LiveSession>();
  private snapshotGrabs = new Map<string, { child: ChildProcessWithoutNullStreams; timer: ReturnType<typeof setTimeout> }>();
  private livePictures = new Map<string, Picture>();
  readonly pictures = new Map<string, Picture>();
  /** The backend picture object last copied per camera, see bind(). */
  private readonly backendPictures = new Map<string, Picture>();
  /** One bounded row per live session for the video path, kept next to the backend's audio rows. */
  readonly liveVideo = new LiveVideoDiagnostics();
  private readonly liveVideoRows = new Map<string, LiveVideoObservation>();
  readonly diagnostics = new StreamDiagnostics(undefined, undefined, (serial, event) => {
    this.liveVideoRows.get(serial)?.mark(event);
    this.backend?.recordAudioEvent?.(serial, event);
  });
  readonly media = new MediaRelay((serial) => this.hub.end(serial, 'Video encoder failed'), this.diagnostics,
    serial => this.emit('audio-ready', serial),
    serial => this.onMediaOutput(serial));
  private readonly unavailableRecordings: BackendRecordings = {
    busy: false,
    metrics: { queries: 0, downloads: 0, completed: 0, remuxed: 0, transcoded: 0, cancelled: 0 },
    list: unavailable,
    timeline: unavailable,
    calendar: unavailable,
    thumbnail: unavailable,
    video: unavailable,
    delete: unavailable,
    close() {},
  };
  get recordings() {
    return this.backend?.recordings ?? this.unavailableRecordings;
  }
  get stations() {
    return this.backend?.stations;
  }
  get presets() {
    return this.backend?.presets;
  }
  get panTilts() {
    return this.backend?.panTilts;
  }
  get talkbacks() {
    return this.backend?.talkbacks;
  }
  get lights() {
    return this.backend?.lights;
  }
  get enables() {
    return this.backend?.enables;
  }
  get notifications() {
    return this.backend?.notifications;
  }
  readonly metrics = {
    start_requests: 0,
    stop_requests: 0,
    started_events: 0,
    stopped_events: 0,
    frames: 0,
    snapshot_refresh_requests: 0,
    snapshot_refresh_completed: 0,
    snapshot_refresh_failed: 0,
    last_start_request: null as string | null,
    last_stop_request: null as string | null,
    last_started_event: null as string | null,
    last_stopped_event: null as string | null,
  };
  auth: AuthState = { state: 'unconfigured' };
  /** Configured concurrent live cameras per HomeBase, reported in state. */
  liveStreamsPerStation = 1;
  /** Configured session cap in seconds for cameras without a battery value, reported in state. */
  liveMaxSecondsMains = 120;
  /** Configured own session caps in seconds of listed cameras, for the evidence window (#381). */
  liveMaxSecondsCameras: ReadonlyMap<string, number> = new Map();
  /** A refresh keeps a frame this long after its first, while a waking camera may still adjust exposure. */
  snapshotRefreshSettleMs = 1000;
  /**
   * HomeBase commands handed to the backend and not yet settled: preset moves
   * (#229), pan and tilt steps (#430), floodlight commands (#360), camera
   * switch commands (#396), setting edits (#563) and guard mode changes.
   * A HomeBase recovery waits for them.
   */
  private commandsInFlight = 0;
  readonly hub = new StreamHub({
    diagnostic: (serial, event) => this.diagnostics.mark(serial, event),
    admit: (serial) => {
      if (this.recordings.busy || !this.backend?.connected) return false;
      return this.backend.canStartLive(serial);
    },
    bound: (serial) => this.backend?.liveBoundMs?.(serial) ?? 120_000,
    recover: (serial) => this.recoverStation(serial),
    idle: () => this.commandsInFlight === 0,
    start: async (serial) => {
      if (this.recordings.busy) throw new StartNotIssued(new Error('Recording operation in progress'));
      if (!this.backend?.connected) throw new StartNotIssued(new Error('Disconnected'));
      // The row exists before the session's first mark, so it carries start.
      const row = this.liveVideo.begin(this.cameraModel(serial));
      this.liveVideoRows.get(serial)?.finish('closed');
      this.liveVideoRows.set(serial, row);
      this.diagnostics.begin(serial);
      this.metrics.start_requests++;
      this.metrics.last_start_request = new Date().toISOString();
      // The library reports start_issued before it hands START to a session.
      // A failure without it, such as a camera that never connects, left
      // nothing on the device to stop.
      let issued = false;
      try {
        await this.backend.startLive(serial, this.backend.liveBoundMs?.(serial), progress => {
          if (progress.stage === 'start_issued') issued = true;
          row.startStage(progress);
        });
      } catch (error) {
        row.finish('failed');
        throw issued ? error : new StartNotIssued(error);
      }
      row.correlate(this.backend?.audioAttempt?.(serial));
    },
    stop: async (serial) => {
      this.metrics.stop_requests++;
      this.metrics.last_stop_request = new Date().toISOString();
      await this.backend?.stopLive(serial);
    },
    disposeMedia: (serial) => {
      this.diagnostics.finish(serial);
      this.media.stop(serial);
      const row = this.liveVideoRows.get(serial);
      this.liveVideoRows.delete(serial);
      row?.finish('ended');
      const session = this.liveSessions.get(serial);
      this.liveSessions.delete(serial);
      if (session) session.video.off('data', session.onVideoData);
      const encoder = this.encoders.get(serial);
      this.encoders.delete(serial);
      if (encoder) {
        if (session) session.video.unpipe(encoder.stdin);
        encoder.stdin.destroy();
        encoder.kill('SIGKILL');
      }
      const picture = this.livePictures.get(serial);
      this.livePictures.delete(serial);
      const gop = session?.gop.drain() ?? [];
      session?.gop.clear();
      if (encoder && picture) {
        this.pictures.set(serial, picture);
        this.emit('change');
      } else if (gop.length > 0 && session) {
        this.captureEndSnapshot(serial, session.codec, gop);
      } else if (picture) {
        this.pictures.set(serial, picture);
        this.emit('change');
      }
    },
    onJpegDemand: (serial) => this.ensureJpegEncoder(serial),
    onJpegIdle: (serial) => this.stopJpegEncoder(serial),
  });
  constructor(
    private readonly storage: Storage,
    readonly backendName: BackendName = 'mega',
    diagnostics = false,
    private readonly backendFactory: (storage: Storage, busy: () => boolean | 'live_busy' | 'live_stopping') => Backend =
      (storage, busy) => new MegaBackend(storage, busy),
    private readonly spawnJpeg: JpegSpawner = spawn,
  ) {
    super();
    this.diagnostics.enabled = diagnostics;
    this.on('backend_fault', code => { if (!this.backend) this.setupDiagnostics.fault(code); });
  }
  restore(): Promise<void> {
    if (this.restoreTask) return this.restoreTask;
    this.restoreRetryAbort = new AbortController();
    const task = this.restoreSaved();
    this.restoreTask = task;
    void task.finally(() => { if (this.restoreTask === task) this.restoreTask = undefined; }).catch(() => {});
    return task;
  }
  async acceptMigration(value: unknown): Promise<void> {
    if (this.migrationBusy) throw new MigrationError('bridge_busy');
    this.migrationBusy = true;
    try {
      const inventory = parseMigrationInventory(value, await this.storage.read('bridge-id'));
      const previous = await this.storage.read('migration-inventory.json');
      if (previous) {
        const parsed = parseMigrationInventory(JSON.parse(previous), inventory.bridge_id);
        if (JSON.stringify(parsed) !== JSON.stringify(inventory)) throw new MigrationError('inventory_already_saved');
        return;
      }
      if (this.backend || this.loginBusy || this.hub.active || this.recordings.busy)
        throw new MigrationError('bridge_busy');
      await this.restoreTask?.catch(() => {});
      await this.storage.writeOnce('migration-inventory.json', JSON.stringify(inventory));
      this.migrationError = null;
      void this.restore().catch(() => {});
    } finally { this.migrationBusy = false; }
  }
  private async restoreSaved(): Promise<void> {
    const signal = AbortSignal.any([this.restoreAbort.signal, this.restoreRetryAbort.signal]);
    this.restoring = true;
    this.auth = { state: 'connecting' };
    this.emit('change');
    try {
      const inventory = await migrationInventory(this.storage);
      let saved = await this.storage.read('mega-credentials.json');
      if (!saved && inventory?.backend === 'mega' && await this.storage.exists('mega-session.json'))
        saved = await this.storage.read('credentials.json');
      if (!saved) {
        this.auth = { state: 'unconfigured' };
        return;
      }
      const credentials = JSON.parse(saved) as Credentials;
      let retryDelay = 5000;
      while (!signal.aborted) {
        try {
          await this.loginAttempt(credentials);
          return;
        } catch (error) {
          if (error instanceof MigrationError) throw error;
          if (signal.aborted) return;
          // Startup can precede working DNS/networking. Retry failed SDK
          // initialization, but never retry a returned password/2FA challenge.
          this.auth = { state: 'connecting' };
          this.emit('change');
          this.emit('restore_retry');
          await delay(retryDelay, undefined, { signal });
          retryDelay = Math.min(retryDelay * 2, 60_000);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof MigrationError) this.migrationError = error.code;
        this.auth = { state: 'error' };
        throw error;
      }
    } finally {
      this.restoring = false;
      this.emit('change');
    }
  }
  async login(credentials?: Credentials, options?: LoginOptions): Promise<AuthState> {
    if (this.restoring) {
      if (!credentials) throw new Error('Saved login is still being restored');
      // User-provided credentials supersede automatic retries. Wait for an
      // in-flight attempt to settle so two SDK owners can never overlap.
      this.restoreRetryAbort.abort();
      await this.restoreTask;
    }
    if (this.restoreAbort.signal.aborted) throw new Error('Bridge is shutting down');
    return this.loginAttempt(credentials, options);
  }
  private async loginAttempt(
    credentials?: Credentials,
    options?: LoginOptions,
  ): Promise<AuthState> {
    if (this.migrationBusy) throw new MigrationError('bridge_busy');
    if (this.loginBusy) throw new Error('Login already in progress');
    if (this.commandsInFlight) throw new Error('Device command in progress');
    if (credentials && (this.hub.active || this.hub.quarantined || this.recordings.busy))
      throw new Error('Stop viewers before reauthenticating');
    this.loginBusy = true;
    try {
      await migrationInventory(this.storage);
      if (credentials) {
        this.auth = { state: 'connecting' };
        this.emit('change');
        await this.backend?.close();
        this.backend = undefined;
        this.cancelAllSnapshotGrabs();
        this.pictures.clear();
        this.backendPictures.clear();
        const busy = () =>
          this.hub.active
            ? ('live_busy' as const)
            : this.hub.quarantined
              ? ('live_stopping' as const)
              : false;
        this.backend = this.backendFactory(this.storage, busy);
        this.bind(this.backend);
      }
      if (!this.backend) throw new Error('Credentials required');
      this.auth = { state: 'connecting' };
      this.auth = await this.backend.login(credentials, options);
      if (this.auth.state === 'connected') {
        this.migrationError = null;
        this.emit('change');
      }
      if (credentials) await this.storage.write('mega-credentials.json', JSON.stringify(credentials));
      if (this.restoreAbort.signal.aborted) {
        await this.backend.close();
        return this.auth;
      }
      return this.auth;
    } catch (error) {
      if (error instanceof MigrationError) {
        this.migrationError = error.code;
        const failureReport = this.backend?.supportReport?.();
        if (failureReport) { this.failedSupportReport = failureReport; this.failedSupportAt = performance.now(); }
        await this.backend?.close();
        this.backend = undefined;
        this.emit('backend_fault', error.code);
      }
      this.auth = { state: this.restoring ? 'connecting' : 'error' };
      throw error;
    } finally {
      this.loginBusy = false;
      this.emit('change');
    }
  }
  private bind(backend: Backend): void {
    backend.on('change', () => {
      this.auth = backend.auth;
      // The backend stores a new object per cover but emits change for any
      // update. Copying only a new cover keeps a newer live frame or refreshed
      // snapshot from reverting to the older cover.
      for (const [serial, picture] of backend.pictures) {
        if (this.backendPictures.get(serial) === picture) continue;
        this.backendPictures.set(serial, picture);
        this.pictures.set(serial, picture);
      }
      this.emit('change');
    });
    backend.on('storage_error', () => this.emit('storage_error'));
    backend.on('discovery_diagnostic', line => this.emit('discovery_diagnostic', line));
    backend.on('backend_fault', (code, detail) =>
      this.emit('backend_fault', code, ...(detail ? [detail] : [])));
    backend.on('standalone_not_admitted', (model) => this.emit('standalone_not_admitted', model));
    backend.on('model_variant', (model) => this.emit('model_variant', model));
    backend.on('live_limit_unmatched', (unmatched, listed) => this.emit('live_limit_unmatched', unmatched, listed));
    backend.on('notification', (event) => this.emit('notification', event));
    backend.on('disconnected', () => this.hub.close());
    backend.on('camera-removed', (serial) => {
      this.hub.end(serial, 'Device removed');
      this.cancelSnapshotGrab(serial);
      this.pictures.delete(serial);
      this.backendPictures.delete(serial);
    });
    backend.on('live-stop', ({ serial, confirmed }) => {
      this.metrics.stopped_events++;
      this.metrics.last_stopped_event = new Date().toISOString();
      if (confirmed) this.hub.stopped(serial);
      else this.hub.end(serial, 'Device stop unconfirmed');
    });
    backend.on(
      'live-start',
      ({ serial, videoCodec, audioSupported, fps, video, audio, source, catchUp }: LiveMedia) => {
        this.metrics.started_events++;
        this.metrics.last_started_event = new Date().toISOString();
        // Audio rides its own reader, so its transport failing ends only the
        // late audio delivery. The video session and camera ownership continue.
        audio.on('error', () => { this.diagnostics.mark(serial, 'audio_transport_error'); this.media.stopAudio(serial); });
        if (!this.hub.started(serial)) {
          video.resume();
          audio.resume();
          return;
        }
        if (this.liveSessions.has(serial)) {
          this.hub.end(serial, 'Duplicate stream');
          video.resume();
          return;
        }
        const codec = videoCodec;
        if (!codec) {
          this.hub.end(serial, 'Unsupported codec');
          video.resume();
          return;
        }
        this.cancelSnapshotGrab(serial);
        this.diagnostics.mark(serial, codec);
        const row = this.liveVideoRows.get(serial);
        row?.correlate(this.backend?.audioAttempt?.(serial));
        // Diagnostics observe the P2P input, before any pacing on the camera's clock.
        const input = source ?? { video, audio };
        row?.attach(input.video, codec);
        // A host that decodes slower than the camera sends skips to key frames (#430).
        if (catchUp) {
          row?.catchUp(catchUp.report);
          catchUp.onCatchUp(() => this.diagnostics.mark(serial, 'video_catch_up'));
        }
        // The library's startup classification is observation only. It no
        // longer selects a pipeline: audio always travels through the late
        // audio reader, and audio_late marks its first complete frame.
        this.diagnostics.mark(serial, audioSupported ? 'audio_supported' : 'audio_absent');
        input.video.once('data', () => this.diagnostics.mark(serial, 'video_input'));
        input.audio.once('data', () => this.diagnostics.mark(serial, 'audio_input'));
        const gop = new GopBuffer(codec);
        const session: LiveSession = {
          codec,
          video,
          row,
          gop,
          onVideoData: (chunk: unknown) => {
            if (Buffer.isBuffer(chunk)) gop.push(chunk);
          },
          lastMediaTick: -Infinity,
          lastJpegAt: -Infinity,
        };
        this.liveSessions.set(serial, session);
        video.on('error', () => this.hub.end(serial, 'Camera transport failed'));
        // Observe chunks before media.start() puts video into flowing mode, so
        // pre-buffered chunks are never missed by GOP replay or on-demand JPEG.
        video.prependListener('data', session.onVideoData);
        this.media.start(serial, codec, video, audio, fps, row);
        // Start the software MJPEG encoder only when a viewer needs JPEG
        // (legacy JPEG viewer, snapshot refresh, or WebRTC fallback). While
        // only WebRTC viewers are attached, keep the current GOP buffered so
        // an on-demand JPEG encoder or end-of-session snapshot decodes at once.
        if (this.hub.needsJpeg(serial)) this.ensureJpegEncoder(serial);
        this.emit('media-ready', serial);
      },
    );
  }
  private onMediaOutput(serial: string): void {
    const session = this.liveSessions.get(serial);
    if (!session) return;
    const now = performance.now();
    if (this.encoders.has(serial) && now - session.lastJpegAt < MEDIA_TICK_INTERVAL_MS * 2) return;
    if (now - session.lastMediaTick < MEDIA_TICK_INTERVAL_MS) return;
    session.lastMediaTick = now;
    this.hub.mediaTick(serial);
  }
  private ensureJpegEncoder(serial: string): void {
    const session = this.liveSessions.get(serial);
    if (!session || this.encoders.has(serial)) return;
    session.video.off('data', session.onVideoData);
    const replay = session.gop.drain();
    session.row?.jpegActive();
    const encoder = this.spawnJpeg(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-threads',
        '1',
        '-probesize',
        '32768',
        '-analyzeduration',
        '100000',
        '-f',
        session.codec,
        '-i',
        'pipe:0',
        '-an',
        '-vf',
        "fps=8,scale='min(960,iw)':-2",
        '-threads',
        '1',
        '-q:v',
        '6',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.encoders.set(serial, encoder);
    const framer = new JpegFramer((frame) => {
      if (this.encoders.get(serial) !== encoder) return;
      session.lastJpegAt = performance.now();
      this.diagnostics.mark(serial, 'jpeg_frame');
      session.row?.jpeg(frame.length);
      this.metrics.frames++;
      this.livePictures.set(serial, {
        data: frame,
        mime: 'image/jpeg',
        received: new Date().toISOString(),
      });
      this.hub.frame(serial, frame);
    });
    encoder.stdout.on('data', (chunk: Buffer) => {
      if (this.encoders.get(serial) !== encoder) return;
      try {
        framer.push(chunk);
      } catch {
        this.hub.end(serial, 'Invalid media');
      }
    });
    this.diagnostics.encoder(serial, 'jpeg', encoder, () => this.encoders.get(serial) !== encoder);
    encoder.stdin.on('error', () => {
      if (this.encoders.get(serial) === encoder) this.hub.end(serial, 'Encoder input failed');
    });
    encoder.on('error', () => {
      if (this.encoders.get(serial) === encoder) this.hub.end(serial, 'Encoder unavailable');
    });
    encoder.on('exit', () => {
      if (this.encoders.get(serial) === encoder) this.hub.end(serial, 'Encoder stopped');
    });
    for (const chunk of replay) encoder.stdin.write(chunk);
    session.video.pipe(encoder.stdin);
  }
  private stopJpegEncoder(serial: string): void {
    const encoder = this.encoders.get(serial);
    if (!encoder) return;
    this.encoders.delete(serial);
    const picture = this.livePictures.get(serial);
    this.livePictures.delete(serial);
    if (picture && this.pictures.get(serial) !== picture) {
      this.pictures.set(serial, picture);
      this.emit('change');
    }
    const session = this.liveSessions.get(serial);
    if (session) {
      session.lastJpegAt = -Infinity;
      session.row?.jpegIdle();
      session.video.unpipe(encoder.stdin);
      session.gop.drain();
      session.video.prependListener('data', session.onVideoData);
    }
    encoder.stdin.destroy();
    encoder.kill('SIGKILL');
  }
  /**
   * Best-effort single-frame JPEG decode from the last buffered GOP after a
   * WebRTC-only live view ends, keeping the idle snapshot fresh (#182) without
   * running a continuous MJPEG encoder during WebRTC playback.
   */
  private captureEndSnapshot(serial: string, codec: 'h264' | 'hevc', gop: Buffer[]): void {
    if (this.restoreAbort.signal.aborted || !this.hasCamera(serial) || !gop.length) return;
    this.cancelSnapshotGrab(serial);
    const prior = this.pictures.get(serial);
    const received = new Date().toISOString();
    const child = this.spawnJpeg(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-threads',
        '1',
        '-probesize',
        '32768',
        '-analyzeduration',
        '100000',
        '-f',
        codec,
        '-i',
        'pipe:0',
        '-an',
        '-frames:v',
        '1',
        '-vf',
        "scale='min(960,iw)':-2",
        '-threads',
        '1',
        '-q:v',
        '6',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let settled = false;
    const cleanup = (kill: boolean) => {
      if (settled) return;
      settled = true;
      const entry = this.snapshotGrabs.get(serial);
      if (entry?.child === child) {
        clearTimeout(entry.timer);
        this.snapshotGrabs.delete(serial);
      }
      if (kill) {
        child.stdin.destroy();
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => cleanup(true), END_SNAPSHOT_TIMEOUT_MS);
    timer.unref();
    this.snapshotGrabs.set(serial, { child, timer });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    const framer = new JpegFramer((frame) => {
      if (settled || this.snapshotGrabs.get(serial)?.child !== child) return;
      cleanup(true);
      if (!this.restoreAbort.signal.aborted && this.hasCamera(serial) && this.pictures.get(serial) === prior) {
        this.pictures.set(serial, { data: frame, mime: 'image/jpeg', received });
        this.emit('change');
      }
    });
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      try {
        framer.push(chunk);
      } catch {
        cleanup(true);
      }
    });
    child.on('error', () => cleanup(false));
    // Wait for 'close' rather than 'exit' so buffered stdout JPEG bytes drain first.
    child.on('close', () => cleanup(false));
    for (const chunk of gop) child.stdin.write(chunk);
    child.stdin.end();
  }
  private cancelSnapshotGrab(serial: string): void {
    const entry = this.snapshotGrabs.get(serial);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.snapshotGrabs.delete(serial);
    entry.child.stdin.destroy();
    entry.child.kill('SIGKILL');
  }
  private cancelAllSnapshotGrabs(): void {
    for (const serial of [...this.snapshotGrabs.keys()]) this.cancelSnapshotGrab(serial);
  }
  private async recoverStation(serial: string): Promise<string[]> {
    if (!this.backend || this.hub.active || this.recordings.busy)
      throw new Error('Station still owned');
    return this.backend.recoverStation(serial);
  }
  /**
   * Wakes the camera as an internal hub viewer and keeps one of its frames as
   * the snapshot. Admission, the HomeBase limit, timeouts, the confirmed stop
   * and recovery stay the hub's job.
   */
  async refreshSnapshot(serial: string, signal?: AbortSignal): Promise<Picture> {
    this.metrics.snapshot_refresh_requests++;
    try {
      const capabilities = this.cameraCapabilities(serial);
      if (capabilities?.snapshot.available === false || capabilities?.live.available === false) throw new SnapshotError('capability_unavailable');
      if (this.auth.state !== 'connected' || !this.backend?.connected) throw new SnapshotError('not_connected');
      if (this.recordings.busy) throw new SnapshotError('recording_busy');
      if (this.hub.phase(serial) === 'stopping' || this.hub.recoveringStation) throw new SnapshotError('live_stopping');
      return await this.captureSnapshot(serial, signal);
    } catch (error) {
      this.metrics.snapshot_refresh_failed++;
      throw error;
    }
  }
  /**
   * A preset move (#229). A running HomeBase recovery, bounded by
   * recoverStation, refuses it before any client call, and so does a due
   * recovery. A camera that is only stopping, also after a failed recovery,
   * does not.
   */
  async movePreset(serial: string, preset: unknown): Promise<void> {
    const index = presetIndex(preset);
    const presets = this.presets;
    if (!presets) throw new PresetError('not_connected');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new PresetError('station_busy');
    await this.stationCommand(() => presets.move(serial, index));
  }
  /**
   * A pan or tilt step (#430), under the same rules as a preset move. A
   * running or due HomeBase recovery refuses it before any client call.
   */
  async panTiltStep(serial: string, direction: unknown): Promise<void> {
    const value = panTiltDirection(direction);
    const panTilts = this.panTilts;
    if (!panTilts) throw new PanTiltError('not_connected');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new PanTiltError('station_busy');
    await this.stationCommand(() => panTilts.step(serial, value));
  }
  /**
   * A talkback session (#434) for a camera whose live view the hub plays. A
   * running or due HomeBase recovery refuses it before any client call. The
   * start counts as a HomeBase command, the session itself does not: it ends
   * with the live view at the latest.
   */
  async startTalkback(serial: string, options?: TalkbackRelayOptions): Promise<TalkbackRelay> {
    const talkbacks = this.talkbacks;
    if (!talkbacks) throw new TalkbackError('not_connected');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new TalkbackError('station_busy');
    if (this.hub.phase(serial) !== 'playing') throw new TalkbackError('live_not_running');
    let target!: TalkbackTarget;
    await this.stationCommand(async () => { target = await talkbacks.start(serial); });
    return new TalkbackRelay(target, options);
  }
  /**
   * A floodlight command (#360), under the same rules as a preset move. A
   * running or due HomeBase recovery refuses it before any client call.
   */
  async setLight(serial: string, on: unknown): Promise<void> {
    const value = lightValue(on);
    const lights = this.lights;
    if (!lights) throw new LightError('not_connected');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new LightError('station_busy');
    await this.stationCommand(() => lights.set(serial, value));
  }
  /**
   * A camera switch command (#396), under the same rules as a floodlight
   * command. A running or due recovery refuses it before any client call.
   */
  async setEnabled(serial: string, enabled: unknown): Promise<void> {
    const value = enabledValue(enabled);
    const enables = this.enables;
    if (!enables) throw new EnableError('not_connected');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new EnableError('station_busy');
    await this.stationCommand(() => enables.set(serial, value));
  }
  /** Settings share the station command and recovery guard with the camera switches. */
  async setDeviceSetting(kind: 'camera' | 'station', serial: string, key: string, value: SettingValue, offered?: () => boolean): Promise<void> {
    const backend = this.backend;
    if (this.loginBusy || this.restoreAbort.signal.aborted || this.auth.state !== 'connected' || !backend?.connected)
      throw new SettingError('not_connected');
    if (!backend.setDeviceSetting) throw new SettingError('unsupported_setting');
    if (this.hub.recoveringStation || this.hub.recoveryDue) throw new SettingError('station_busy');
    await this.stationCommand(() => backend.setDeviceSetting!(kind, serial, key, value, offered));
  }
  /**
   * A guard mode change. A due recovery refuses it before any client call.
   * While a recovery runs, the client's lock refuses a change on the HomeBase
   * it recovers with station_busy, and a change on another HomeBase goes ahead.
   */
  async setMode(serial: string, value: unknown): Promise<void> {
    const mode = guardMode(value);
    const stations = this.stations;
    if (!stations) throw new StationError('station_unavailable');
    if (this.hub.recoveryDue) throw new StationError('station_busy', 409);
    await this.stationCommand(() => stations.setMode(serial, mode));
  }
  /**
   * Counts one HomeBase command handed to the backend until it settles. The
   * hub starts no recovery while one is in flight, so neither can make the
   * other fail, and a due recovery refuses new commands, so they cannot
   * postpone it without bound. Callers check the hub and call this without an
   * await in between.
   */
  private async stationCommand(run: () => Promise<void>): Promise<void> {
    this.commandsInFlight++;
    try {
      await run();
    } finally {
      this.commandsInFlight--;
    }
  }
  private captureSnapshot(serial: string, signal?: AbortSignal): Promise<Picture> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const initial = this.pictures.get(serial);
      let latest: Buffer | undefined, received = '', first: number | undefined, done = false;
      const finish = (error?: unknown) => {
        if (done) return;
        // Done before the detach, so the close it causes is ignored.
        done = true;
        clearTimeout(guard);
        signal?.removeEventListener('abort', aborted);
        try {
          if (error || !latest) { reject(error ?? new SnapshotError('refresh_failed')); return; }
          // The session's newest decoded frame, also one the hub skipped for this viewer in
          // the same FFmpeg chunk, so its promotion at the session end keeps this time.
          // A camera that stopped by itself has promoted that frame already, so keep a
          // picture stored during the refresh that is not older than this frame.
          const live = this.livePictures.get(serial), stored = this.pictures.get(serial);
          const picture = live ?? (stored && (stored.data === latest || (stored !== initial && stored.received >= received))
            ? stored : { data: latest, mime: 'image/jpeg', received });
          this.pictures.set(serial, picture);
          this.metrics.snapshot_refresh_completed++;
          resolve(picture);
          if (picture !== stored) this.emit('change');
        } finally { this.hub.detach(serial, peer); }
      };
      const peer: Peer = {
        bufferedAmount: 0,
        send: frame => {
          latest = frame;
          received = new Date().toISOString();
          const now = performance.now();
          first ??= now;
          // Deferred, because the hub is still delivering this frame to other viewers.
          if (now - first >= this.snapshotRefreshSettleMs) queueMicrotask(() => finish());
          else queueMicrotask(() => { if (!done) this.hub.ack(serial, peer); });
        },
        close: (code, reason) => {
          // A viewer that joins a session gets 10 s for a frame, also while the camera
          // still starts. Rejoin while the session lives, so the hub's first-frame and
          // stall timeouts decide. A refused rejoin has already closed this peer.
          const phase = this.hub.phase(serial);
          if (!done && !latest && reason === 'Viewer closed' && (phase === 'starting' || phase === 'playing') && this.hub.attach(serial, peer)) return;
          finish(latest ? undefined : new SnapshotError(code === STATION_LIMIT_CLOSE_CODE ? 'station_limit'
            : code === 1013 ? 'camera_busy' : refreshTimeouts.has(reason) ? 'refresh_timeout' : 'refresh_failed'));
        },
      };
      const aborted = () => finish(signal?.reason ?? new SnapshotError('refresh_failed'));
      const guard = setTimeout(() => finish(latest ? undefined : new SnapshotError('refresh_timeout')), 30_000);
      signal?.addEventListener('abort', aborted, { once: true });
      if (this.hub.attach(serial, peer)) this.diagnostics.mark(serial, 'snapshot_refresh');
    });
  }
  audioAttempt(serial: string): number | undefined { return this.backend?.audioAttempt?.(serial); }
  async downloadDiagnostics(): Promise<SupportReport> {
    const backend = this.backend;
    if (this.loginBusy) return {...this.supportReport('busy'), homebase2_switch_refresh:'busy'};
    if (!backend?.refreshDiagnostics)
      return this.supportReport();
    const refresh = await backend.refreshDiagnostics(this.loginBusy);
    if (this.loginBusy) return {...this.supportReport('busy'), homebase2_switch_refresh:'busy'};
    return this.supportReport(this.backend === backend ? refresh : undefined);
  }
  supportReport(refresh?: 'busy' | ReadonlyMap<string, import('./discovery-diagnostics.js').SwitchRefresh>): SupportReport {
    const setup = this.setupDiagnostics.report();
    const report = this.backend?.supportReport?.(refresh) ?? this.failedSupportReport ?? setup;
    // The failed report keeps the counts of its closed client, the setup report has none (#185).
    return {...report, homebase2_switch_reports: this.backend ? report.homebase2_switch_reports : null, standalone_pushes: report.standalone_pushes ?? null, accessory_observations: report.accessory_observations ?? null, keypad_parameters: report.keypad_parameters ?? null, entry_sensor_parameters: report.entry_sensor_parameters ?? null, live_max_seconds_cameras: report.live_max_seconds_cameras ?? null, live_video: this.liveVideo.report(liveCeilingSeconds(this.liveMaxSecondsMains, this.liveMaxSecondsCameras) * 1000 + 900_000), cache_age_ms: report === this.failedSupportReport ? Math.max(0, Math.round(performance.now() - this.failedSupportAt)) : 0, software: diagnosticSoftware(), generated_at:setup.generated_at, recent_events:
      report === setup ? setup.recent_events : [...report.recent_events, ...setup.recent_events]
        .sort((a,b) => String(a.timestamp).localeCompare(String(b.timestamp))).slice(-100)};
  }
  inventory(): CameraInfo[] {
    return (
      this.backend
        ?.inventory()
        .map((d) => ({
          ...d,
          snapshot_received_at: this.pictures.get(d.serial)?.received ?? d.snapshot_received_at,
        })) ?? []
    );
  }
  cameraCapabilities(serial: string): CameraCapabilities | undefined {
    if (!this.backend) return undefined;
    return this.backend.cameraCapabilities
      ? this.backend.cameraCapabilities(serial)
      : this.backend.inventory().find((camera) => camera.serial === serial)?.capabilities;
  }
  private cameraModel(serial: string): string {
    if (!this.backend) return '';
    return (
      (this.backend.cameraModel
        ? this.backend.cameraModel(serial)
        : this.backend.inventory().find((camera) => camera.serial === serial)?.model) ?? ''
    );
  }
  hasCamera(serial: string): boolean {
    return this.backend?.hasCamera(serial) ?? false;
  }
  /** HomeBase accessories and recognized chimes for the state frame, none without a backend (#275). */
  accessories(): AccessoryInfo[] {
    return this.backend?.accessories?.() ?? [];
  }
  async close(): Promise<void> {
    this.restoreAbort.abort();
    this.recordings.close();
    this.hub.close();
    this.cancelAllSnapshotGrabs();
    await delay(1500);
    await this.backend?.close();
    this.liveVideo.close();
    await this.storage.flush();
  }
}
