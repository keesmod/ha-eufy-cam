import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { LIVE_AUDIO_ELD_LEAD_MS, LIVE_AUDIO_LEAD_MS, LIVE_AUDIO_MIN_DELAY_MS, LIVE_MAX_BEHIND_MS, LIVE_PLAYOUT_DELAY_MS, LivePacing, TrackPacer, liveSmoothing } from '../src/camera-clock.js';

/** A track on a mocked clock. `releases` holds each output chunk with the clock time it left at. */
function track(t: { mock: { timers: { enable(o: { apis: string[] }): void; tick(ms: number): void } } }, delay = LIVE_PLAYOUT_DELAY_MS) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacer = new TrackPacer(delay, () => clock);
  const releases: { at: number; data: Buffer }[] = [];
  pacer.output.on('data', (data: Buffer) => releases.push({ at: clock, data }));
  const advance = (ms: number) => { for (let i = 0; i < ms; i++) { clock++; t.mock.timers.tick(1); } };
  const advanceTo = (time: number) => advance(Math.max(0, time - clock));
  let offset = 0;
  /** One frame: its timing first, then its bytes, like the library. */
  const frame = (timestampMs: number, bytes = 10, fill = 0) => {
    pacer.timing(offset, bytes, timestampMs);
    offset += bytes;
    pacer.data(Buffer.alloc(bytes, fill));
  };
  return { pacer, releases, advance, advanceTo, frame, now: () => clock };
}

test('frames delayed behind a key frame leave on the camera rhythm, never later than the delay', async (t) => {
  const f = track(t);
  // 15 fps on the camera clock. Each 30th frame, a key frame, arrives 500 ms
  // late and the two frames behind it wait for it, as measured in #230.
  const arrivals: { at: number; ts: number; index: number }[] = [];
  let held = 0;
  for (let i = 0; i < 150; i++) {
    const ts = 100_000 + i * 67;
    const late = i % 30 === 0 && i > 0 ? 500 : 0;
    held = late || Math.max(0, held - 67);
    arrivals.push({ at: 40 + i * 67 + held, ts, index: i });
  }
  arrivals.sort((a, b) => a.at - b.at || a.index - b.index);
  for (const arrival of arrivals) {
    f.advanceTo(arrival.at);
    f.frame(arrival.ts, 10, arrival.index % 256);
  }
  f.advance(LIVE_PLAYOUT_DELAY_MS + 10);
  assert.equal(f.releases.length, 150);
  assert.deepEqual(f.releases.map((r) => r.data[0]), Array.from({ length: 150 }, (_, i) => i % 256), 'order kept');
  const gaps = f.releases.slice(1).map((r, i) => r.at - f.releases[i].at);
  assert.ok(Math.max(...gaps) <= 68, `largest gap ${Math.max(...gaps)} ms`);
  for (const [i, release] of f.releases.entries()) {
    const arrival = arrivals.find((a) => a.index === i)!;
    assert.ok(release.at - arrival.at <= LIVE_PLAYOUT_DELAY_MS + 1, `frame ${i} waited ${release.at - arrival.at} ms`);
  }
});

test('a frame later than its slot leaves at once and keeps its place in the order', async (t) => {
  const f = track(t);
  f.frame(1000, 10, 1);
  f.advance(67);
  f.frame(1067, 10, 2);
  f.advance(1500);
  assert.equal(f.releases.length, 2);
  f.frame(1134, 10, 3);
  assert.equal(f.releases.length, 3, 'a frame 1.4 s late is not held');
  assert.equal(f.releases[2].at, f.now());
});

test('bytes without timing pass straight through in order, also before the first timing', async (t) => {
  const f = track(t);
  f.pacer.data(Buffer.from('ab'));
  assert.equal(f.releases.length, 1, 'untimed bytes are not held');
  // The library's offsets count every byte, so the first timed frame starts at 2.
  f.pacer.timing(2, 3, 5000);
  f.pacer.data(Buffer.from('cde'));
  f.pacer.data(Buffer.from('f'));
  assert.equal(Buffer.concat(f.releases.map((r) => r.data)).toString(), 'ab', 'the timed frame waits, and so does what follows it');
  f.advance(LIVE_PLAYOUT_DELAY_MS);
  assert.equal(Buffer.concat(f.releases.map((r) => r.data)).toString(), 'abcdef');
});

