/**
 * Release live frames on the camera's clock (#230, #231).
 *
 * A camera key frame can take half a second to arrive over P2P while the
 * camera's own timestamps stay even. The live encoder stamps frames with their
 * arrival time, so that pause reached the browser as a freeze every two
 * seconds. Here each frame waits until an anchor plus its camera time plus a
 * fixed playout delay, so the encoder sees the camera's even rhythm.
 *
 * Each track keeps its own anchor: the smallest arrival minus camera time over
 * a sliding window, so the fastest delivery waits the full delay and no frame
 * waits longer. A frame later than its slot leaves at once, and while the
 * consumers keep up the buffer never holds more than the delay. Video and
 * audio keep separate anchors so late audio never delays video, while audio
 * aligns its release slot to the video anchor (minus the downstream Opus vs
 * H.264 pipeline lead, floored at LIVE_AUDIO_MIN_DELAY_MS above its own anchor)
 * whenever both tracks share one camera clock. Bytes without timing, from
 * before the first frame the library timed or from an older library, pass
 * straight through in order.
 *
 * The camera sends at its own rate, whether or not the consumers keep up. A
 * host that decodes the camera's video slower than it arrives used to collect
 * the rest in the paced stream, so the live view fell further behind with
 * every second, up to half a minute by the session's end (#430). The video
 * track therefore writes only while its consumers take the bytes, and when
 * the oldest waiting frame is more than LIVE_MAX_BEHIND_MS past its slot it
 * skips to the newest waiting key frame (see TrackPacer.catchUp).
 */
import { PassThrough, type Readable } from 'node:stream';

/** Playout delay in milliseconds. It covers the p99 key frame lag of 443 to 555 ms measured in #230. */
export const LIVE_PLAYOUT_DELAY_MS = 700;
/**
 * Minimum audio playout buffer in milliseconds when aligned to the video clock.
 * Covers measured P2P audio inter-frame jitter (84 ms on T8160, 126 ms on T8213)
 * without re-adding the full 700 ms video keyframe delay.
 */
export const LIVE_AUDIO_MIN_DELAY_MS = 150;
/**
 * Default audio pipeline lead in milliseconds relative to video.
 * Compensates for go2rtc's ADTS-to-Opus transcoding (~256 ms) running slower
 * than LiveTranscoder's zerolatency H.264 encode (~100 ms).
 */
export const LIVE_AUDIO_LEAD_MS = 150;
/**
 * Extra lead for AAC-ELD live audio, whose FDK-AAC + AAC-LC transcode stage
 * adds about two 64 ms frames before reaching go2rtc.
 */
export const LIVE_AUDIO_ELD_LEAD_MS = 270;
// Maximum plausible P2P arrival skew (audioAnchor - videoAnchor) for tracks on one camera clock.
const MAX_AUDIO_BEHIND_MS = 2_500;
const MAX_AUDIO_AHEAD_MS = 500;
/**
 * How far past its slot the oldest waiting video frame may be before the
 * track skips to a key frame. About one key frame interval of the cameras
 * measured in #230, and far above the short waits of a key frame burst or an
 * encoder start.
 */
export const LIVE_MAX_BEHIND_MS = 2_000;
/**
 * What the paced video stream itself buffers on each side before a write
 * reports backpressure: the 16 KiB of Node before 22. Node's newer default of
 * 64 KiB would hide about a second of video from the catch-up.
 */
const VIDEO_BUFFER_BYTES = 16 * 1024;
const WINDOW_MS = 10_000;
// A camera timestamp that jumps by more than this restarts the track's clock.
const JUMP_MS = 5_000;
// Timings whose bytes have not arrived yet. One second of video holds about 15.
const MAX_TIMINGS = 4_096;

/** The library's timing of one live frame (eufy-mega-client 0.30.3 `LiveFrameTiming`). */
export interface CameraFrameTiming {
  kind: 'video' | 'audio';
  offset: number;
  bytes: number;
  timestampMs: number;
  keyFrame: boolean;
}

