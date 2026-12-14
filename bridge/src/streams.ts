/**
 * true admits a first viewer, false refuses it for capability, ownership or
 * recording reasons, and 'station_limit' refuses it because the camera's
 * HomeBase already carries its configured number of live cameras.
 */
export type LiveAdmission = boolean | 'station_limit';
/** Close code for a viewer refused by the per-station live limit. 1013 stays generic. */
export const STATION_LIMIT_CLOSE_CODE = 4013;
/**
 * A start that failed before START reached the device. No stream runs that a
 * stop could confirm, so the hub releases the camera instead of quarantining it.
 */
export class StartNotIssued extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "StartNotIssued";
  }
}
const EMPTY_TICK = Buffer.alloc(0);

/** Viewer ownership is independent of HA and of the media encoder. */
export interface Peer {
  send(frame: Buffer): void;
  /** Lease readiness tick for a WebRTC viewer when no JPEG encoder is active. */
  sendTick?(): void;
  /** False for a WebRTC viewer that does not consume JPEG frames. Default true. */
  readonly needsJpeg?: boolean;
  close(code: number, reason: string): void;
  readonly bufferedAmount: number;
}
export interface Control {
  diagnostic?(serial: string, event: "frame_ack" | "viewer_timeout" | "camera_timeout" | "stream_failure" | "no_viewers"): void;
  admit?(serial: string): LiveAdmission;
  /** Absolute session cap in milliseconds for this camera, 120000 unless the backend allows more. */
  bound?(serial: string): number;
  start(serial: string): Promise<void>;
  recover?(serial: string): Promise<string[]>;
  /** True when no HomeBase command, such as a preset move (#229), a pan or tilt step (#430), a floodlight command (#360), a camera switch command (#396) or a guard mode change, is in flight. A recovery starts only then. */
  idle?(): boolean;
  stop(serial: string): Promise<void>;
  disposeMedia(serial: string): void;
  /** Called when an active camera gains JPEG demand (late JPEG viewer, snapshot refresh, or WebRTC fallback). */
  onJpegDemand?(serial: string): void;
  /** Called when an active camera still has WebRTC viewers but no longer has any JPEG viewer. */
  onJpegIdle?(serial: string): void;
}
interface Viewer { peer: Peer; deadline: number; outstanding: boolean }
interface CameraSession {
  viewers: Map<Peer, Viewer>;
  phase: "starting" | "playing" | "stopping";
  started: number;
  /** Absolute cap for this session, clamped to 120 seconds up to one hour. */
  cap: number;
  lastFrame: number;
  retries: number;
  nextStop: number;
  startPending: boolean;
  recoveryAttempted: boolean;
}
export class StreamHub {
  private recovering = false;
  readonly recoveryMetrics = { recovery_attempts: 0, recovery_completed: 0, recovery_failed: 0 };
  private readonly cameras = new Map<string, CameraSession>();
  constructor(private readonly control: Control, private readonly now = () => performance.now()) {}

  attach(serial: string, peer: Peer): boolean {
    let camera = this.cameras.get(serial);
    const admission: LiveAdmission = camera ? true : (this.control.admit?.(serial) ?? true);
    if (this.recovering || admission === false || camera?.phase === "stopping" || (camera?.viewers.size ?? 0) >= 4 || (!camera && this.cameras.size >= 8)) {
      peer.close(1013, "Camera busy or stopping");
      return false;
    }
    if (admission === "station_limit") {
      peer.close(STATION_LIMIT_CLOSE_CODE, "HomeBase live limit reached");
      return false;
    }
    if (!camera) {
      const time = this.now();
      camera = { viewers: new Map(), phase: "starting", started: time, cap: this.cap(serial), lastFrame: time, retries: 0, nextStop: 0, startPending: true, recoveryAttempted: false };
      this.cameras.set(serial, camera);
      // Insert owner BEFORE invoking start; even synchronous events see ownership.
      camera.viewers.set(peer, { peer, deadline: time + 20_000, outstanding: false });
      const owned = camera;
      void this.control.start(serial).catch(error => {
        if (this.cameras.get(serial) !== owned) return;
        if (error instanceof StartNotIssued) this.release(serial, owned, "Camera start failed");
        else this.end(serial, "Camera start failed");
      }).finally(() => { owned.startPending = false; });
    } else {
      camera.viewers.set(peer, { peer, deadline: this.now() + 10_000, outstanding: false });
      if (peer.needsJpeg !== false) this.control.onJpegDemand?.(serial);
    }
    return true;
  }