test('frames are cut by offset however the bytes are chunked', async (t) => {
  const f = track(t);
  f.pacer.timing(0, 4, 1000);
  f.pacer.timing(4, 3, 1067);
  f.pacer.timing(7, 5, 1134);
  for (const chunk of ['ab', 'cdefg', 'hijkl']) f.pacer.data(Buffer.from(chunk));
  f.advance(LIVE_PLAYOUT_DELAY_MS + 200);
  assert.deepEqual(f.releases.map((r) => r.data.toString()), ['abcd', 'efg', 'hijkl']);
  // They arrived together, so none waits longer than the first, whose slot
  // was set before the others were known. Order is kept.
  assert.deepEqual(f.releases.map((r) => r.at), [LIVE_PLAYOUT_DELAY_MS, LIVE_PLAYOUT_DELAY_MS, LIVE_PLAYOUT_DELAY_MS]);
});

test('invalid and overlapping timings are ignored', async (t) => {
  const f = track(t);
  for (const bad of [[-1, 4, 1], [0, 0, 1], [0, 4, -5], [0.5, 4, 1], [0, Number.NaN, 1]] as const) f.pacer.timing(bad[0], bad[1], bad[2]);
  f.pacer.timing(0, 4, 1000);
  f.pacer.timing(2, 4, 1067);
  f.pacer.data(Buffer.from('abcdefgh'));
  assert.equal(Buffer.concat(f.releases.map((r) => r.data)).toString(), '', 'the first frame waits for its slot');
  f.advance(LIVE_PLAYOUT_DELAY_MS);
  assert.equal(Buffer.concat(f.releases.map((r) => r.data)).toString(), 'abcdefgh', 'bytes after the only valid timing pass through behind it');
});

test('a backward camera clock jump restarts the anchor, so the next frame keeps its playout delay', async (t) => {
  const f = track(t);
  const base = 3_700_000;
  f.frame(base);
  f.advance(67);
  f.frame(base + 67);
  f.advance(1000);
  // The camera clock jumps back by an hour while the arrival keeps its pace.
  // Without the restart the old anchor would put this frame an hour in the
  // past and it would leave at once, unpaced.
  const arrival = f.now();
  f.frame(base + 134 - 3_600_000);
  assert.equal(f.releases.length, 2);
  f.advance(LIVE_PLAYOUT_DELAY_MS);
  assert.equal(f.releases.length, 3);
  assert.equal(f.releases[2].at - arrival, LIVE_PLAYOUT_DELAY_MS);
});

test('the anchor follows a delivery that becomes slower after the window', async (t) => {
  const f = track(t);
  let ts = 0;
  // Ten seconds at a 50 ms delivery lag, then a lag of 900 ms that persists.
  for (; ts < 10_000; ts += 67) { f.advanceTo(ts + 50); f.frame(10_000 + ts); }
  const before = f.releases.length;
  // Every 30th frame is a key frame 500 ms late and the frames behind it wait
  // for it. Only an anchor that moved to the new lag absorbs that again.
  let held = 0;
  for (let i = 0; ts < 30_000; ts += 67, i++) {
    held = i % 30 === 15 ? 500 : Math.max(0, held - 67);
    f.advanceTo(ts + 900 + held);
    f.frame(10_000 + ts);
  }
  f.advance(LIVE_PLAYOUT_DELAY_MS + 10);
  const late = f.releases.slice(before);
  const tail = late.slice(-100);
  const gaps = tail.slice(1).map((r, i) => r.at - tail[i].at);
  assert.ok(Math.max(...gaps) <= 68, 'smooth again once the window holds only the new lag');
});

test('the end of the source releases everything at once and ends the paced stream', async (t) => {
  const f = track(t);
  f.frame(1000, 4, 1);
  f.frame(1067, 4, 2);
  let ended = false;
  f.pacer.output.on('end', () => { ended = true; });
  f.pacer.end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.releases.length, 2);
  assert.equal(ended, true);
  f.frame(1134);
  assert.equal(f.releases.length, 2, 'nothing after the end');
});