/** Parse EUFY_LIVE_SMOOTHING. Unset keeps smoothing on. */
export function liveSmoothing(value: string | undefined): boolean {
  if (value === undefined || value === '' || value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('EUFY_LIVE_SMOOTHING must be true or false');
}

const whole = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const count = (value: number) => Math.min(2_147_483_647, value);

// First NAL header bytes that the client's own isIFrame takes for the start of
// a key frame: HEVC VPS, SPS and PPS, H.264 IDR and SPS. The client leaves out
// none of these for a HomeBase camera, and it uses the header's key frame flag
// only when they are missing. The HEVC prefix SEI it also accepts is left out
// here, because a delta frame can start with one.
const KEY_NAL_HEADERS = new Set([0x40, 0x42, 0x44, 0x65, 0x67]);

/** The frame starts with a parameter set or IDR NAL unit, after a 3 or 4 byte start code. */
function startsKeyFrame(data: Buffer): boolean {
  if (data.length >= 4 && data[0] === 0 && data[1] === 0 && data[2] === 1) return KEY_NAL_HEADERS.has(data[3]!);
  return data.length >= 5 && data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 1 && KEY_NAL_HEADERS.has(data[4]!);
}

/**
 * The video track's skips (#430): how often it skipped to a key frame, how
 * many frames it left out, and the furthest its oldest waiting frame was past
 * its slot while the consumers had not taken the bytes already written.
 */
export interface LiveCatchUpReport { skips: number; frames: number; max_behind_ms: number }

/** One whole frame with its key frame flag, or bytes without timing (`key` undefined). */
interface Scheduled { data: Buffer; at: number; key?: boolean }

/** Alignment parameters letting the audio track target the video track's release slot. */
export interface AudioClockAlignment {
  videoAnchor: (now: number) => number | undefined;
  targetDelayMs: () => number;
  minDelayMs: number;
}

/** One track: pairs the byte stream with the timings by offset and releases each frame at its slot. */
export class TrackPacer {
  readonly output: PassThrough;
  private timings: { offset: number; bytes: number; timestampMs: number; keyFrame: boolean }[] = [];
  private timingHead = 0;
  private pendingChunks: Buffer[] = [];
  private pendingHead = 0;
  private pendingOffset = 0;
  private pendingBytes = 0;
  private pendingStart = 0;
  private queue: Scheduled[] = [];
  private queueHead = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private lastRelease = -Infinity;
  private lastTimestamp?: number;
  // Arrival minus camera time, increasing, so the first entry is the window's minimum.
  private window: { at: number; lag: number }[] = [];
  private windowHead = 0;
  private finished = false;
  private draining = false;
  private readonly skips: LiveCatchUpReport = { skips: 0, frames: 0, max_behind_ms: 0 };
  private readonly skipListeners: (() => void)[] = [];

  /**
   * `maxBehindMs` turns on the video catch-up. Without it the track writes
   * every due frame at once, as audio always has.
   */
  constructor(
    private readonly delayMs = LIVE_PLAYOUT_DELAY_MS,
    private readonly now: () => number = () => performance.now(),
    private readonly maxBehindMs?: number,
    private readonly alignment?: AudioClockAlignment,
  ) {
    this.output = new PassThrough(maxBehindMs === undefined ? {} : { highWaterMark: VIDEO_BUFFER_BYTES });
  }

  /** Current sliding-window minimum (arrival - timestampMs) at `now`, or undefined when none/expired. */
  anchor(now: number): number | undefined {
    for (let i = this.windowHead; i < this.window.length; i++) {
      if (this.window[i]!.at >= now - WINDOW_MS) return this.window[i]!.lag;
    }
    return undefined;
  }

  /** A timing from the library. It arrives before the bytes it describes. */
  timing(offset: unknown, bytes: unknown, timestampMs: unknown, keyFrame?: unknown): void {
    if (this.finished || !whole(offset, Number.MAX_SAFE_INTEGER) || !whole(bytes, 64 * 1024 * 1024) || bytes === 0 || !whole(timestampMs, Number.MAX_SAFE_INTEGER)) return;
    const last = this.timingHead < this.timings.length ? this.timings[this.timings.length - 1] : undefined;
    if (last && offset < last.offset + last.bytes) return;
    this.timings.push({ offset, bytes, timestampMs, keyFrame: keyFrame === true });
    if (this.timings.length - this.timingHead > MAX_TIMINGS) {
      this.timingHead++;
      this.compactTimings();
    }
  }

  /** The skips so far, a copy. */
  catchUpReport(): LiveCatchUpReport { return { ...this.skips }; }

  /** Called after each skip. A listener's error cannot reach the track. */
  onCatchUp(listener: () => void): void { this.skipListeners.push(listener); }

  /** Bytes from the library's stream, in order. */
  data(chunk: Buffer): void {
    if (this.finished || chunk.length === 0) return;
    this.pendingChunks.push(chunk);
    this.pendingBytes += chunk.length;
    this.assign();
  }

  /** The source ended: everything still waiting leaves now. */
  end(): void {
    if (this.finished) return;
    this.flush();
    this.finished = true;
    this.output.end();
  }

  /** The source failed. */
  destroy(error?: Error): void {
    if (this.finished) return;
    this.finished = true;
    this.clearTimer();
    this.queue.length = 0;
    this.queueHead = 0;
    this.pendingChunks.length = 0;
    this.pendingHead = 0;
    this.pendingOffset = 0;
    this.pendingBytes = 0;
    this.timings.length = 0;
    this.timingHead = 0;
    this.window.length = 0;
    this.windowHead = 0;
    this.output.destroy(error);
  }

  private compactTimings(): void {
    if (this.timingHead >= this.timings.length) {
      this.timings.length = 0;
      this.timingHead = 0;
    } else if (this.timingHead >= 64 && this.timingHead * 2 >= this.timings.length) {
      this.timings = this.timings.slice(this.timingHead);
      this.timingHead = 0;
    }
  }

  private compactQueue(): void {
    if (this.queueHead >= this.queue.length) {
      this.queue.length = 0;
      this.queueHead = 0;
    } else if (this.queueHead >= 64 && this.queueHead * 2 >= this.queue.length) {
      this.queue = this.queue.slice(this.queueHead);
      this.queueHead = 0;
    }
  }

  private consumePending(bytes: number): Buffer {
    const first = this.pendingChunks[this.pendingHead]!;
    const avail = first.length - this.pendingOffset;
    let data: Buffer;
    if (bytes <= avail) {
      data = first.subarray(this.pendingOffset, this.pendingOffset + bytes);
      this.pendingOffset += bytes;
      if (this.pendingOffset === first.length) {
        this.pendingOffset = 0;
        this.pendingHead++;
      }
    } else {
      data = Buffer.allocUnsafe(bytes);
      let written = 0;
      while (written < bytes) {
        const chunk = this.pendingChunks[this.pendingHead]!;
        const take = Math.min(bytes - written, chunk.length - this.pendingOffset);
        chunk.copy(data, written, this.pendingOffset, this.pendingOffset + take);
        written += take;
        this.pendingOffset += take;
        if (this.pendingOffset === chunk.length) {
          this.pendingOffset = 0;
          this.pendingHead++;
        }
      }
    }
    this.pendingBytes -= bytes;
    if (this.pendingHead >= this.pendingChunks.length) {
      this.pendingChunks.length = 0;
      this.pendingHead = 0;
    } else if (this.pendingHead >= 64 && this.pendingHead * 2 >= this.pendingChunks.length) {
      this.pendingChunks = this.pendingChunks.slice(this.pendingHead);
      this.pendingHead = 0;
    }
    return data;
  }

  private assign(): void {
    const arrival = this.now();
    while (this.pendingBytes) {
      const end = this.pendingStart + this.pendingBytes;
      while (this.timingHead < this.timings.length && this.timings[this.timingHead]!.offset < this.pendingStart) this.timingHead++;
      const timing = this.timings[this.timingHead];
      if (!timing) { this.compactTimings(); this.take(this.pendingBytes, arrival); return; }
      if (timing.offset > this.pendingStart) { this.take(Math.min(timing.offset, end) - this.pendingStart, arrival); continue; }
      if (end < timing.offset + timing.bytes) { this.compactTimings(); return; }
      this.timingHead++;
      this.take(timing.bytes, this.slot(timing.timestampMs, arrival), timing);
    }
    this.compactTimings();
  }

  /**
   * Move `bytes` from the pending bytes to the release queue at `at`, behind
   * every earlier frame. A timed frame keeps whether it is a key frame: the
   * header's flag or a leading parameter set or IDR, the NAL check of the
   * client's isIFrame, here for every camera. Bytes
   * without timing have no `key`.
   */
  private take(bytes: number, at: number, timing?: { keyFrame: boolean }): void {
    const data = this.consumePending(bytes);
    this.pendingStart += bytes;
    const release = Math.max(at, this.lastRelease);
    this.lastRelease = release;
    const key = timing && (timing.keyFrame || (this.maxBehindMs !== undefined && startsKeyFrame(data)));
    this.queue.push({ data, at: release, ...(key === undefined ? {} : { key }) });
    this.schedule();
  }

  private slot(timestampMs: number, arrival: number): number {
    if (this.lastTimestamp !== undefined && Math.abs(timestampMs - this.lastTimestamp) > JUMP_MS) {
      this.window.length = 0;
      this.windowHead = 0;
    }
    this.lastTimestamp = timestampMs;
    const lag = arrival - timestampMs;
    while (this.window.length > this.windowHead && this.window[this.window.length - 1]!.lag >= lag) this.window.pop();
    this.window.push({ at: arrival, lag });
    while (this.windowHead < this.window.length && this.window[this.windowHead]!.at < arrival - WINDOW_MS) this.windowHead++;
    if (this.windowHead >= 64 && this.windowHead * 2 >= this.window.length) {
      this.window = this.window.slice(this.windowHead);
      this.windowHead = 0;
    }
    const ownAnchor = this.window[this.windowHead]?.lag ?? lag;
    if (this.alignment) {
      const videoAnchor = this.alignment.videoAnchor(arrival);
      if (videoAnchor !== undefined) {
        const skew = ownAnchor - videoAnchor;
        if (skew >= -MAX_AUDIO_AHEAD_MS && skew <= MAX_AUDIO_BEHIND_MS) {
          const aligned = videoAnchor + timestampMs + this.alignment.targetDelayMs();
          const floor = ownAnchor + timestampMs + this.alignment.minDelayMs;
          return Math.max(aligned, floor);
        }
      }
    }
    // The window holds this frame, so its minimum lag is at most this frame's
    // lag and the frame waits at most the playout delay.
    return ownAnchor + timestampMs + this.delayMs;
  }

  private schedule(): void {
    const head = this.queue[this.queueHead];
    if (this.timer || !head) return;
    const wait = head.at - this.now();
    if (wait <= 0) { this.release(); return; }
    this.timer = setTimeout(() => { this.timer = undefined; this.release(); }, Math.ceil(wait));
  }

  private release(): void {
    const now = this.now();
    this.catchUp(now);
    for (let head = this.queue[this.queueHead]; head && head.at <= now; head = this.queue[this.queueHead]) {
      // With the catch-up on, a frame waits here until the consumers took the
      // bytes already written, so a slow consumer never collects a backlog in
      // the paced stream. Each arriving frame checks the backlog again.
      if (this.stalled()) { this.compactQueue(); this.awaitDrain(); return; }
      this.queueHead++;
      this.write(head.data);
    }
    this.compactQueue();
    this.schedule();
  }

  private stalled(): boolean {
    return this.maxBehindMs !== undefined && this.output.writableNeedDrain;
  }

  private awaitDrain(): void {
    if (this.draining) return;
    this.draining = true;
    this.output.once('drain', () => { this.draining = false; if (!this.finished) this.release(); });
  }

  /**
   * The video catch-up (#430). While the consumers have not taken the bytes
   * already written and the oldest waiting frame is more than maxBehindMs past
   * its slot, every waiting frame before the newest waiting key frame is left
   * out. A decoder continues cleanly at a key frame, so the live view stays
   * within a few seconds of the camera at a lower frame rate. Without a
   * waiting key frame nothing is left out: the next arrival checks again, and
   * a camera whose key frames go unrecognised keeps every frame, as before.
   * Bytes without timing are never left out, because nothing says where a
   * frame starts in them.
   */
  private catchUp(now: number): void {
    const head = this.queue[this.queueHead];
    if (!head || !this.stalled()) return;
    const behind = now - head.at;
    if (behind > 0) this.skips.max_behind_ms = Math.max(this.skips.max_behind_ms, Math.min(3_600_000, Math.round(behind)));
    if (behind <= this.maxBehindMs!) return;
    let key = -1;
    for (let i = this.queue.length - 1; i > this.queueHead; i--) {
      if (this.queue[i]!.key === true) { key = i; break; }
    }
    if (key <= this.queueHead) return;
    const kept: Scheduled[] = [];
    for (let i = this.queueHead; i < key; i++) {
      const item = this.queue[i]!;
      if (item.key === undefined) kept.push(item);
    }
    const frames = key - this.queueHead - kept.length;
    if (!frames) return;
    if (kept.length === 0) this.queueHead = key;
    else this.queue.splice(this.queueHead, key - this.queueHead, ...kept);
    this.compactQueue();
    this.skips.skips = count(this.skips.skips + 1);
    this.skips.frames = count(this.skips.frames + frames);
    for (const listener of this.skipListeners) { try { listener(); } catch { /* Observation cannot affect the stream. */ } }
  }

  private flush(): void {
    this.clearTimer();
    if (this.pendingBytes) this.take(this.pendingBytes, -Infinity);
    this.clearTimer();
    const items = this.queue.slice(this.queueHead);
    this.queue.length = 0;
    this.queueHead = 0;
    for (const item of items) this.write(item.data);
  }

  private write(data: Buffer): void {
    if (!this.output.destroyed && !this.output.writableEnded) this.output.write(data);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/** Video and audio of one live stream, each on its own track. Only video catches up. */
export class LivePacing {
  private readonly video: TrackPacer;
  private readonly audio: TrackPacer;
  constructor(
    delayMs = LIVE_PLAYOUT_DELAY_MS,
    now?: () => number,
    maxBehindMs = LIVE_MAX_BEHIND_MS,
    audioLeadMs: () => number = () => LIVE_AUDIO_LEAD_MS,
  ) {
    this.video = new TrackPacer(delayMs, now, maxBehindMs);
    this.audio = new TrackPacer(delayMs, now, undefined, {
      videoAnchor: (at) => this.video.anchor(at),
      targetDelayMs: () => {
        let lead = LIVE_AUDIO_LEAD_MS;
        try { lead = audioLeadMs(); } catch { /* Unreadable codec keeps default lead. */ }
        if (typeof lead !== 'number' || !Number.isFinite(lead)) lead = LIVE_AUDIO_LEAD_MS;
        return Math.max(0, delayMs - Math.max(0, Math.min(delayMs, lead)));
      },
      minDelayMs: Math.min(delayMs, LIVE_AUDIO_MIN_DELAY_MS),
    });
  }

  /** The `onFrameTiming` callback for the library. Errors cannot reach the library. */
  readonly timing = (timing: CameraFrameTiming): void => {
    if (timing?.kind === 'video') this.video.timing(timing.offset, timing.bytes, timing.timestampMs, timing.keyFrame);
    else if (timing?.kind === 'audio') this.audio.timing(timing.offset, timing.bytes, timing.timestampMs);
  };

  /** The video track's skips so far (#430). */
  catchUpReport(): LiveCatchUpReport { return this.video.catchUpReport(); }

  /** Called after each video skip. A listener's error cannot reach the stream. */
  onCatchUp(listener: () => void): void { this.video.onCatchUp(listener); }

  /** Consume the library's streams and return the paced ones in their place. */
  attach(video: Readable, audio: Readable): { video: Readable; audio: Readable } {
    return { video: this.pipe(video, this.video), audio: this.pipe(audio, this.audio) };
  }

  private pipe(source: Readable, track: TrackPacer): Readable {
    source.on('data', (chunk: unknown) => { if (Buffer.isBuffer(chunk)) track.data(chunk); });
    source.once('end', () => track.end());
    source.once('error', (error: Error) => track.destroy(error));
    // The library destroys a replaced stream without ending it. The paced
    // stream then closes the same way, as the library's stream did before.
    source.once('close', () => track.destroy());
    // The library's streams always carry the client's own error listener, so
    // an error never reached the process as an uncaught exception, also on
    // the paths where the bridge only drains a stream. The paced streams keep
    // that. Consumers still receive the error through their own listeners.
    track.output.on('error', () => {});
    return track.output;
  }
}
