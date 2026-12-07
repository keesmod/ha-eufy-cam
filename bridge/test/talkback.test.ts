import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { AdtsFramer, TalkbackRelay, talkbackEncoderArgs, TALKBACK_MAX_CHUNK, type TalkbackTarget } from '../src/talkback.js';
import { adtsHeader } from '../src/audio-header-diagnostics.js';

// #434: the bridge's talkback relay, PCM in and ADTS frames to the library.

/** A valid ADTS frame of `length` bytes: AAC LC, mono, one raw data block, at index `rate` (8 = 16 kHz). */
function adts(length = 64, { rate = 8, channels = 1, blocks = 1 } = {}): Buffer {
  const frame = Buffer.alloc(length, 0x11);
  frame[0] = 0xff;
  frame[1] = 0xf1;
  frame[2] = 0x40 | (rate << 2) | (channels >> 2);
  frame[3] = ((channels & 3) << 6) | ((length >> 11) & 0x03);
  frame[4] = (length >> 3) & 0xff;
  frame[5] = ((length & 0x07) << 5) | 0x1f;
  frame[6] = 0xfc | ((blocks - 1) & 3);
  return frame;
}

test('the framer passes whole 16 kHz mono frames across chunk borders and skips everything else', () => {
  const frames: Buffer[] = [];
  const framer = new AdtsFramer(frame => frames.push(frame));
  const a = adts(40), b = adts(90), c = adts(7);
  const stream = Buffer.concat([Buffer.from([1, 2, 3]), a, adts(50, { rate: 3 }), b, adts(60, { channels: 2 }), adts(70, { blocks: 2 }), c]);
  // Byte by byte, then in odd chunks.
  for (const byte of stream) framer.push(Buffer.from([byte]));
  assert.deepEqual(frames, [a, b, c]);
  assert.equal(framer.frames, 3);
  assert.equal(framer.skipped, 3 + 50 + 60 + 70);
  const again: Buffer[] = [];
  const second = new AdtsFramer(frame => again.push(frame));
  second.push(stream.subarray(0, 50));
  second.push(stream.subarray(50, 51));
  second.push(stream.subarray(51));
  assert.deepEqual(again, [a, b, c]);
  // A partial frame waits for its rest.
  const partial = new AdtsFramer(frame => again.push(frame));
  partial.push(adts(80).subarray(0, 79));
  assert.equal(partial.frames, 0);
});

test('the encoder takes 16 kHz mono PCM and writes AAC-LC ADTS frame by frame', () => {
  const args = talkbackEncoderArgs();
  const input = args.indexOf('-i');
  assert.deepEqual(args.slice(input - 6, input + 2), ['-f', 's16le', '-ar', '16000', '-ac', '1', '-i', 'pipe:0']);
  assert.deepEqual(args.slice(-4), ['adts', '-flush_packets', '1', 'pipe:1']);
  assert.ok(args.includes('aac_low'));
  assert.equal(TALKBACK_MAX_CHUNK, 8192);
});

class FakeEncoder extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  exitCode: number | null = null;
  signalCode: string | null = null;
  received: Buffer[] = [];
  killed: string[] = [];
  constructor(exitOnEnd = true) {
    super();
    this.stdin.on('data', (chunk: Buffer) => this.received.push(chunk));
    if (exitOnEnd) this.stdin.on('end', () => setImmediate(() => this.exit(0)));
  }
  exit(code: number) { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code, null); setImmediate(() => this.emit('close', code, null)); }
  kill(signal: string) { this.killed.push(signal); this.exit(137); return true; }
}
function target() {
  let end!: () => void;
  const written: Buffer[] = [];
  let stops = 0;
  const t: TalkbackTarget & { written: Buffer[]; stops: () => number; end: () => void } = {
    write: frame => { written.push(frame); return true; },
    stop: async () => { stops++; },
    ended: new Promise<void>(resolve => { end = resolve; }),
    written,
    stops: () => stops,
    end: () => end(),
  };
  return t;
}
function relay(options: { exitOnEnd?: boolean; maxMs?: number; idleMs?: number; cleanupMs?: number } = {}) {
  const encoder = new FakeEncoder(options.exitOnEnd ?? true);
  const destination = target();
  const launched: string[][] = [];
  const r = new TalkbackRelay(destination, {
    launch: args => { launched.push(args); return encoder as unknown as ChildProcess; },
    maxMs: options.maxMs ?? 60_000, idleMs: options.idleMs ?? 3000, cleanupMs: options.cleanupMs ?? 2000,
  });
  return { r, encoder, destination, launched };
}