test('LivePacing routes timings by kind and mirrors end, close and errors of the library streams', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacing = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock);
  const video = new PassThrough(), audio = new PassThrough();
  const paced = pacing.attach(video, audio);
  const got = { video: [] as string[], audio: [] as string[] };
  paced.video.on('data', (d: Buffer) => got.video.push(d.toString()));
  paced.audio.on('data', (d: Buffer) => got.audio.push(d.toString()));
  pacing.timing({ kind: 'video', offset: 0, bytes: 2, timestampMs: 5000, keyFrame: true });
  pacing.timing({ kind: 'audio', offset: 0, bytes: 1, timestampMs: 6200, keyFrame: false });
  pacing.timing({ kind: 'other', offset: 0, bytes: 1, timestampMs: 1 } as never);
  pacing.timing(undefined as never);
  video.write('vv');
  audio.write('a');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(got, { video: [], audio: [] }, 'each track waits for its own slot, audio is not tied to video');
  clock = LIVE_PLAYOUT_DELAY_MS;
  t.mock.timers.tick(LIVE_PLAYOUT_DELAY_MS);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(got, { video: ['vv'], audio: ['a'] });
  const errors: Error[] = [];
  paced.audio.on('error', (error) => errors.push(error));
  audio.destroy(new Error('transport'));
  let videoEnded = false;
  paced.video.on('end', () => { videoEnded = true; });
  video.end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errors[0]?.message, 'transport');
  assert.equal(videoEnded, true);
  // A paced stream that only gets drained, with no error listener of its own,
  // does not turn the library's error into an uncaught exception.
  const drained = new PassThrough(), quiet = new PassThrough();
  const third = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock).attach(drained, quiet);
  third.video.resume();
  drained.destroy(new Error('transport'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(third.video.destroyed, true);
  const replaced = new PassThrough(), other = new PassThrough();
  const second = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock).attach(replaced, other);
  replaced.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(second.video.destroyed, true, 'a stream destroyed without its end closes the paced stream');
});

/**
 * A camera at 15 fps with a key frame every 30th frame, and a consumer that
 * reads one frame every `readEveryMs`, like an encoder on a host that decodes
 * slower than the camera sends (#430). Each frame is 10 kB, starts with the
 * start code and NAL header of an HEVC delta frame and carries its
 * index, so the paced stream holds about one and a half frames on each side
 * before writes report backpressure. Returns each read frame's index with its wait since
 * arrival, and the track.
 */
async function slowConsumer(t: { mock: { timers: { enable(o: { apis: string[] }): void; tick(ms: number): void } } }, options: { maxBehindMs?: number; readEveryMs: number; seconds: number; keyFrames?: boolean }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacer = new TrackPacer(LIVE_PLAYOUT_DELAY_MS, () => clock, options.maxBehindMs);
  const size = 10_240, total = Math.round(options.seconds * 15);
  const arrival = (i: number) => 40 + i * 67;
  const read: { index: number; waited: number }[] = [];
  let sent = 0, offset = 0, nextRead = 0;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  for (let step = 0; sent < total || pacer.output.readableLength || read.length + pacer.catchUpReport().frames < total; step++) {
    if (step > 200_000) throw new Error('the consumer never finished');
    clock += 5; t.mock.timers.tick(5);
    for (; sent < total && arrival(sent) <= clock; sent++) {
      // An HEVC delta frame's start code and NAL header, the index behind it.
      const frame = Buffer.alloc(size);
      frame.set([0, 0, 0, 1, 0x02]);
      frame.writeUInt32BE(sent, 8);
      pacer.timing(offset, size, 100_000 + sent * 67, options.keyFrames !== false && sent % 30 === 0);
      offset += size;
      pacer.data(frame);
    }
    await settle();
    if (clock >= nextRead) {
      const chunk = pacer.output.read(size) as Buffer | null;
      if (chunk) { const index = chunk.readUInt32BE(8); read.push({ index, waited: clock - arrival(index) }); nextRead = clock + options.readEveryMs; }
      await settle();
    }
  }
  return { read, pacer, total };
}

