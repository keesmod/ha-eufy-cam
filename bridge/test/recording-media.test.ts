import { mkdtempSync, writeFileSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
process.env.EUFY_DATA_DIR = tmpdir();
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { RecordingTranscoder, VideoFrameLog, recordingAcceleration, recordingArgs, recordingTiming, annexBCodec, adtsAudio, logRecordingDiagnostic } from '../src/recording-media.js';
import { AudioFrameLog, type EldDecoder } from '../src/eld-audio.js';

class Process extends EventEmitter {
  stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough(); audio = new PassThrough(); progress = new PassThrough();
  stdio = [this.stdin, this.stdout, this.stderr, this.audio, this.progress];
  killed = false;
  kill() { this.killed = true; queueMicrotask(() => this.emit('close', null)); return true; }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const metadata = { videoCodec: 'hevc' as const, fps: 15 };
// One ADTS AAC-LC frame, 48 kHz stereo, with a silent payload.
const adts = (payload = 9) => {
  const n = 7 + payload;
  return Buffer.concat([Buffer.from([0xff, 0xf1, 0x4c, 0x80 | (n >> 11), (n >> 3) & 0xff, ((n & 7) << 5) | 0x1f, 0xfc]), Buffer.alloc(payload)]);
};
const audioFrames = Buffer.concat([adts(), adts(), adts()]);
const nal = (...units: number[][]) => Buffer.concat(units.map(unit => Buffer.from([0, 0, 0, 1, ...unit])));
const h264Stream = nal([0x67, 0x64, 0x00, 0x1f, 0xac], [0x68, 0xee, 0x3c, 0x80], [0x65, 0x88, 0x84]);
// Baseline H.264 with an SEI and three-byte start codes: the client labels it H.265.
const baseline = Buffer.concat([[0x67, 0x42, 0x00, 0x1e], [0x68, 0xce, 0x3c, 0x80], [0x06, 0x05, 0x10], [0x65, 0x88, 0x84]]
  .map(unit => Buffer.from([0, 0, 1, ...unit])));
// An access unit delimiter first: the client's first-NAL check reads it as H.264 (#252).
const hevcStream = nal([0x46, 0x01, 0x10], [0x40, 0x01, 0x0c, 0x01], [0x42, 0x01, 0x01, 0x01], [0x44, 0x01, 0xc1, 0x72], [0x26, 0x01, 0xaf, 0x08]);
const paths = { video: 'video', audio: 'audio', output: 'output' };
function buffered(core: RecordingTranscoder) {
  const muxResult = (metadata: any, video: Buffer, audio: Buffer, signal: AbortSignal, format: any = 'h264', hevc = false) => {
    const dir = mkdtempSync(join(tmpdir(), 'eufy-test-recording-'));
    const files = { video: join(dir, 'video'), audio: audio.length ? join(dir, 'audio') : undefined, output: join(dir, 'output') };
    writeFileSync(files.video, video); if (files.audio) writeFileSync(files.audio, audio);
    return core.muxResult(metadata, files, signal, format, hevc)
      .then(result => ({ ...result, body: readFileSync(result.path) }))
      .finally(() => rmSync(dir, { recursive: true, force: true }));
  };
  return { muxResult, mux: (...args: Parameters<typeof muxResult>) => muxResult(...args).then(r => r.body) };
}
function fixture(overrides = {}, mode: 'nvidia' | 'software' = 'nvidia', detail = false, decode?: EldDecoder) {
  const children: Process[] = [], commands: string[][] = [], events: any[] = [];
  const media = new RecordingTranscoder(mode, event => events.push(event), args => {
    commands.push(args); const child = new Process();
    writeFileSync(args.at(-1)!, Buffer.alloc(0));
    child.stdout.on('data', chunk => appendFileSync(args.at(-1)!, chunk));
    children.push(child); return child as unknown as ChildProcess;
  }, { conversionMs: 1000, remuxMs: 1000, hardwareMs: 500, cleanupMs: 30, bytes: 1024, ...overrides }, detail, decode);
  const abort = new AbortController();
  const run = () => buffered(media).mux(metadata, Buffer.from('original-video'), audioFrames, abort.signal);
  return { core: media, media: buffered(media), children, commands, events, abort, run };
}
function complete(child: Process, value = 'complete-mp4') { child.stdout.write(value); child.emit('close', 0); }
// A replacement starts only after the previous process closes and its output is inspected.
async function launched(children: Process[], count: number, ms = 5000) {
  const deadline = performance.now() + ms;
  while (children.length < count) {
    assert.ok(performance.now() < deadline, `process ${count} was not launched within ${ms} ms`);
    await tick();
  }
}

test('recording acceleration is independently opt-in and validated', () => {
  assert.equal(recordingAcceleration(), 'software'); assert.equal(recordingAcceleration('nvidia'), 'nvidia');
  assert.equal(recordingAcceleration('software'), 'software');
  for (const value of ['', 'auto', '-gpu all']) assert.throws(() => recordingAcceleration(value), /EUFY_RECORDING_ACCELERATION/);
});
test('native HEVC and H264 are copied even when NVIDIA is selected', () => {
  for (const [codec, format] of [['h264', 'native'], ['h264', 'h264'], ['hevc', 'native']] as const) {
    const args = recordingArgs({ videoCodec: codec, fps: 15 }, true, format, 'nvidia', paths);
    assert.equal(args[args.indexOf('-c:v') + 1], 'copy'); assert.ok(!args.includes('cuda'));
    assert.ok(args.includes('aac_adtstoasc'));
    assert.equal(args.includes('hvc1'), codec === 'hevc');
  }
  const args = recordingArgs(metadata, true, 'h264', 'nvidia', paths);
  assert.ok(args.indexOf('-hwaccel') < args.indexOf('-i')); assert.ok(args.includes('h264_nvenc'));
  assert.ok(args.includes('yuv420p')); assert.ok(!args.includes('libx264'));
  assert.throws(() => recordingArgs({ videoCodec: null, fps: 15 }, false, 'h264', 'nvidia', paths));
});
test('hardware success returns complete output and anonymous diagnostics', async () => {
  const f = fixture(); const result = f.run(); complete(f.children[0]!);
  assert.equal((await result).toString(), 'complete-mp4'); assert.equal(f.children.length, 1);
  assert.equal(f.events[0].event, 'recording_active_nvidia');
  assert.deepEqual(Object.keys(f.events[0]).sort(), ['attempt', 'diagnostic', 'elapsed_ms', 'event']);
});
test('failure discards partial hardware output and reuses both tracks once after close', async () => {
  const f = fixture(); const result = f.run();
  f.children[0]!.stdout.write('discard-me'); f.children[0]!.emit('error', new Error('private driver details'));
  assert.equal(f.children.length, 1); await launched(f.children, 2); assert.equal(f.children[0]!.killed, true);
  assert.equal(f.children.length, 2); assert.ok(f.commands[1]!.includes('libx264'));
  assert.equal(readFileSync(f.commands[1]![f.commands[1]!.indexOf('-i') + 1]!, 'utf8'), 'original-video');
  assert.deepEqual(readFileSync(f.commands[1]![f.commands[1]!.lastIndexOf('-i') + 1]!), audioFrames);
  complete(f.children[1]!); assert.equal((await result).toString(), 'complete-mp4');
  assert.ok(!JSON.stringify(f.events).includes('private'));
  const next = f.run(); assert.ok(f.commands[2]!.includes('h264_nvenc')); complete(f.children[2]!); await next;
});
test('hardware deadline falls back within the shared conversion deadline', async () => {
  const f = fixture({ hardwareMs: 10 }); const result = f.run();
  await launched(f.children, 2);
  assert.equal(f.children.length, 2); complete(f.children[1]!); await result;
  assert.ok(f.events.some(e => e.event === 'recording_hardware_timeout'));
});
test('abort during hardware cleanup prevents a software retry', async () => {
  const f = fixture(); const result = f.run(); const rejected = assert.rejects(result);
  f.children[0]!.emit('error', new Error('failed')); f.abort.abort(); await rejected;
  assert.equal(f.children.length, 1);
});
test('unconfirmed process cleanup blocks retries and subsequent conversions until restart', async () => {
  const f = fixture(); const result = f.run(); const rejected = assert.rejects(result);
  f.children[0]!.kill = () => false; f.children[0]!.emit('error', new Error('stuck'));
  await rejected; assert.equal(f.children.length, 1);
  await assert.rejects(f.run(), /requires restart/); assert.equal(f.children.length, 1);
});
test('output size cap never falls back or returns partial media', async () => {
  const f = fixture({ bytes: 4 }); const result = f.run(); const rejected = assert.rejects(result);
  complete(f.children[0]!, 'oversized'); await rejected;
  assert.equal(f.children.length, 1);
  assert.equal(f.events[0].event, 'recording_failed');
  const next = f.run(); assert.ok(f.commands[1]!.includes('h264_nvenc')); complete(f.children[1]!, 'ok'); await next;
});
test('software failure is not retried and total timeout remains bounded', async () => {
  const f = fixture({ conversionMs: 35, hardwareMs: 10 });
  await assert.rejects(f.run()); assert.equal(f.children.length, 2);
  assert.ok(f.children.every(child => child.killed));
});
test('cancelling software conversion terminates its process and returns no media', async () => {
  const f = fixture({}, 'software'); const result = f.run(); const rejected = assert.rejects(result);
  f.abort.abort(); await rejected; assert.equal(f.children.length, 1); assert.ok(f.children[0]!.killed);
});
test('remux diagnostic identifies unchanged native playback with NVIDIA enabled', async () => {
  const f = fixture(); const result = f.media.mux(metadata, Buffer.from('video'), Buffer.alloc(0), f.abort.signal, 'native');
  assert.ok(!f.commands[0]!.includes('cuda')); complete(f.children[0]!); await result;
  assert.equal(f.events[0].event, 'recording_remuxed');
});

test('real software and missing-GPU HEVC conversion preserve decodable H264/AAC MP4', async () => {
  const generate = (args: string[]) => {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { timeout: 10000, maxBuffer: 4*1024*1024 });
    assert.equal(result.status, 0); return result.stdout;
  };
  const video = generate(['-f','lavfi','-i','testsrc=size=320x180:rate=15','-t','1','-pix_fmt','yuv420p','-c:v','libx265','-preset','ultrafast','-threads','1','-x265-params','pools=none:frame-threads=1','-f','hevc','pipe:1']);
  const audio = generate(['-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:a','aac','-f','adts','pipe:1']);
  for (const mode of ['software','nvidia'] as const) {
    const events: string[] = [];
    const output = await buffered(new RecordingTranscoder(mode, e => events.push(e.event))).mux(metadata, video, audio, AbortSignal.timeout(15000));
    assert.ok(events.includes('recording_active_software') || events.includes('recording_active_nvidia'));
    if (mode === 'nvidia' && !events.includes('recording_active_nvidia')) assert.ok(events.includes('recording_software_fallback'));
    const probe = spawnSync('ffprobe', ['-v','error','-show_entries','stream=codec_name','-of','json','-i','pipe:0'], { input: output, timeout: 5000 });
    assert.equal(probe.status, 0); assert.deepEqual(JSON.parse(probe.stdout.toString()).streams.map((s: any) => s.codec_name).sort(), ['aac','h264']);
    const decode = spawnSync('ffmpeg', ['-v','error','-i','pipe:0','-f','null','-'], { input: output, timeout: 5000 });
    assert.equal(decode.status, 0); assert.equal(decode.stderr.length, 0);
  }
});

test('a HEVC prefix and H.264 tail play as one seekable video with all frames and audio (#593)', async () => {
  const generate = (args: string[]) => {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', ...args, 'pipe:1'], { timeout: 10000 });
    assert.equal(r.status, 0, r.stderr?.toString());
    return r.stdout;
  };
  const first = generate(['-i', 'color=black:size=640x360:rate=15', '-frames:v', '4',
    '-c:v', 'libx265', '-x265-params', 'pools=none:frame-threads=1:bframes=0', '-f', 'hevc']);
  const second = generate(['-i', 'color=white:size=320x180:rate=15', '-frames:v', '11',
    '-c:v', 'libx264', '-threads', '1', '-bf', '0', '-f', 'h264']);
  const audio = generate(['-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:a', 'aac', '-f', 'adts']);
  const { body, media } = await buffered(new RecordingTranscoder()).muxResult(
    metadata, Buffer.concat([first, second]), audio, AbortSignal.timeout(15000), 'auto', true);
  assert.deepEqual(media, { source: 'hevc', output: 'h264', processing: 'software', fallback: false });
  assert.ok(body.indexOf('moov') > 0 && body.indexOf('moov') < body.indexOf('mdat'));
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_name,nb_read_frames,duration', '-of', 'json', 'pipe:0'], { input: body, timeout: 10000 });
  assert.equal(probe.status, 0);
  assert.equal(probe.stderr.length, 0);
  const [v, a] = JSON.parse(probe.stdout.toString()).streams;
  assert.equal(v.codec_name, 'h264');
  assert.equal(Number(v.nb_read_frames), 15);
  assert.equal(Number(v.duration), 1);
  assert.equal(a.codec_name, 'aac');
  assert.ok(Number(a.duration) >= 1);
  // Decode the transition itself. Padding the short prefix with its last frame would also yield 15 frames.
  const frames = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=1:1', '-pix_fmt', 'gray',
    '-f', 'rawvideo', 'pipe:1'], { input: body, timeout: 10000 });
  assert.equal(frames.status, 0);
  assert.deepEqual([...frames.stdout].map(y => y > 128), Array.from({ length: 15 }, (_, i) => i >= 4));
});