  /** True when an active camera has at least one viewer that consumes JPEG frames. */
  needsJpeg(serial: string): boolean {
    const camera = this.cameras.get(serial);
    if (!camera || camera.phase === "stopping") return false;
    for (const viewer of camera.viewers.values()) if (viewer.peer.needsJpeg !== false) return true;
    return false;
  }

  /**
   * Transition an existing WebRTC viewer to JPEG fallback on the same owner.
   * When the outstanding tick carried no JPEG payload, allow the next decoded
   * JPEG frame to be delivered without extending the viewer's lease deadline.
   */
  requestJpeg(serial: string, peer: Peer, hasPendingFrame: boolean): void {
    const camera = this.cameras.get(serial);
    const viewer = camera?.viewers.get(peer);
    if (!camera || !viewer || camera.phase === "stopping") return;
    if (viewer.outstanding && !hasPendingFrame) viewer.outstanding = false;
    this.control.onJpegDemand?.(serial);
  }

  private cap(serial: string): number {
    const value = this.control.bound?.(serial);
    return typeof value === "number" && Number.isFinite(value) ? Math.min(3_600_000, Math.max(120_000, Math.round(value))) : 120_000;
  }

  remaining(serial: string, peer: Peer): number {
    const camera = this.cameras.get(serial);
    const viewer = camera?.viewers.get(peer);
    return camera?.phase !== 'stopping' && viewer ? Math.max(0, viewer.deadline - this.now()) : 0;
  }

  ack(serial: string, peer: Peer): boolean {
    const viewer = this.cameras.get(serial)?.viewers.get(peer);
    // A heartbeat without a delivered frame MUST NOT keep a camera awake.
    if (!viewer?.outstanding) return false;
    if (viewer.deadline <= this.now()) { this.control.diagnostic?.(serial, "viewer_timeout"); this.detach(serial, peer); return false; }
    this.control.diagnostic?.(serial, "frame_ack");
    viewer.outstanding = false;
    viewer.deadline = this.now() + 10_000;
    return true;
  }

  frame(serial: string, frame: Buffer): void {
    const camera = this.cameras.get(serial);
    if (!camera || camera.phase === "stopping") return;
    const now = this.now();
    camera.phase = "playing";
    camera.lastFrame = now;
    for (const viewer of camera.viewers.values()) {
      if (viewer.deadline <= now) { this.control.diagnostic?.(serial, "viewer_timeout"); this.detach(serial, viewer.peer); continue; }
      if (!viewer.outstanding && viewer.peer.bufferedAmount < 256_000) {
        viewer.outstanding = true;
        try { viewer.peer.send(frame); } catch { this.detach(serial, viewer.peer); }
      }
    }
  }

  /**
   * Drive WebRTC viewer ticks from live video encoder output when no JPEG
   * encoder is running. Never advances liveness for a JPEG-only camera.
   */
  mediaTick(serial: string): void {
    const camera = this.cameras.get(serial);
    if (!camera || camera.phase === "stopping") return;
    let hasWebrtc = false;
    for (const viewer of camera.viewers.values()) {
      if (viewer.peer.needsJpeg === false) { hasWebrtc = true; break; }
    }
    if (!hasWebrtc) return;
    const now = this.now();
    camera.phase = "playing";
    camera.lastFrame = now;
    for (const viewer of camera.viewers.values()) {
      if (viewer.peer.needsJpeg !== false) continue;
      if (viewer.deadline <= now) { this.control.diagnostic?.(serial, "viewer_timeout"); this.detach(serial, viewer.peer); continue; }
      if (!viewer.outstanding && viewer.peer.bufferedAmount < 256_000) {
        viewer.outstanding = true;
        try {
          if (viewer.peer.sendTick) viewer.peer.sendTick();
          else viewer.peer.send(EMPTY_TICK);
        } catch { this.detach(serial, viewer.peer); }
      }
    }
  }

  /** A late start after cancellation must be stopped again, never resurrected. */
  started(serial: string): boolean {
    const camera = this.cameras.get(serial);
    if (!camera || camera.phase === "stopping" || !camera.viewers.size) {
      void this.control.stop(serial).catch(() => {});
      this.control.disposeMedia(serial);
      return false;
    }
    return true;
  }

  detach(serial: string, peer: Peer): void {
    const camera = this.cameras.get(serial);
    if (!camera?.viewers.delete(peer)) return;
    peer.close(1000, "Viewer closed");
    if (!camera.viewers.size) this.end(serial, "No viewers");
    else if (!this.needsJpeg(serial)) this.control.onJpegIdle?.(serial);
  }