test('a consumer slower than the camera stays near the camera and continues at key frames (#430)', async (t) => {
  // 11 of 15 frames a second, as the reporter's bridge encoded from an S340.
  const { read, pacer, total } = await slowConsumer(t, { maxBehindMs: LIVE_MAX_BEHIND_MS, readEveryMs: 91, seconds: 60 });
  const report = pacer.catchUpReport();
  assert.ok(report.skips >= 5, `skips ${report.skips}`);
  assert.equal(read.length + report.frames, total, 'every frame was either read or left out');
  for (const [i, frame] of read.entries()) {
    if (i && frame.index !== read[i - 1]!.index + 1) assert.equal(frame.index % 30, 0, `after a skip frame ${frame.index} is a key frame`);
  }
  const worst = Math.max(...read.map((r) => r.waited));
  assert.ok(worst <= LIVE_PLAYOUT_DELAY_MS + LIVE_MAX_BEHIND_MS + 600, `worst wait ${worst} ms`);
  assert.ok(report.max_behind_ms > LIVE_MAX_BEHIND_MS && report.max_behind_ms <= LIVE_MAX_BEHIND_MS + 100, `max behind ${report.max_behind_ms} ms`);
});

test('without the catch-up the same consumer falls further behind with every second', async (t) => {
  const { read, pacer, total } = await slowConsumer(t, { readEveryMs: 91, seconds: 30 });
  assert.equal(read.length, total, 'nothing is left out');
  assert.deepEqual(pacer.catchUpReport(), { skips: 0, frames: 0, max_behind_ms: 0 });
  // 30 seconds at 11 of 15 frames a second leave about 8 seconds behind.
  assert.ok(read.at(-1)!.waited > 7_000, `last wait ${read.at(-1)!.waited} ms`);
});

test('a camera whose key frames go unrecognised keeps every frame', async (t) => {
  const { read, pacer, total } = await slowConsumer(t, { maxBehindMs: LIVE_MAX_BEHIND_MS, readEveryMs: 91, seconds: 20, keyFrames: false });
  assert.equal(read.length, total, 'no skip without a key frame to continue at, so the view never freezes');
  assert.equal(pacer.catchUpReport().skips, 0);
  assert.ok(pacer.catchUpReport().max_behind_ms > LIVE_MAX_BEHIND_MS, 'the backlog is still measured');
});

test('a consumer that keeps up never skips', async (t) => {
  const { read, pacer, total } = await slowConsumer(t, { maxBehindMs: LIVE_MAX_BEHIND_MS, readEveryMs: 50, seconds: 20 });
  assert.equal(read.length, total);
  assert.equal(pacer.catchUpReport().skips, 0);
  assert.equal(pacer.catchUpReport().frames, 0);
});

test('a skip waits for a key frame, finds one by its NAL header too, and never drops bytes without timing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacer = new TrackPacer(LIVE_PLAYOUT_DELAY_MS, () => clock, LIVE_MAX_BEHIND_MS);
  const skipped: number[] = [];
  pacer.onCatchUp(() => skipped.push(clock));
  pacer.onCatchUp(() => { throw new Error('listener'); });
  const size = 10_240;
  let offset = 0;
  // Header bytes from before the first timed frame.
  pacer.data(Buffer.from('hdr'));
  offset += 3;
  /** A frame with the header's key flag, or one that starts with an HEVC VPS with the flag unset, or a delta frame. */
  const frame = (index: number, kind: 'flag' | 'vps' | 'delta') => {
    const data = Buffer.alloc(size);
    data.set([0, 0, 0, 1, kind === 'vps' ? 0x40 : 0x02]);
    data.writeUInt32BE(index, 8);
    pacer.timing(offset, size, 100_000 + index * 67, kind === 'flag');
    offset += size;
    pacer.data(data);
  };
  // Nobody reads: the header and frames 0 to 2 fill the paced stream's 16 KiB
  // on each side, the frames behind them wait in the track.
  for (let i = 0; i < 8; i++) {
    clock = 40 + i * 67; t.mock.timers.tick(67);
    frame(i, i === 0 ? 'flag' : 'delta');
    // Bytes without timing between two waiting frames.
    if (i === 5) { pacer.data(Buffer.from('mid')); offset += 3; }
  }
  clock += LIVE_PLAYOUT_DELAY_MS + LIVE_MAX_BEHIND_MS + 100; t.mock.timers.tick(LIVE_PLAYOUT_DELAY_MS + LIVE_MAX_BEHIND_MS + 100);
  frame(8, 'delta');
  assert.equal(skipped.length, 0, 'late, but no waiting key frame to continue at');
  assert.ok(pacer.catchUpReport().max_behind_ms > LIVE_MAX_BEHIND_MS);
  frame(9, 'vps');
  assert.equal(skipped.length, 1, 'the next key frame ends the wait, also with a listener that throws');
  frame(10, 'delta');
  // Frames 3 to 8 waited before the key frame.
  assert.equal(pacer.catchUpReport().frames, 6);
  clock += LIVE_PLAYOUT_DELAY_MS + 10; t.mock.timers.tick(LIVE_PLAYOUT_DELAY_MS + 10);
  const got: string[] = [];
  pacer.output.on('data', (chunk: Buffer) => got.push(chunk.length === size ? String(chunk.readUInt32BE(8)) : chunk.toString()));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(got, ['hdr', '0', '1', '2', 'mid', '9', '10'], 'bytes without timing and the frames already written stay, the key frame follows');
});