test('split detection crosses read boundaries and requires a complete H.264 keyframe sequence (#593)', async () => {
  for (const format of ['native', 'h264'] as const) {
    const prefix = Buffer.concat([hevcStream, Buffer.alloc(65534 - hevcStream.length, 0x55)]);
    const f = fixture({}, 'software');
    const mixed = await observed(f, metadata, Buffer.concat([prefix, baseline]), Buffer.alloc(0), format, true);
    assert.equal(f.events.find(e => e.event === 'recording_input_adjusted').input.video_switch, 'hevc_to_h264');
    assert.equal(mixed.args[mixed.args.indexOf('-end') + 1], String(prefix.length));
    assert.equal(mixed.args[mixed.args.indexOf('-start') + 1], String(prefix.length));
    assert.ok(mixed.args.includes('libx264'));
    assert.equal(mixed.args.filter(v => v === '-i').length, 2);
    assert.equal((await mixed.finish()).output, 'h264');
  }
  const f = fixture({}, 'software');
  const same = await observed(f, metadata, Buffer.concat([hevcStream, nal([0x27, 0x64], [0x28, 0xee]), hevcStream]), Buffer.alloc(0), 'native', true);
  assert.equal(same.args.filter(v => v === '-i').length, 1);
  assert.equal((await same.finish()).output, 'hevc');
});