  end(serial: string, reason: string): void {
    const camera = this.cameras.get(serial);
    if (!camera || camera.phase === "stopping") return;
    this.control.diagnostic?.(serial, reason === "No viewers" ? "no_viewers" : "stream_failure");
    camera.phase = "stopping";
    const viewers = [...camera.viewers.keys()];
    camera.viewers.clear();
    for (const peer of viewers) peer.close(1000, reason);
    this.control.disposeMedia(serial);
    this.requestStop(serial, camera);
  }

  /** Ends a camera whose start never reached the device, also after a viewer left. */
  private release(serial: string, camera: CameraSession, reason: string): void {
    if (camera.phase !== "stopping") this.control.diagnostic?.(serial, "stream_failure");
    this.cameras.delete(serial);
    const viewers = [...camera.viewers.keys()];
    camera.viewers.clear();
    for (const peer of viewers) peer.close(1000, reason);
    this.control.disposeMedia(serial);
  }

  private requestStop(serial: string, camera: CameraSession): void {
    camera.retries++;
    camera.nextStop = this.now() + 3_000;
    // Resolution only means issued, not physically stopped. Keep quarantined
    // until the SDK emits the stop event. Never let a new start race a stop.
    void this.control.stop(serial).catch(() => {});
  }

  stopped(serial: string): void {
    const camera = this.cameras.get(serial);
    this.cameras.delete(serial);
    this.control.disposeMedia(serial);
    if (camera) for (const peer of camera.viewers.keys()) peer.close(1000, "Camera stopped");
  }

  tick(): void {
    const time = this.now();
    for (const [serial, camera] of this.cameras) {
      if (camera.phase === "stopping") {
        if (camera.retries < 3 && time >= camera.nextStop) this.requestStop(serial, camera);
        // Stop can be a no-op for a start that never delivered video. Reset the
        // shared transport once, only after all owners, pending starts and
        // HomeBase commands, such as preset moves, floodlight commands and
        // guard mode changes, leave.
        if (this.recoveryReady(camera, time) && (this.control.idle?.() ?? true) && this.control.recover) {
          camera.recoveryAttempted = true; this.recovering = true; this.recoveryMetrics.recovery_attempts++;
          void this.control.recover(serial).then(serials => {
            for (const recovered of serials) if (this.cameras.get(recovered)?.phase === "stopping") this.stopped(recovered);
            this.recoveryMetrics.recovery_completed++;
          }).catch(() => { this.recoveryMetrics.recovery_failed++; }).finally(() => { this.recovering = false; });
        }
        continue;
      }
      for (const viewer of camera.viewers.values()) {
        if (time >= viewer.deadline) { this.control.diagnostic?.(serial, "viewer_timeout"); this.detach(serial, viewer.peer); }
      }
      if (!camera.viewers.size) continue;
      if (time - camera.started >= camera.cap || time - camera.lastFrame >= (camera.phase === "starting" ? 20_000 : 10_000)) {
        this.control.diagnostic?.(serial, "camera_timeout");
        this.end(serial, "Viewing time limit or stalled camera");
      }
    }
  }

  close(): void { for (const serial of this.cameras.keys()) this.end(serial, "Bridge shutting down"); }
  /** Read-only, so a caller can refuse a stopping camera before it becomes a viewer. */
  phase(serial: string): CameraSession["phase"] | undefined { return this.cameras.get(serial)?.phase; }
  get recoveringStation(): boolean { return this.recovering; }
  /** A recovery could start now and waits only for HomeBase commands in flight. */
  get recoveryDue(): boolean {
    const time = this.now();
    for (const c of this.cameras.values()) if (this.recoveryReady(c, time)) return true;
    return false;
  }
  private recoveryReady(camera: CameraSession, time: number): boolean {
    if (camera.phase !== "stopping" || camera.retries < 3 || time < camera.nextStop || camera.recoveryAttempted || this.recovering || this.control.recover === undefined) return false;
    for (const c of this.cameras.values()) if (c.phase !== "stopping" || c.startPending) return false;
    return true;
  }
  get active(): number {
    let count = 0;
    for (const c of this.cameras.values()) if (c.phase !== "stopping") count++;
    return count;
  }
  get quarantined(): number {
    let count = 0;
    for (const c of this.cameras.values()) if (c.phase === "stopping") count++;
    return Math.max(Number(this.recovering), count);
  }
}