test('LivePacing catches up on video only and reports it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacing = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock);
  const video = new PassThrough(), audio = new PassThrough();
  const paced = pacing.attach(video, audio);
  let skips = 0;
  pacing.onCatchUp(() => skips++);
  const size = 10_240;
  for (let i = 0; i < 12; i++) {
    clock = i * 67; t.mock.timers.tick(67);
    pacing.timing({ kind: 'video', offset: i * size, bytes: size, timestampMs: i * 67, keyFrame: i % 6 === 0 });
    pacing.timing({ kind: 'audio', offset: i * size, bytes: size, timestampMs: i * 67, keyFrame: false });
    video.write(Buffer.alloc(size, i));
    audio.write(Buffer.alloc(size, i));
    await new Promise((resolve) => setImmediate(resolve));
  }
  clock += LIVE_PLAYOUT_DELAY_MS + LIVE_MAX_BEHIND_MS + 100; t.mock.timers.tick(LIVE_PLAYOUT_DELAY_MS + LIVE_MAX_BEHIND_MS + 100);
  pacing.timing({ kind: 'video', offset: 12 * size, bytes: size, timestampMs: 12 * 67, keyFrame: false });
  video.write(Buffer.alloc(size, 12));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(skips, 1);
  assert.equal(pacing.catchUpReport().skips, 1);
  assert.ok(pacing.catchUpReport().frames > 0);
  let audioBytes = 0;
  paced.audio.on('data', (chunk: Buffer) => { audioBytes += chunk.length; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(audioBytes, 12 * size, 'audio keeps every frame, as before');
});

test('EUFY_LIVE_SMOOTHING defaults to on and accepts only true or false', () => {
  assert.equal(liveSmoothing(undefined), true);
  assert.equal(liveSmoothing(''), true);
  assert.equal(liveSmoothing('true'), true);
  assert.equal(liveSmoothing('false'), false);
  for (const bad of ['0', 'off', 'FALSE', ' false', 'yes']) assert.throws(() => liveSmoothing(bad), /EUFY_LIVE_SMOOTHING/, bad);
});

test('LivePacing aligns audio to the video clock with pipeline lead and jitter floor', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  let lead = LIVE_AUDIO_LEAD_MS;
  const pacing = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock, LIVE_MAX_BEHIND_MS, () => lead);
  const video = new PassThrough(), audio = new PassThrough();
  const paced = pacing.attach(video, audio);
  const videoOut: number[] = [], audioOut: number[] = [];
  paced.video.on('data', () => videoOut.push(clock));
  paced.audio.on('data', () => audioOut.push(clock));
  const advanceTo = (target: number) => {
    while (clock < target) { clock++; t.mock.timers.tick(1); }
  };

  // Case 1: audio with the same camera timestamp (10_000) arrives 300 ms after video.
  // Video leaves at 700 ms; audio targets 700 - 150 = 550 ms (>= floor 300 + 150 = 450 ms).
  pacing.timing({ kind: 'video', offset: 0, bytes: 2, timestampMs: 10_000, keyFrame: true });
  video.write('vv');
  advanceTo(300);
  pacing.timing({ kind: 'audio', offset: 0, bytes: 2, timestampMs: 10_000, keyFrame: false });
  audio.write('aa');
  advanceTo(LIVE_PLAYOUT_DELAY_MS + 10);
  assert.deepEqual(videoOut, [LIVE_PLAYOUT_DELAY_MS]);
  assert.deepEqual(audioOut, [LIVE_PLAYOUT_DELAY_MS - LIVE_AUDIO_LEAD_MS]);

  // Case 2: larger P2P audio skew (800 ms behind video) uses the 150 ms jitter floor instead of 700 ms.
  // Advance past the 10 s anchor window so the new 800 ms skew becomes the fresh anchor.
  videoOut.length = 0; audioOut.length = 0;
  advanceTo(15_000);
  pacing.timing({ kind: 'video', offset: 2, bytes: 2, timestampMs: 25_000, keyFrame: true });
  video.write('vv');
  advanceTo(15_800);
  pacing.timing({ kind: 'audio', offset: 2, bytes: 2, timestampMs: 25_000, keyFrame: false });
  audio.write('aa');
  advanceTo(16_100);
  assert.deepEqual(videoOut, [15_700]);
  assert.deepEqual(audioOut, [15_800 + LIVE_AUDIO_MIN_DELAY_MS]);

  // Case 3: AAC-ELD extra lead shifts the aligned audio slot earlier when above the jitter floor.
  videoOut.length = 0; audioOut.length = 0;
  lead = LIVE_AUDIO_ELD_LEAD_MS;
  advanceTo(30_000);
  pacing.timing({ kind: 'video', offset: 4, bytes: 2, timestampMs: 40_000, keyFrame: true });
  video.write('vv');
  advanceTo(30_100);
  pacing.timing({ kind: 'audio', offset: 4, bytes: 2, timestampMs: 40_000, keyFrame: false });
  audio.write('aa');
  advanceTo(31_000);
  assert.deepEqual(videoOut, [30_700]);
  assert.deepEqual(audioOut, [30_000 + LIVE_PLAYOUT_DELAY_MS - LIVE_AUDIO_ELD_LEAD_MS]);

  // Case 4: audio slightly ahead of video (-200 ms skew) waits for the aligned slot instead of playing early.
  videoOut.length = 0; audioOut.length = 0;
  lead = LIVE_AUDIO_LEAD_MS;
  advanceTo(45_000);
  pacing.timing({ kind: 'video', offset: 6, bytes: 2, timestampMs: 55_000, keyFrame: true });
  video.write('vv');
  advanceTo(45_000);
  pacing.timing({ kind: 'audio', offset: 6, bytes: 2, timestampMs: 55_200, keyFrame: false });
  audio.write('aa');
  advanceTo(46_000);
  assert.deepEqual(videoOut, [45_700]);
  assert.deepEqual(audioOut, [45_000 + 200 + LIVE_PLAYOUT_DELAY_MS - LIVE_AUDIO_LEAD_MS]);
});