test('a failed codec scan reports only a fixed input error and never launches FFmpeg (#593)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eufy-test-recording-'));
  const f = fixture();
  try {
    const video = join(dir, 'video');
    writeFileSync(video, hevcStream);
    let reads = 0;
    const files = {
      get video() { return ++reads === 1 ? video : join(dir, 'gone'); },
      output: join(dir, 'output'),
    };
    await assert.rejects(f.core.muxResult(metadata, files, f.abort.signal), { code: 'recording_storage_unavailable' });
    assert.equal(f.children.length, 0);
    assert.deepEqual(failed(f).failure, { reason: 'input_io', ffmpeg: [] });
    assert.equal(failed(f).input.detected_video, 'hevc');
    assert.ok(!JSON.stringify(f.events).includes(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('bridge fallback converts one completed transfer while retaining recording ownership', async () => {
  const { MegaRecordings } = await import('../src/mega-recordings.js');
  const units: number[][] = [];
  const f = fixture({}, 'nvidia', false, async ({ frames }) => { units.push([...frames.lengths]); return { outcome: 'decoder_unavailable', units: frames.lengths.length }; });
  let downloads = 0, cancellations = 0;
  const client = {
    connected: true,
    listRecordings: async () => ({ complete: true, returned: 1, recordings: [{ id: 'fixture', deviceId: 'CAM', stationId: 'BASE', start: '2026-09-13T10:00:00Z', end: '2026-09-13T10:00:01Z', bytes: 100, thumbnail: false }] }),
    downloadRecording: async (_id: string, options: { onFrameTiming?: (timing: object) => void }) => {
      downloads++;
      const video = new PassThrough(), audio = new PassThrough();
      // 'original-audio' as two AAC-ELD units 30 ms apart.
      options.onFrameTiming?.({ kind: 'audio', offset: 0, bytes: 9, timestampMs: 1000 });
      options.onFrameTiming?.({ kind: 'audio', offset: 9, bytes: 5, timestampMs: 1030 });
      return { video, audio, metadata: { videoCodec: 'h265', fps: 15, audioCodec: 'aac-eld' },
        completed: new Promise(resolve => setImmediate(() => { video.end('original-video'); audio.end('original-audio'); resolve({ complete: true }); })),
        cancel: async () => { cancellations++; } };
    },
  };
  const recordings = new MegaRecordings(() => client as any, () => [{ id: 'CAM', stationId: 'BASE', kind: 'camera' }] as any, () => false, undefined, f.core);
  const rows = await recordings.list('CAM', '2026-09-13', f.abort.signal);
  const result = recordings.video('CAM', rows.recordings[0]!.id, f.abort.signal, async () => {});
  await launched(f.children, 1);
  assert.ok(recordings.busy); f.children[0]!.emit('error', new Error('missing GPU')); await launched(f.children, 2);
  assert.ok(recordings.busy); assert.equal(downloads, 1); assert.equal(f.children.length, 2);
  complete(f.children[1]!); await result;
  assert.equal(downloads, 1); assert.equal(cancellations, 1); assert.equal(recordings.busy, false);
  assert.equal(recordings.metrics.transcoded, 1); assert.equal(recordings.metrics.completed, 1);
  // The client's audio label and the download's unit boundaries reach the conversion (#264).
  assert.deepEqual(units, [[9, 5]]);
  assert.deepEqual(f.events.find(e => e.event === 'recording_input_adjusted').input,
    { reported_video: 'hevc', detected_video: 'none', reported_audio: 'aac-eld', audio: 'not_adts',
      audio_decode: 'decoder_unavailable', audio_units: 2, audio_frame_ms: 30 });
});


test('Auto resolves each codec with configured acceleration and browser support', async () => {
  for (const codec of ['h264', 'hevc'] as const) for (const mode of ['software', 'nvidia'] as const)
    for (const supports of [false, true]) for (const format of ['auto', 'native', 'h264'] as const) {
      const f = fixture({}, mode);
      const transcode = codec === 'hevc' && (format === 'h264' || (format === 'auto' && (mode === 'nvidia' || !supports)));
      const result = f.media.muxResult({ videoCodec: codec, fps: 15 }, Buffer.from('v'), Buffer.from('a'), f.abort.signal, format, supports);
      assert.equal(f.commands[0]![f.commands[0]!.indexOf('-c:v') + 1], transcode ? mode === 'nvidia' ? 'h264_nvenc' : 'libx264' : 'copy');
      complete(f.children[0]!);
      assert.deepEqual((await result).media, { source: codec, output: transcode ? 'h264' : codec, processing: transcode ? mode : 'remux', fallback: false });
    }
});
test('result describes actual software fallback belongs only to the failed request', async () => {
  const f = fixture();
  const result = f.media.muxResult(metadata, Buffer.from('v'), Buffer.from('a'), f.abort.signal, 'auto', true);
  f.children[0]!.emit('error', new Error('GPU failed')); await launched(f.children, 2); complete(f.children[1]!);
  assert.deepEqual((await result).media, { source: 'hevc', output: 'h264', processing: 'software', fallback: true });
  const next = f.media.muxResult(metadata, Buffer.from('v'), Buffer.alloc(0), f.abort.signal, 'auto', true);
  complete(f.children[2]!); assert.equal((await next).media.fallback, false);
  const native = f.media.muxResult(metadata, Buffer.from('v'), Buffer.alloc(0), f.abort.signal, 'native', true);
  complete(f.children[3]!); assert.deepEqual((await native).media, { source: 'hevc', output: 'hevc', processing: 'remux', fallback: false });
});

test('hardware failure reports bounded categories and exit details without private stderr', async () => {
  const f = fixture(); const result = f.run();
  const child = f.children[0]!;
  child.stdout.write('partial');
  child.stderr.write('private-path private-token CUDA_ERROR_OUT_OF_');
  child.stderr.write('MEMORY\nOpenEncodeSessionEx failed: out of memory (10)');
  // An input pipe can fail before stderr and close arrive.
  child.emit('error', new Error('private-input-error'));
  child.stderr.write('\nNo decoder surfaces left');
  child.emit('close', 1, null);
  await launched(f.children, 2); complete(f.children[1]!); await result;
  const failed = f.events.find(e => e.event === 'recording_hardware_failed');
  assert.deepEqual(failed.failure, { reason: 'process', output_bytes: 7, encoded_frames: 0,
    exit_code: 1, signal: null, ffmpeg: ['memory', 'nvenc_open_session', 'decode'] });
  assert.ok(!JSON.stringify(f.events).includes('private'));
  const next = f.run(); complete(f.children[2]!); await next;
  assert.equal(f.events.filter(e => e.event === 'recording_hardware_failed').length, 1);
  assert.ok(f.events.some(e => e.event === 'recording_active_nvidia' && e.attempt === 2));
});

test('FFmpeg classification handles large writes and isolates attempts', async () => {
  const f = fixture(); const result = f.run();
  f.children[0]!.stderr.write('x'.repeat(2040) + 'Cannot load libcuda.so.1' + 'private'.repeat(10000));
  f.children[0]!.emit('close', 1, 'SIGSEGV');
  await launched(f.children, 2);
  // Software stderr cannot change the completed NVIDIA failure record.
  f.children[1]!.stderr.write('Error while decoding'); complete(f.children[1]!); await result;
  const failure = f.events.find(e => e.failure).failure;
  assert.deepEqual(failure.ffmpeg, ['cuda_device']); assert.equal(failure.signal, 'SIGSEGV');
  assert.ok(JSON.stringify(failure).length < 250);
});

test('unclassified errors remain explicit and unsafe exit values are never logged', async () => {
  const f = fixture(); const result = f.run();
  f.children[0]!.stderr.write('https://private.example/recording?token=secret');
  f.children[0]!.emit('close', 'secret', 'secret');
  await launched(f.children, 2); complete(f.children[1]!); await result;
  const failure = f.events.find(e => e.failure).failure;
  assert.deepEqual(failure.ffmpeg, ['unclassified']);
  assert.equal(failure.exit_code, null); assert.equal(failure.signal, 'other');
  assert.ok(!JSON.stringify(f.events).includes('secret'));
});

test('deadline and cleanup failure have distinct diagnostic reasons', async () => {
  const f = fixture({ hardwareMs: 10 }); const result = f.run();
  await launched(f.children, 2); complete(f.children[1]!); await result;
  const failure = f.events.find(e => e.event === 'recording_hardware_timeout').failure;
  assert.equal(failure.reason, 'timeout'); assert.equal(failure.timeout_ms, 10);
  assert.equal(failure.output_bytes, 0); assert.deepEqual(failure.ffmpeg, []);
  const stuck = fixture({ hardwareMs: 5, cleanupMs: 5 });
  const rejected = assert.rejects(stuck.run()); stuck.children[0]!.kill = () => false; await rejected;
  assert.equal(stuck.events.find(e => e.failure).failure.reason, 'cleanup_unconfirmed');
});

test('cancelled hardware attempts do not log a GPU failure or disable the next attempt', async () => {
  const f = fixture(); const rejected = assert.rejects(f.run()); f.abort.abort(); await rejected;
  assert.equal(f.events.length, 0);
  const next = f.media.muxResult(metadata, Buffer.from('v'), Buffer.alloc(0), new AbortController().signal);
  assert.ok(f.commands[1]!.includes('h264_nvenc')); complete(f.children[1]!); await next;
});

test('recording hardware warnings are always logged while successful playback remains quiet', async () => {
  const { logRecordingDiagnostic } = await import('../src/recording-media.js');
  const warnings: string[] = [], infos: string[] = [];
  const f = fixture(); const result = f.run(); f.children[0]!.emit('close', 1, null);
  await launched(f.children, 2); complete(f.children[1]!); await result;
  for (const event of f.events) logRecordingDiagnostic(event, false, line => warnings.push(line), line => infos.push(line));
  assert.equal(warnings.length, 1); assert.equal(infos.length, 0);
  assert.equal(JSON.parse(warnings[0]!).event, 'recording_hardware_failed');
  for (const event of f.events) logRecordingDiagnostic(event, true, line => warnings.push(line), line => infos.push(line));
  assert.equal(warnings.length, 2); assert.equal(infos.length, 2);
});

test('healthy frame progress outlives the hardware watchdog without software fallback', async () => {
  const f = fixture({ hardwareMs: 60, conversionMs: 1000 }); const result = f.run();
  for (let frame = 1; frame <= 8; frame++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    f.children[0]!.progress.write('fra'); f.children[0]!.progress.write(`me=${frame}\nprogress=continue\n`);
  }
  assert.equal(f.children.length, 1); assert.equal(f.children[0]!.killed, false);
  complete(f.children[0]!); await result;
  assert.deepEqual(f.events.map(e => e.event), ['recording_active_nvidia']);
  const next = f.run(); assert.ok(f.commands[1]!.includes('h264_nvenc')); complete(f.children[1]!); await next;
});

test('repeated frame counts and stderr cannot keep a stalled GPU alive', async () => {
  const f = fixture({ hardwareMs: 40 }); const result = f.run();
  f.children[0]!.progress.write('frame=1\n');
  const noisy = setInterval(() => {
    f.children[0]!.progress.write('frame=1\nprogress=continue\n');
    f.children[0]!.stderr.write('frame=9999\n');
  }, 5);
  try {
    await launched(f.children, 2);
    assert.equal(f.children.length, 2); complete(f.children[1]!); await result;
    const failure = f.events.find(e => e.failure).failure;
    assert.equal(failure.timeout_scope, 'hardware_progress'); assert.equal(failure.encoded_frames, 1);
  } finally { clearInterval(noisy); }
});

test('continuous frame progress never extends the total conversion deadline', async () => {
  const f = fixture({ hardwareMs: 100, conversionMs: 60 }); const result = f.run();
  let frame = 0;
  const active = setInterval(() => f.children[0]!.progress.write(`frame=${++frame}\n`), 5);
  try {
    await assert.rejects(result); assert.ok(f.children[0]!.killed);
    assert.equal(f.events.find(e => e.failure).failure.timeout_scope, 'conversion');
    assert.ok(!f.events.some(e => e.event === 'recording_active_software'));
  } finally { clearInterval(active); }
});

test('real paced FFmpeg conversion survives the former ten-second cutoff and preserves AAC', async () => {
  const generate = (args: string[]) => {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(result.status, 0); return result.stdout;
  };
  const video = generate(['-f','lavfi','-i','testsrc=size=320x180:rate=15','-t','12','-pix_fmt','yuv420p','-c:v','libx265','-preset','ultrafast','-threads','1','-x265-params','pools=none:frame-threads=1:bframes=0','-f','hevc','pipe:1']);
  const audio = generate(['-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','12','-c:a','aac','-f','adts','pipe:1']);
  let launches = 0;
  const events: string[] = [];
  const media = new RecordingTranscoder('nvidia', event => events.push(event.event), requested => {
    launches++;
    // Exercise the actual process/watchdog with a paced CPU encoder. This is
    // deliberately not evidence of NVENC/NVDEC execution on physical hardware.
    assert.ok(requested.includes('pipe:4'));
    const args = recordingArgs(metadata, true, 'h264', 'software', { video: requested[requested.indexOf('-i') + 1]!, audio: requested[requested.lastIndexOf('-i') + 1]!, output: requested.at(-1)! });
    args.unshift('-progress', 'pipe:4', '-stats_period', '0.25');
    args.splice(args.indexOf('-i'), 0, '-readrate', '1');
    return spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] });
  });
  const started = performance.now();
  const result = await buffered(media).muxResult(metadata, video, audio, AbortSignal.timeout(25000), 'auto', true);
  assert.ok(performance.now() - started > 10000);
  assert.equal(launches, 1); assert.deepEqual(events, ['recording_active_nvidia']);
  assert.equal(result.media.fallback, false);
  const probe = spawnSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,duration','-of','json','-i','pipe:0'], { input: result.body, timeout: 5000 });
  assert.equal(probe.status, 0);
  const streams = JSON.parse(probe.stdout.toString()).streams;
  assert.deepEqual(streams.map((s: any) => s.codec_name).sort(), ['aac','h264']);
  assert.ok(streams.every((s: any) => Number(s.duration) >= 12 && Number(s.duration) < 12.2));
  const decode = spawnSync('ffmpeg', ['-v','error','-i','pipe:0','-f','null','-'], { input: result.body, timeout: 5000 });
  assert.equal(decode.status, 0); assert.equal(decode.stderr.length, 0);
});

