import { spawn, type ChildProcess } from 'node:child_process';
import { adtsHeader } from './audio-header-diagnostics.js';

/** The library's talkback session for one camera (#434). */
export interface TalkbackTarget {
  /** Sends one AAC ADTS frame. False once the session ended or for a frame it refuses. */
  write(frame: Buffer): boolean;
  stop(): Promise<unknown>;
  readonly ended: Promise<unknown>;
}
/** Why a talkback relay ended. `stopped` is the caller's own end, every other reason the relay's. */
export type TalkbackEnd = 'stopped' | 'max_duration' | 'idle' | 'live_ended' | 'invalid_audio' | 'backpressure' | 'encoder_failed';
export type TalkbackLaunch = (args: string[]) => ChildProcess;
export interface TalkbackRelayOptions {
  launch?: TalkbackLaunch;
  /** The longest talkback session, 60 seconds by default. */
  maxMs?: number;
  /** The longest pause between two audio chunks, 3 seconds by default. */
  idleMs?: number;
  /** How long a stopping encoder may take before it is killed. */
  cleanupMs?: number;
}
/** The PCM the relay accepts: signed 16-bit little-endian, 16 kHz, mono. */
export const TALKBACK_PCM = { rate: 16000, channels: 1 } as const;
/** The largest PCM chunk, 256 ms, also the largest talkback WebSocket message. */
export const TALKBACK_MAX_CHUNK = 8192;
/** Encoder input the relay may hold before it gives up, about 4 seconds of PCM. */
const MAX_BUFFERED = 131072;

const launchEncoder: TalkbackLaunch = args => spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'ignore'] });

/**
 * FFmpeg encodes the PCM into AAC-LC at 16 kHz mono with one ADTS frame of
 * 1024 samples per 64 ms, the format the camera's talkback takes. The format
 * is given, so FFmpeg probes nothing, and it writes each frame at once.
 */
export function talkbackEncoderArgs(): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0',
    '-f', 's16le', '-ar', String(TALKBACK_PCM.rate), '-ac', String(TALKBACK_PCM.channels), '-i', 'pipe:0',
    '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '32k', '-ar', String(TALKBACK_PCM.rate), '-ac', String(TALKBACK_PCM.channels),
    '-f', 'adts', '-flush_packets', '1', 'pipe:1'];
}

/**
 * Splits ADTS output into whole frames and passes on only frames the camera
 * takes: 16 kHz, mono, one raw data block. Bytes before a valid header are
 * skipped and counted.
 */
export class AdtsFramer {
  private pending: Buffer = Buffer.alloc(0);
  skipped = 0;
  frames = 0;
  constructor(private readonly frame: (frame: Buffer) => void) {}
  push(chunk: Buffer): void {
    const buf = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let offset = 0;
    while (buf.length - offset >= 7) {
      const header = adtsHeader(buf, offset);
      if (!header || header.frame_bytes > 2048) {
        offset++;
        this.skipped++;
        continue;
      }
      if (buf.length - offset < header.frame_bytes) break;
      const frameEnd = offset + header.frame_bytes;
      if (header.sample_rate_hz !== TALKBACK_PCM.rate || header.channel_config !== TALKBACK_PCM.channels || header.raw_data_blocks !== 1) {
        this.skipped += header.frame_bytes;
        offset = frameEnd;
        continue;
      }
      const frame = Buffer.allocUnsafe(header.frame_bytes);
      buf.copy(frame, 0, offset, frameEnd);
      offset = frameEnd;
      this.frames++;
      this.frame(frame);
    }
    this.pending = offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
  }
}

/**
 * One talkback session (#434): PCM chunks in, ADTS frames to the camera. It
 * ends at its time bound, after a pause without audio, on invalid audio, when
 * the encoder fails or falls behind, when the library session ends, or when
 * the caller closes it. It stops the library session once and the encoder
 * every time.
 */
export class TalkbackRelay {
  readonly ended: Promise<TalkbackEnd>;
  private encoder?: ChildProcess;
  private framer: AdtsFramer;
  private done = false;
  /** Set once the encoder's last frames went out and the library session is being stopped. */
  private stopped = false;
  private finish!: (reason: TalkbackEnd) => void;
  private maxTimer: ReturnType<typeof setTimeout>;
  private idleTimer: ReturnType<typeof setTimeout>;
  private readonly idleMs: number;
  private readonly cleanupMs: number;
  constructor(private readonly target: TalkbackTarget, options: TalkbackRelayOptions = {}) {
    this.ended = new Promise(resolve => { this.finish = resolve; });
    this.idleMs = options.idleMs ?? 3000;
    this.cleanupMs = options.cleanupMs ?? 2000;
    this.framer = new AdtsFramer(frame => { if (!this.stopped) this.target.write(frame); });
    this.maxTimer = setTimeout(() => void this.close('max_duration'), options.maxMs ?? 60_000);
    this.idleTimer = setTimeout(() => void this.close('idle'), this.idleMs);
    void target.ended.then(() => this.close('live_ended'), () => this.close('live_ended'));
    try {
      const encoder = (options.launch ?? launchEncoder)(talkbackEncoderArgs());
      this.encoder = encoder;
      encoder.stdout?.on('data', (chunk: Buffer) => this.framer.push(chunk));
      encoder.stdin?.on('error', () => void this.close('encoder_failed'));
      encoder.on('error', () => void this.close('encoder_failed'));
      encoder.on('exit', () => void this.close('encoder_failed'));
    } catch {
      void this.close('encoder_failed');
    }
  }
  /** Frames sent to the camera and bytes skipped, numbers only. */
  get frames(): { frames: number; skipped: number } {
    return { frames: this.framer.frames, skipped: this.framer.skipped };
  }
  /** Hands one PCM chunk to the encoder. False, and the relay ends, for anything else. */
  pcm(chunk: Buffer): boolean {
    if (this.done) return false;
    if (!Buffer.isBuffer(chunk) || chunk.length === 0 || chunk.length % 2 !== 0 || chunk.length > TALKBACK_MAX_CHUNK) {
      void this.close('invalid_audio');
      return false;
    }
    const stdin = this.encoder?.stdin;
    if (!stdin || stdin.destroyed) return false;
    if (stdin.writableLength + chunk.length > MAX_BUFFERED) {
      void this.close('backpressure');
      return false;
    }
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close('idle'), this.idleMs);
    stdin.write(chunk);
    return true;
  }
  /**
   * Ends the relay once. The encoder gets its input end and sends its last
   * frames, within the cleanup bound, then the library session is stopped.
   * Resolves once both settled. Later calls wait for the first.
   */
  close(reason: TalkbackEnd): Promise<void> {
    if (this.closing) return this.closing;
    this.done = true;
    clearTimeout(this.maxTimer);
    clearTimeout(this.idleTimer);
    this.finish(reason);
    const encoder = this.encoder;
    const exited = encoder && encoder.exitCode === null && encoder.signalCode === null
      ? new Promise<void>(resolve => {
        const kill = setTimeout(() => { encoder.kill('SIGKILL'); resolve(); }, this.cleanupMs);
        // 'close' follows the exit once stdout is drained, so the last frames went out.
        encoder.once('close', () => { clearTimeout(kill); resolve(); });
        encoder.stdin?.end();
      })
      : Promise.resolve();
    this.closing = exited.then(async () => {
      this.stopped = true;
      await Promise.allSettled([this.target.stop()]);
    });
    return this.closing;
  }
  private closing?: Promise<void>;
}