test('LivePacing falls back to independent audio pacing on unrelated clocks, expired video or throwing lead', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacing = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock, LIVE_MAX_BEHIND_MS, () => { throw new Error('unreadable'); });
  const video = new PassThrough(), audio = new PassThrough();
  const paced = pacing.attach(video, audio);
  const audioOut: number[] = [];
  paced.audio.on('data', () => audioOut.push(clock));
  const advanceTo = (target: number) => {
    while (clock < target) { clock++; t.mock.timers.tick(1); }
  };

  // Before any video frame: audio uses its own full delay.
  pacing.timing({ kind: 'audio', offset: 0, bytes: 2, timestampMs: 1_000, keyFrame: false });
  audio.write('aa');
  advanceTo(LIVE_PLAYOUT_DELAY_MS + 10);
  assert.deepEqual(audioOut, [LIVE_PLAYOUT_DELAY_MS]);

  // Unrelated camera clock epoch (> 2.5 s skew): audio falls back to its own delay.
  audioOut.length = 0;
  advanceTo(15_000);
  pacing.timing({ kind: 'video', offset: 0, bytes: 2, timestampMs: 900_000, keyFrame: true });
  video.write('vv');
  pacing.timing({ kind: 'audio', offset: 2, bytes: 2, timestampMs: 16_000, keyFrame: false });
  audio.write('aa');
  advanceTo(15_800);
  assert.deepEqual(audioOut, [15_000 + LIVE_PLAYOUT_DELAY_MS]);

  // Shared clock with throwing lead callback falls back cleanly to LIVE_AUDIO_LEAD_MS.
  audioOut.length = 0;
  advanceTo(30_000);
  pacing.timing({ kind: 'video', offset: 2, bytes: 2, timestampMs: 50_000, keyFrame: true });
  video.write('vv');
  advanceTo(30_200);
  pacing.timing({ kind: 'audio', offset: 4, bytes: 2, timestampMs: 50_000, keyFrame: false });
  audio.write('aa');
  advanceTo(30_800);
  assert.deepEqual(audioOut, [30_000 + LIVE_PLAYOUT_DELAY_MS - LIVE_AUDIO_LEAD_MS]);

  // Stale video anchor (> 10 s without video): audio falls back to its own delay.
  audioOut.length = 0;
  advanceTo(45_000);
  pacing.timing({ kind: 'audio', offset: 6, bytes: 2, timestampMs: 65_000, keyFrame: false });
  audio.write('aa');
  advanceTo(45_800);
  assert.deepEqual(audioOut, [45_000 + LIVE_PLAYOUT_DELAY_MS]);
});