test('unknown FFmpeg failures expose a scrubbed excerpt only with explicit diagnostics', async () => {
  for (const enabled of [false, true]) {
    const f = fixture({}, 'nvidia', enabled); const result = f.run();
    f.children[0]!.stderr.write('Unexpected driver response 731\npassword="do-not-share" token=');
    f.children[0]!.stderr.write('secret-value https://camera.example/private\n/home/user/recording.hevc 192.168.1.99 user@example.com T8425123456789012\n');
    f.children[0]!.emit('close', 1, null); await launched(f.children, 2); complete(f.children[1]!); await result;
    const failure = f.events.find(e => e.failure).failure;
    assert.deepEqual(failure.ffmpeg, ['unclassified']);
    if (enabled) {
      assert.ok(failure.ffmpeg_detail.includes('Unexpected driver response 731'));
      for (const secret of ['do-not-share', 'secret-value', 'camera.example', '/home/user', '192.168.1.99', 'user@example.com', 'T8425123456789012']) assert.ok(!failure.ffmpeg_detail.includes(secret), secret);
    } else assert.equal(failure.ffmpeg_detail, undefined);
  }
});

test('error excerpts omit truncated partial lines and stay bounded', async () => {
  const f = fixture({}, 'nvidia', true); const result = f.run();
  f.children[0]!.stderr.write('token=' + 'secret'.repeat(10000) + '\nUseful unknown failure 731\n' + 'x '.repeat(1500));
  f.children[0]!.emit('close', 1, null); await launched(f.children, 2); complete(f.children[1]!); await result;
  const detail = f.events.find(e => e.failure).failure.ffmpeg_detail;
  assert.ok(detail.includes('Useful unknown failure 731')); assert.ok(!detail.includes('secret'));
  assert.ok(detail.length <= 2025);
});