test('PCM reaches the encoder, its frames reach the library, and a stop sends the last frames first', async () => {
  const f = relay();
  assert.deepEqual(f.launched, [talkbackEncoderArgs()]);
  const pcm = Buffer.alloc(3200, 1);
  assert.equal(f.r.pcm(pcm), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Buffer.concat(f.encoder.received), pcm);
  const first = adts(100), last = adts(120);
  f.encoder.stdout.write(first);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.destination.written, [first]);
  // The encoder's tail after the input end still goes out, then the library stops once.
  f.encoder.stdin.removeAllListeners('end');
  f.encoder.stdin.on('end', () => { f.encoder.stdout.write(last); setImmediate(() => f.encoder.exit(0)); });
  const closing = f.r.close('stopped');
  assert.equal(f.r.pcm(pcm), false);
  assert.equal(await f.r.ended, 'stopped');
  await closing;
  assert.deepEqual(f.destination.written, [first, last]);
  assert.equal(f.destination.stops(), 1);
  assert.deepEqual(f.r.frames, { frames: 2, skipped: 0 });
  // Later closes change nothing.
  await f.r.close('idle');
  assert.equal(f.destination.stops(), 1);
});

test('invalid PCM, a pause, the time bound, a full encoder, a failed encoder and the library end each end the relay', async (t) => {
  for (const chunk of [Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(TALKBACK_MAX_CHUNK + 2), 'text' as unknown as Buffer]) {
    const f = relay();
    assert.equal(f.r.pcm(chunk), false);
    assert.equal(await f.r.ended, 'invalid_audio');
    await f.r.close('stopped');
    assert.equal(f.destination.stops(), 1);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  {
    const f = relay({ idleMs: 3000 });
    f.r.pcm(Buffer.alloc(320));
    t.mock.timers.tick(2999);
    f.r.pcm(Buffer.alloc(320));
    t.mock.timers.tick(2999);
    assert.equal(await Promise.race([f.r.ended, Promise.resolve('running')]), 'running');
    t.mock.timers.tick(1);
    assert.equal(await f.r.ended, 'idle');
  }
  {
    const f = relay({ maxMs: 60_000, idleMs: 100_000 });
    t.mock.timers.tick(60_000);
    assert.equal(await f.r.ended, 'max_duration');
  }
  t.mock.timers.reset();
  {
    const f = relay();
    f.encoder.stdin.pause();
    f.encoder.stdin.removeAllListeners('data');
    let refused = false;
    for (let i = 0; i < 40 && !refused; i++) refused = !f.r.pcm(Buffer.alloc(TALKBACK_MAX_CHUNK));
    assert.equal(refused, true);
    assert.equal(await f.r.ended, 'backpressure');
  }
  {
    const f = relay();
    f.encoder.exit(1);
    assert.equal(await f.r.ended, 'encoder_failed');
  }
  {
    const f = relay();
    f.destination.end();
    assert.equal(await f.r.ended, 'live_ended');
  }
  {
    const f = relay();
    f.encoder.emit('error', new Error('spawn ffmpeg ENOENT'));
    assert.equal(await f.r.ended, 'encoder_failed');
  }
});

test('the stop waits for the encoder to close its output, not only to exit, so frames written after the exit still go out', async () => {
  const f = relay({ exitOnEnd: false });
  const late = adts(90);
  f.encoder.stdin.on('end', () => {
    f.encoder.exitCode = 0;
    f.encoder.emit('exit', 0, null);
    setImmediate(() => { f.encoder.stdout.write(late); setImmediate(() => f.encoder.emit('close', 0, null)); });
  });
  await f.r.close('stopped');
  assert.deepEqual(f.destination.written, [late]);
  assert.equal(f.destination.stops(), 1);
});

test('an encoder that does not exit is killed after the cleanup bound', async () => {
  const f = relay({ exitOnEnd: false, cleanupMs: 20 });
  await f.r.close('stopped');
  assert.deepEqual(f.encoder.killed, ['SIGKILL']);
  assert.equal(f.destination.stops(), 1);
});

test('a launch that throws ends the relay as encoder_failed and still stops the library', async () => {
  const destination = target();
  const r = new TalkbackRelay(destination, { launch: () => { throw new Error('no ffmpeg'); } });
  assert.equal(await r.ended, 'encoder_failed');
  await r.close('stopped');
  assert.equal(destination.stops(), 1);
  assert.equal(r.pcm(Buffer.alloc(320)), false);
});

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('real FFmpeg turns one second of 16 kHz PCM into 64 ms ADTS frames the library takes', { skip: !ffmpeg && 'FFmpeg not installed' }, async () => {
  const destination = target();
  const r = new TalkbackRelay(destination);
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=1', '-f', 's16le', '-ac', '1', 'pipe:1']);
  assert.equal(pcm.length, 32000);
  for (let at = 0; at < pcm.length; at += 3200) assert.equal(r.pcm(pcm.subarray(at, at + 3200)), true);
  await r.close('stopped');
  assert.ok(destination.written.length >= 15 && destination.written.length <= 17, String(destination.written.length));
  for (const frame of destination.written) {
    const header = adtsHeader(frame);
    assert.equal(header?.sample_rate_hz, 16000);
    assert.equal(header?.channel_config, 1);
    assert.equal(header?.object_type, 2);
    assert.equal(header?.frame_bytes, frame.length);
  }
  assert.equal(destination.stops(), 1);
});