test('aligned audio absorbs 120 ms P2P jitter bursts smoothly while staying synced to video', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacing = new LivePacing(LIVE_PLAYOUT_DELAY_MS, () => clock);
  const video = new PassThrough(), audio = new PassThrough();
  const paced = pacing.attach(video, audio);
  const videoOut: number[] = [], audioOut: number[] = [];
  paced.video.on('data', () => videoOut.push(clock));
  paced.audio.on('data', () => audioOut.push(clock));
  const advanceTo = (target: number) => {
    while (clock < target) { clock++; t.mock.timers.tick(1); }
  };

  // Video at 15 fps (~67 ms), audio at 64 ms frames arriving 600 ms after video
  // with a 120 ms FIFO burst delay every 10th audio frame (modeled after T8213 max 126 ms gap).
  const events: { at: number; kind: 'video' | 'audio'; ts: number; index: number }[] = [];
  for (let i = 0; i < 40; i++) events.push({ at: i * 67, kind: 'video', ts: 100_000 + i * 67, index: i });
  let held = 0;
  for (let i = 0; i < 40; i++) {
    const late = i > 0 && i % 10 === 0 ? 120 : 0;
    held = late || Math.max(0, held - 64);
    events.push({ at: 600 + i * 64 + held, kind: 'audio', ts: 100_000 + i * 64, index: i });
  }
  events.sort((a, b) => a.at - b.at || a.index - b.index);
  let vOff = 0, aOff = 0;
  for (const ev of events) {
    advanceTo(ev.at);
    if (ev.kind === 'video') {
      pacing.timing({ kind: 'video', offset: vOff, bytes: 2, timestampMs: ev.ts, keyFrame: vOff === 0 });
      vOff += 2;
      video.write('vv');
    } else {
      pacing.timing({ kind: 'audio', offset: aOff, bytes: 2, timestampMs: ev.ts, keyFrame: false });
      aOff += 2;
      audio.write('aa');
    }
  }
  advanceTo(4500);
  assert.equal(audioOut.length, 40);
  const gaps = audioOut.slice(1).map((at, i) => at - audioOut[i]!);
  assert.ok(Math.max(...gaps) <= 65, `aligned audio max gap ${Math.max(...gaps)} ms should stay at 64 ms cadence`);
  // Audio leaves at 600 + 150 = 750 ms (550 ms earlier than the old 600 + 700 = 1300 ms).
  assert.equal(audioOut[0], 600 + LIVE_AUDIO_MIN_DELAY_MS);
});

test('TrackPacer preserves byte-exact frames across chunk queues and head compaction', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const pacer = new TrackPacer(LIVE_PLAYOUT_DELAY_MS, () => clock);
  const received: Buffer[] = [];
  pacer.output.on('data', (chunk: Buffer) => received.push(chunk));
  let offset = 0;
  const expected: Buffer[] = [];
  // 150 frames exceed the 64-entry compaction threshold for timings, window, pendingChunks and queue.
  for (let i = 0; i < 150; i++) {
    const size = i % 10 === 0 ? 500 : 80;
    const frame = Buffer.alloc(size, i & 0xff);
    frame.writeUInt16BE(i, 0);
    expected.push(frame);
    pacer.timing(offset, size, 1000 + i * 67, i % 10 === 0);
    offset += size;
    // Split larger frames across many small chunks to exercise multi-chunk assembly.
    if (size === 500) {
      for (let p = 0; p < size; p += 50) pacer.data(frame.subarray(p, p + 50));
    } else {
      pacer.data(frame);
    }
    clock += 67;
    t.mock.timers.tick(67);
  }
  pacer.end();
  assert.deepEqual(Buffer.concat(received), Buffer.concat(expected));
});