test('known errors, success and cancellation never emit an error excerpt', async () => {
  const f = fixture({}, 'nvidia', true); const result = f.run();
  f.children[0]!.stderr.write('CUDA_ERROR_OUT_OF_MEMORY private text');
  f.children[0]!.emit('close', 1, null); await launched(f.children, 2); complete(f.children[1]!); await result;
  assert.ok(f.events.every(e => !e.failure?.ffmpeg_detail));
  const good = fixture({}, 'nvidia', true); const completed = good.run();
  good.children[0]!.stderr.write('unexpected private text'); complete(good.children[0]!); await completed;
  assert.ok(!JSON.stringify(good.events).includes('private'));
  const cancelled = fixture({}, 'nvidia', true); const rejected = assert.rejects(cancelled.run());
  cancelled.children[0]!.stderr.write('unexpected private text'); cancelled.abort.abort(); await rejected;
  assert.equal(cancelled.events.length, 0);
});

test('support excerpts scrub terminal escapes, bearer values and Windows paths', async () => {
  const f = fixture({}, 'nvidia', true); const result = f.run();
  f.children[0]!.stderr.write('Unexpected response 731\n\u001b[31mAuthorization: Bearer confidential\u001b[0m\nC:\\Users\\private\\clip.hevc fe80::1234:abcd serial=T8425123456789012\n');
  f.children[0]!.emit('close', 1, null); await launched(f.children, 2); complete(f.children[1]!); await result;
  const detail = f.events.find(e => e.failure).failure.ffmpeg_detail;
  for (const secret of ['confidential', '\u001b', 'private', 'fe80::', 'T8425123456789012']) assert.ok(!detail.includes(secret), secret);
  assert.ok(detail.includes('Unexpected response 731'));
});

test('Annex B parameter sets decide the video codec, ADTS frames decide the audio (#252)', () => {
  assert.equal(annexBCodec(h264Stream), 'h264');
  assert.equal(annexBCodec(hevcStream), 'hevc');
  // A three-byte start code and a Baseline SPS: the client's check reads 0x42 as HEVC.
  assert.equal(annexBCodec(Buffer.from([0, 0, 1, 0x67, 0x42, 0x00, 0x1e])), 'h264');
  assert.equal(annexBCodec(Buffer.from('original-video')), 'none');
  assert.equal(annexBCodec(Buffer.concat([h264Stream, hevcStream])), 'ambiguous');
  // Forbidden bit, an H.264 P slice, HEVC layer 1, HEVC temporal ID 0,
  // an SPS without reference priority and an SPS with an unknown profile.
  // HEVC types 31 and 35 and an H.264 SEI, all outside the parameter-set range.
  for (const unit of [[0xc0, 0x01], [0x41, 0x05, 0x00], [0x40, 0x09, 0x01], [0x40, 0x00, 0x01], [0x07, 0x64], [0x67, 0x01],
    [0x3e, 0x01], [0x46, 0x01], [0x06, 0x05]])
    assert.equal(annexBCodec(nal(unit)), 'none', unit.join(','));
  assert.equal(annexBCodec(baseline), 'h264');
  assert.equal(adtsAudio(audioFrames), true);
  assert.equal(adtsAudio(adts()), true);
  assert.equal(adtsAudio(Buffer.concat([Buffer.from([1, 2, 3]), audioFrames])), true);
  assert.equal(adtsAudio(Buffer.from('original-audio')), false);
  assert.equal(adtsAudio(Buffer.concat([adts(), Buffer.from('raw-eld-frame')])), false);
  assert.equal(adtsAudio(Buffer.alloc(0)), false);
});
test('a mislabelled HEVC recording is demuxed as HEVC and the adjustment is logged (#252)', async () => {
  const f = fixture({}, 'software');
  const result = f.media.muxResult({ videoCodec: 'h264', fps: 15, audioCodec: 'aac' }, hevcStream, audioFrames, f.abort.signal, 'native');
  await launched(f.children, 1);
  const args = f.commands[0]!;
  assert.equal(args[args.indexOf('-i') - 1], 'hevc'); assert.ok(args.includes('hvc1')); assert.ok(args.includes('aac_adtstoasc'));
  complete(f.children[0]!);
  assert.equal((await result).media.source, 'hevc');
  const adjusted = f.events.find(e => e.event === 'recording_input_adjusted');
  assert.deepEqual(adjusted.input, { reported_video: 'h264', detected_video: 'hevc', reported_audio: 'aac', audio: 'adts' });
});
test('audio without ADTS frames is left out instead of failing the recording (#252)', async () => {
  const f = fixture({}, 'software');
  const result = f.media.muxResult({ videoCodec: 'h264', fps: 15, audioCodec: 'aac-eld' }, h264Stream, Buffer.from('raw-eld-audio'), f.abort.signal, 'native');
  await launched(f.children, 1);
  const args = f.commands[0]!;
  assert.equal(args.filter(arg => arg === '-i').length, 1); assert.ok(!args.includes('aac')); assert.ok(!args.includes('1:a:0'));
  complete(f.children[0]!); await result;
  const adjusted = f.events.find(e => e.event === 'recording_input_adjusted');
  // Without unit boundaries AAC-ELD cannot be decoded (#264).
  assert.deepEqual(adjusted.input, { reported_video: 'h264', detected_video: 'h264', reported_audio: 'aac-eld', audio: 'not_adts', audio_decode: 'no_frames' });
  const lines: string[] = [];
  logRecordingDiagnostic(adjusted, false, line => lines.push(line), () => assert.fail('adjusted input is a warning'));
  assert.equal(JSON.parse(lines[0]!).input.audio, 'not_adts');
});
// Raw AAC-ELD units with the download's unit boundaries, 30 ms apart (#264).
const eldUnits = [Buffer.alloc(71, 0x5a), Buffer.alloc(142, 0x33), Buffer.alloc(90, 0x11)];
function eldFrames(units = eldUnits) {
  const frames = new AudioFrameLog();
  let offset = 0;
  units.forEach((unit, i) => { frames.add({ offset, bytes: unit.length, timestampMs: 1000 + 30 * i }); offset += unit.length; });
  return frames;
}
async function eld(f: ReturnType<typeof fixture>, audioCodec: string, audio: Buffer, frames?: AudioFrameLog) {
  const dir = mkdtempSync(join(tmpdir(), 'eufy-test-recording-'));
  const files = { video: join(dir, 'video'), audio: join(dir, 'audio'), output: join(dir, 'output'), ...(frames ? { audioFrames: frames } : {}) };
  writeFileSync(files.video, h264Stream); writeFileSync(files.audio, audio);
  const settled = f.core.muxResult({ videoCodec: 'h264', fps: 15, audioCodec: audioCodec as any }, files, f.abort.signal, 'native', false)
    .finally(() => rmSync(dir, { recursive: true, force: true }));
  settled.catch(() => {});
  return { dir, files, settled };
}
test('decoded AAC-ELD units are encoded to AAC-LC instead of being left out (#264)', async () => {
  const calls: any[] = [];
  const f = fixture({}, 'software', false, async (input, signal) => {
    calls.push({ ...input, aborted: signal.aborted });
    return { outcome: 'decoded', pcm: { path: join(input.directory, 'audio.pcm'), rate: 16000, channels: 1 }, units: 3, errors: 0 };
  });
  const run = await eld(f, 'aac-eld', Buffer.concat(eldUnits), eldFrames());
  await launched(f.children, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].audio, run.files.audio); assert.equal(calls[0].directory, run.dir); assert.equal(calls[0].aborted, false);
  assert.deepEqual(calls[0].frames.lengths, [71, 142, 90]);
  const args = f.commands[0]!;
  assert.equal(args.filter(arg => arg === '-i').length, 2);
  const audioInput = args.lastIndexOf('-i');
  assert.deepEqual(args.slice(audioInput - 6, audioInput + 2), ['-f', 's16le', '-ar', '16000', '-ac', '1', '-i', join(run.dir, 'audio.pcm')]);
  assert.ok(!args.includes(run.files.audio), 'the raw units never reach FFmpeg');
  assert.deepEqual(args.slice(args.indexOf('1:a:0') - 1, args.indexOf('1:a:0') + 5), ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '64k']);
  assert.ok(!args.includes('aac_adtstoasc'));
  complete(f.children[0]!); await run.settled;
  const adjusted = f.events.find(e => e.event === 'recording_input_adjusted');
  assert.deepEqual(adjusted.input, { reported_video: 'h264', detected_video: 'h264', reported_audio: 'aac-eld', audio: 'not_adts',
    audio_decode: 'decoded', audio_units: 3, audio_errors: 0, audio_frame_ms: 30, audio_rate: 16000 });
});
test('AAC-ELD that does not decode leaves the recording without sound, as before (#264)', async () => {
  for (const result of [
    { outcome: 'decode_errors', units: 3, errors: 2 },
    { outcome: 'decoder_failed', units: 3, exit_code: 3 },
    { outcome: 'frames_mismatch' },
  ] as const) {
    const f = fixture({}, 'software', false, async () => result);
    const run = await eld(f, 'aac-eld', Buffer.concat(eldUnits), eldFrames());
    await launched(f.children, 1);
    const args = f.commands[0]!;
    assert.equal(args.filter(arg => arg === '-i').length, 1, result.outcome); assert.ok(!args.includes('1:a:0'));
    complete(f.children[0]!); await run.settled;
    const input = f.events.find(e => e.event === 'recording_input_adjusted').input;
    assert.equal(input.audio_decode, result.outcome);
    assert.equal(input.audio_errors, 'errors' in result ? result.errors : undefined);
    assert.equal(input.decoder_exit, 'exit_code' in result ? result.exit_code : undefined);
    assert.equal(input.audio_rate, undefined);
  }
});
test('only AAC-ELD without ADTS goes to the decoder (#264)', async () => {
  let calls = 0;
  const decode: EldDecoder = async () => { calls++; return { outcome: 'decoder_unavailable' }; };
  for (const [codec, audio] of [['unknown', Buffer.concat(eldUnits)], ['aac', audioFrames], ['aac-eld', audioFrames]] as const) {
    const f = fixture({}, 'software', false, decode);
    const run = await eld(f, codec, audio, eldFrames());
    await launched(f.children, 1);
    complete(f.children[0]!); await run.settled;
    const input = f.events.find(e => e.event === 'recording_input_adjusted')?.input;
    assert.equal(input?.audio_decode, undefined, codec);
  }
  assert.equal(calls, 0, 'ADTS AAC, even when labelled AAC-ELD, and unknown audio keep their path');
});
test('a converter that needs a restart starts no AAC-ELD decoder either (#264)', async () => {
  let calls = 0;
  const f = fixture({}, 'nvidia', false, async () => { calls++; return { outcome: 'decoder_unavailable' }; });
  const first = f.run(); const rejected = assert.rejects(first);
  f.children[0]!.kill = () => false; f.children[0]!.emit('error', new Error('stuck'));
  await rejected;
  const run = await eld(f, 'aac-eld', Buffer.concat(eldUnits), eldFrames());
  await assert.rejects(run.settled, /requires restart/);
  assert.equal(calls, 0); assert.equal(f.children.length, 1);
});
test('a decoder whose exit is not confirmed fails the recording and blocks later processes (#264)', async () => {
  let calls = 0;
  const f = fixture({}, 'software', false, async () => { calls++; return { outcome: 'cleanup_unconfirmed', units: 3 }; });
  const dir = mkdtempSync(join(tmpdir(), 'eufy-test-recording-'));
  const files = { video: join(dir, 'video'), audio: join(dir, 'audio'), output: join(dir, 'output'), audioFrames: eldFrames() };
  writeFileSync(files.video, h264Stream); writeFileSync(files.audio, Buffer.concat(eldUnits));
  const progress: object[] = [];
  try {
    await assert.rejects(f.core.muxResult({ videoCodec: 'h264', fps: 15, audioCodec: 'aac-eld' }, files, f.abort.signal, 'native', false,
      { attempt: 1, mark: () => {}, limits: {}, progress: value => progress.push(value) }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // The same unconfirmed-process flag that HA diagnostics read for FFmpeg.
  assert.deepEqual(progress, [{ process_closed: false }]);
  assert.equal(f.children.length, 0, 'no FFmpeg after an unconfirmed helper');
  const failed = f.events.find(e => e.event === 'recording_failed');
  assert.equal(failed.failure.reason, 'cleanup_unconfirmed'); assert.equal(failed.input.audio_decode, 'cleanup_unconfirmed');
  const next = await eld(f, 'aac-eld', Buffer.concat(eldUnits), eldFrames());
  await assert.rejects(next.settled, /requires restart/);
  assert.equal(calls, 1); assert.equal(f.children.length, 0);
});
test('cancelling while AAC-ELD decodes starts no conversion (#264)', async () => {
  let release!: () => void;
  const f = fixture({}, 'software', false, (_input, signal) => new Promise(resolve => {
    release = () => resolve({ outcome: 'cancelled' });
    signal.addEventListener('abort', () => release(), { once: true });
  }));
  const run = await eld(f, 'aac-eld', Buffer.concat(eldUnits), eldFrames());
  await tick();
  f.abort.abort();
  await assert.rejects(run.settled);
  assert.equal(f.children.length, 0);
});
test('a failed recording reports its input and matching input is not adjusted', async () => {
  const f = fixture({}, 'software');
  const result = f.media.muxResult({ videoCodec: 'h264', fps: 15, audioCodec: 'aac' }, h264Stream, audioFrames, f.abort.signal, 'native');
  const rejected = assert.rejects(result);
  await launched(f.children, 1);
  f.children[0]!.stderr.write('video: Invalid data found when processing input\n'); f.children[0]!.emit('close', 1);
  await rejected;
  assert.ok(!f.events.some(e => e.event === 'recording_input_adjusted'));
  const failed = f.events.find(e => e.event === 'recording_failed');
  assert.deepEqual(failed.failure.ffmpeg, ['invalid_input']);
  assert.deepEqual(failed.input, { reported_video: 'h264', detected_video: 'h264', reported_audio: 'aac', audio: 'adts' });
});

// Writes the files and passes an observation, which the buffered helper does not.
// A null buffer names a file that is never written.
async function observed(f: ReturnType<typeof fixture>, reported: any, video: Buffer | null, audio: Buffer | null, format: any, hevc: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'eufy-test-recording-'));
  const files = { video: join(dir, 'video'), audio: audio === null || audio.length ? join(dir, 'audio') : undefined, output: join(dir, 'output') };
  if (video) writeFileSync(files.video, video); if (audio?.length) writeFileSync(files.audio!, audio);
  const limits: Record<string, number> = {};
  const settled = f.core.muxResult(reported, files, f.abort.signal, format, hevc, { attempt: 1, mark: () => {}, limits })
    .finally(() => rmSync(dir, { recursive: true, force: true }));
  settled.catch(() => {});
  await launched(f.children, 1);
  return { args: f.commands[0]!, limits, settled, finish: async () => { complete(f.children.at(-1)!); return (await settled).media; } };
}
const failed = (f: ReturnType<typeof fixture>) => f.events.find(e => e.event === 'recording_failed');
test('a mislabelled HEVC recording is transcoded to H.264 when the browser needs it (#252)', async () => {
  const software = fixture({ remuxMs: 500 }, 'software');
  const run = await observed(software, { videoCodec: 'h264', fps: 15 }, hevcStream, audioFrames, 'h264', false);
  assert.equal(run.args[run.args.indexOf('-i') - 1], 'hevc'); assert.ok(run.args.includes('libx264'));
  assert.equal(run.limits.conversion_ms, 1000);
  assert.deepEqual(await run.finish(), { source: 'hevc', output: 'h264', processing: 'software', fallback: false });
  const nvidia = fixture({ remuxMs: 500 }, 'nvidia');
  const auto = await observed(nvidia, { videoCodec: 'h264', fps: 15 }, hevcStream, audioFrames, 'auto', false);
  assert.equal(auto.args[auto.args.indexOf('-i') - 1], 'hevc'); assert.ok(auto.args.includes('h264_nvenc')); assert.ok(auto.args.includes('cuda'));
  assert.deepEqual(await auto.finish(), { source: 'hevc', output: 'h264', processing: 'nvidia', fallback: false });
});
test('a recording without a client codec label converts from its parameter sets, and unknown audio is checked by content', async () => {
  const f = fixture({}, 'software');
  const run = await observed(f, { videoCodec: null, fps: 15, audioCodec: 'unknown' }, h264Stream, Buffer.from('raw-audio'), 'native', false);
  assert.equal(run.args[run.args.indexOf('-i') - 1], 'h264'); assert.equal(run.args.filter(arg => arg === '-i').length, 1);
  assert.equal((await run.finish()).source, 'h264');
  assert.deepEqual(f.events.find(e => e.event === 'recording_input_adjusted').input,
    { reported_video: 'unknown', detected_video: 'h264', reported_audio: 'unknown', audio: 'not_adts' });
  // Without an audio file, and with matching video, nothing is adjusted.
  const quiet = fixture({}, 'software');
  const plain = await observed(quiet, { videoCodec: 'h264', fps: 15, audioCodec: 'none' }, h264Stream, Buffer.alloc(0), 'native', false);
  quiet.children[0]!.emit('close', 1);
  await assert.rejects(plain.finish());
  assert.deepEqual(quiet.events.find(e => e.event === 'recording_failed').input,
    { reported_video: 'h264', detected_video: 'h264', reported_audio: 'none', audio: 'absent' });
  assert.ok(!quiet.events.some(e => e.event === 'recording_input_adjusted'));
});
test('an H.264 recording the client labels HEVC is remuxed as H.264 (#252)', async () => {
  const f = fixture({ remuxMs: 500 }, 'nvidia');
  const run = await observed(f, { videoCodec: 'hevc', fps: 15, audioCodec: 'aac' }, baseline, audioFrames, 'h264', false);
  assert.equal(run.args[run.args.indexOf('-i') - 1], 'h264'); assert.equal(run.args[run.args.indexOf('-c:v') + 1], 'copy');
  for (const arg of ['hvc1', 'libx264', 'h264_nvenc', 'cuda']) assert.ok(!run.args.includes(arg), arg);
  assert.equal(run.limits.conversion_ms, 500);
  assert.deepEqual(await run.finish(), { source: 'h264', output: 'h264', processing: 'remux', fallback: false });
  assert.deepEqual(f.events.find(e => e.event === 'recording_input_adjusted').input,
    { reported_video: 'hevc', detected_video: 'h264', reported_audio: 'aac', audio: 'adts' });
});
test('unreadable files are reported as unread and left to FFmpeg', async () => {
  const f = fixture({}, 'software');
  const run = await observed(f, { videoCodec: 'h264', fps: 15, audioCodec: 'aac' }, null, null, 'native', false);
  assert.equal(run.args.filter(arg => arg === '-i').length, 2);
  f.children[0]!.emit('close', 1); await assert.rejects(run.settled);
  assert.ok(!f.events.some(e => e.event === 'recording_input_adjusted'));
  assert.deepEqual(failed(f).input, { reported_video: 'h264', detected_video: 'unread', reported_audio: 'aac', audio: 'unread' });
});
test('video with both kinds of parameter sets keeps the client label', async () => {
  for (const label of ['h264', 'hevc'] as const) {
    const f = fixture({}, 'software');
    const run = await observed(f, { videoCodec: label, fps: 15, audioCodec: 'aac' }, Buffer.concat([h264Stream, hevcStream]), audioFrames, 'native', false);
    assert.equal(run.args[run.args.indexOf('-i') - 1], label);
    f.children[0]!.emit('close', 1); await assert.rejects(run.settled);
    assert.equal(failed(f).input.detected_video, 'ambiguous');
    assert.ok(!f.events.some(e => e.event === 'recording_input_adjusted'));
  }
});

test('recordingTiming derives effective fps and positive audio offset from camera timestamps', () => {
  const epoch = 1_797_335_841_000;
  // T8160-like clip: 4-frame pre-roll burst [0, 10, 19, 29], then 15 fps (~66.67 ms),
  // with audio starting +1250 ms after frame 0 at 64 ms cadence (quantized to 40 ms steps).
  const videoTs = [0, 10, 19, 29];
  for (let i = 4; i < 120; i++) videoTs.push(Math.round(-170 + i * (1000 / 15)));
  const audioTs: number[] = [];
  for (let j = 0; j < 100; j++) audioTs.push(1250 + Math.round((j * 64) / 40) * 40);
  const t = recordingTiming(videoTs.map(v => epoch + v), audioTs.map(a => epoch + a), 15);
  assert.ok(Math.abs(t.fps - 15) < 0.08, `expected ~15 fps, got ${t.fps}`);
  assert.ok(t.audioOffsetMs >= 1380 && t.audioOffsetMs <= 1460, `expected ~1420 ms offset, got ${t.audioOffsetMs}`);

  // T8213-like clip: actual ~14.5 fps (69 ms/frame) with a 260 ms early jump and +273 ms audio start.
  const doorbellV = [0, 68, 330];
  for (let i = 3; i < 100; i++) doorbellV.push(Math.round(330 + (i - 2) * 69));
  const doorbellA: number[] = [];
  for (let j = 0; j < 90; j++) doorbellA.push(273 + j * 64);
  const dt = recordingTiming(doorbellV.map(v => epoch + v), doorbellA.map(a => epoch + a), 15);
  assert.ok(dt.fps >= 14.3 && dt.fps <= 14.7, `expected ~14.5 fps, got ${dt.fps}`);
  assert.ok(dt.audioOffsetMs >= 40 && dt.audioOffsetMs <= 160, `expected small positive offset, got ${dt.audioOffsetMs}`);
});

test('recordingTiming handles negative offsets, deadband, and unsafe clocks cleanly', () => {
  const epoch = 1_797_335_841_000;
  const videoTs = Array.from({ length: 60 }, (_, i) => epoch + Math.round(i * (1000 / 15)));
  // Audio 350 ms ahead of video -> negative offset.
  const earlyA = Array.from({ length: 60 }, (_, i) => epoch - 350 + i * 64);
  assert.deepEqual(recordingTiming(videoTs, earlyA, 15), { fps: 15, audioOffsetMs: -350 });
  // Early audio shorter than its negative offset -> never trim past EOF.
  const tinyEarlyA = [epoch - 500, epoch - 436, epoch - 372];
  assert.deepEqual(recordingTiming(videoTs, tinyEarlyA, 15), { fps: 15, audioOffsetMs: 0 });
  // Within 30 ms deadband -> unshifted.
  const closeA = Array.from({ length: 60 }, (_, i) => epoch + 20 + i * 64);
  assert.deepEqual(recordingTiming(videoTs, closeA, 15), { fps: 15, audioOffsetMs: 0 });
  // Unrelated audio clock (uptime vs Unix epoch) -> keep video fps, drop offset.
  const unrelatedA = Array.from({ length: 60 }, (_, i) => 1000 + i * 64);
  assert.deepEqual(recordingTiming(videoTs, unrelatedA, 15), { fps: 15, audioOffsetMs: 0 });
  // Backward jump in video -> fall back to reported fps and zero offset.
  const jumpedV = [...videoTs];
  jumpedV[20] = jumpedV[19]! - 50;
  assert.deepEqual(recordingTiming(jumpedV, earlyA, 15), { fps: 15, audioOffsetMs: 0 });
  // Wild fps (> 2x reported) -> fall back to reported fps and zero offset.
  const wildV = Array.from({ length: 60 }, (_, i) => epoch + i * 10);
  assert.deepEqual(recordingTiming(wildV, earlyA, 15), { fps: 15, audioOffsetMs: 0 });
  // Implausible audio slope (e.g. a 4 s mid-clip gap in a short track) -> keep video fps, drop offset.
  const gappedA = Array.from({ length: 15 }, (_, i) => epoch + (i < 7 ? i * 64 : 4000 + i * 64));
  assert.deepEqual(recordingTiming(videoTs, gappedA, 15), { fps: 15, audioOffsetMs: 0 });
  const fastA = Array.from({ length: 20 }, (_, i) => epoch + 500 + i * 2);
  assert.deepEqual(recordingTiming(videoTs, fastA, 15), { fps: 15, audioOffsetMs: 0 });
  // Too few video frames -> fall back.
  assert.deepEqual(recordingTiming(videoTs.slice(0, 3), earlyA, 15), { fps: 15, audioOffsetMs: 0 });
  // Broken audio log still preserves derived video fps without shifting.
  const vLog = new VideoFrameLog();
  for (let i = 0; i < 60; i++) vLog.add({ timestampMs: epoch + i * 80 });
  const aLog = new AudioFrameLog();
  aLog.add({ offset: 99, bytes: 10, timestampMs: epoch + 1000 });
  assert.equal(aLog.broken, 'frames_gap');
  const args = recordingArgs({ videoCodec: 'h264', fps: 15 }, true, 'native', 'software', { ...paths, videoFrames: vLog, audioFrames: aLog });
  assert.equal(args[args.indexOf('-r') + 1], '12.5');
  assert.ok(!args.includes('-itsoffset'));
});

test('recordingArgs places positive -itsoffset and negative -ss on audio (ADTS or PCM)', () => {
  const epoch = 1_797_335_841_000;
  const vLog = new VideoFrameLog();
  for (let i = 0; i < 60; i++) vLog.add({ timestampMs: epoch + i * 80 });
  const lateA = new AudioFrameLog();
  for (let i = 0; i < 50; i++) lateA.add({ offset: i * 100, bytes: 100, timestampMs: epoch + 1250 + i * 64 });

  // Positive offset: -itsoffset goes right before audio input.
  const adtsArgs = recordingArgs({ videoCodec: 'h264', fps: 15 }, true, 'native', 'software', { ...paths, videoFrames: vLog, audioFrames: lateA });
  const firstI = adtsArgs.indexOf('-i');
  const secondI = adtsArgs.lastIndexOf('-i');
  const offsetIdx = adtsArgs.indexOf('-itsoffset');
  assert.equal(adtsArgs[adtsArgs.indexOf('-r') + 1], '12.5');
  assert.ok(offsetIdx > firstI && offsetIdx < secondI, 'positive -itsoffset applies to audio input');
  assert.equal(adtsArgs[offsetIdx + 1], '1.250');

  // PCM (AAC-ELD) input also gets -itsoffset right before -f s16le.
  const pcmArgs = recordingArgs({ videoCodec: 'hevc', fps: 15 }, true, 'h264', 'software', {
    ...paths, audio: undefined, pcm: { path: 'pcm', rate: 16000, channels: 1 }, videoFrames: vLog, audioFrames: lateA,
  });
  const pcmOffset = pcmArgs.indexOf('-itsoffset');
  assert.ok(pcmOffset > pcmArgs.indexOf('-i') && pcmOffset < pcmArgs.lastIndexOf('-i'));
  assert.equal(pcmArgs[pcmOffset + 1], '1.250');

  // Negative offset (audio starts before video): -ss trims pre-video audio right before audio input.
  const earlyA = new AudioFrameLog();
  for (let i = 0; i < 50; i++) earlyA.add({ offset: i * 100, bytes: 100, timestampMs: epoch - 400 + i * 64 });
  const earlyArgs = recordingArgs({ videoCodec: 'hevc', fps: 15 }, true, 'h264', 'nvidia', { ...paths, videoFrames: vLog, audioFrames: earlyA });
  const earlySs = earlyArgs.indexOf('-ss');
  assert.ok(earlySs > earlyArgs.indexOf('-i') && earlySs < earlyArgs.lastIndexOf('-i'));
  assert.ok(!earlyArgs.includes('-itsoffset'));
  assert.ok(earlyArgs.indexOf('-hwaccel') < earlyArgs.indexOf('-i'));
  assert.equal(earlyArgs[earlySs + 1], '0.400');

  // Video-only recording keeps derived fps and omits -itsoffset.
  const quietArgs = recordingArgs({ videoCodec: 'h264', fps: 15 }, false, 'native', 'software', { ...paths, audio: undefined, videoFrames: vLog, audioFrames: lateA });
  assert.equal(quietArgs[quietArgs.indexOf('-r') + 1], '12.5');
  assert.ok(!quietArgs.includes('-itsoffset'));

  // Invalid video timestamp marks VideoFrameLog broken and falls back to metadata fps.
  const badV = new VideoFrameLog();
  badV.add({ timestampMs: -1 });
  assert.equal(badV.broken, 'invalid_timestamp');
  const badArgs = recordingArgs({ videoCodec: 'h264', fps: 15 }, true, 'native', 'software', { ...paths, videoFrames: badV, audioFrames: lateA });
  assert.equal(badArgs[badArgs.indexOf('-r') + 1], '15');
  assert.ok(!badArgs.includes('-itsoffset'));

  // Non-zero first video offset (backlog evicted leading frames) or non-increasing offset marks VideoFrameLog broken.
  const truncatedV = new VideoFrameLog();
  truncatedV.add({ offset: 40, timestampMs: epoch });
  assert.equal(truncatedV.broken, 'frames_gap');
  const decreasingV = new VideoFrameLog();
  decreasingV.add({ offset: 0, timestampMs: epoch });
  decreasingV.add({ offset: 50, timestampMs: epoch + 67 });
  decreasingV.add({ offset: 50, timestampMs: epoch + 134 });
  assert.equal(decreasingV.broken, 'frames_gap');
});
