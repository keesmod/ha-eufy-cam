import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
process.env.EUFY_DATA_DIR = tmpdir();
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  EufyError,
  EufyMegaClient,
  type ClientOptions,
  type Device,
  type SettingValue,
  type StationState,
  type CameraCapabilities,
  type DiscoveryResult,
  type RecordingObservation,
  type RecordingOperationOptions,
} from '@keesmod/eufy-mega-client';
import {
  MegaBackend,
  accessoryInfo,
  liveStreamsPerStation,
  liveMaxSecondsMains,
  liveMaxSecondsCameras,
  liveMaxSecondsCamerasNotice,
  liveCeilingSeconds,
  experimentalStandalone,
  homeBase2Playback,
  homeBase2Deletion,
  standaloneRecordingProbe,
  recordingProbeNotice,
  localP2pPorts,
  localP2pPortsNotice,
  type LocalP2pPorts,
} from '../src/mega-backend.js';
import { Storage } from '../src/storage.js';
import { backendName, type LiveMedia } from '../src/backend.js';
import type { LiveEldReport } from '../src/live-eld-audio.js';
import { MegaRecordings } from '../src/mega-recordings.js';
const devices: Device[] = [
  {
    id: 'BASE',
    stationId: 'BASE',
    kind: 'station',
    model: 'T8030',
    name: 'HomeBase',
    hardware: '1',
    firmware: '3.8.6.0',
    battery: null,
  },
  {
    id: 'CAM',
    stationId: 'BASE',
    kind: 'camera',
    model: 'T8160',
    name: 'Camera',
    hardware: '1',
    firmware: '3.4.3.0',
    battery: 90,
  },
];
test('recording cancellation before the media handle arrives is counted and releases ownership', async () => {
  const abort = new AbortController();
  let started!: () => void;
  const opening = new Promise<void>((resolve) => {
    started = resolve;
  });
  const client = {
    connected: true,
    listRecordings: async () => ({
      complete: true,
      returned: 1,
      recordings: [
        {
          id: 'fixture',
          deviceId: 'CAM',
          stationId: 'BASE',
          start: '2026-09-08T10:00:00Z',
          end: '2026-09-08T10:00:10Z',
          bytes: 100,
          thumbnail: true,
        },
      ],
    }),
    // Since client 0.30.1 the bridge passes the options form (#152).
    downloadRecording: async (_id: string, options: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new EufyError('download_cancelled')), {
          once: true,
        });
        started();
      }),
  };
  const recordings = new MegaRecordings(
    () => client as unknown as EufyMegaClient,
    () => devices,
    () => false,
  );
  const rows = await recordings.list('CAM', '2026-09-08', abort.signal);
  const transfer = recordings.video('CAM', rows.recordings[0]!.id, abort.signal, async () => {});
  const rejected = assert.rejects(transfer, { code: 'recording_unavailable' });
  await opening;
  assert.equal(recordings.busy, true);
  abort.abort();
  await rejected;
  assert.equal(recordings.busy, false);
  assert.equal(recordings.metrics.cancelled, 1);
});
test('a listed recording passes on the doorbell press of its HomeBase row (#400)', async () => {
  const row = (id: string, ring?: unknown) => ({
    id, deviceId: 'CAM', stationId: 'BASE', start: `2026-12-03T10:00:0${id}`, end: '2026-12-03T10:00:30', bytes: 100, thumbnail: true,
    ...(ring === undefined ? {} : { ring }),
  });
  const client = {
    connected: true,
    listRecordings: async () => ({ complete: true, returned: 4, recordings: [row('1', true), row('2', false), row('3'), row('4', 'true')] }),
  };
  const recordings = new MegaRecordings(() => client as unknown as EufyMegaClient, () => devices, () => false);
  const signal = new AbortController().signal;
  const summary = await recordings.timeline(['CAM'], '2026-12-03', signal, true);
  assert.equal(summary.recordings.at(-1)?.ring, true);
  await assert.rejects(recordings.thumbnail('CAM', summary.recordings[0]!.id, signal), { code: 'recording_expired' });
  for (const result of [await recordings.list('CAM', '2026-12-03', signal), await recordings.timeline(['CAM'], '2026-12-03', signal)])
    assert.deepEqual(
      result.recordings.map((recording) => [recording.start, recording.ring]),
      [['2026-12-03T10:00:04', false], ['2026-12-03T10:00:03', false], ['2026-12-03T10:00:02', false], ['2026-12-03T10:00:01', true]],
    );
});
test('linked events use only the recording marker, including in calendar summaries (#583)', async () => {
  const rows = [true, false, undefined, 'true', 1].map((linked, i) => ({
    id: 'clip' + i, deviceId: 'CAM', stationId: 'BASE', start: `2026-12-03T10:00:0${i}`,
    end: '2026-12-03T10:00:30', bytes: 100, thumbnail: true, ring: false,
    ...(linked === undefined ? {} : { linked }), automation_id: 123,
  }));
  const client = {
    connected: true,
    listRecordings: async () => ({ complete: true, returned: rows.length, recordings: rows }),
  };
  const recordings = new MegaRecordings(() => client as unknown as EufyMegaClient, () => devices, () => false);
  const signal = new AbortController().signal;
  for (const result of [
    await recordings.list('CAM', '2026-12-03', signal),
    await recordings.timeline(['CAM'], '2026-12-03', signal),
    await recordings.timeline(['CAM'], '2026-12-03', signal, true),
  ]) {
    assert.equal(result.recordings.length, rows.length);
    for (const row of result.recordings) {
      assert.equal('automation_id' in row, false);
      if (row.start === rows[0]!.start) assert.equal(row.linked, true);
      else assert.equal('linked' in row, false);
    }
  }
});
// #499: deleting listed recordings through the client, one delete per HomeBase.
const deleteDevices: Device[] = [
  ...devices,
  { id: 'BASE2', stationId: 'BASE2', kind: 'station', model: 'T8030', name: 'HomeBase 2', hardware: '1', firmware: '3.8.6.0', battery: null },
  { id: 'CAM2', stationId: 'BASE2', kind: 'camera', model: 'T8160', name: 'Camera 2', hardware: '1', firmware: '3.4.3.0', battery: 90 },
];
function deleteClient(remove: (ids: string[], options: RecordingOperationOptions) => Promise<{ deleted: number }>) {
  const calls: { ids: string[]; options: RecordingOperationOptions }[] = [];
  const row = (id: string, deviceId: string, stationId: string) => ({
    id, deviceId, stationId, start: `2026-12-16T10:00:0${id.slice(-1)}`, end: '2026-12-16T10:00:30', bytes: 1, thumbnail: false, ring: false,
  });
  const client = {
    connected: true,
    listRecordings: async (station: string) => ({
      complete: true,
      returned: 2,
      recordings: station === 'BASE' ? [row('c1', 'CAM', 'BASE'), row('c2', 'CAM', 'BASE')] : [row('c3', 'CAM2', 'BASE2')],
    }),
    deleteRecordings: async (ids: string[], options: RecordingOperationOptions) => {
      calls.push({ ids, options });
      return remove(ids, options);
    },
  };
  const reports: { owner: string; query: string; returned?: number }[] = [];
  const recordings = new MegaRecordings(() => client as unknown as EufyMegaClient, () => deleteDevices, () => false, async () => 'full', undefined,
    (owner, report) => reports.push({ owner, query: report.query, returned: report.returned }));
  return { recordings, calls, reports };
}
/** The client's delete observation: one day read page 10006, then `pages` delete commands 10001. */
const deleteObserved = (options: RecordingOperationOptions, pages: number, code: string | null = null) =>
  options.onObservation?.({ operation: 'delete', owner: 'station', sessionOpen: true, stage: 'validate', code, remoteCode: null, elapsedMs: 1,
    pages: [10006, ...Array.from({ length: pages }, () => 10001)].map((command) =>
      ({ command, limit: command === 10006 ? 100 : 1, elapsedMs: 1, answered: true, ackCode: null, resultCode: 0, rows: 0 })),
    historyPages: 0, unhandledReplies: 0, unhandledReason: null, unhandledResultCode: null, rowClasses: null, transfer: null } as RecordingObservation);
test('a delete sends one client delete per HomeBase and drops the deleted IDs (#499)', async () => {
  const { recordings, calls, reports } = deleteClient(async (ids, options) => {
    deleteObserved(options, 1);
    return { deleted: ids.length };
  });
  const signal = new AbortController().signal;
  const listed = (await recordings.timeline(['CAM', 'CAM2'], '2026-12-16', signal)).recordings;
  const items = listed.map((recording) => ({ serial: recording.serial, id: recording.id }));
  assert.deepEqual(await recordings.delete(items, signal), { deleted: 3 });
  assert.deepEqual(calls.map((call) => call.ids.sort()).sort(), [['c1', 'c2'], ['c3']]);
  assert.equal(recordings.busy, false);
  // Every delete is recorded for the support report, also a successful one.
  assert.deepEqual(reports.filter((report) => report.query === 'delete').map((report) => report.owner).sort(), ['BASE', 'BASE2']);
  assert.ok(reports.every((report) => report.returned === 200));
  // A deleted recording's ID is gone, so a second delete or a thumbnail is refused before the client.
  await assert.rejects(recordings.delete([items[0]!], signal), { code: 'recording_expired', status: 410 });
  await assert.rejects(recordings.thumbnail(items[0]!.serial, items[0]!.id, signal), { code: 'recording_expired', status: 410 });
  assert.equal(calls.length, 2);
});
test('a delete refuses an invalid selection or another camera before any client delete (#499)', async () => {
  const { recordings, calls } = deleteClient(async (ids) => ({ deleted: ids.length }));
  const signal = new AbortController().signal;
  const [first] = (await recordings.list('CAM', '2026-12-16', signal)).recordings;
  const item = { serial: 'CAM', id: first!.id };
  const many = Array.from({ length: 101 }, (_, i) => ({ serial: 'CAM', id: i.toString(16).padStart(32, '0') }));
  for (const items of [[], [item, item], [{ serial: 'CAM', id: 'X' }], many, 'x'] as unknown[])
    await assert.rejects(recordings.delete(items as never, signal), { code: 'recording_unavailable', status: 400 });
  // The recording of another camera, and an unknown ID, are expired for this camera.
  await assert.rejects(recordings.delete([{ serial: 'CAM2', id: first!.id }], signal), { code: 'recording_expired', status: 410 });
  await assert.rejects(recordings.delete([{ serial: 'CAM', id: 'a'.repeat(32) }], signal), { code: 'recording_expired', status: 410 });
  assert.equal(calls.length, 0);
});
test('a delete that may have reached a HomeBase answers recording_delete_failed and keeps no confirmed ID (#499)', async () => {
  const signal = new AbortController().signal;
  // The first HomeBase confirms, the second fails before its command: recordings are already gone.
  let calls = 0;
  const later = deleteClient(async (ids, options) => {
    if (++calls === 2) { deleteObserved(options, 0, 'station_busy'); throw new EufyError('station_busy'); }
    deleteObserved(options, 1);
    return { deleted: ids.length };
  });
  let listed = (await later.recordings.timeline(['CAM', 'CAM2'], '2026-12-16', signal)).recordings;
  await assert.rejects(later.recordings.delete(listed.map((r) => ({ serial: r.serial, id: r.id })), signal), { code: 'recording_delete_failed', status: 503 });
  // The IDs of the confirmed HomeBase are gone, those of the failed one stay.
  const [confirmed, failed] = later.calls.map((call) => listed.find((r) => r.serial === (call.ids[0] === 'c3' ? 'CAM2' : 'CAM'))!);
  await assert.rejects(later.recordings.delete([{ serial: confirmed!.serial, id: confirmed!.id }], signal), { code: 'recording_expired', status: 410 });
  calls = 10;
  assert.deepEqual(await later.recordings.delete([{ serial: failed!.serial, id: failed!.id }], signal), { deleted: 1 });
  // A failure after the client sent a command.
  const sent = deleteClient(async (_ids, options) => {
    deleteObserved(options, 1, 'device_request_timeout');
    throw new EufyError('device_request_timeout');
  });
  listed = (await sent.recordings.list('CAM', '2026-12-16', signal)).recordings;
  await assert.rejects(sent.recordings.delete([{ serial: 'CAM', id: listed[0]!.id }], signal), { code: 'recording_delete_failed', status: 503 });
  // A refusal before any delete command, also after the day read, keeps the usual answers.
  for (const [code, expected] of [
    ['recording_expired', { code: 'recording_expired', status: 410 }],
    ['station_busy', { code: 'recording_unavailable', status: 503 }],
    ['history_rejected', { code: 'recording_unavailable', status: 503 }],
  ] as const) {
    const refused = deleteClient(async (_ids, options) => {
      deleteObserved(options, 0, code);
      throw new EufyError(code);
    });
    listed = (await refused.recordings.list('CAM', '2026-12-16', signal)).recordings;
    await assert.rejects(refused.recordings.delete([{ serial: 'CAM', id: listed[0]!.id }], signal), expected);
  }
});
function fixture(limit?: number, mainsSeconds?: number, standalone?: boolean, probe?: boolean, smoothing?: boolean, ports?: LocalP2pPorts, cameras?: ReadonlyMap<string, number>, playback?: boolean, deletion?: boolean) {
  const calls: string[] = [];
  // Each standalone recording probe the backend asks the client for (#178).
  const probes: { id: string; options: unknown }[] = [];
  // Each preset move the backend hands the client (#229).
  const moves: { id: string; preset: number; signal: AbortSignal | undefined }[] = [];
  // Each talkback start the backend hands the client, and the frames of its sessions (#434).
  const talks: { id: string; signal: AbortSignal | undefined; frames: Buffer[]; stops: number }[] = [];
  // Each pan or tilt step the backend hands the client (#430).
  const steps: { id: string; direction: string; signal: AbortSignal | undefined }[] = [];
  // Each floodlight command the backend hands the client (#360).
  const switches: { id: string; on: boolean; signal: AbortSignal | undefined }[] = [];
  // Each camera switch command the backend hands the client (#396).
  const enables: { id: string; enabled: boolean; signal: AbortSignal | undefined }[] = [];
  // The client's device transport rows that differ from discovery, such as a light state (#388).
  const rows = new Map<string, Device>();
  const state = {
    id: 'BASE',
    connected: true,
    guardMode: 1,
    currentMode: 1,
    alarm: false,
    alarmDelay: 0,
    armDelay: 0,
    commandEncryption: 'lan-derived' as const,
  };
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    eventStatus: {
      connected: true,
      received: 1,
      duplicates: 2,
      lastReceivedAt: null,
    },
    connect: async () => ({ state: 'connected' as const }),
    listDevices: async (): Promise<Device[]> => (await client.discoverDevices()).devices,
    discoverDevices: async (): Promise<DiscoveryResult> => ({
      devices,
      relationships: [],
      issues: [],
    }),
    getCameraCapabilities: async (_id: string): Promise<CameraCapabilities> => ({
      snapshot: {
        available: true,
        status: 'experimental' as const,
        reason: null as string | null,
      },
      live: {
        available: true,
        status: 'experimental' as const,
        reason: null as string | null,
      },
      recordings: {
        available: true,
        status: 'experimental' as const,
        reason: null as string | null,
      },
    }),
    connectStation: async (id = 'BASE') => ({ ...state, id }),
    refreshStationState: async (id = 'BASE') => ({ ...state, id }),
    getDeviceState: async (id: string): Promise<Device> => {
      // Like the real transport, a state read is local. It never issues another discovery.
      const row = rows.get(id) ?? devices.find((d) => d.id === id);
      if (!row) throw new EufyError('unknown_device');
      return row;
    },
    startEvents: async () => {},
    setGuardMode: async (id: string, mode: number) => ({
      confirmed: true,
      commandSent: true,
      state: { ...state, id, guardMode: mode, currentMode: mode },
    }),
    moveToPreset: async (id: string, preset: number, signal?: AbortSignal) => {
      moves.push({ id, preset, signal });
      return { preset, elapsedMs: 5 };
    },
    startTalkback: async (id: string, signal?: AbortSignal) => {
      const talk = { id, signal, frames: [] as Buffer[], stops: 0 };
      talks.push(talk);
      let end!: (value: { confirmed: boolean; reason: string }) => void;
      const ended = new Promise<{ confirmed: boolean; reason: string }>((resolve) => { end = resolve; });
      return {
        id: `talk-${id}`,
        deviceId: id,
        write: (frame: Buffer) => { talk.frames.push(frame); return frame.length > 0; },
        stop: async () => { talk.stops++; end({ confirmed: true, reason: 'stopped' }); return ended; },
        ended,
      };
    },
    panTiltStep: async (id: string, direction: string, signal?: AbortSignal) => {
      steps.push({ id, direction, signal });
      return { direction, elapsedMs: 5 };
    },
    setLight: async (id: string, on: boolean, signal?: AbortSignal) => {
      switches.push({ id, on, signal });
      return { on, elapsedMs: 5 };
    },
    setEnabled: async (id: string, enabled: boolean, signal?: AbortSignal) => {
      enables.push({ id, enabled, signal });
      return { enabled, elapsedMs: 5 };
    },
    startLive: async (id: string, options?: { maxDurationMs?: number; onProgress?: (progress: { stage: string; elapsedMs: number }) => void; onFrameTiming?: (timing: unknown) => void }) => {
      calls.push('start');
      timings.push(options?.onFrameTiming);
      bounds.push(options?.maxDurationMs ?? null);
      options?.onProgress?.({ stage: 'metadata', elapsedMs: 12 });
      let finish!: (value: { confirmed: boolean; reason: 'device' }) => void;
      const ended = new Promise<{ confirmed: boolean; reason: 'device' }>((resolve) => {
        finish = resolve;
      });
      return {
        id: `stream-${id}`,
        deviceId: id,
        video: Readable.from([]),
        audio: Readable.from([]),
        metadata: {
          videoCodec: 'h264',
          audioCodec: 'aac',
          fps: 15,
          width: 1920,
          height: 1080,
        },
        ended,
        stop: async () => {
          calls.push('stop');
          finish({ confirmed: true, reason: 'device' });
          return ended;
        },
      };
    },
    shutdown: async () => {
      calls.push('shutdown');
    },
    ensureLiveStopped: async () => ({ confirmed: true, reason: 'device' }),
    probeStandaloneRecordings: async (id: string, options?: unknown): Promise<RecordingObservation> => {
      probes.push({ id, options });
      return probeAnswer();
    },
  });
  const storage = new Storage('/unused');
  const reads: string[] = [];
  storage.read = async (name) => {
    reads.push(name);
    return undefined;
  };
  storage.write = async () => {};
  const bounds: (number | null)[] = [];
  const timings: unknown[] = [];
  const options: ClientOptions[] = [];
  const backend = new MegaBackend(
    storage,
    () => false,
    (clientOptions) => {
      options.push(clientOptions);
      void clientOptions.sessionStore.load();
      return client as unknown as EufyMegaClient;
    },
    undefined,
    limit,
    mainsSeconds,
    standalone,
    probe,
    smoothing,
    ports,
    cameras,
    playback,
    deletion,
  );
  return { backend, client, calls, reads, storage, options, bounds, probes, timings, moves, steps, talks, switches, enables, rows, state };
}
/** The client's observation of a standalone probe answered with an empty page (#178). */
function probeAnswer(change: Partial<RecordingObservation> = {}): RecordingObservation {
  return {
    operation: 'probe', owner: 'standalone', sessionOpen: true, stage: 'validate', code: null, remoteCode: null,
    elapsedMs: 640, pages: [{ command: 10017, limit: 20, elapsedMs: 600, answered: true, ackCode: 0, resultCode: 0, rows: 0 }], historyPages: 0,
    unhandledReplies: 0, unhandledReason: null, unhandledResultCode: null,
    rowClasses: { own: 0, otherDevice: 0, stationMismatch: 0, invalidTime: 0, otherDay: 0, cipherId: 0 },
    ...change,
  };
}
test('EUFY_LIVE_MAX_SECONDS_MAINS accepts 120 to 3600 seconds and defaults to 120', () => {
  assert.equal(liveMaxSecondsMains(undefined), 120);
  assert.equal(liveMaxSecondsMains(''), 120);
  assert.equal(liveMaxSecondsMains(' 1800 '), 1800);
  assert.equal(liveMaxSecondsMains('3600'), 3600);
  for (const bad of ['119', '3601', '0120', '600.5', '1e3', 'long', '-600', '60'])
    assert.throws(() => liveMaxSecondsMains(bad), /EUFY_LIVE_MAX_SECONDS_MAINS/, bad);
  assert.throws(() => new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 1, 119), /120 to 3600/);
  assert.throws(() => new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 1, 3601), /120 to 3600/);
});
test('the mains bound reaches the client as the ceiling and applies only to cameras without a battery value', async () => {
  const mains: Device = { ...devices[1]!, id: 'MAINS', name: 'Mains', model: 'T8416', battery: null };
  for (const seconds of [undefined, 1800]) {
    const f = fixture(2, seconds);
    f.client.discoverDevices = async () => ({ devices: [...devices, mains], relationships: [], issues: [] });
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.equal(f.options[0]?.liveUpperBoundMs, (seconds ?? 120) * 1000);
      assert.equal(f.backend.liveMaxSecondsMains, seconds ?? 120);
      assert.equal(f.backend.liveBoundMs('CAM'), 120000, 'a battery camera keeps 120 seconds');
      assert.equal(f.backend.liveBoundMs('MAINS'), (seconds ?? 120) * 1000);
      assert.equal(f.backend.liveBoundMs('BASE'), 120000);
      assert.equal(f.backend.liveBoundMs('UNKNOWN'), 120000);
      await f.backend.startLive('CAM');
      await f.backend.startLive('MAINS', f.backend.liveBoundMs('MAINS'));
      assert.deepEqual(f.bounds, [120000, (seconds ?? 120) * 1000]);
      await f.backend.stopLive('MAINS');
      await f.backend.stopLive('CAM');
      // A caller may lower the bound but never raise it above the camera's own.
      await f.backend.startLive('MAINS', 60000);
      await f.backend.startLive('CAM', 3600000);
      assert.deepEqual(f.bounds.slice(2), [60000, 120000]);
      await f.backend.stopLive('MAINS');
      await f.backend.stopLive('CAM');
    } finally {
      await f.backend.close();
    }
  }
});
// Serials of the #381 tests. They stand in for private values and must never reach an error or a log line.
const LISTED = 'T8214PRIVATE0001';
const OTHER = 'T8214PRIVATE0002';
test('EUFY_LIVE_MAX_SECONDS_CAMERAS lists SERIAL=SECONDS entries, unset or blank lists none (#381)', () => {
  for (const blank of [undefined, '', '   ']) assert.deepEqual([...liveMaxSecondsCameras(blank)], []);
  assert.deepEqual([...liveMaxSecondsCameras(`${LISTED}=300`)], [[LISTED, 300]]);
  assert.deepEqual([...liveMaxSecondsCameras(` ${LISTED} = 120 ,${OTHER}=3600 `)], [[LISTED, 120], [OTHER, 3600]]);
  assert.deepEqual([...liveMaxSecondsCameras('a_B-9=600')], [['a_B-9', 600]]);
  assert.deepEqual([...liveMaxSecondsCameras(`${'S'.repeat(64)}=600`)], [['S'.repeat(64), 600]]);
  const hundred = Array.from({ length: 100 }, (_, index) => `CAM${index}=300`).join(',');
  assert.equal(liveMaxSecondsCameras(hundred).size, 100);
});
test('EUFY_LIVE_MAX_SECONDS_CAMERAS refuses every malformed entry without echoing the value (#381)', () => {
  const rejected: [string, RegExp][] = [
    [`${LISTED}=119`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=3601`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=0300`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=300.5`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=3e2`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=-300`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}:300`, /entry 1 is not SERIAL=SECONDS/],
    ['=300', /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=300=300`, /entry 1 is not SERIAL=SECONDS/],
    ['T8214 PRIVATE=300', /entry 1 is not SERIAL=SECONDS/],
    ['T8214.PRIVATE=300', /entry 1 is not SERIAL=SECONDS/],
    ['T8214/PRIVATE=300', /entry 1 is not SERIAL=SECONDS/],
    [`${'S'.repeat(65)}=300`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=300,`, /entry 2 is not SERIAL=SECONDS/],
    [`${LISTED}=300,,${OTHER}=300`, /entry 2 is not SERIAL=SECONDS/],
    [`,${LISTED}=300`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=300;${OTHER}=300`, /entry 1 is not SERIAL=SECONDS/],
    [`${LISTED}=300,${OTHER}=600,${LISTED}=900`, /entry 3 repeats a serial/],
    [Array.from({ length: 101 }, (_, index) => `PRIVATE${index}=300`).join(','), /more than 100 entries/],
  ];
  for (const [value, reason] of rejected) {
    assert.throws(() => liveMaxSecondsCameras(value), (error: Error) => {
      assert.match(error.message, /^EUFY_LIVE_MAX_SECONDS_CAMERAS must be a comma-separated list of SERIAL=SECONDS entries, such as T8214XXXXXXXXXXX=300, /);
      assert.match(error.message, reason, value);
      assert.doesNotMatch(error.message, /PRIVATE|S{65}/, 'the value is never echoed');
      return true;
    });
  }
});
test('the backend refuses a camera map outside the parser\'s bounds (#381)', () => {
  const make = (cameras: unknown) => new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 1, 120, false, false, true, undefined, cameras as ReadonlyMap<string, number>);
  for (const bad of [new Map([[LISTED, 119]]), new Map([[LISTED, 3601]]), new Map([[LISTED, 300.5]]), new Map([['bad serial', 300]]), new Map([['', 300]]), new Map(Array.from({ length: 101 }, (_, index) => [`CAM${index}`, 300])), { get: () => 300 }])
    assert.throws(() => make(bad), /liveMaxSecondsCameras must map at most 100 camera serials to whole numbers of seconds from 120 to 3600/);
  assert.equal(make(new Map([[LISTED, 3600]])).liveCeilingMs, 3_600_000);
  assert.equal(make(undefined).liveCeilingMs, 120_000, 'no listed camera keeps the mains bound');
});
test('the ceiling is the mains bound or the highest listed bound, and the notice counts without serials (#381)', () => {
  assert.equal(liveCeilingSeconds(120, new Map()), 120);
  assert.equal(liveCeilingSeconds(1800, new Map([[LISTED, 300]])), 1800);
  assert.equal(liveCeilingSeconds(120, new Map([[LISTED, 300], [OTHER, 600]])), 600);
  assert.equal(liveMaxSecondsCamerasNotice(new Map()), undefined);
  assert.equal(liveMaxSecondsCamerasNotice(new Map([[LISTED, 300]])), 'Eufy live bound: 1 listed camera has its own limit from live_max_seconds_cameras, up to 300 seconds, also with a battery value, see docs/USAGE.md');
  assert.equal(liveMaxSecondsCamerasNotice(new Map([[LISTED, 300], [OTHER, 600]])), 'Eufy live bound: 2 listed cameras have their own limit from live_max_seconds_cameras, up to 600 seconds, also with a battery value, see docs/USAGE.md');
});
test('a listed camera gets exactly its own bound, battery or not, and every other camera keeps the earlier rule (#381)', async () => {
  // LISTED is a battery doorbell, MAINS a listed mains camera that is lowered,
  // OPEN an unlisted mains camera and CAM an unlisted battery camera.
  const doorbell: Device = { ...devices[1]!, id: LISTED, name: 'Doorbell', model: 'T8214', battery: 100 };
  const lowered: Device = { ...devices[1]!, id: 'MAINS', name: 'Mains', model: 'T8416', battery: null };
  const open: Device = { ...devices[1]!, id: 'OPEN', name: 'Open', model: 'T8416', battery: null };
  const cameras = new Map([[LISTED, 300], ['MAINS', 600], ['BASE', 900], ['MISSING', 1200]]);
  const f = fixture(4, 1800, undefined, undefined, undefined, undefined, cameras);
  f.client.discoverDevices = async () => ({ devices: [...devices, doorbell, lowered, open], relationships: [], issues: [] });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    // The client accepts every bound up to the highest of the mains and the listed ones.
    assert.equal(f.options[0]?.liveUpperBoundMs, 1_800_000);
    assert.equal(f.backend.liveBoundMs(LISTED), 300_000, 'a listed battery camera gets its own bound');
    assert.equal(f.backend.liveBoundMs('MAINS'), 600_000, 'a listed mains camera is lowered to its own bound');
    assert.equal(f.backend.liveBoundMs('OPEN'), 1_800_000, 'an unlisted mains camera keeps the mains bound');
    assert.equal(f.backend.liveBoundMs('CAM'), 120_000, 'an unlisted battery camera keeps 120 seconds');
    assert.equal(f.backend.liveBoundMs('BASE'), 120_000, 'a listed station is no camera');
    assert.equal(f.backend.liveBoundMs('MISSING'), 120_000, 'a listed serial outside the inventory is no camera');
    assert.equal(f.backend.liveBoundMs('UNKNOWN'), 120_000);
    assert.deepEqual(
      f.backend.inventory().map((row) => [row.serial, row.live_max_seconds]),
      [['CAM', 120], [LISTED, 300], ['MAINS', 600], ['OPEN', 1800]],
    );
    // The hub passes the camera's own bound, and a caller may only lower it.
    await f.backend.startLive(LISTED, f.backend.liveBoundMs(LISTED));
    await f.backend.startLive('MAINS', 3_600_000);
    await f.backend.startLive('OPEN');
    await f.backend.startLive('CAM', 3_600_000);
    assert.deepEqual(f.bounds, [300_000, 600_000, 1_800_000, 120_000]);
    for (const serial of [LISTED, 'MAINS', 'OPEN', 'CAM']) await f.backend.stopLive(serial);
    await f.backend.startLive(LISTED, 200_000);
    await f.backend.startLive(LISTED.toLowerCase()).catch(() => {});
    assert.deepEqual(f.bounds.slice(4), [200_000], 'serials match exactly');
    await f.backend.stopLive(LISTED);
  } finally {
    await f.backend.close();
  }
});
test('a listed bound above the mains bound raises the client ceiling to it (#381)', async () => {
  for (const [mains, listed, ceiling] of [[120, 300, 300_000], [600, 300, 600_000], [120, 3600, 3_600_000]] as const) {
    const f = fixture(undefined, mains, undefined, undefined, undefined, undefined, new Map([['CAM', listed]]));
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.equal(f.options[0]?.liveUpperBoundMs, ceiling);
      assert.equal(f.backend.liveCeilingMs, ceiling);
      await f.backend.startLive('CAM');
      assert.deepEqual(f.bounds, [listed * 1000]);
      await f.backend.stopLive('CAM');
    } finally {
      await f.backend.close();
    }
  }
});
test('the ceiling of a listed camera passes the shipped client\'s own bound check (#381)', async () => {
  // The client throws invalid_live_bound for a ceiling outside 120000 to 3600000.
  for (const cameras of [new Map([['CAM', 300]]), new Map([['CAM', 3600]])]) {
    const backend = new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 1, 120, false, false, true, undefined, cameras);
    const client = new EufyMegaClient({
      liveUpperBoundMs: backend.liveCeilingMs,
      credentials: { email: 'fixture@example.invalid', password: 'fixture', country: 'NL' },
      sessionStore: { load: async () => undefined, save: async () => {} },
    });
    await client.shutdown();
  }
});
test('the support report counts listed and matched cameras, and an unmatched serial is logged once by count (#381)', async () => {
  const doorbell: Device = { ...devices[1]!, id: LISTED, name: 'Doorbell', model: 'T8214', battery: 100 };
  const f = fixture(undefined, undefined, undefined, undefined, undefined, undefined, new Map([[LISTED, 300], [OTHER, 300], ['BASE', 300]]));
  f.client.discoverDevices = async () => ({ devices: [...devices, doorbell], relationships: [], issues: [] });
  const unmatched: unknown[][] = [];
  f.backend.on('live_limit_unmatched', (...args) => unmatched.push(args));
  try {
    assert.deepEqual(f.backend.supportReport().live_max_seconds_cameras, { listed: 3, matched: 0 }, 'nothing matches before discovery');
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const report = f.backend.supportReport();
    assert.deepEqual(report.live_max_seconds_cameras, { listed: 3, matched: 1 }, 'a station is no camera');
    assert.deepEqual(unmatched, [[2, 3]]);
    // A later discovery logs nothing again.
    await (f.backend as unknown as { discover(): Promise<void> }).discover();
    assert.deepEqual(unmatched, [[2, 3]]);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
  } finally {
    await f.backend.close();
  }
  for (const cameras of [undefined, new Map([['CAM', 300]])]) {
    const g = fixture(undefined, undefined, undefined, undefined, undefined, undefined, cameras);
    let logged = 0;
    g.backend.on('live_limit_unmatched', () => logged++);
    try {
      await g.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.deepEqual(g.backend.supportReport().live_max_seconds_cameras, { listed: cameras?.size ?? 0, matched: cameras?.size ?? 0 });
      assert.equal(logged, 0, 'every listed camera matched');
    } finally {
      await g.backend.close();
    }
  }
});
test('the live evidence windows cover a listed camera above the mains bound (#381)', async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = fixture(undefined, undefined, undefined, undefined, undefined, undefined, new Map([['CAM', 600]]));
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  bridge.liveMaxSecondsCameras = new Map([['CAM', 600]]);
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const windows: number[] = [];
    const audio = (f.backend as unknown as { liveAudio: { report(window: number): unknown } }).liveAudio;
    const report = audio.report.bind(audio);
    audio.report = (window: number) => { windows.push(window); return report(window); };
    const video = bridge.liveVideo.report.bind(bridge.liveVideo);
    bridge.liveVideo.report = (window: number) => { windows.push(window); return video(window); };
    const download = bridge.supportReport();
    assert.deepEqual(windows, [600_000 + 900_000, 600_000 + 900_000]);
    assert.deepEqual(download.live_max_seconds_cameras, { listed: 1, matched: 1 });
  } finally {
    await bridge.close();
  }
});
test('a listed battery camera publishes, caps and starts with the same bound end to end (#381)', async () => {
  const { Eufy } = await import('../src/eufy.js');
  const { createBridge } = await import('../src/server.js');
  const { once } = await import('node:events');
  const doorbell: Device = { ...devices[1]!, id: LISTED, name: 'Doorbell', model: 'T8214', battery: 100 };
  const cameras = liveMaxSecondsCameras(`${LISTED}=300`);
  const f = fixture(undefined, undefined, undefined, undefined, undefined, undefined, cameras);
  f.client.discoverDevices = async () => ({ devices: [...devices, doorbell], relationships: [], issues: [] });
  // An unknown codec ends the session before any encoder starts, so no FFmpeg is needed.
  const start = f.client.startLive;
  f.client.startLive = async (id, options) => {
    const handle = await start(id, options);
    return { ...handle, metadata: { ...handle.metadata, videoCodec: 'none' } };
  };
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  bridge.liveMaxSecondsCameras = cameras;
  const token = 'x'.repeat(32);
  const server = createBridge(bridge, token, 'bridge-test');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const state = (await (await fetch(`http://127.0.0.1:${address.port}/v1/state`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
      live_max_seconds_mains: number;
      cameras: { serial: string; battery: number | null; live_max_seconds: number }[];
    };
    assert.equal(state.live_max_seconds_mains, 120, 'the top-level mains bound stays as it was');
    const row = state.cameras.find((camera) => camera.serial === LISTED)!;
    assert.equal(row.battery, 100);
    assert.equal(row.live_max_seconds, 300);
    assert.equal(state.cameras.find((camera) => camera.serial === 'CAM')?.live_max_seconds, 120);
    const ended = new Promise<string>((resolve) => {
      bridge.hub.attach(LISTED, { bufferedAmount: 0, send: () => {}, close: (_code, reason) => resolve(reason) });
    });
    // The hub's cap is private. Read it for this check only.
    const sessions = (bridge.hub as unknown as { cameras: Map<string, { cap: number }> }).cameras;
    const cap = sessions.get(LISTED)?.cap;
    assert.equal(await ended, 'Unsupported codec');
    assert.equal(cap, row.live_max_seconds * 1000, 'the hub caps at the published bound');
    assert.deepEqual(f.bounds, [row.live_max_seconds * 1000], 'the client stops at the published bound');
  } finally {
    server.emit('shutdown');
    server.closeAllConnections();
    server.close();
    await bridge.close();
  }
});
test('the library\'s live start stages reach the caller unchanged', async () => {
  const f = fixture();
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const seen: unknown[] = [];
    await f.backend.startLive('CAM', undefined, progress => seen.push(progress));
    assert.deepEqual(seen, [{ stage: 'metadata', elapsedMs: 12 }]);
    await f.backend.stopLive('CAM');
  } finally {
    await f.backend.close();
  }
});
test('live media is paced on the camera clock by default and observed at the library streams', async () => {
  for (const smoothing of [undefined, false]) {
    const f = fixture(undefined, undefined, undefined, undefined, smoothing);
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      const media: LiveMedia[] = [];
      f.backend.on('live-start', (event: LiveMedia) => media.push(event));
      await f.backend.startLive('CAM');
      // The timing reaches the AAC-ELD stage too, so the callback stays without smoothing (#269).
      assert.equal(typeof f.timings[0], 'function');
      if (smoothing === false) {
        assert.equal(media[0]?.source, undefined, 'ADTS audio keeps the library stream');
      } else {
        assert.equal(typeof f.timings[0], 'function');
        assert.ok(media[0]?.source, 'diagnostics get the library streams');
        assert.notEqual(media[0]?.video, media[0]?.source?.video);
        assert.notEqual(media[0]?.audio, media[0]?.source?.audio);
      }
      await f.backend.stopLive('CAM');
    } finally {
      await f.backend.close();
    }
  }
});
test('AAC-ELD live audio, or audio without a codec yet, goes through the decoding stage and ADTS does not (#269)', async () => {
  for (const [codec, smoothing] of [['aac-eld', undefined], ['aac-eld', false], ['late-eld', false], ['none', false], ['aac', false], ['aac-lc', false]] as const) {
    const f = fixture(undefined, undefined, undefined, undefined, smoothing);
    const library = { video: new PassThrough(), audio: new PassThrough() };
    const start = f.client.startLive;
    // 'late-eld': the client names AAC-ELD only with the first audio packet, after the start.
    let current: string = codec === 'late-eld' ? 'none' : codec;
    f.client.startLive = async (id, options) => {
      const handle = await start(id, options);
      return Object.defineProperty({ ...handle, ...library }, 'metadata', { get: () => ({ ...handle.metadata, audioCodec: current }) });
    };
    const launched: { command: string; killed: string[] }[] = [];
    const reports: LiveEldReport[] = [];
    f.backend.liveEld = {
      launch: (command) => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1,
          exitCode: null as number | null, signalCode: null as string | null, killed: [] as string[],
          kill(signal: string) {
            child.killed.push(signal);
            // The process takes a moment to go, so only an awaited stop sees it gone.
            setTimeout(() => { child.signalCode = signal; child.emit('close', null, signal); }, 20);
            return true;
          },
        });
        launched.push({ command, killed: child.killed });
        return child as unknown as ChildProcess;
      },
      log: (report) => reports.push(report),
    };
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      const media: LiveMedia[] = [];
      f.backend.on('live-start', (event: LiveMedia) => media.push(event));
      await f.backend.startLive('CAM');
      const label = `${codec} ${smoothing}`;
      const adts = codec === 'aac' || codec === 'aac-lc';
      if (adts && smoothing === false) assert.equal(media[0]?.audio, library.audio, `${label}: the library stream itself`);
      else assert.notEqual(media[0]?.audio, library.audio, label);
      assert.equal(media[0]?.source?.audio, adts && smoothing === false ? undefined : library.audio, `${label}: diagnostics see the library stream`);
      if (smoothing === false) assert.equal(media[0]?.video, library.video, `${label}: the stage leaves video alone`);
      if (codec === 'late-eld') current = 'aac-eld';
      (f.timings[0] as (timing: unknown) => void)({ kind: 'audio', offset: 0, bytes: 3, timestampMs: 0, keyFrame: false });
      library.audio.write(Buffer.from([1, 2, 3]));
      await new Promise((resolve) => setTimeout(resolve, smoothing === false ? 5 : 800));
      const eld = codec === 'aac-eld' || codec === 'late-eld';
      assert.deepEqual(launched.map((child) => child.command), eld ? ['/usr/local/bin/eufy-eld-decode', 'ffmpeg'] : [], label);
      if (smoothing === false) {
        // The end of the live stream stops the stage by itself.
        await f.backend.stopLive('CAM');
        await new Promise((resolve) => setTimeout(resolve, 50));
      } else {
        // close() returns once the stage confirmed that its processes are gone.
        await f.backend.close();
      }
      assert.deepEqual(launched.map((child) => child.killed), launched.map(() => ['SIGKILL']), `${label}: the processes stop`);
      assert.deepEqual(reports.map((report) => [report.outcome, report.units, report.stop_confirmed]), eld ? [['ended', 1, true]] : [], label);
    } finally {
      await f.backend.close();
    }
  }
});
test('EUFY_LIVE_MAX_STREAMS_PER_STATION accepts whole numbers from 1 to 4 and defaults to 1', () => {
  assert.equal(liveStreamsPerStation(undefined), 1);
  assert.equal(liveStreamsPerStation(''), 1);
  assert.equal(liveStreamsPerStation(' 2 '), 2);
  assert.equal(liveStreamsPerStation('4'), 4);
  for (const bad of ['0', '5', '02', '2.5', '1e0', 'two', '-1'])
    assert.throws(() => liveStreamsPerStation(bad), /EUFY_LIVE_MAX_STREAMS_PER_STATION/, bad);
  assert.throws(() => new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 5), /1 to 4/);
  assert.throws(() => new MegaBackend(new Storage('/unused'), () => false, undefined, undefined, 1.5), /1 to 4/);
});
test('the per-station live limit reaches the client, counts owned cameras and names the refusal', async () => {
  const more: Device[] = [
    { ...devices[1]!, id: 'CAM2', name: 'Second' },
    { ...devices[1]!, id: 'CAM3', name: 'Third' },
  ];
  for (const limit of [undefined, 2]) {
    const f = fixture(limit);
    f.client.discoverDevices = async () => ({ devices: [...devices, ...more], relationships: [], issues: [] });
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.equal(f.options[0]?.maxLiveStreamsPerStation, limit ?? 1);
      assert.equal(f.backend.liveStreamsPerStation, limit ?? 1);
      assert.equal(f.backend.canStartLive('CAM'), true);
      await f.backend.startLive('CAM');
      assert.equal(f.backend.canStartLive('CAM'), false, 'the same camera never streams twice');
      assert.equal(f.backend.canStartLive('CAM2'), limit ? true : 'station_limit');
      await assert.rejects(f.backend.recoverStation('BASE'), /Station still owned/);
      if (limit) {
        await f.backend.startLive('CAM2');
        assert.equal(f.backend.canStartLive('CAM3'), 'station_limit');
        assert.equal(typeof f.backend.audioAttempt('CAM2'), 'number');
        assert.notEqual(f.backend.audioAttempt('CAM'), f.backend.audioAttempt('CAM2'));
        await f.backend.stopLive('CAM2');
        assert.equal(f.backend.canStartLive('CAM3'), true);
      }
      await f.backend.stopLive('CAM');
      assert.equal(f.backend.canStartLive('CAM2'), true);
      assert.deepEqual(f.calls, limit ? ['start', 'start', 'stop', 'stop'] : ['start', 'stop']);
      assert.equal(f.backend.supportReport().live_audio.every((row) => row.stop_confirmed === true), true);
    } finally {
      await f.backend.close();
    }
  }
});
test('Mega adapter preserves camera identity, notifications, and device-confirmed stream cleanup', async () => {
  const f = fixture();
  try {
    assert.equal(
      (
        await f.backend.login({
          username: 'fixture',
          password: 'fixture',
          country: 'NL',
        })
      ).state,
      'connected',
    );
    assert.deepEqual(f.reads, ['mega-session.json', 'migration-inventory.json']);
    assert.equal(f.backend.inventory()[0]?.serial, 'CAM');
    assert.equal(f.backend.inventory()[0]?.hardware, '1');
    const notifications: unknown[] = [];
    f.backend.on('notification', (e) => notifications.push(e));
    f.client.emit('event', {
      id: 'one',
      deviceId: 'CAM',
      type: 'person',
      receivedAt: 'time',
      occurredAt: null,
      source: 'push',
      personName: 'Fixture',
      recognition: 'known',
    });
    assert.equal((notifications[0] as { person_name: string }).person_name, 'Fixture');
    assert.equal(f.backend.notifications.metrics.duplicates, 2);
    // #283: a push without an event becomes one revalidated log line, never a notification.
    const unrouted: string[] = [];
    f.backend.on('discovery_diagnostic', (line: string) => unrouted.push(line));
    f.client.emit('push-unrouted', {
      reason: 'owner_mismatch',
      source: 'cloud',
      model: 'T8404',
      station: 'device',
      pushType: 314,
      eventCode: 3102,
      msgType: 18,
    });
    assert.equal(notifications.length, 1);
    assert.deepEqual(
      unrouted.map((line) => JSON.parse(line)).map(({ timestamp, ...row }) => row),
      [
        {
          diagnostic: 'discovery',
          schema: 2,
          event: 'unrouted_push',
          reason: 'owner_mismatch',
          source: 'cloud',
          model: 'T8404',
          station: 'device',
          push_type: 314,
          event_code: 3102,
          msg_type: 18,
          repeats: 0,
        },
      ],
    );
    const media: unknown[] = [];
    f.backend.on('live-start', (event) => media.push(event));
    const stopped: boolean[] = [];
    f.backend.on('live-stop', (event) => stopped.push(event.confirmed));
    await f.backend.startLive('CAM');
    assert.equal((media[0] as { videoCodec: string }).videoCodec, 'h264');
    f.backend.recordAudioEvent('CAM', 'audio_supported');
    const attempt = f.backend.audioAttempt('CAM');
    assert.equal(typeof attempt, 'number');
    assert.equal(f.backend.supportReport().live_audio[0]?.attempt, attempt);
    assert.equal(f.backend.supportReport().live_audio[0]?.initial_codec, 'aac');
    assert.equal(f.backend.supportReport().live_audio[0]?.admission, 'forwarded');
    await f.backend.stopLive('CAM');
    assert.deepEqual(stopped, [true]);
    assert.equal(f.backend.audioAttempt('CAM'), undefined);
    assert.equal(f.backend.supportReport().live_audio[0]?.state, 'ended');
    assert.equal(f.backend.supportReport().live_audio[0]?.stop_confirmed, true);
    assert.equal(f.backend.supportReport().live_audio[0]?.pipeline?.[0]?.event, 'audio_supported');
    assert.deepEqual(f.calls, ['start', 'stop']);
    await f.backend.stations.setMode('BASE', 0);
    assert.equal(f.backend.stations.inventory()[0]?.guard_mode, 0);
  } finally {
    await f.backend.close();
  }
});
test('Mega authentication failure does not load or fall back to the legacy SDK', async () => {
  const f = fixture();
  f.client.connect = async () => {
    throw new EufyError('request_timeout');
  };
  try {
    await assert.rejects(
      f.backend.login({
        username: 'fixture',
        password: 'fixture',
        country: 'NL',
      }),
      { code: 'request_timeout' },
    );
  } finally {
    await f.backend.close();
  }
  assert.equal(
    Object.keys(createRequire(import.meta.url).cache).some((path) =>
      path.includes('/node_modules/eufy-security-client/'),
    ),
    false,
  );
  assert.throws(() => backendName('unknown'));
  assert.equal(backendName('mega'), 'mega');
});

/**
 * A fixture whose discoveries and push registrations answer in turn: true, or a
 * library error. Like the client, a refused session ends it. Each sign-in
 * answers with the next of `connects`, connected by default.
 */
function refusingFixture(
  answers: (true | EufyError)[],
  connects: ('connected' | 'verify' | 'rejected')[] = [],
  registrations: (true | 'refused')[] = [],
) {
  const f = fixture();
  const counts = { connects: 0, discoveries: 0, events: 0 };
  f.client.connect = async () => {
    const state = connects[counts.connects++] ?? 'connected';
    if (state === 'rejected') throw new EufyError('authentication_rejected', 26006);
    f.client.connected = state === 'connected';
    return state === 'verify' ? { state: 'verification_required' as const } : { state: 'connected' as const };
  };
  const discover = f.client.discoverDevices;
  f.client.discoverDevices = async () => {
    const answer = answers[counts.discoveries++] ?? true;
    if (answer !== true) {
      if (answer.code === 'authentication_required') f.client.connected = false;
      throw answer;
    }
    return discover();
  };
  const startEvents = f.client.startEvents;
  f.client.startEvents = async () => {
    if (registrations[counts.events++] === 'refused') {
      f.client.connected = false;
      throw new EufyError('event_registration_failed');
    }
    return startEvents();
  };
  const outcomes: string[] = [];
  const connections: string[] = [];
  f.backend.on('discovery_diagnostic', (line: string) => {
    const row = JSON.parse(line) as { event: string; outcome?: string; phase?: string };
    if (row.event === 'summary') outcomes.push(row.outcome!);
    if (row.event === 'connection') connections.push(`${row.phase}:${row.outcome}`);
  });
  return { ...f, counts, outcomes, connections };
}
const account = { username: 'fixture', password: 'fixture', country: 'NL' };
const refusedSession = () => new EufyError('authentication_required', 401);

test('a saved session that the cloud refuses is replaced by one sign-in with the password (#417)', async () => {
  const f = refusingFixture([refusedSession()]);
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 1 });
    assert.deepEqual(f.outcomes, ['authentication_required', 'accepted']);
    assert.equal(f.backend.connected, true);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.serial), ['CAM']);
  } finally {
    await f.backend.close();
  }
});

test('a new session that the cloud refuses too ends the login in the error state, without events (#417)', async () => {
  const f = refusingFixture([refusedSession(), refusedSession()]);
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'error' });
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 0 });
    assert.equal(f.backend.connected, false);
    assert.deepEqual(f.backend.auth, { state: 'error' });
    assert.equal(f.connections.at(-1), 'authentication:session_refused');
  } finally {
    await f.backend.close();
  }
});

test('a session that the push registration finds refused at login is replaced by one sign-in too (#417)', async () => {
  const f = refusingFixture([], [], ['refused']);
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 2 });
    assert.equal(f.backend.connected, true);
  } finally {
    await f.backend.close();
  }
});

test('a new session that the push registration finds refused too ends the login in the error state (#417)', async () => {
  const f = refusingFixture([], [], ['refused', 'refused']);
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'error' });
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 2 });
    assert.equal(f.backend.connected, false);
  } finally {
    await f.backend.close();
  }
});

test('a push registration failure with the session alive still fails the login without a second sign-in (#417)', async () => {
  const f = refusingFixture([]);
  f.client.startEvents = async () => {
    f.counts.events++;
    throw new EufyError('event_registration_failed');
  };
  try {
    await assert.rejects(f.backend.login(account), { code: 'event_registration_failed' });
    assert.deepEqual(f.counts, { connects: 1, discoveries: 1, events: 1 });
  } finally {
    await f.backend.close();
  }
});

test('a sign-in after a refused session that needs a code asks for it (#417)', async () => {
  const f = refusingFixture([refusedSession()], ['connected', 'verify']);
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'verify' });
    assert.deepEqual(f.counts, { connects: 2, discoveries: 1, events: 0 });
  } finally {
    await f.backend.close();
  }
});

test('other discovery failures still fail the login without a second sign-in (#417)', async () => {
  const f = refusingFixture([new EufyError('http_error', 500)]);
  try {
    await assert.rejects(f.backend.login(account), { code: 'http_error', remoteCode: 500 });
    assert.deepEqual(f.counts, { connects: 1, discoveries: 1, events: 0 });
  } finally {
    await f.backend.close();
  }
});

test('a refresh whose new sign-in the cloud refuses stops signing in and reports the error state (#417)', async () => {
  const f = refusingFixture([true, refusedSession()]);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  const faults: unknown[] = [];
  f.backend.on('backend_fault', (code) => faults.push(code));
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    // A call met the refused session and the client ended it, so the refresh signs in again.
    f.client.connected = false;
    await refresh();
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 1 });
    assert.deepEqual(f.backend.auth, { state: 'error' });
    assert.deepEqual(faults, ['authentication_required']);
    await refresh();
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 1 });
    // Credentials from Home Assistant start over.
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    assert.equal(f.backend.connected, true);
    assert.deepEqual(f.counts, { connects: 3, discoveries: 3, events: 2 });
  } finally {
    await f.backend.close();
  }
});

/** The client's push registration meets a refused session: it ends the session and reports event_registration_failed. */
function refuseRegistration(f: ReturnType<typeof refusingFixture>): void {
  f.client.eventStatus.connected = false;
  f.client.startEvents = async () => {
    f.client.connected = false;
    throw new EufyError('event_registration_failed');
  };
}

test('a refused session without a new sign-in leaves the next refresh to sign in (#417)', async () => {
  const f = refusingFixture([]);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    refuseRegistration(f);
    await refresh();
    assert.deepEqual(f.backend.auth, { state: 'connected' });
    assert.equal(f.counts.connects, 1);
    f.client.startEvents = async () => {
      f.client.eventStatus.connected = true;
    };
    await refresh();
    assert.equal(f.counts.connects, 2);
    assert.equal(f.counts.discoveries, 2);
    assert.deepEqual(f.backend.auth, { state: 'connected' });
    assert.equal(f.backend.connected, true);
  } finally {
    await f.backend.close();
  }
});

test('a refresh whose new session the push registration finds refused stops signing in too (#417)', async () => {
  const f = refusingFixture([]);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    f.client.connected = false;
    refuseRegistration(f);
    await refresh();
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 1 });
    assert.deepEqual(f.backend.auth, { state: 'error' });
    await refresh();
    assert.equal(f.counts.connects, 2);
  } finally {
    await f.backend.close();
  }
});

test('a refresh whose sign-in the cloud rejects, for example after a password change, stops signing in (#417)', async () => {
  const f = refusingFixture([], ['connected', 'rejected']);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    f.client.connected = false;
    await refresh();
    assert.deepEqual(f.backend.auth, { state: 'error' });
    assert.equal(f.connections.at(-1), 'authentication:authentication_rejected');
    await refresh();
    assert.equal(f.counts.connects, 2);
    // A new login, for example the reauthentication in Home Assistant, lets the refresh sign in again.
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    f.client.connected = false;
    await refresh();
    assert.equal(f.counts.connects, 4);
    assert.deepEqual(f.backend.auth, { state: 'connected' });
  } finally {
    await f.backend.close();
  }
});

test('a login that fails for another reason keeps the stop after a rejected password (#417)', async () => {
  const f = refusingFixture([true, new EufyError('http_error', 503)], ['connected', 'rejected']);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    f.client.connected = false;
    await refresh();
    assert.deepEqual(f.backend.auth, { state: 'error' });
    await assert.rejects(f.backend.login(account), { code: 'http_error' });
    f.client.connected = false;
    await refresh();
    assert.equal(f.counts.connects, 3);
  } finally {
    await f.backend.close();
  }
});

test('a session that is over before discovery is not reported as refused by the cloud (#417)', async () => {
  const f = refusingFixture([]);
  f.client.connect = async () => {
    f.counts.connects++;
    f.client.connected = false;
    return { state: 'connected' as const };
  };
  f.client.discoverDevices = async () => {
    f.counts.discoveries++;
    throw new EufyError('authentication_required');
  };
  try {
    await assert.rejects(f.backend.login(account), { code: 'authentication_required' });
    assert.deepEqual(f.counts, { connects: 1, discoveries: 1, events: 0 });
    assert.ok(!f.connections.includes('authentication:session_refused'));
  } finally {
    await f.backend.close();
  }
});

test('a saved login whose session the cloud refuses twice ends the restore in the error state, without a retry (#417)', { timeout: 15000 }, async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = refusingFixture([refusedSession(), refusedSession()]);
  f.storage.read = async (name) => (name === 'mega-credentials.json' ? JSON.stringify(account) : undefined);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  let retries = 0;
  bridge.on('restore_retry', () => retries++);
  try {
    await bridge.restore();
    assert.equal(bridge.auth.state, 'error');
    assert.equal(retries, 0);
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 0 });
  } finally {
    await bridge.close();
  }
});

test('a saved login whose session the cloud refuses once restores connected, without a retry (#417)', { timeout: 15000 }, async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = refusingFixture([refusedSession()]);
  f.storage.read = async (name) => (name === 'mega-credentials.json' ? JSON.stringify(account) : undefined);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  let retries = 0;
  bridge.on('restore_retry', () => retries++);
  try {
    await bridge.restore();
    assert.equal(bridge.auth.state, 'connected');
    assert.equal(retries, 0);
    assert.deepEqual(f.counts, { connects: 2, discoveries: 2, events: 1 });
  } finally {
    await bridge.close();
  }
});

test('a refresh that signs in and fails for another reason keeps signing in at the next refresh (#417)', async () => {
  const f = refusingFixture([true, new EufyError('http_error', 503)]);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  try {
    assert.deepEqual(await f.backend.login(account), { state: 'connected' });
    f.client.connected = false;
    await refresh();
    assert.deepEqual(f.backend.auth, { state: 'connected' });
    assert.equal(f.counts.connects, 2);
    f.client.connected = false;
    await refresh();
    assert.equal(f.counts.connects, 3);
    assert.equal(f.counts.discoveries, 3);
  } finally {
    await f.backend.close();
  }
});

test('an idle disconnected HomeBase reconnects without starting a camera or interrupting a viewer', async () => {
  const f = fixture();
  try {
    await f.backend.login({
      username: 'fixture',
      password: 'fixture',
      country: 'NL',
    });
    let connections = 0;
    const connect = f.client.connectStation;
    f.client.connectStation = async () => {
      connections++;
      return connect();
    };
    const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    const state = await connect();
    await f.backend.startLive('CAM');
    f.client.emit('station', { ...state, connected: false });
    await refresh();
    assert.equal(connections, 0);
    await f.backend.stopLive('CAM');
    await refresh();
    assert.equal(connections, 1);
    assert.equal(f.backend.stations.inventory()[0]?.connected, true);
    assert.deepEqual(f.calls, ['start', 'stop']);
  } finally {
    await f.backend.close();
  }
});

for (const empty of [false, true])
  test(`discovery reports rejection codes without identities for ${empty ? 'empty' : 'mixed'} inventory`, async () => {
    const f = fixture();
    const faults: unknown[][] = [];
    f.backend.on('backend_fault', (...args) => faults.push(args));
    f.client.discoverDevices = async () => ({
      devices: empty ? [] : devices,
      relationships: [],
      issues: [
        { index: 2, deviceId: 'PRIVATE-FLOODLIGHT', code: 'unsupported_device' },
        { index: 3, deviceId: 'PRIVATE-OTHER-CAMERA', code: 'unsupported_device' },
        { index: 4, deviceId: 'PRIVATE-ORPHAN', code: 'unsupported_station' },
      ],
    });
    try {
      const login = f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      if (empty) await assert.rejects(login, { code: 'camera_inventory_empty' });
      else assert.equal((await login).state, 'connected');
      assert.deepEqual(faults, [
        ['unsupported_device', 'device_model=unavailable device_type=unavailable'],
        ['unsupported_station'],
      ]);
      assert.equal(f.backend.inventory().length, empty ? 0 : 1);
      assert.equal(f.backend.stations.inventory().length, empty ? 0 : 1);
      assert.deepEqual(f.calls, []);
    } finally {
      await f.backend.close();
    }
  });

test('standalone capability reasons reach inventory and prevent every media operation', async () => {
  const f = fixture();
  f.client.listDevices = async () => [{ ...devices[1]!, stationId: 'CAM', model: 'T8134' }];
  f.client.discoverDevices = async () => ({
    devices: await f.client.listDevices(),
    relationships: [],
    issues: [],
  });
  f.client.getCameraCapabilities = async () => {
    const denied = {
      available: false,
      status: 'unsupported' as const,
      reason: 'standalone_transport_unverified',
    };
    return {
      snapshot: { ...denied },
      live: { ...denied },
      recordings: { ...denied },
    };
  };
  try {
    await f.backend.login({
      username: 'fixture',
      password: 'fixture',
      country: 'NL',
    });
    assert.deepEqual(f.backend.stations.inventory(), []);
    assert.equal(
      f.backend.inventory()[0]?.capabilities?.live.reason,
      'standalone_transport_unverified',
    );
    assert.equal(f.backend.canStartLive('CAM'), false);
    await assert.rejects(f.backend.startLive('CAM'), /standalone_transport_unverified/);
    const abort = new AbortController();
    for (const operation of [
      () => f.backend.recordings.list('CAM', '2026-09-11', abort.signal),
      () => f.backend.recordings.calendar(['CAM'], '2026-09', abort.signal),
      () => f.backend.recordings.video('CAM', 'missing', abort.signal, async () => {}),
      () => f.backend.recordings.thumbnail('CAM', 'missing', abort.signal),
    ])
      await assert.rejects(operation(), { code: 'capability_unavailable' });
    assert.deepEqual(f.calls, []);
    assert.equal(f.backend.recordings.metrics.queries, 0);
    assert.equal(f.backend.recordings.metrics.downloads, 0);
  } finally {
    await f.backend.close();
  }
});

test('a failed owner does not prevent camera setup and capability display', async () => {
  const f = fixture();
  f.client.connectStation = async () => {
    throw new EufyError('invalid_connection_credentials');
  };
  try {
    assert.equal(
      (
        await f.backend.login({
          username: 'fixture',
          password: 'fixture',
          country: 'NL',
        })
      ).state,
      'connected',
    );
    assert.equal(f.backend.inventory()[0]?.serial, 'CAM');
    assert.equal(f.backend.stations.inventory()[0]?.connected, false);
  } finally {
    await f.backend.close();
  }
});

test('concurrent capability reads cannot create two owners for one live start', async () => {
  const f = fixture();
  try {
    await f.backend.login({
      username: 'fixture',
      password: 'fixture',
      country: 'NL',
    });
    const outcomes = await Promise.allSettled([
      f.backend.startLive('CAM'),
      f.backend.startLive('CAM'),
    ]);
    assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter((result) => result.status === 'rejected').length, 1);
    assert.deepEqual(f.calls, ['start']);
    await f.backend.stopLive('CAM');
    assert.deepEqual(f.calls, ['start', 'stop']);
  } finally {
    await f.backend.close();
  }
});

test('missing migration devices close the new owner before events or connected acceptance', async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = fixture();
  const expected = { version:1, bridge_id:'bridge-test', backend:'legacy', cameras:['CAM','MISSING'], stations:['BASE'] };
  f.storage.read = async name => name === 'migration-inventory.json' ? JSON.stringify(expected) : name === 'bridge-id' ? 'bridge-test' : undefined;
  let events = 0;
  f.client.startEvents = async () => { events++; };
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  try {
    await assert.rejects(bridge.login({username:'fixture',password:'fixture',country:'NL'}), /expected_devices_missing/);
    assert.equal(events, 0);
    assert.deepEqual(f.calls, ['shutdown']);
    assert.equal(bridge.auth.state, 'error');
    assert.equal(bridge.migrationError, 'expected_devices_missing');
    assert.deepEqual(bridge.inventory(), []);
    assert.equal(bridge.hub.active, 0);
  } finally { await bridge.close(); }
});

for (const empty of [false, true])
  test(`discovery keeps distinct safe pairs through the shipped client for ${empty ? 'empty' : 'mixed'} inventory`, async () => {
    const f = fixture();
    const faults: unknown[][] = [];
    f.backend.on('backend_fault', (...args) => faults.push(args));
    const rows = [
      { device_model: 'T9999', device_type: 95 },
      { device_model: 'T9999', device_type: 95 },
      { device_model: 'T9999', device_type: 96 },
      { device_model: 'T8224', device_type: 97 },
      { device_model: 'T8224PRIVATE_SERIAL', device_type: 95 },
      { device_model: 'T8224\nPRIVATE_TOKEN', device_type: 95 },
      { device_model: 'T8224\n', device_type: 95 },
      { device_model: 'T9999', device_type: 65536 },
      { device_model: 'T9999', device_type: 'PRIVATE_TOKEN' },
    ].map((row, index) => ({
      category: 'eufy_security',
      device_sn: `PRIVATE_${index}`,
      parent_sn: 'BASE',
      device_name: 'PRIVATE_NAME',
      token: 'PRIVATE_TOKEN',
      address: '192.0.2.1',
      ...row,
    }));
    if (!empty)
      rows.push(
        {
          ...rows[0]!,
          device_sn: 'BASE',
          parent_sn: '',
          device_model: 'T8030',
          device_type: 18,
        },
        {
          ...rows[0]!,
          device_sn: 'CAM',
          device_model: 'T8224',
          device_type: 95,
        },
        // The C30 pair reported on #40, admitted since client 0.18.1.
        {
          ...rows[0]!,
          device_sn: 'CAM_REPORTED',
          device_model: 'T8224',
          device_type: 96,
        },
        // The C31 pair reported on #564, admitted since client 0.31.19.
        {
          ...rows[0]!,
          device_sn: 'CAM_REPORTED_C31',
          device_model: 'T8223',
          device_type: 95,
        },
      );
    // Exercise the installed library's public discovery API. Only the cloud
    // boundary is synthetic, with no network, authentication or device commands.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      cloud: {
        call: async (...args: unknown[]) => {
          assert.equal(args[1], '/app/house/get_devs_list');
          return { devices: rows };
        },
      },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    try {
      const login = f.backend.login({
        username: 'fixture',
        password: 'fixture',
        country: 'NL',
      });
      if (empty) await assert.rejects(login, { code: 'camera_inventory_empty' });
      else assert.equal((await login).state, 'connected');
      assert.deepEqual(faults, [
        ['unsupported_device', 'device_model=T9999 device_type=95'],
        ['unsupported_device', 'device_model=T9999 device_type=96'],
        ['unsupported_device', 'device_model=T8224 device_type=97'],
        ['unsupported_device', 'device_model=unavailable device_type=95'],
        ['unsupported_device', 'device_model=T9999 device_type=unavailable'],
        ['invalid_device_relationship'],
      ]);
      assert.equal(f.backend.inventory().length, empty ? 0 : 3);
      assert.equal(f.backend.stations.inventory().length, empty ? 0 : 1);
      assert.deepEqual(f.calls, []);
      assert.doesNotMatch(JSON.stringify(faults), /PRIVATE|192\.0\.2\.1/);
    } finally {
      await f.backend.close();
    }
  });

test('discovery revalidates diagnostics and ignores extra issue fields at the bridge boundary', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const malformed = [
    ['T8224\n', 95],
    ['T8224\r', 95],
    ['T8224\u001b[31m', 95],
    ['T8224PRIVATE_SERIAL', 95],
    [null, 95],
    [{ secret: 'PRIVATE_TOKEN' }, 95],
    ['T9999', '95'],
    ['T9999', -1],
    ['T9999', 65536],
    ['T9999', Infinity],
    ['T9999', 1.5],
    ['T9999', { secret: 'PRIVATE_TOKEN' }],
    ['T9999', 0],
    ['T9999', 65535],
  ];
  f.client.discoverDevices = async () => ({
    devices,
    relationships: [],
    issues: malformed.map(([deviceModel, deviceType], index) => ({
      index,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel,
      deviceType,
      token: 'PRIVATE_TOKEN',
      address: '192.0.2.1',
    })) as unknown as DiscoveryResult['issues'],
  });
  try {
    await f.backend.login({
      username: 'fixture',
      password: 'fixture',
      country: 'NL',
    });
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=unavailable device_type=95'],
      ['unsupported_device', 'device_model=T9999 device_type=unavailable'],
      ['unsupported_device', 'device_model=T9999 device_type=0'],
      ['unsupported_device', 'device_model=T9999 device_type=65535'],
    ]);
  } finally {
    await f.backend.close();
  }
});

test('the backend log line shows unhyphenated catalogue codes as received, serials never (#149)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const received = [
    ['T8410C', 31],
    ['T8160-C', 19],
    ['T8W11C', 31],
    ['T8419N', 31],
    ['T8410ABCD', 31],
    ['T8224-ABC', 31],
    ['T8224A-B', 31],
    ['T8410c', 31],
    ['T8410PRIVATE0001', 31],
    ['T8410C ', 31],
    [' T8410C', 31],
    ['T8410C\n', 31],
  ];
  f.client.discoverDevices = async () => ({
    devices,
    relationships: [],
    issues: received.map(([deviceModel, deviceType], index) => ({
      index,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel,
      deviceType,
    })) as unknown as DiscoveryResult['issues'],
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8410C device_type=31'],
      ['unsupported_device', 'device_model=T8160-C device_type=19'],
      ['unsupported_device', 'device_model=T8W11C device_type=31'],
      ['unsupported_device', 'device_model=T8419N device_type=31'],
      ['unsupported_device', 'device_model=unavailable device_type=31'],
    ]);
    assert.doesNotMatch(JSON.stringify(faults), /PRIVATE/);
  } finally {
    await f.backend.close();
  }
});

for (const empty of [false,true])
  test(`support report crosses Eufy and its normal logger for ${empty?'blocked':'usable'} discovery`, async t => {
    const {Eufy}=await import('../src/eufy.js');
    const {logDiscoveryDiagnostic}=await import('../src/backend-log.js');
    const f=fixture();
    const original=f.client.discoverDevices;
    f.client.discoverDevices=async()=>({...await original(),devices:empty?[]:devices,
      issues:[{index:2,deviceId:'PRIVATE_REJECTED',code:'unsupported_device',deviceModel:'T9999',deviceType:95}]});
    const bridge=new Eufy(f.storage,'mega',false,()=>f.backend);
    const output=t.mock.method(console,'info',()=>{});
    bridge.on('discovery_diagnostic',logDiscoveryDiagnostic);
    try {
      const login=bridge.login({username:'fixture',password:'fixture',country:'NL'});
      if(empty) await assert.rejects(login,{code:'camera_inventory_empty'});
      else await login;
      const lines=output.mock.calls.map(call=>call.arguments[1] as string);
      const rows=lines.map(line=>JSON.parse(line));
      const summary=rows.find(row=>row.event==='summary');
      assert.equal(summary.outcome,empty?'camera_inventory_empty':'accepted');
      assert.equal(summary.experimental_standalone,false);
      assert.equal(summary.software.library,'0.31.21');
      assert.equal(summary.cameras,empty?0:1);
      assert.equal(rows.filter(row=>row.event==='issue').length,1);
      assert.equal(rows.find(row=>row.event==='issue').device_type,95);
      assert.doesNotMatch(lines.join('\n'),/PRIVATE|BASE|CAM/);
      assert.equal(bridge.diagnostics.enabled,false);
      assert.equal(bridge.supportReport().last_discovery.find(row=>row.event==='summary')?.outcome,empty?'camera_inventory_empty':'accepted');
    }finally{await bridge.close();}
  });

test('a failed station connect records the last stage the library reported', async () => {
  const f=fixture();
  const options:unknown[]=[];
  f.client.connectStation=async(_id:string,value?:any)=>{
    options.push(value);
    value?.onProgress?.({stage:'lookup',elapsedMs:0,inventoryAddress:false});
    value?.onProgress?.({stage:'station_found',elapsedMs:40});
    // A stage a newer library might add does not replace the last known one.
    value?.onProgress?.({stage:'future_stage',elapsedMs:50});
    throw new EufyError('device_request_timeout');
  };
  try {
    await f.backend.login({username:'fixture',password:'fixture',country:'NL'});
    const failure=f.backend.supportReport().recent_events.find(row=>row.event==='station_connection'&&row.status==='error')!;
    assert.equal(failure.phase,'connect');
    assert.equal(failure.stage,'station_found');
    assert.equal(failure.inventory_address,false);
    assert.equal(typeof (options[0] as any)?.onProgress,'function');
  } finally {await f.backend.close();}
});

for(const phase of ['connect','refresh_state'] as const)
  test(`station ${phase} failures and subsequent connection events are anonymous`, async () => {
    const f=fixture();
    if(phase==='connect')f.client.connectStation=async()=>{throw new EufyError('device_request_timeout');};
    else f.client.refreshStationState=async()=>{throw new EufyError('device_request_timeout');};
    try {
      await f.backend.login({username:'fixture',password:'fixture',country:'NL'});
      let report=f.backend.supportReport();
      const failure=report.recent_events.find(row=>row.event==='station_connection'&&row.status==='error')!;
      assert.equal(failure.phase,phase);assert.equal(failure.device_ref,1);
      assert.equal(failure.reason,'device_request_timeout');
      // A connect that reported no stage says so, a refresh failure carries none.
      assert.equal(failure.stage,phase==='connect'?'none':undefined);
      assert.equal(report.last_discovery.find(row=>row.event==='device'&&row.ref===1)?.station_status,'error');
      f.client.emit('station',{id:'BASE',connected:true});
      f.client.emit('station',{id:'BASE',connected:true});
      f.client.emit('station',{id:'BASE',connected:false});
      f.client.emit('events-connection',false);f.client.emit('events-connection',false);
      f.client.emit('events-connection',true);
      report=f.backend.supportReport();
      assert.equal(report.recent_events.filter(row=>row.event==='station_connection'&&row.status==='connected').length,1);
      assert.deepEqual(report.recent_events.filter(row=>row.event==='connection'&&row.phase==='events').slice(-2).map(row=>row.outcome),['disconnected','connected']);
      assert.doesNotMatch(JSON.stringify(report),/BASE|CAM|fixture/);
      assert.deepEqual(f.calls,[]);
    } finally {await f.backend.close();}
  });

test('setup errors before backend creation are retained without raw storage errors', async () => {
  const {Eufy}=await import('../src/eufy.js');
  const f=fixture();
  f.storage.read=async()=>'{PRIVATE';
  const bridge=new Eufy(f.storage,'mega',false,()=>f.backend);
  try {
    await assert.rejects(bridge.login({username:'fixture',password:'fixture',country:'NL'}));
    const report=bridge.supportReport();
    assert.equal(report.recent_events.at(-1)!.event,'fault');
    assert.equal(report.recent_events.at(-1)!.code,'inventory_invalid');
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE|fixture/);
  } finally {await bridge.close();}
});

// keesmod/eufy-mega-client#142: an opted-in standalone T84A1 is its own owner.
const wallLight: Device = {
  id: 'WALL',
  stationId: 'WALL',
  kind: 'camera',
  model: 'T84A1',
  name: 'Wall light',
  hardware: '1',
  firmware: '1.1.0.4',
  battery: null,
};
const descriptor = { did: true, license: true, adminUser: true, lanAddress: false };
function standaloneInventory(transport: boolean): DiscoveryResult {
  return {
    devices: [...devices, wallLight],
    relationships: [
      { deviceId: 'BASE', kind: 'station', ownerId: 'BASE' },
      { deviceId: 'CAM', kind: 'station', ownerId: 'BASE' },
      transport
        ? { deviceId: 'WALL', kind: 'standalone', ownerId: 'WALL', transport: 'experimental', descriptor }
        : { deviceId: 'WALL', kind: 'standalone', ownerId: 'WALL', reason: 'standalone_transport_unverified', descriptor },
    ],
    issues: transport ? [] : [{ index: 2, deviceId: 'WALL', code: 'standalone_transport_unverified' }],
  };
}
// ha-eufy-cam#185: the client's standalone push counts in the support report.
const pushStatus = () => ({
  arrived: 5,
  admitted: 2,
  refused: { events_not_enabled: 0, owner_unavailable: 0, serial_mismatch: 1, type_mismatch: 1, unsupported_event: 1 },
  sources: { cloud: 5, local: 0 },
  eventCodes: { '3101': 1, '3102': 1, '3105': 2, none: 1 },
  pushTypes: { '151': 4, other: 1 },
});
const pushReport = {
  arrived: 5,
  admitted: 2,
  refused: { events_not_enabled: 0, owner_unavailable: 0, serial_mismatch: 1, type_mismatch: 1, unsupported_event: 1 },
  sources: { cloud: 5, local: 0 },
  event_codes: [{ code: 3101, count: 1 }, { code: 3102, count: 1 }, { code: 3105, count: 2 }, { code: 'none', count: 1 }],
  push_types: [{ code: 151, count: 4 }, { code: 'other', count: 1 }],
};
test('the support report carries the client standalone push counts, null without a client (#185)', async () => {
  const f = fixture(undefined, undefined, true);
  assert.equal(f.backend.supportReport().standalone_pushes, null, 'no client before the first login');
  let status: unknown = pushStatus();
  Object.defineProperty(f.client, 'standalonePushStatus', { get: () => status, configurable: true });
  f.client.discoverDevices = async () => standaloneInventory(true);
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.supportReport().standalone_pushes, pushReport);
    // Hostile values from the library boundary leave only bounded integers.
    status = {
      ...pushStatus(),
      arrived: 2 ** 31,
      admitted: '2',
      serial: 'WALL',
      sources: { cloud: 1.5, local: -1, WALL: 1 },
      eventCodes: { WALL: 1, '192.168.1.20': 2, '3101': 1 },
      pushTypes: { '151': { WALL: 1 } },
    };
    const hostile = f.backend.supportReport().standalone_pushes!;
    assert.equal(hostile.arrived, null);
    assert.equal(hostile.admitted, null);
    assert.deepEqual(hostile.sources, { cloud: null, local: null });
    assert.deepEqual(hostile.event_codes, [{ code: 3101, count: 1 }]);
    assert.deepEqual(hostile.push_types, []);
    assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|WALL|BASE|CAM|192\.168|fixture/);
    // A getter that throws or a client without it never fails the download.
    Object.defineProperty(f.client, 'standalonePushStatus', { get: () => { throw new Error('PRIVATE WALL'); }, configurable: true });
    assert.equal(f.backend.supportReport().standalone_pushes, null);
    Object.defineProperty(f.client, 'standalonePushStatus', { value: undefined, configurable: true });
    assert.equal(f.backend.supportReport().standalone_pushes, null);
  } finally {
    await f.backend.close();
  }
});
test('HomeBase 2 security pushes reach the existing camera notification path alongside H3', async () => {
  const f = fixture();
  const discover = f.client.discoverDevices;
  f.client.discoverDevices = async () => {
    const inventory = await discover();
    return { ...inventory, devices: [...inventory.devices,
      { ...devices[0]!, id: 'H2', stationId: 'H2', model: 'T8010', firmware: '3.4.2.6' },
      { ...devices[1]!, id: 'PAIR', stationId: 'H2', model: 'T8140-R', firmware: '3.0.8.6' },
    ] };
  };
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const notifications: Record<string, unknown>[] = [];
    f.backend.on('notification', (event) => notifications.push(event));
    for (const [deviceId, type, vendorEventType] of [['PAIR', 'motion', 1], ['CAM', 'motion', 3101], ['PAIR', 'person', 1]] as const)
      f.client.emit('event', {
        id: deviceId + type, deviceId, type, vendorEventType, receivedAt: 'time', occurredAt: null,
        source: 'push', personName: null, recognition: type === 'person' ? 'unidentified' : 'not_applicable',
      });
    assert.deepEqual(notifications.map((n) => [n.serial, n.event_type, n.eufy_event_type]), [
      ['PAIR', 'motion', 1], ['CAM', 'motion', 3101], ['PAIR', 'person', 1],
    ]);
    const data = Buffer.from([255, 216, 255, 217]);
    let changes = 0;
    f.backend.on('change', () => changes++);
    f.client.emit('snapshot', { deviceId: 'PAIR', data, mime: 'image/jpeg', receivedAt: 'updated' });
    assert.equal(changes, 1);
    assert.equal(f.backend.pictures.get('PAIR')?.data, data);
    assert.equal(f.backend.inventory().find((camera) => camera.serial === 'PAIR')?.snapshot_received_at, 'updated');
    assert.equal(f.backend.pictures.has('CAM'), false);
    assert.deepEqual(f.calls, []);
  } finally {
    await f.backend.close();
  }
});

test('a standalone T84A1 motion and person event reaches the notification path like a HomeBase camera, without a camera call (#185)', async () => {
  const f = fixture(undefined, undefined, true);
  f.client.discoverDevices = async () => standaloneInventory(true);
  const commands: string[] = [];
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    f.client.connectStation = async () => { commands.push('connect'); throw new Error('no connection'); };
    const notifications: Record<string, unknown>[] = [];
    f.backend.on('notification', (event) => notifications.push(event));
    for (const [id, type] of [['m', 'motion'], ['p', 'person']] as const)
      f.client.emit('event', {
        id, deviceId: 'WALL', type, receivedAt: 'time', occurredAt: null, source: 'push',
        personName: null, recognition: type === 'person' ? 'unidentified' : 'not_applicable', vendorEventType: type === 'motion' ? 3101 : 3102,
      });
    assert.deepEqual(notifications.map((n) => [n.serial, n.event_type, n.recognition, n.eufy_event_type]), [
      ['WALL', 'motion', 'not_applicable', 3101],
      ['WALL', 'person', 'unidentified', 3102],
    ]);
    assert.deepEqual(commands, [], 'an event opens no connection');
    assert.deepEqual(f.calls, [], 'an event starts no live view');
  } finally {
    await f.backend.close();
  }
});
test('the shipped client\'s standalone push counts pass the bridge projection as zeros (#185)', async () => {
  const client = new EufyMegaClient({
    credentials: { email: 'fixture@example.invalid', password: 'fixture', country: 'NL' },
    sessionStore: { load: async () => undefined, save: async () => {} },
  });
  try {
    const { standalonePushReport } = await import('../src/discovery-diagnostics.js');
    assert.deepEqual(standalonePushReport(client.standalonePushStatus), {
      arrived: 0,
      admitted: 0,
      refused: { events_not_enabled: 0, owner_unavailable: 0, serial_mismatch: 0, type_mismatch: 0, unsupported_event: 0 },
      sources: { cloud: 0, local: 0 },
      event_codes: [],
      push_types: [],
    });
  } finally {
    await client.shutdown();
  }
});
for (const failed of [false, true])
  test(`the bridge download keeps standalone_pushes ${failed ? 'from a failed login' : 'as null before any backend'} (#185)`, async () => {
    const { Eufy } = await import('../src/eufy.js');
    const f = fixture();
    Object.defineProperty(f.client, 'standalonePushStatus', { get: pushStatus, configurable: true });
    if (failed) f.client.discoverDevices = async () => ({ devices: [], relationships: [], issues: [] });
    else f.storage.read = async () => '{PRIVATE';
    const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
    try {
      assert.equal(bridge.supportReport().standalone_pushes, null, 'the setup report has no client');
      await assert.rejects(bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' }));
      // A failed migration check caches the closed backend's report with its counts.
      assert.deepEqual(bridge.supportReport().standalone_pushes, failed ? pushReport : null);
    } finally {
      await bridge.close();
    }
  });
test('EUFY_LOCAL_P2P_PORTS accepts a range of at least two ports from 1024 to 65535 and defaults to none (#323)', () => {
  assert.equal(localP2pPorts(undefined), undefined);
  assert.equal(localP2pPorts(''), undefined);
  assert.equal(localP2pPorts('  '), undefined);
  assert.deepEqual(localP2pPorts('40100-40109'), { first: 40100, last: 40109 });
  assert.deepEqual(localP2pPorts(' 40100 - 40101 '), { first: 40100, last: 40101 });
  assert.deepEqual(localP2pPorts('1024-65535'), { first: 1024, last: 65535 });
  for (const bad of ['40100', '40100-40100', '40109-40100', '1023-1030', '65535-65536', '040100-40109', '40100-40109-40110', '40100:40109', '40100,40101', 'a-b', '-40100', '40100.5-40109', '99999-100000'])
    assert.throws(() => localP2pPorts(bad), /EUFY_LOCAL_P2P_PORTS/, bad);
});
test('the local P2P ports notice names the range and is absent without one (#323)', () => {
  assert.equal(localP2pPortsNotice(undefined), undefined);
  assert.match(localP2pPortsNotice({ first: 40100, last: 40109 })!, /^Eufy local P2P ports: 40100-40109\. /);
});
for (const ports of [undefined, { first: 40100, last: 40109 }])
  test(`the local P2P ports ${ports ? 'reach' : 'stay unset in'} the client (#323)`, async () => {
    const f = fixture(undefined, undefined, undefined, undefined, undefined, ports);
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.deepEqual(f.options[0]?.localP2pPorts, ports);
      assert.equal('localP2pPorts' in f.options[0]!, ports !== undefined);
    } finally {
      await f.backend.close();
    }
  });
test('EUFY_EXPERIMENTAL_STANDALONE accepts only true or false and defaults to off', () => {
  assert.equal(experimentalStandalone(undefined), false);
  assert.equal(experimentalStandalone(''), false);
  assert.equal(experimentalStandalone('false'), false);
  assert.equal(experimentalStandalone(' true '), true);
  for (const bad of ['TRUE', 'yes', '1', 'on', 'truee'])
    assert.throws(() => experimentalStandalone(bad), /EUFY_EXPERIMENTAL_STANDALONE/, bad);
});
for (const enabled of [undefined, false, true])
  test(`the experimentalStandalone option ${enabled ? 'reaches' : 'stays off in'} the client (${enabled})`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.equal(f.options[0]?.experimentalStandalone, enabled === true);
      assert.equal(f.backend.experimentalStandalone, enabled === true);
      // The report states the option the library received (#154).
      const summary = f.backend.supportReport().last_discovery[0]!;
      assert.equal(summary.event, 'summary');
      assert.equal(summary.experimental_standalone, enabled === true);
      // The default inventory has no standalone row.
      assert.deepEqual(events, []);
    } finally {
      await f.backend.close();
    }
  });
test('an opted-in standalone camera connects once at discovery and never becomes a HomeBase', async () => {
  const f = fixture(undefined, undefined, true);
  const connected: string[] = [];
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string, value?: any) => {
    connected.push(id);
    if (id === 'WALL') {
      value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: false });
      value?.onProgress?.({ stage: 'encryption_ready', elapsedMs: 900 });
      value?.onLookup?.({ rounds: 1, broadcastTargets: 1, broadcastEnabled: true, sendErrors: 0, datagrams: 1, otherHeaders: 0, ownReplies: 1, ownRound: 0, accountReplies: 0, foreignReplies: 0, nearReplies: 0, inventoryReply: 'none' });
      // Like the library, the session reports itself before the connect resolves.
      const session = { id: 'WALL', connected: true, guardMode: null, currentMode: null, alarm: false, alarmDelay: 0, armDelay: 0, commandEncryption: 'lan-derived' as const };
      f.client.emit('station', session);
      return session;
    }
    return connect();
  };
  f.client.discoverDevices = async () => standaloneInventory(true);
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(connected, ['BASE', 'WALL']);
    const report = f.backend.supportReport();
    const row = report.last_discovery.find((r) => r.event === 'device' && r.model === 'T84A1')!;
    assert.equal(row.relationship, 'standalone');
    assert.equal(row.relationship_transport, 'experimental');
    assert.equal(row.relationship_reason, null);
    assert.equal(row.owner_status, 'connected');
    assert.equal(row.owner_connected, true);
    assert.equal(row.station_status, 'not_applicable');
    assert.deepEqual(row.descriptor, { did: true, license: true, admin_user: true, lan_address: false });
    const events = report.recent_events.filter((r) => r.event === 'station_connection' && r.model === 'T84A1');
    // The session's own connected observation comes first. The connect record
    // that follows carries the lookup of that attempt (#152).
    assert.deepEqual(
      events.map((r) => [r.phase, r.status, r.stage, r.lookup_rounds, r.lookup_own_replies, r.lookup_own_round, r.lookup_inventory_reply]),
      [
        ['observation', 'connected', undefined, undefined, undefined, undefined, undefined],
        ['connect', 'connected', undefined, 1, 1, 0, 'none'],
      ],
    );
    assert.equal((f.backend as any).stationStates.has('WALL'), false);
    // Its session is no HomeBase: no alarm entity and no idle reconnect.
    f.client.emit('station', { id: 'WALL', connected: false });
    assert.deepEqual(
      f.backend.stations.inventory().map((station) => station.serial),
      ['BASE'],
    );
    assert.equal((f.backend as any).stationStates.has('WALL'), false);
    assert.equal(f.backend.inventory().find((camera) => camera.serial === 'WALL')?.model, 'T84A1');
    assert.doesNotMatch(JSON.stringify(report), /WALL|BASE|CAM|Wall light/);
  } finally {
    await f.backend.close();
  }
});
test('a failed standalone connect records its stage and leaves the HomeBase connected', async () => {
  const f = fixture(undefined, undefined, true);
  const faults: string[] = [];
  f.backend.on('backend_fault', (code) => faults.push(code));
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string, value?: any) => {
    if (id !== 'WALL') return connect();
    value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    throw new EufyError('device_request_timeout');
  };
  f.client.discoverDevices = async () => standaloneInventory(true);
  try {
    assert.deepEqual(await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' }), { state: 'connected' });
    const report = f.backend.supportReport();
    const failure = report.recent_events.find((r) => r.event === 'station_connection' && r.status === 'error')!;
    assert.equal(failure.model, 'T84A1');
    assert.equal(failure.stage, 'lookup');
    assert.equal(failure.inventory_address, true);
    assert.equal(failure.reason, 'device_request_timeout');
    const row = report.last_discovery.find((r) => r.event === 'device' && r.model === 'T84A1')!;
    assert.equal(row.owner_status, 'error');
    assert.equal(row.owner_connected, null);
    assert.ok(faults.includes('device_request_timeout'));
    assert.equal(f.backend.stations.inventory()[0]?.connected, true);
  } finally {
    await f.backend.close();
  }
});
// Issue #175: the client refuses recordings on an experimental standalone owner
// with standalone_recordings_unverified. Its snapshot and live stay available.
test('standalone_recordings_unverified refuses every recording operation before the client and keeps live (#175)', async () => {
  const f = fixture(undefined, undefined, true);
  f.client.discoverDevices = async () => standaloneInventory(true);
  const homebase = f.client.getCameraCapabilities;
  const allowed = { available: true, status: 'experimental' as const, reason: null as string | null };
  const refused = { available: false, status: 'unsupported' as const, reason: 'standalone_recordings_unverified' };
  f.client.getCameraCapabilities = async (id: string) =>
    id === 'WALL' ? { snapshot: { ...allowed }, live: { ...allowed }, recordings: { ...refused } } : homebase(id);
  const call = (name: string) => async () => {
    f.calls.push(name);
    return { complete: true, returned: 0, recordings: [] };
  };
  Object.assign(f.client, {
    listRecordings: call('listRecordings'),
    recordingCalendar: call('recordingCalendar'),
    recordingThumbnail: call('recordingThumbnail'),
    downloadRecording: call('downloadRecording'),
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.inventory().find((camera) => camera.serial === 'WALL')?.capabilities?.recordings, refused);
    const row = f.backend.supportReport().last_discovery.find((r) => r.event === 'device' && r.model === 'T84A1')!;
    assert.deepEqual((row.media as Record<string, unknown>).recordings, refused);
    assert.equal(f.backend.canStartLive('WALL'), true);
    const abort = new AbortController();
    for (const operation of [
      () => f.backend.recordings.list('WALL', '2026-10-16', abort.signal),
      () => f.backend.recordings.calendar(['WALL'], '2026-10', abort.signal),
      () => f.backend.recordings.thumbnail('WALL', 'missing', abort.signal),
      () => f.backend.recordings.video('WALL', 'missing', abort.signal, async () => {}),
    ])
      await assert.rejects(operation(), { code: 'capability_unavailable', status: 503 });
    assert.deepEqual(f.calls, []);
    assert.equal(f.backend.recordings.metrics.queries, 0);
    assert.equal(f.backend.recordings.metrics.downloads, 0);
    assert.deepEqual(f.backend.supportReport().recent_events.filter((r) => r.event === 'recording_query'), []);
    // The HomeBase camera of the same account still reaches the client.
    await f.backend.recordings.list('CAM', '2026-10-16', abort.signal);
    assert.deepEqual(f.calls, ['listRecordings']);
  } finally {
    await f.backend.close();
  }
});
// What client 0.30.0 reports through onLookup when an attempt's lookup ends (#152).
const lookupSeen = {
  rounds: 3, broadcastTargets: 2, broadcastEnabled: true, sendErrors: 0, datagrams: 0, otherHeaders: 0,
  ownReplies: 0, accountReplies: 0, foreignReplies: 0, nearReplies: 0, inventoryReply: 'none' as const,
  inventoryAddressOnSubnet: true, inventoryAddressShared: false,
};
test('discovery connects pass onLookup, and each lookup reaches the log line and the bridge download (#152)', async t => {
  const {Eufy}=await import('../src/eufy.js');
  const {logDiscoveryDiagnostic}=await import('../src/backend-log.js');
  const f = fixture(undefined, undefined, true);
  const options = new Map<string, any>();
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string, value?: any) => {
    options.set(id, value);
    value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    if (id === 'BASE') {
      value?.onLookup?.({ ...lookupSeen, rounds: 1, broadcastTargets: 0, datagrams: 1, ownReplies: 1, ownRound: 0, inventoryReply: 'own' });
      return connect();
    }
    // A reply from another device in the account, and none from the camera itself.
    value?.onLookup?.({ ...lookupSeen, datagrams: 2, accountReplies: 2, inventoryAddressShared: true, did: 'PRIVATE_DID', address: '192.0.2.7' });
    throw new EufyError('device_request_timeout');
  };
  f.client.discoverDevices = async () => standaloneInventory(true);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  const output = t.mock.method(console, 'info', () => {});
  bridge.on('discovery_diagnostic', logDiscoveryDiagnostic);
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    for (const id of ['BASE', 'WALL']) {
      assert.equal(typeof options.get(id)?.onProgress, 'function', id);
      assert.equal(typeof options.get(id)?.onLookup, 'function', id);
    }
    const download = bridge.supportReport().recent_events.filter((r) => r.event === 'station_connection');
    // The HomeBase's connect is reported by the refresh_state record that follows it.
    const base = download.find((r) => r.model === 'T8030')!;
    assert.deepEqual([base.phase, base.status, base.stage], ['refresh_state', 'connected', undefined]);
    assert.deepEqual([base.lookup_rounds, base.lookup_own_replies, base.lookup_own_round, base.lookup_inventory_reply], [1, 1, 0, 'own']);
    const wall = download.find((r) => r.model === 'T84A1')!;
    assert.deepEqual([wall.phase, wall.status, wall.stage, wall.inventory_address], ['connect', 'error', 'lookup', true]);
    assert.deepEqual(
      [wall.lookup_rounds, wall.lookup_datagrams, wall.lookup_account_replies, wall.lookup_inventory_reply, wall.inventory_address_shared],
      [3, 2, 2, 'none', true],
    );
    // The Eufy discovery: log lines carry the same records.
    const logged = output.mock.calls
      .filter((call) => call.arguments[0] === 'Eufy discovery:')
      .map((call) => JSON.parse(call.arguments[1] as string))
      .filter((r) => r.event === 'station_connection');
    assert.deepEqual(logged, download);
    assert.doesNotMatch(JSON.stringify(bridge.supportReport()) + JSON.stringify(output.mock.calls), /PRIVATE|192\.0\.2\.7|WALL|BASE|CAM/);
  } finally {
    await bridge.close();
  }
});
test('a standalone connect that stops at session_open reports its key setup in the log line and the download (#142)', async t => {
  const {Eufy}=await import('../src/eufy.js');
  const {logDiscoveryDiagnostic}=await import('../src/backend-log.js');
  const f = fixture(undefined, undefined, true);
  const options = new Map<string, any>();
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string, value?: any) => {
    options.set(id, value);
    if (id === 'BASE') return connect();
    value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    value?.onProgress?.({ stage: 'station_found', elapsedMs: 120 });
    value?.onProgress?.({ stage: 'session_open', elapsedMs: 180 });
    value?.onLookup?.({ ...lookupSeen, rounds: 1, datagrams: 1, ownReplies: 1, ownRound: 0, inventoryReply: 'own' });
    value?.onKeySetup?.({
      requestSends: 199, requestAcknowledged: false, resultWaitExpired: false, answers: 0,
      dataDatagrams: 0, otherMessages: 0, heartbeats: 4, ended: false, key: 'PRIVATE_KEY',
    });
    throw new EufyError('device_request_timeout');
  };
  f.client.discoverDevices = async () => standaloneInventory(true);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  const output = t.mock.method(console, 'info', () => {});
  bridge.on('discovery_diagnostic', logDiscoveryDiagnostic);
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    for (const id of ['BASE', 'WALL']) assert.equal(typeof options.get(id)?.onKeySetup, 'function', id);
    const download = bridge.supportReport().recent_events.filter((r) => r.event === 'station_connection');
    const wall = download.find((r) => r.model === 'T84A1')!;
    assert.deepEqual([wall.phase, wall.status, wall.stage, wall.reason], ['connect', 'error', 'session_open', 'device_request_timeout']);
    assert.deepEqual(
      [wall.session_open_ms, wall.key_request_sends, wall.key_request_acknowledged, wall.key_result_wait_expired,
        wall.key_answers, wall.key_data_datagrams, wall.key_other_messages, wall.key_heartbeats, wall.key_ended],
      [180, 199, false, false, 0, 0, 0, 4, false],
    );
    const logged = output.mock.calls
      .filter((call) => call.arguments[0] === 'Eufy discovery:')
      .map((call) => JSON.parse(call.arguments[1] as string))
      .filter((r) => r.event === 'station_connection');
    assert.deepEqual(logged, download);
    assert.doesNotMatch(JSON.stringify(bridge.supportReport()) + JSON.stringify(output.mock.calls), /PRIVATE|WALL|BASE/);
  } finally {
    await bridge.close();
  }
});
test('the idle reconnect of a HomeBase records its lookup like a discovery connect (#152)', async () => {
  const f = fixture();
  const connect = f.client.connectStation;
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    let options: any;
    f.client.connectStation = async (_id: string, value?: any) => {
      options = value;
      value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
      value?.onLookup?.({ ...lookupSeen, rounds: 0, broadcastEnabled: false });
      value?.onKeySetup?.({
        requestSends: 0, requestAcknowledged: false, resultWaitExpired: false, answers: 0,
        dataDatagrams: 0, otherMessages: 0, heartbeats: 0, ended: false,
      });
      throw new EufyError('device_request_timeout');
    };
    f.client.emit('station', { id: 'BASE', connected: false });
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.equal(typeof options?.onLookup, 'function');
    assert.equal(typeof options?.onKeySetup, 'function');
    const failure = f.backend.supportReport().recent_events.filter((r) => r.event === 'station_connection').at(-1)!;
    assert.deepEqual([failure.phase, failure.status, failure.stage], ['connect', 'error', 'lookup']);
    assert.deepEqual([failure.lookup_rounds, failure.lookup_broadcast_enabled], [0, false]);
    assert.deepEqual([failure.key_request_sends, failure.key_request_acknowledged], [0, false]);
    // A successful idle reconnect reports its lookup on the refresh_state record.
    f.client.connectStation = async (_id: string, value?: any) => {
      value?.onLookup?.({ ...lookupSeen, rounds: 1, datagrams: 1, ownReplies: 1, ownRound: 0, inventoryReply: 'own' });
      return connect();
    };
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    const restored = f.backend.supportReport().recent_events.filter((r) => r.event === 'station_connection').at(-1)!;
    assert.deepEqual([restored.phase, restored.status, restored.stage], ['refresh_state', 'connected', undefined]);
    assert.deepEqual([restored.lookup_rounds, restored.lookup_own_replies, restored.lookup_inventory_reply], [1, 1, 'own']);
    // A refresh_state failure after a successful idle connect carries that connect's lookup.
    const refreshState = f.client.refreshStationState;
    f.client.refreshStationState = async () => { throw new EufyError('device_request_timeout'); };
    f.client.emit('station', { id: 'BASE', connected: false });
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    f.client.refreshStationState = refreshState;
    const refreshFailure = f.backend.supportReport().recent_events.filter((r) => r.event === 'station_connection').at(-1)!;
    assert.deepEqual([refreshFailure.phase, refreshFailure.status, refreshFailure.stage], ['refresh_state', 'error', undefined]);
    assert.deepEqual([refreshFailure.lookup_rounds, refreshFailure.lookup_own_replies, refreshFailure.lookup_inventory_reply], [1, 1, 'own']);
  } finally {
    await f.backend.close();
  }
});
test('a HomeBase refresh_state failure carries the lookup of the connect before it (#152)', async () => {
  const f = fixture();
  const connect = f.client.connectStation;
  f.client.connectStation = async (_id: string, value?: any) => {
    value?.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    value?.onLookup?.({ ...lookupSeen, rounds: 1, datagrams: 1, ownReplies: 1, ownRound: 0, inventoryReply: 'own' });
    return connect();
  };
  f.client.refreshStationState = async () => { throw new EufyError('device_request_timeout'); };
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const failure = f.backend.supportReport().recent_events.find((r) => r.event === 'station_connection' && r.status === 'error')!;
    assert.deepEqual([failure.phase, failure.status, failure.stage], ['refresh_state', 'error', undefined]);
    assert.deepEqual([failure.lookup_rounds, failure.lookup_own_replies, failure.lookup_inventory_reply], [1, 1, 'own']);
  } finally {
    await f.backend.close();
  }
});

test('an unverified standalone camera is never connected and reports its descriptor', async () => {
  const f = fixture();
  const events: unknown[] = [];
  f.backend.on('standalone_not_admitted', (model) => events.push(model));
  const connected: string[] = [];
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string) => {
    connected.push(id);
    return connect();
  };
  f.client.discoverDevices = async () => standaloneInventory(false);
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(connected, ['BASE']);
    const row = f.backend.supportReport().last_discovery.find((r) => r.event === 'device' && r.model === 'T84A1')!;
    assert.equal(row.relationship_reason, 'standalone_transport_unverified');
    assert.equal(row.relationship_transport, null);
    assert.equal(row.owner_status, 'not_applicable');
    assert.equal(row.owner_connected, null);
    assert.deepEqual(row.descriptor, { did: true, license: true, admin_user: true, lan_address: false });
    // With the option off the row says nothing about admission (#154).
    assert.equal(f.backend.supportReport().last_discovery[0]!.experimental_standalone, false);
    assert.deepEqual(events, []);
  } finally {
    await f.backend.close();
  }
});

// A standalone camera row with a complete descriptor and an empty or self parent.
function rawStandalone(id: string, parent: string, model: string, type: number, firmware: string, address: string) {
  return {
    category: 'eufy_security',
    device_sn: id,
    parent_sn: parent,
    device_model: model,
    device_type: type,
    device_name: 'PRIVATE_NAME',
    main_sw_version: firmware,
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: address }],
  };
}

// The T8410 rows mirror ha-eufy-cam#152, the T8410C row #168 and the T8424 row
// keesmod/eufy-mega-client#142: standalone cameras without a HomeBase. The T8400
// row is synthetic, after the request in #352, which gave no inventory row.
for (const enabled of [true, false])
  test(`raw standalone T84A1, T8410, T8410C, T8424 and T8400 rows through the shipped client ${enabled ? 'each connect and report presence only' : 'stay unverified'}`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    const connected: string[] = [];
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string) => {
      connected.push(id);
      return connect();
    };
    const rows = [
      { category: 'eufy_security', device_sn: 'BASE', parent_sn: '', device_model: 'T8030', device_type: 18, device_name: 'PRIVATE_NAME', main_sw_version: '3.8.7.4', p2p_did: 'PRIVATE_DID', member: { admin_user_id: 'PRIVATE_ADMIN' } },
      { category: 'eufy_security', device_sn: 'CAM', parent_sn: 'BASE', device_model: 'T8161', device_type: 23, device_name: 'PRIVATE_NAME' },
      rawStandalone('WALL', '', 'T84A1', 151, '1.1.0.4', '192.168.1.40'),
      rawStandalone('PAN_A', '', 'T8410', 31, '2.3.2.4', '192.168.1.41'),
      rawStandalone('PAN_B', 'PAN_B', 'T8410', 31, '2.3.1.6', '192.168.1.42'),
      rawStandalone('PAN_C', '', 'T8410C', 31, '3.3.4.4', '192.168.1.43'),
      rawStandalone('FLOOD', '', 'T8424', 39, '2.1.1.5', '192.168.1.44'),
      rawStandalone('INDOOR', '', 'T8400', 30, '2.1.6.4', '192.168.1.45'),
    ];
    // The installed library's discovery, with only the cloud boundary synthetic.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      experimentalStandalone: enabled,
      cloud: { call: async () => ({ devices: rows }) },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    try {
      assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
      assert.deepEqual([...connected].sort(), enabled ? ['BASE', 'FLOOD', 'INDOOR', 'PAN_A', 'PAN_B', 'PAN_C', 'WALL'] : ['BASE']);
      const report = f.backend.supportReport();
      const wall = report.last_discovery.filter((r) => r.event === 'device' && r.model === 'T84A1');
      const pans = report.last_discovery.filter((r) => r.event === 'device' && r.model === 'T8410');
      assert.equal(wall.length, 1);
      assert.equal(pans.length, 2);
      assert.deepEqual(pans.map((r) => r.firmware).sort(), ['2.3.1.6', '2.3.2.4']);
      const pansC = report.last_discovery.filter((r) => r.event === 'device' && r.model === 'T8410C');
      assert.equal(pansC.length, 1);
      assert.equal(pansC[0]!.firmware, '3.3.4.4');
      const flood = report.last_discovery.filter((r) => r.event === 'device' && r.model === 'T8424');
      assert.equal(flood.length, 1);
      assert.equal(flood[0]!.firmware, '2.1.1.5');
      const indoor = report.last_discovery.filter((r) => r.event === 'device' && r.model === 'T8400');
      assert.equal(indoor.length, 1);
      assert.equal(indoor[0]!.firmware, '2.1.6.4');
      for (const row of [...wall, ...pans, ...pansC, ...flood, ...indoor]) {
        assert.equal(row.relationship_transport, enabled ? 'experimental' : null);
        assert.equal(row.relationship_reason, enabled ? null : 'standalone_transport_unverified');
        assert.equal(row.owner_status, enabled ? 'connected' : 'not_applicable');
        assert.deepEqual(row.descriptor, { did: true, license: true, admin_user: true, lan_address: true });
      }
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.4[0-5]|WALL|BASE|PAN_|FLOOD|INDOOR/);
      // Admitted models are never named, and with the option off nothing is (#154).
      assert.deepEqual(events, []);
      assert.equal(report.last_discovery[0]!.experimental_standalone, enabled);
    } finally {
      await f.backend.close();
    }
  });

// #149, #168: raw rows go through the installed client, so a pin without the T8160-C
// and T8410C admissions, or without the standalone T8410C route, fails here even when
// its version string matches the notes.
for (const enabled of [true, false])
  test(`raw T8160-C, T8410C and T8410 rows through the shipped client with the opt-in ${enabled ? 'on' : 'off'} (#149, #152, #168)`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const faults: unknown[][] = [];
    f.backend.on('backend_fault', (...args) => faults.push(args));
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    const connected: string[] = [];
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string) => {
      connected.push(id);
      return connect();
    };
    const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
      category: 'eufy_security',
      device_sn,
      parent_sn,
      device_model,
      device_type,
      main_sw_version,
      device_name: 'PRIVATE_NAME',
      p2p_did: 'PRIVATE_DID',
      p2p_license: 'PRIVATE_LICENSE',
      member: { admin_user_id: 'PRIVATE_ADMIN' },
      params: [{ param_type: 1176, param_value: '192.168.1.42' }],
    });
    const rows = [
      row('BASE', '', 'T8030', 18, '3.8.7.4'),
      row('H3_EUFYCAM', 'BASE', 'T8160-C', 19, '1.5.8.6'),
      row('H3_INDOOR', 'BASE', 'T8410C', 31, '3.3.4.4'),
      row('SOLO_C', '', 'T8410C', 31, '3.3.4.4'),
      row('SOLO', 'SOLO', 'T8410', 31, '2.3.2.4'),
    ];
    // The installed library's discovery, with only the cloud boundary synthetic.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      experimentalStandalone: enabled,
      cloud: { call: async () => ({ devices: rows }) },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    const unverified = ['standalone', 'standalone_transport_unverified', null, 'not_applicable'];
    try {
      assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
      assert.deepEqual([...connected].sort(), enabled ? ['BASE', 'SOLO', 'SOLO_C'] : ['BASE']);
      // Without the opt-in the standalone T8410C and T8410 stay unverified. With it both connect.
      assert.deepEqual(faults, enabled ? [] : [['standalone_transport_unverified']]);
      // The client admits both, so neither is named as not admitted (#154, #168).
      assert.deepEqual(events, []);
      const report = f.backend.supportReport();
      assert.equal(report.last_discovery[0]!.experimental_standalone, enabled);
      const cameras = report.last_discovery
        .filter((r) => r.event === 'device' && r.model !== 'T8030')
        .map((r) => [r.model, r.relationship, r.relationship_reason, r.relationship_transport, r.owner_status]);
      const standalone = enabled ? ['standalone', null, 'experimental', 'connected'] : unverified;
      assert.deepEqual(cameras, [
        ['T8160-C', 'station', null, null, 'connected'],
        ['T8410C', 'station', null, null, 'connected'],
        // A standalone T8410C takes the experimental route like the T8410 (#168).
        ['T8410C', ...standalone],
        ['T8410', ...standalone],
      ]);
      assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8160-C', 'T8410C', 'T8410C', 'T8410']);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_|SOLO/);
    } finally {
      await f.backend.close();
    }
  });

// #236: a raw T8142-Z row goes through the installed client, so a pin without the
// T8142-Z admission fails here even when its version string matches the notes.
test('raw T8142-Z rows through the shipped client become HomeBase 3 cameras (#236)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.7.4'),
    row('H3_PRO_A', 'BASE', 'T8142-Z', 15, '3.3.8'),
    row('H3_PRO_B', 'BASE', 'T8142-Z', 15, '3.3.8'),
    row('H3_OTHER', 'BASE', 'T8142-V', 15, '3.3.8'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. Another suffix keeps its logged rejection.
    assert.deepEqual(faults, [['unsupported_device', 'device_model=T8142-V device_type=15']]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [
      ['T8142-Z', 'station', null, 'connected'],
      ['T8142-Z', 'station', null, 'connected'],
    ]);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8142-Z', 'T8142-Z']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #315: a raw T8142-R row goes through the installed client, so a pin without the
// T8142-R admission fails here even when its version string matches the notes.
test('a raw T8142-R row through the shipped client becomes a HomeBase 3 camera (#315)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  // The reported mix: a T8142-R next to a T8142-Z on the same HomeBase 3.
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.8.0'),
    row('H3_PRO_R', 'BASE', 'T8142-R', 15, '3.0.5.7'),
    row('H3_PRO_Z', 'BASE', 'T8142-Z', 15, '3.3.8'),
    row('H3_NO_HYPHEN', 'BASE', 'T8142R', 15, '3.0.5.7'),
    row('H3_OTHER_TYPE', 'BASE', 'T8142-R', 14, '3.0.5.7'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. The form without a hyphen and another type keep their logged rejection.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8142R device_type=15'],
      ['unsupported_device', 'device_model=T8142-R device_type=14'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [
      ['T8142-R', 'station', null, 'connected'],
      ['T8142-Z', 'station', null, 'connected'],
    ]);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8142-R', 'T8142-Z']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #319: a raw T8419 row goes through the installed client, so a pin without the
// T8419 admission fails here even when its version string matches the notes.
for (const enabled of [false, true])
  test(`raw T8419 rows through the shipped client with the opt-in ${enabled ? 'on' : 'off'} (#319)`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const faults: unknown[][] = [];
    f.backend.on('backend_fault', (...args) => faults.push(args));
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    const connected: string[] = [];
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string) => {
      connected.push(id);
      return connect();
    };
    const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
      category: 'eufy_security',
      device_sn,
      parent_sn,
      device_model,
      device_type,
      main_sw_version,
      device_name: 'PRIVATE_NAME',
      p2p_did: 'PRIVATE_DID',
      p2p_license: 'PRIVATE_LICENSE',
      member: { admin_user_id: 'PRIVATE_ADMIN' },
      params: [{ param_type: 1176, param_value: '192.168.1.42' }],
    });
    // The reported mix: a T8419 that is its own parent next to an unrelated T8030,
    // plus a synthetic T8419 under that HomeBase 3 and two wrong pairs.
    const rows = [
      row('BASE', '', 'T8030', 18, '3.8.9.4'),
      row('SOLO', 'SOLO', 'T8419', 10009, '4.0.9.4'),
      row('H3_C210', 'BASE', 'T8419', 10009, '4.0.9.4'),
      row('H3_N', 'BASE', 'T8419N', 10011, '4.0.9.4'),
      row('H3_OTHER_TYPE', 'BASE', 'T8419', 10011, '4.0.9.4'),
    ];
    // The installed library's discovery, with only the cloud boundary synthetic.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      experimentalStandalone: enabled,
      cloud: { call: async () => ({ devices: rows }) },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    const unverified = ['standalone', 'standalone_transport_unverified', null, 'not_applicable'];
    try {
      assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
      // Only the standalone T8419 with the opt-in opens its own session.
      assert.deepEqual([...connected].sort(), enabled ? ['BASE', 'SOLO'] : ['BASE']);
      // In inventory order: without the opt-in the standalone T8419 stays unverified, and the
      // wrong pairs keep their logged rejection.
      assert.deepEqual(faults, [
        ...(enabled ? [] : [['standalone_transport_unverified']]),
        ['unsupported_device', 'device_model=T8419N device_type=10011'],
        ['unsupported_device', 'device_model=T8419 device_type=10011'],
      ]);
      // The client admits the standalone T8419, so it is not named as not admitted.
      assert.deepEqual(events, []);
      const report = f.backend.supportReport();
      assert.equal(report.last_discovery[0]!.experimental_standalone, enabled);
      const cameras = report.last_discovery
        .filter((r) => r.event === 'device' && r.model !== 'T8030')
        .map((r) => [r.model, r.relationship, r.relationship_reason, r.relationship_transport, r.owner_status]);
      assert.deepEqual(cameras, [
        ['T8419', ...(enabled ? ['standalone', null, 'experimental', 'connected'] : unverified)],
        ['T8419', 'station', null, null, 'connected'],
      ]);
      assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8419', 'T8419']);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_|SOLO/);
    } finally {
      await f.backend.close();
    }
  });

// #403: raw T8W11C rows go through the installed client, so a pin without the
// T8W11C admission fails here even when its version string matches the notes.
for (const enabled of [false, true])
  test(`raw T8W11C rows through the shipped client with the opt-in ${enabled ? 'on' : 'off'} (#403)`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const faults: unknown[][] = [];
    f.backend.on('backend_fault', (...args) => faults.push(args));
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    const connected: string[] = [];
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string) => {
      connected.push(id);
      return connect();
    };
    const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
      category: 'eufy_security',
      device_sn,
      parent_sn,
      device_model,
      device_type,
      main_sw_version,
      device_name: 'PRIVATE_NAME',
      p2p_did: 'PRIVATE_DID',
      p2p_license: 'PRIVATE_LICENSE',
      member: { admin_user_id: 'PRIVATE_ADMIN' },
      params: [{ param_type: 1176, param_value: '192.168.1.42' }],
    });
    // The reported HomeBase 3 and camera firmware, both public C220 types under it, a
    // standalone C220 as in the public type 10008 report, and two wrong pairs.
    const rows = [
      row('BASE', '', 'T8030', 18, '3.8.8.0'),
      row('SOLO', 'SOLO', 'T8W11C', 10008, '4.0.9.4'),
      row('H3_C220', 'BASE', 'T8W11C', 10010, '2.2.1.7'),
      row('H3_C220_10008', 'BASE', 'T8W11C', 10008, '2.2.1.7'),
      row('H3_V3', 'BASE', 'T8W11C', 10011, '2.2.1.7'),
      row('H3_P', 'BASE', 'T8W11P', 10010, '2.2.1.7'),
    ];
    // The installed library's discovery, with only the cloud boundary synthetic.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      experimentalStandalone: enabled,
      cloud: { call: async () => ({ devices: rows }) },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    const unverified = ['standalone', 'standalone_transport_unverified', null, 'not_applicable'];
    try {
      assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
      // Only the standalone T8W11C with the opt-in opens its own session.
      assert.deepEqual([...connected].sort(), enabled ? ['BASE', 'SOLO'] : ['BASE']);
      // In inventory order: without the opt-in the standalone T8W11C stays unverified, and the
      // wrong pairs keep their logged rejection.
      assert.deepEqual(faults, [
        ...(enabled ? [] : [['standalone_transport_unverified']]),
        ['unsupported_device', 'device_model=T8W11C device_type=10011'],
        ['unsupported_device', 'device_model=T8W11P device_type=10010'],
      ]);
      // The client admits the standalone T8W11C, so it is not named as not admitted.
      assert.deepEqual(events, []);
      const report = f.backend.supportReport();
      assert.equal(report.last_discovery[0]!.experimental_standalone, enabled);
      const cameras = report.last_discovery
        .filter((r) => r.event === 'device' && r.model !== 'T8030')
        .map((r) => [r.model, r.relationship, r.relationship_reason, r.relationship_transport, r.owner_status]);
      assert.deepEqual(cameras, [
        ['T8W11C', ...(enabled ? ['standalone', null, 'experimental', 'connected'] : unverified)],
        ['T8W11C', 'station', null, null, 'connected'],
        ['T8W11C', 'station', null, null, 'connected'],
      ]);
      assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8W11C', 'T8W11C', 'T8W11C']);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_|SOLO/);
    } finally {
      await f.backend.close();
    }
  });

// #327: raw T8140-Z rows go through the installed client, so a pin without the
// T8140-Z admission fails here even when its version string matches the notes.
test('raw T8140-Z rows through the shipped client become HomeBase 3 cameras (#327)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  // The reported pair: two T8140-Z on one HomeBase 3, which were its only cameras.
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.9.4'),
    row('H3_PRO_1', 'BASE', 'T8140-Z', 14, '4.6.9'),
    row('H3_PRO_2', 'BASE', 'T8140-Z', 14, '4.6.9'),
    row('H3_NO_HYPHEN', 'BASE', 'T8140Z', 14, '4.6.9'),
    row('H3_OTHER_TYPE', 'BASE', 'T8140-Z', 15, '4.6.9'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. The form without a hyphen and another type keep their logged rejection.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8140Z device_type=14'],
      ['unsupported_device', 'device_model=T8140-Z device_type=15'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [
      ['T8140-Z', 'station', null, 'connected'],
      ['T8140-Z', 'station', null, 'connected'],
    ]);
    assert.equal(report.last_discovery.find((r) => r.event === 'summary')?.outcome, 'accepted');
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8140-Z', 'T8140-Z']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #352: a raw T8114-Z row goes through the installed client, so a pin without the
// T8114-Z admission fails here even when its version string matches the notes.
test('a raw T8114-Z row through the shipped client becomes a HomeBase 3 camera (#352)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  // The reported pair on a HomeBase 3. The report gives no firmware, so both versions are synthetic.
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.6.0'),
    row('H3_CAM', 'BASE', 'T8114-Z', 9, '1.2.3'),
    row('H3_NO_HYPHEN', 'BASE', 'T8114Z', 9, '1.2.3'),
    row('H3_OTHER_TYPE', 'BASE', 'T8114-Z', 8, '1.2.3'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. The form without a hyphen and another type keep their logged rejection.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8114Z device_type=9'],
      ['unsupported_device', 'device_model=T8114-Z device_type=8'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [['T8114-Z', 'station', null, 'connected']]);
    assert.equal(report.last_discovery.find((r) => r.event === 'summary')?.outcome, 'accepted');
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8114-Z']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #252: a raw T8215 row goes through the installed client, so a pin without the
// type 97 admission fails here even when its version string matches the notes.
test('a raw T8215 row through the shipped client becomes a HomeBase 3 camera (#252)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.8.0'),
    row('H3_S4', 'BASE', 'T8215', 97, '2.0.1.4'),
    row('H3_OTHER_TYPE', 'BASE', 'T8215', 96, '2.0.1.4'),
    row('H3_OTHER_MODEL', 'BASE', 'T8224', 97, '2.0.1.4'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. Another type or model keeps its logged rejection.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8215 device_type=96'],
      ['unsupported_device', 'device_model=T8224 device_type=97'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [['T8215', 'station', null, 'connected']]);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8215']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #283: a raw T8404 row goes through the installed client, so a pin without the
// type 314 admission fails here even when its version string matches the notes.
test('a raw T8404 row through the shipped client becomes a HomeBase 3 camera (#283)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number, main_sw_version: string) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version,
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  const rows = [
    row('BASE', '', 'T8030', 18, '3.8.8.0'),
    row('H3_E10', 'BASE', 'T8404', 314, '1.0.5.4'),
    row('H3_OTHER_TYPE', 'BASE', 'T8404', 313, '1.0.5.4'),
    row('H3_OTHER_MODEL', 'BASE', 'T8405', 314, '1.0.5.4'),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the exact pair is admitted. Another type or model keeps its logged rejection.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8404 device_type=313'],
      ['unsupported_device', 'device_model=T8405 device_type=314'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(cameras, [['T8404', 'station', null, 'connected']]);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8404']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_/);
  } finally {
    await f.backend.close();
  }
});

// Raw rows of unlisted models go through the installed client, so a pin without the
// variant admission fails here.
test('unlisted models of a known camera type become HomeBase 3 cameras and are named once', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  const variants: unknown[] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  f.backend.on('model_variant', (model) => variants.push(model));
  const BASE = 'T8030PRIVATE';
  const row = (device_sn: string, parent_sn: string, device_model: string, device_type: number) => ({
    category: 'eufy_security',
    device_sn,
    parent_sn,
    device_model,
    device_type,
    main_sw_version: '3.8.9.4',
    device_name: 'PRIVATE_NAME',
    p2p_did: 'PRIVATE_DID',
    p2p_license: 'PRIVATE_LICENSE',
    member: { admin_user_id: 'PRIVATE_ADMIN' },
    params: [{ param_type: 1176, param_value: '192.168.1.42' }],
  });
  const rows = [
    row(BASE, '', 'T8030', 18),
    row('H3_LISTED', BASE, 'T8142', 15),
    row('H3_VARIANT_A', BASE, 'T8142-X', 15),
    row('H3_VARIANT_B', BASE, 'T8142-X', 15),
    row('H3_DOORBELL', BASE, 'T8215-Z', 97),
    row('H3_UNKNOWN_TYPE', BASE, 'T8142-X', 9999),
    row('SOLO', '', 'T8142-X', 15),
  ];
  // The installed library's discovery, with only the cloud boundary synthetic.
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    assert.deepEqual(variants, ['T8142-X', 'T8215-Z']);
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8142-X device_type=9999'],
      ['unsupported_device', 'device_model=T8142-X device_type=15'],
    ]);
    const report = f.backend.supportReport();
    const cameras = report.last_discovery
      .filter((r) => r.event === 'device' && r.model !== 'T8030')
      .map((r) => [r.model, r.relationship, r.relationship_reason, r.owner_status]);
    assert.deepEqual(
      cameras,
      ['T8142', 'T8142-X', 'T8142-X', 'T8215-Z'].map((model) => [model, 'station', null, 'connected']),
    );
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8142', 'T8142-X', 'T8142-X', 'T8215-Z']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|H3_/);
  } finally {
    await f.backend.close();
  }
});

// #154: with the opt-in, each standalone row the installed client keeps at
// standalone_transport_unverified is named once per discovery by model code only.
for (const enabled of [true, false])
  test(`raw mixed standalone rows through the shipped client name only the rows the client did not admit, opt-in ${enabled ? 'on' : 'off'} (#154)`, async () => {
    const f = fixture(undefined, undefined, enabled);
    const events: unknown[] = [];
    f.backend.on('standalone_not_admitted', (model) => events.push(model));
    const connected: string[] = [];
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string) => {
      connected.push(id);
      return connect();
    };
    const rows = [
      { category: 'eufy_security', device_sn: 'BASE', parent_sn: '', device_model: 'T8030', device_type: 18, device_name: 'PRIVATE_NAME', main_sw_version: '3.8.7.4', p2p_did: 'PRIVATE_DID', member: { admin_user_id: 'PRIVATE_ADMIN' } },
      { category: 'eufy_security', device_sn: 'CAM', parent_sn: 'BASE', device_model: 'T8161', device_type: 23, device_name: 'PRIVATE_NAME' },
      rawStandalone('WALL', '', 'T84A1', 151, '1.1.0.4', '192.168.1.40'),
      rawStandalone('PAN', 'PAN', 'T8410', 31, '2.3.2.4', '192.168.1.41'),
      rawStandalone('SOLO_C', '', 'T8410C', 31, '3.3.4.4', '192.168.1.42'),
      // A model the client does not admit. Since #352 that is no longer the T8400.
      rawStandalone('INDOOR_A', '', 'T8401', 34, '2.1.6.4', '192.168.1.43'),
      rawStandalone('INDOOR_B', 'INDOOR_B', 'T8401', 34, '2.1.6.4', '192.168.1.44'),
      { category: 'eufy_security', device_sn: 'ORPHAN', parent_sn: 'MISSING', device_model: 'T8161', device_type: 23, device_name: 'PRIVATE_NAME' },
    ];
    // The installed library's discovery, with only the cloud boundary synthetic.
    const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
      experimentalStandalone: enabled,
      cloud: { call: async () => ({ devices: rows }) },
    }) as EufyMegaClient;
    f.client.discoverDevices = () => actual.discoverDevices();
    try {
      assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
      const notAdmitted = ['T8401', 'T8401'];
      assert.deepEqual(events, enabled ? notAdmitted : []);
      assert.deepEqual([...connected].sort(), enabled ? ['BASE', 'PAN', 'SOLO_C', 'WALL'] : ['BASE']);
      const report = f.backend.supportReport();
      assert.equal(report.last_discovery[0]!.experimental_standalone, enabled);
      const standalone = report.last_discovery
        .filter((r) => r.event === 'device' && ['T8410C', 'T8401'].includes(r.model as string))
        .map((r) => [r.model, r.relationship, r.relationship_reason, r.relationship_transport, r.owner_status]);
      const unverified = ['standalone', 'standalone_transport_unverified', null, 'not_applicable'];
      // Since #168 the standalone T8410C takes the experimental route with the opt-in.
      const t8410c = enabled ? ['standalone', null, 'experimental', 'connected'] : unverified;
      assert.deepEqual(standalone, [['T8410C', ...t8410c], ['T8401', ...unverified], ['T8401', ...unverified]]);
      const orphan = report.last_discovery.filter((r) => r.event === 'device' && r.relationship === 'unsupported');
      assert.deepEqual(orphan.map((r) => [r.model, r.relationship_reason]), [['T8161', 'unsupported_station']]);
      // A rediscovery after a reconnect names them again.
      await (f.backend as any).discover();
      assert.deepEqual(events, enabled ? [...notAdmitted, ...notAdmitted] : []);
      const ids = /PRIVATE|192\.168\.|BASE|CAM|WALL|PAN|SOLO_C|INDOOR_|ORPHAN|MISSING/;
      assert.doesNotMatch(JSON.stringify(events), ids);
      assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), ids);
    } finally {
      await f.backend.close();
    }
  });

test('hostile standalone rows are named only as unavailable, and only for a matching unadmitted device row (#154)', async () => {
  const f = fixture(undefined, undefined, true);
  const events: unknown[] = [];
  f.backend.on('standalone_not_admitted', (model) => events.push(model));
  const connected: string[] = [];
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string) => {
    connected.push(id);
    return connect();
  };
  const camera = (id: string, model: string): Device => ({ id, stationId: id, kind: 'camera', model, name: 'PRIVATE_NAME', hardware: '1', firmware: '1.0.0.0', battery: null });
  const descriptor = { did: true, license: true, adminUser: true, lanAddress: true };
  f.client.discoverDevices = async () => ({
    devices: [
      ...devices,
      camera('HOSTILE_A', 'T8400\nPRIVATE_TOKEN'),
      camera('HOSTILE_B', 'T8410PRIVATE0001'),
      camera('BOTH', 'T8410C'),
      camera('FUTURE', 'T8400'),
    ],
    relationships: [
      { deviceId: 'BASE', kind: 'station', ownerId: 'BASE' },
      { deviceId: 'CAM', kind: 'station', ownerId: 'BASE' },
      { deviceId: 'HOSTILE_A', kind: 'standalone', ownerId: 'HOSTILE_A', reason: 'standalone_transport_unverified', descriptor },
      { deviceId: 'HOSTILE_B', kind: 'standalone', ownerId: 'HOSTILE_B', reason: 'standalone_transport_unverified', descriptor },
      // A relationship without a device row is never named.
      { deviceId: 'GHOST', kind: 'standalone', ownerId: 'GHOST', reason: 'standalone_transport_unverified', descriptor },
      // The client's experimental transport wins over a reason, whatever the model.
      { deviceId: 'BOTH', kind: 'standalone', ownerId: 'BOTH', transport: 'experimental', reason: 'standalone_transport_unverified', descriptor } as unknown as DiscoveryResult['relationships'][number],
      // Only the exact standalone_transport_unverified reason is named, as in HA,
      // so a future client reason is never mislabelled as not admitted.
      { deviceId: 'FUTURE', kind: 'standalone', ownerId: 'FUTURE', reason: 'future_standalone_reason', descriptor } as unknown as DiscoveryResult['relationships'][number],
    ],
    issues: [],
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(events, ['unavailable', 'unavailable']);
    assert.deepEqual([...connected].sort(), ['BASE', 'BOTH']);
    for (const model of events) assert.doesNotMatch(String(model), /PRIVATE|\n/);
    assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|HOSTILE|GHOST|FUTURE/);
  } finally {
    await f.backend.close();
  }
});

test('only a boolean true option names unadmitted standalone rows (#154)', async () => {
  const f = fixture(undefined, undefined, 'true' as unknown as boolean);
  const events: unknown[] = [];
  f.backend.on('standalone_not_admitted', (model) => events.push(model));
  f.client.discoverDevices = async () => standaloneInventory(false);
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.equal(f.backend.supportReport().last_discovery[0]!.experimental_standalone, false);
    assert.deepEqual(events, []);
  } finally {
    await f.backend.close();
  }
});

test('an unadmitted standalone row is named before a failing migration baseline rejects login (#154)', async () => {
  const f = fixture(undefined, undefined, true);
  const order: unknown[] = [];
  f.backend.on('standalone_not_admitted', (model) => order.push(model));
  const expected = { version: 1, bridge_id: 'bridge-test', backend: 'legacy', cameras: ['CAM', 'MISSING'], stations: ['BASE'] };
  f.storage.read = async (name) => {
    if (name === 'migration-inventory.json') {
      order.push('baseline');
      return JSON.stringify(expected);
    }
    return name === 'bridge-id' ? 'bridge-test' : undefined;
  };
  const rows = [
    { category: 'eufy_security', device_sn: 'BASE', parent_sn: '', device_model: 'T8030', device_type: 18, device_name: 'PRIVATE_NAME' },
    { category: 'eufy_security', device_sn: 'CAM', parent_sn: 'BASE', device_model: 'T8161', device_type: 23, device_name: 'PRIVATE_NAME' },
    rawStandalone('SOLO', '', 'T8401', 34, '2.1.6.4', '192.168.1.42'),
  ];
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: true,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    await assert.rejects(f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' }), /expected_devices_missing/);
    assert.deepEqual(order, ['T8401', 'baseline']);
    const summary = f.backend.supportReport().last_discovery[0]!;
    assert.equal(summary.outcome, 'expected_devices_missing');
    assert.equal(summary.experimental_standalone, true);
    assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|192\.168\.|SOLO/);
  } finally {
    await f.backend.close();
  }
});

// Recording operation observations of client 0.30.1 reach a recording_query record (#152).
const silentPage = { command: 10006, limit: 100, elapsedMs: 15050, answered: false, ackCode: null, resultCode: null, rows: null };
const noRows = { own: 0, otherDevice: 0, stationMismatch: 0, invalidTime: 0, otherDay: 0, cipherId: 0 };
const observed = (change: Partial<RecordingObservation> = {}): RecordingObservation => ({
  operation: 'list', owner: 'standalone', sessionOpen: true, stage: 'query', code: null, remoteCode: null,
  elapsedMs: 15053, pages: [silentPage], historyPages: 0, unhandledReplies: 0, unhandledReason: null, unhandledResultCode: null,
  rowClasses: null, ...change,
});
const wallRecording = {
  id: 'PRIVATE_RECORDING', deviceId: 'WALL', stationId: 'WALL', start: '2026-10-15T10:00:00',
  end: '2026-10-15T10:00:10', bytes: 100, thumbnail: true,
};
type Operation = (options: RecordingOperationOptions) => Promise<unknown>;
/** An opted-in standalone T84A1 (WALL, ref 3) and a HomeBase (BASE, ref 1) with its camera. */
async function recordingBackend(operations: { list?: Operation; calendar?: Operation; thumbnail?: Operation; download?: Operation }) {
  const f = fixture(undefined, undefined, true);
  f.client.discoverDevices = async () => standaloneInventory(true);
  const options: RecordingOperationOptions[] = [];
  const call = (operation: Operation | undefined, value: unknown) => {
    const settings = value as RecordingOperationOptions;
    options.push(settings);
    return (operation ?? (async () => { throw new Error('unexpected call'); }))(settings);
  };
  Object.assign(f.client, {
    listRecordings: (_id: string, _day: string, _cameras: string[], value: unknown) => call(operations.list, value),
    recordingCalendar: (_id: string, _month: string, value: unknown) => call(operations.calendar, value),
    recordingThumbnail: (_id: string, value: unknown) => call(operations.thumbnail, value),
    downloadRecording: (_id: string, value: unknown) => call(operations.download, value),
  });
  await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
  const queries = () => f.backend.supportReport().recent_events.filter((row) => row.event === 'recording_query');
  return { ...f, options, queries };
}
/** The client reports the operation, then fails like it. */
const fails = (observation: Partial<RecordingObservation>, error: unknown): Operation => async (options) => {
  options.onObservation?.(observed(observation));
  throw error;
};
const lookupFields = {
  lookup_rounds: 10, lookup_broadcast_targets: 1, lookup_broadcast_enabled: true, lookup_send_errors: 0,
  lookup_datagrams: 0, lookup_other_headers: 0, lookup_own_replies: 0, lookup_account_replies: 0,
  lookup_foreign_replies: 0, lookup_near_replies: 0, lookup_inventory_reply: 'none',
  inventory_address_on_subnet: true, inventory_address_shared: false,
};
const recordingFailures: [string, Operation, [string, number], Record<string, unknown> | null][] = [
  ['a silent device', fails({ code: 'device_request_timeout' }, new EufyError('device_request_timeout')),
    ['recording_unavailable', 503], { reason: 'device_request_timeout', query_stage: 'query', session_open: true,
      pages: 1, query_limit: 100, query_answered: false, ack_code: null, unhandled_replies: 0, query_rows: null }],
  ['a negative device ACK', fails({ code: 'device_request_timeout', pages: [{ ...silentPage, ackCode: -104 }] }, new EufyError('device_request_timeout')),
    ['recording_unavailable', 503], { reason: 'device_request_timeout', ack_code: -104, query_answered: false }],
  ['an answer without an inner command', fails({ code: 'device_request_timeout', pages: [{ ...silentPage, ackCode: 0 }],
    unhandledReplies: 1, unhandledReason: 'unknown_cmd', unhandledResultCode: -6006 }, new EufyError('device_request_timeout')),
    ['recording_unavailable', 503], { ack_code: 0, unhandled_replies: 1, unhandled_reason: 'unknown_cmd', unhandled_result_code: -6006 }],
  ['an unparsable answer', fails({ code: 'device_request_timeout', unhandledReplies: 1, unhandledReason: 'parse_error' }, new EufyError('device_request_timeout')),
    ['recording_unavailable', 503], { unhandled_replies: 1, unhandled_reason: 'parse_error', unhandled_result_code: null }],
  ['history_rejected with its mIntRet', fails({ code: 'history_rejected', remoteCode: -1100, stage: 'validate', elapsedMs: 1210,
    pages: [{ command: 10006, limit: 100, elapsedMs: 1200, answered: true, ackCode: 0, resultCode: -1100, rows: 0 }], rowClasses: noRows },
    new EufyError('history_rejected', -1100)),
    ['recording_unavailable', 503], { reason: 'history_rejected', result_code: -1100, query_stage: 'validate',
      query_answered: true, query_result_code: -1100, query_rows: 0, rows_own: 0, elapsed_ms: 1210 }],
  ['a session that closed during the query', fails({ code: 'device_disconnected', elapsedMs: 900 }, new EufyError('device_disconnected')),
    ['recording_unavailable', 503], { reason: 'device_disconnected', query_stage: 'query', session_open: true }],
  ['a busy owner', fails({ code: 'station_busy', stage: 'admission', pages: [], elapsedMs: 0 }, new EufyError('station_busy')),
    ['recording_unavailable', 503], { reason: 'station_busy', query_stage: 'admission', pages: 0, query_limit: 0, query_answered: false }],
  ['a connection already in flight', fails({ code: 'connection_busy', stage: 'connect', sessionOpen: false, pages: [], elapsedMs: 0 }, new EufyError('connection_busy')),
    ['recording_unavailable', 503], { reason: 'connection_busy', query_stage: 'connect', session_open: false, pages: 0 }],
  ['a connect that failed at its lookup', async (options) => {
    options.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    options.onLookup?.({ rounds: 10, broadcastTargets: 1, broadcastEnabled: true, sendErrors: 0, datagrams: 0, otherHeaders: 0,
      ownReplies: 0, accountReplies: 0, foreignReplies: 0, nearReplies: 0, inventoryReply: 'none',
      inventoryAddressOnSubnet: true, inventoryAddressShared: false });
    options.onObservation?.(observed({ code: 'device_request_timeout', stage: 'connect', sessionOpen: false, pages: [], elapsedMs: 20012 }));
    throw new EufyError('device_request_timeout');
  }, ['recording_unavailable', 503], { reason: 'device_request_timeout', query_stage: 'connect', session_open: false,
    stage: 'lookup', inventory_address: true, ...lookupFields, elapsed_ms: 20012, pages: 0 }],
  ['a cancelled query', fails({ code: 'cancelled' }, new EufyError('cancelled')),
    ['recording_unavailable', 503], { reason: 'cancelled' }],
  ['an invalid recording row', fails({ code: 'invalid_recording', stage: 'validate', rowClasses: { ...noRows, stationMismatch: 1 } }, new EufyError('invalid_recording')),
    ['history_incomplete', 503], { reason: 'invalid_recording', rows_station_mismatch: 1, returned: 503 }],
  ['a day whose completeness stayed unconfirmed', fails({ code: 'history_completeness_unconfirmed', stage: 'validate',
    pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 100 },
      { ...silentPage, limit: 500, answered: true, ackCode: 0, resultCode: 0, rows: 100 }],
    rowClasses: { ...noRows, own: 100 } }, new EufyError('history_completeness_unconfirmed')),
    ['history_incomplete', 503], { reason: 'history_completeness_unconfirmed', query_stage: 'validate', pages: 2,
      history_pages: 0, query_limit: 500, query_rows: 100, rows_own: 100, returned: 503 }],
  ['an error of the client that is no EufyError', fails({ code: 'unexpected_error' }, new TypeError('PRIVATE_TOKEN')),
    ['recording_unavailable', 503], { reason: 'unclassified_error' }],
  ['an error before the recording access', async () => { throw new EufyError('client_closed'); },
    ['recording_unavailable', 503], { reason: 'client_closed', query_stage: 'admission', session_open: null, pages: 0,
      query_limit: 0, result_code: null }],
  ['an unexpected error without an observation', async () => { throw new TypeError('PRIVATE_TOKEN'); },
    ['recording_unavailable', 503], { reason: 'unclassified_error', query_stage: 'admission' }],
  ['a full disk', async () => { throw Object.assign(new Error('/PRIVATE/path'), { code: 'ENOSPC' }); },
    ['recording_storage_unavailable', 503], null],
];
for (const [name, list, [code, status], expected] of recordingFailures)
  test(`a standalone list with ${name} answers ${code} ${status} unchanged and records ${expected ? 'it' : 'nothing'} (#152)`, async () => {
    const f = await recordingBackend({ list });
    try {
      await assert.rejects(f.backend.recordings.list('WALL', '2026-10-15', new AbortController().signal), { code, status });
      const rows = f.queries();
      if (expected === null) assert.deepEqual(rows, []);
      else {
        assert.equal(rows.length, 1);
        const row = rows[0]!;
        assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, row[key]])), expected);
        assert.deepEqual([row.device_ref, row.model, row.query, row.owner, row.status, row.returned], [3, 'T84A1', 'list', 'standalone', 'error', status]);
        assert.ok(Number.isInteger(row.elapsed_ms));
        // Only an operation that connected carries the connection stage and lookup.
        if (!('stage' in expected)) assert.equal('stage' in row, false);
      }
      assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|WALL|BASE|CAM|fixture/);
    } finally {
      await f.backend.close();
    }
  });

test('each recording call gets the options form with the request signal and the observation callbacks (#152)', async () => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const f = await recordingBackend({
    list: async (options) => {
      release();
      await new Promise((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new EufyError('cancelled')), { once: true }));
    },
  });
  try {
    const abort = new AbortController();
    const pending = assert.rejects(f.backend.recordings.list('WALL', '2026-10-15', abort.signal), { code: 'recording_unavailable', status: 503 });
    await waiting;
    const [options] = f.options;
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    for (const key of ['onObservation', 'onProgress', 'onLookup'] as const) assert.equal(typeof options[key], 'function', key);
    abort.abort();
    await pending;
    assert.equal(options.signal.aborted, true);
    // Without an observation from the client the cancelled failure is the bridge's own record.
    assert.deepEqual(f.queries().map((row) => [row.reason, row.query_stage]), [['cancelled', 'admission']]);
  } finally {
    await f.backend.close();
  }
});

test('standalone operations are recorded, HomeBase operations only when they fail, thumbnails only on failure (#152)', async () => {
  let fail = false;
  const f = await recordingBackend({
    list: async (options) => {
      options.onObservation?.(observed({ stage: 'validate', elapsedMs: 1840,
        pages: [{ command: 10006, limit: 100, elapsedMs: 1800, answered: true, ackCode: 0, resultCode: 0, rows: 12 }],
        rowClasses: { ...noRows, own: 9, otherDay: 3, cipherId: 9 } }));
      return { complete: true, returned: 12, recordings: [wallRecording] };
    },
    thumbnail: async (options) => {
      if (fail) return fails({ operation: 'thumbnail', code: 'device_request_timeout', pages: [] }, new EufyError('device_request_timeout'))(options);
      options.onObservation?.(observed({ operation: 'thumbnail', stage: 'query', pages: [] }));
      return Buffer.from('jpeg');
    },
  });
  try {
    const signal = new AbortController().signal;
    const listed = await f.backend.recordings.list('WALL', '2026-10-15', signal);
    assert.deepEqual(f.queries().map((row) => [row.device_ref, row.query, row.owner, row.status, row.returned,
      row.query_rows, row.rows_own, row.rows_other_day, row.rows_cipher_id]), [[3, 'list', 'standalone', 'completed', 200, 12, 9, 3, 9]]);
    // A HomeBase success is not recorded, its failure is.
    const base = f.client as unknown as { listRecordings: (...args: unknown[]) => Promise<unknown> };
    const standalone = base.listRecordings;
    base.listRecordings = async (...args: unknown[]) => {
      const options = args[3] as RecordingOperationOptions;
      options.onObservation?.(observed({ owner: 'station', stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 0 }], rowClasses: noRows }));
      return { complete: true, returned: 0, recordings: [] };
    };
    await f.backend.recordings.list('CAM', '2026-10-15', signal);
    assert.equal(f.queries().length, 1);
    base.listRecordings = async (...args: unknown[]) => fails({ owner: 'station', code: 'device_request_timeout' }, new EufyError('device_request_timeout'))(args[3] as RecordingOperationOptions);
    await assert.rejects(f.backend.recordings.list('CAM', '2026-10-15', signal), { code: 'recording_unavailable', status: 503 });
    assert.deepEqual(f.queries().slice(-1).map((row) => [row.device_ref, row.model, row.owner, row.status, row.reason]),
      [[1, 'T8030', 'station', 'error', 'device_request_timeout']]);
    base.listRecordings = standalone;
    // A standalone thumbnail success is not recorded, its failure is.
    const id = listed.recordings[0]!.id;
    assert.equal((await f.backend.recordings.thumbnail('WALL', id, signal)).toString(), 'jpeg');
    assert.equal(f.queries().length, 2);
    fail = true;
    await assert.rejects(f.backend.recordings.thumbnail('WALL', id, signal), { code: 'recording_unavailable', status: 503 });
    assert.deepEqual(f.queries().slice(-1).map((row) => [row.query, row.owner, row.reason, row.pages]),
      [['thumbnail', 'standalone', 'device_request_timeout', 0]]);
    assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|WALL|BASE|CAM/);
  } finally {
    await f.backend.close();
  }
});

test('a multi-owner timeline records the failed owner, and a disconnected client records every owner (#152)', async () => {
  const f = await recordingBackend({});
  const client = f.client as unknown as { connected: boolean; listRecordings: (...args: unknown[]) => Promise<unknown> };
  client.listRecordings = async (...args: unknown[]) => {
    const options = args[3] as RecordingOperationOptions;
    if (args[0] === 'BASE') {
      options.onObservation?.(observed({ owner: 'station', stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 0 }], rowClasses: noRows }));
      return { complete: true, returned: 0, recordings: [] };
    }
    return fails({ code: 'device_request_timeout' }, new EufyError('device_request_timeout'))(options);
  };
  try {
    const signal = new AbortController().signal;
    await assert.rejects(f.backend.recordings.timeline(['CAM', 'WALL'], '2026-10-15', signal), { code: 'recording_unavailable', status: 503 });
    assert.deepEqual(f.queries().map((row) => [row.device_ref, row.owner, row.status, row.reason, row.returned]),
      [[3, 'standalone', 'error', 'device_request_timeout', 503]]);
    // The bridge refuses before any client call. Each owner gets a record of its own.
    client.connected = false;
    await assert.rejects(f.backend.recordings.timeline(['CAM', 'WALL'], '2026-10-15', signal), { code: 'recording_unavailable', status: 503 });
    await assert.rejects(f.backend.recordings.calendar(['WALL'], '2026-10', signal), { code: 'recording_unavailable', status: 503 });
    assert.deepEqual(f.queries().slice(1).map((row) => [row.device_ref, row.query, row.owner, row.reason, row.query_stage, row.session_open, row.returned]), [
      [1, 'list', 'station', 'client_disconnected', 'admission', null, 503],
      [3, 'list', 'standalone', 'client_disconnected', 'admission', null, 503],
      [3, 'calendar', 'standalone', 'client_disconnected', 'admission', null, 503],
    ]);
    // A bridge refusal with its own answer is not a recording_query record.
    client.connected = true;
    const busy = await recordingBackend({});
    try {
      (busy.backend.recordings as unknown as { liveBusy: () => string }).liveBusy = () => 'live_busy';
      await assert.rejects(busy.backend.recordings.list('WALL', '2026-10-15', signal), { code: 'live_busy', status: 409 });
      assert.deepEqual(busy.queries(), []);
    } finally {
      await busy.backend.close();
    }
  } finally {
    await f.backend.close();
  }
});

test('a standalone download refusal is recorded with its cause on the record and the playback attempt (#152)', async () => {
  const f = await recordingBackend({
    list: async (options) => {
      options.onObservation?.(observed({ stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 1 }], rowClasses: { ...noRows, own: 1, cipherId: 1 } }));
      return { complete: true, returned: 1, recordings: [wallRecording] };
    },
    download: fails({ operation: 'download', code: 'recording_cipher_unavailable', stage: 'admission', pages: [], elapsedMs: 0 }, new EufyError('recording_cipher_unavailable')),
  });
  try {
    const signal = new AbortController().signal;
    const id = (await f.backend.recordings.list('WALL', '2026-10-15', signal)).recordings[0]!.id;
    await assert.rejects(f.backend.recordings.video('WALL', id, signal, async () => assert.fail('no output')), { code: 'recording_unavailable', status: 503 });
    assert.deepEqual(f.queries().map((row) => [row.query, row.status, row.reason, row.query_stage, row.rows_cipher_id]), [
      ['list', 'completed', null, 'validate', 1],
      ['download', 'error', 'recording_cipher_unavailable', 'admission', 0],
    ]);
    const attempt = f.backend.supportReport().recording.attempts.at(-1)!;
    assert.deepEqual([attempt.outcome, attempt.stage, attempt.error, attempt.cause, attempt.result_code],
      ['failed', 'download', 'recording_unavailable', 'recording_cipher_unavailable', null]);
  } finally {
    await f.backend.close();
  }
});

test('an incomplete standalone transfer keeps its reason as the attempt cause (#152)', async () => {
  const f = await recordingBackend({
    list: async (options) => {
      options.onObservation?.(observed({ stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 1 }], rowClasses: { ...noRows, own: 1 } }));
      return { complete: true, returned: 1, recordings: [wallRecording] };
    },
    download: async (options) => {
      options.onObservation?.(observed({ operation: 'download', stage: 'transfer', pages: [], elapsedMs: 0 }));
      return {
        video: Readable.from([]),
        audio: Readable.from([]),
        metadata: { videoCodec: 'h264' },
        completed: Promise.resolve({ complete: false, bytes: 0, reason: 'rejected', stopConfirmed: true }),
        cancel: async () => {},
      };
    },
  });
  try {
    const signal = new AbortController().signal;
    const id = (await f.backend.recordings.list('WALL', '2026-10-15', signal)).recordings[0]!.id;
    await assert.rejects(f.backend.recordings.video('WALL', id, signal, async () => assert.fail('no output')), { code: 'recording_unavailable', status: 503 });
    const attempt = f.backend.supportReport().recording.attempts.at(-1)!;
    assert.deepEqual([attempt.outcome, attempt.stage, attempt.error, attempt.cause, attempt.result_code],
      ['failed', 'download', 'recording_unavailable', 'transfer_rejected', null]);
    // The download record reports the started transfer, as the client observed it.
    assert.deepEqual(f.queries().map((row) => [row.query, row.status, row.reason]), [
      ['list', 'completed', null],
      ['download', 'completed', null],
    ]);
  } finally {
    await f.backend.close();
  }
});

// ha-eufy-cam#403: a HomeBase download record names its camera and what its transfer saw.
test('a HomeBase download that timed out records its camera and transfer, and a changed time alone repeats it (#403)', async () => {
  const camRecording = { ...wallRecording, deviceId: 'CAM', stationId: 'BASE' };
  const transfers = [
    { storageType: 2, resultCode: 0, resultMs: 412, announcedMs: null, announcedBytes: null, startedMs: null, endedMs: 40275 },
    { storageType: 2, resultCode: 0, resultMs: 388, announcedMs: null, announcedBytes: null, startedMs: null, endedMs: 40275 },
    // An end before 45 s, such as after a late acknowledgement, keeps the step of 40 s.
    { storageType: 2, resultCode: 0, resultMs: 395, announcedMs: null, announcedBytes: null, startedMs: null, endedMs: 44950 },
    // The same outcome after the 5 s stop bound is no repeat.
    { storageType: 2, resultCode: 0, resultMs: 401, announcedMs: null, announcedBytes: null, startedMs: null, endedMs: 45120 },
    { storageType: 2, resultCode: null, resultMs: null, announcedMs: null, announcedBytes: null, startedMs: null, endedMs: 40275 },
    // An older client reports no transfer.
    undefined,
  ];
  let attempt = 0;
  const f = await recordingBackend({
    list: async (options) => {
      options.onObservation?.(observed({ owner: 'station', stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 1 }], rowClasses: { ...noRows, own: 1 } }));
      return { complete: true, returned: 1, recordings: [camRecording] };
    },
    download: async (options) => {
      const transfer = transfers[attempt++];
      const observation = observed({ operation: 'download', owner: 'station', stage: 'transfer', code: 'download_timeout', pages: [], elapsedMs: 40277 });
      if (transfer === undefined) delete (observation as Partial<RecordingObservation>).transfer;
      else observation.transfer = transfer;
      options.onObservation?.(observation);
      throw new EufyError('download_timeout');
    },
  });
  try {
    const signal = new AbortController().signal;
    for (let n = 0; n < transfers.length; n++) {
      const id = (await f.backend.recordings.list('CAM', '2026-10-15', signal)).recordings[0]!.id;
      await assert.rejects(f.backend.recordings.video('CAM', id, signal, async () => assert.fail('no output')), { status: 503 });
    }
    const downloads = f.queries().filter((row) => row.query === 'download');
    const fields = (row: Record<string, unknown>) => [row.device_ref, row.model, row.camera_ref, row.camera_model, row.storage_type,
      row.transfer_result_code, row.transfer_result_ms, row.transfer_announced_ms, row.transfer_announced_bytes, row.transfer_started_ms,
      row.transfer_ended_ms];
    // The second attempt differs only in its result time, so it repeats the first.
    assert.deepEqual(downloads.map(fields), [
      [1, 'T8030', 2, 'T8160', 2, 0, 412, null, null, null, 40275],
      [1, 'T8030', 2, 'T8160', 2, 0, 401, null, null, null, 45120],
      [1, 'T8030', 2, 'T8160', 2, null, null, null, null, null, 40275],
      [1, 'T8030', 2, 'T8160', null, null, null, null, null, null, null],
    ]);
    for (const row of downloads) assert.deepEqual([row.reason, row.query_stage, row.returned], ['download_timeout', 'transfer', 503]);
    // A list record carries none of the download fields.
    for (const row of f.queries().filter((row) => row.query === 'list'))
      assert.equal(['camera_ref', 'camera_model', 'storage_type', 'transfer_result_code'].some((key) => key in row), false);
  } finally {
    await f.backend.close();
  }
});

test('a HomeBase download record without a client observation still names its camera (#403)', async () => {
  const camRecording = { ...wallRecording, deviceId: 'CAM', stationId: 'BASE' };
  const f = await recordingBackend({
    list: async (options) => {
      options.onObservation?.(observed({ owner: 'station', stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 1 }], rowClasses: { ...noRows, own: 1 } }));
      return { complete: true, returned: 1, recordings: [camRecording] };
    },
    // An error before the client's recording access reports no observation.
    download: async () => { throw new EufyError('client_closed'); },
  });
  try {
    const signal = new AbortController().signal;
    const id = (await f.backend.recordings.list('CAM', '2026-10-15', signal)).recordings[0]!.id;
    await assert.rejects(f.backend.recordings.video('CAM', id, signal, async () => assert.fail('no output')), { status: 503 });
    f.client.connected = false;
    await assert.rejects(f.backend.recordings.video('CAM', id, signal, async () => assert.fail('no output')), { status: 503 });
    const downloads = f.queries().filter((row) => row.query === 'download');
    assert.deepEqual(downloads.map((row) => [row.reason, row.query_stage, row.camera_ref, row.camera_model, row.storage_type, row.transfer_ended_ms]), [
      ['client_closed', 'admission', 2, 'T8160', null, null],
      ['client_disconnected', 'admission', 2, 'T8160', null, null],
    ]);
  } finally {
    await f.backend.close();
  }
});

test('recording_query records reach the Eufy discovery: log line as in the download (#152)', async (t) => {
  const { Eufy } = await import('../src/eufy.js');
  const { logDiscoveryDiagnostic } = await import('../src/backend-log.js');
  const f = fixture(undefined, undefined, true);
  f.client.discoverDevices = async () => standaloneInventory(true);
  Object.assign(f.client, {
    listRecordings: (_id: string, _day: string, _cameras: string[], options: RecordingOperationOptions) =>
      fails({ code: 'device_request_timeout', pages: [{ ...silentPage, ackCode: -104 }] }, new EufyError('device_request_timeout'))(options),
  });
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  const output = t.mock.method(console, 'info', () => {});
  bridge.on('discovery_diagnostic', logDiscoveryDiagnostic);
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    await assert.rejects(bridge.recordings.list('WALL', '2026-10-15', new AbortController().signal), { code: 'recording_unavailable', status: 503 });
    const download = bridge.supportReport().recent_events.filter((row) => row.event === 'recording_query');
    const logged = output.mock.calls
      .filter((call) => call.arguments[0] === 'Eufy discovery:')
      .map((call) => JSON.parse(call.arguments[1] as string))
      .filter((row) => row.event === 'recording_query');
    assert.equal(download.length, 1);
    assert.deepEqual(logged, download);
    assert.equal(download[0]!.ack_code, -104);
    assert.doesNotMatch(JSON.stringify(output.mock.calls), /PRIVATE|WALL|BASE|CAM|fixture/);
  } finally {
    await bridge.close();
  }
});

// ha-eufy-cam#380: client 0.31.10 reads a capped HomeBase 3 day page by page with 10011.
const historyPage = { command: 10011, limit: 50, elapsedMs: 700, answered: true, ackCode: 0, resultCode: 0, rows: 50 };
/** A HomeBase list that sent two 10006 pages and three 10011 pages, reported as the first two and the last two. */
const pagedDay = (change: Partial<RecordingObservation> = {}): RecordingObservation => observed({
  owner: 'station', stage: 'validate', elapsedMs: 4210, historyPages: 3,
  pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 100 },
    { ...silentPage, limit: 500, answered: true, ackCode: 0, resultCode: 0, rows: 100 },
    historyPage, { ...historyPage, rows: 22 }],
  rowClasses: { ...noRows, own: 22 }, ...change,
});
test('a HomeBase list that read its capped day page by page is logged as completed, a plain one is not (#380)', async (t) => {
  const { Eufy } = await import('../src/eufy.js');
  const { logDiscoveryDiagnostic } = await import('../src/backend-log.js');
  const f = fixture(undefined, undefined, true);
  f.client.discoverDevices = async () => standaloneInventory(true);
  let next: RecordingObservation = pagedDay();
  let error: unknown;
  Object.assign(f.client, {
    listRecordings: async (_id: string, _day: string, _cameras: string[], options: RecordingOperationOptions) => {
      options.onObservation?.(next);
      if (error) throw error;
      return { complete: true, returned: 122, recordings: [] };
    },
  });
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  const output = t.mock.method(console, 'info', () => {});
  bridge.on('discovery_diagnostic', logDiscoveryDiagnostic);
  const download = () => bridge.supportReport().recent_events.filter((row) => row.event === 'recording_query');
  const logged = () => output.mock.calls
    .filter((call) => call.arguments[0] === 'Eufy discovery:')
    .map((call) => JSON.parse(call.arguments[1] as string))
    .filter((row) => row.event === 'recording_query');
  const signal = new AbortController().signal;
  try {
    await bridge.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    // A plain HomeBase success, also of a client before 0.31.10, stays unrecorded.
    next = observed({ owner: 'station', stage: 'validate', pages: [{ ...silentPage, answered: true, ackCode: 0, resultCode: 0, rows: 12 }],
      rowClasses: { ...noRows, own: 12 } });
    assert.equal((await bridge.recordings.list('CAM', '2026-12-04', signal)).returned, 122);
    const { historyPages: _h, ...older } = next;
    next = older as RecordingObservation;
    await bridge.recordings.list('CAM', '2026-12-04', signal);
    assert.deepEqual(download(), []);
    // A paged day is recorded as completed, in the download and on the log line.
    next = pagedDay();
    assert.equal((await bridge.recordings.list('CAM', '2026-12-04', signal)).returned, 122);
    assert.equal(download().length, 1);
    assert.deepEqual(logged(), download());
    const { diagnostic: _d, schema: _s, timestamp: _t, report: _r, elapsed_ms: elapsed, ...row } = download()[0]!;
    assert.ok(Number.isInteger(elapsed));
    assert.deepEqual(row, {
      event: 'recording_query', device_ref: 1, model: 'T8030', query: 'list', owner: 'station', status: 'completed',
      reason: null, result_code: null, session_open: true, query_stage: 'validate', pages: 4, history_pages: 3,
      query_limit: 50, query_answered: true, ack_code: 0, query_result_code: 0, query_rows: 22, unhandled_replies: 0,
      unhandled_reason: null, unhandled_result_code: null, rows_own: 22, rows_other_device: 0, rows_station_mismatch: 0,
      rows_invalid_time: 0, rows_other_day: 0, rows_cipher_id: 0, returned: 200,
    });
    // The same outcome again in this report is a repeat.
    next = pagedDay({ historyPages: 4, elapsedMs: 5120 });
    await bridge.recordings.list('CAM', '2026-12-04', signal);
    assert.equal(download().length, 1);
    // A failed paged day keeps the failure's answer and record, with its history pages.
    const failures: [string, Partial<RecordingObservation>, string][] = [
      ['history_changed', {}, 'history_incomplete'],
      ['invalid_history_page', { historyPages: 1, pages: [...pagedDay().pages.slice(0, 2), historyPage] }, 'history_incomplete'],
      ['device_request_timeout', { stage: 'query', historyPages: 2,
        pages: [...pagedDay().pages.slice(0, 3), { ...historyPage, answered: false, ackCode: null, resultCode: null, rows: null }] },
        'recording_unavailable'],
    ];
    for (const [code, change, answer] of failures) {
      next = pagedDay({ code, ...change });
      error = new EufyError(code);
      await assert.rejects(bridge.recordings.list('CAM', '2026-12-04', signal), { code: answer, status: 503 });
      const failed = download().at(-1)!;
      const reported = next.pages.at(-1)!;
      assert.deepEqual([failed.status, failed.reason, failed.history_pages, failed.pages, failed.query_limit,
        failed.query_answered, failed.query_rows, failed.returned],
      ['error', code, next.historyPages, next.pages.length, 50, reported.answered, reported.rows, 503], code);
    }
    assert.equal(download().length, 4);
    assert.deepEqual(logged(), download());
    assert.doesNotMatch(JSON.stringify(output.mock.calls), /PRIVATE|WALL|BASE|CAM|fixture/);
  } finally {
    await bridge.close();
  }
});

// Issue #178: the opt-in standalone recording probe of the login discovery.
const login = { username: 'fixture', password: 'fixture', country: 'NL' };
const probeQueries = (backend: MegaBackend) =>
  backend.supportReport().recent_events.filter((row) => row.event === 'recording_query' && row.query === 'probe');
const solo: Device = { ...wallLight, id: 'SOLO', stationId: 'SOLO', model: 'T8410', name: 'Indoor', firmware: '2.3.2.4' };
/** The HomeBase, its camera, WALL and optionally SOLO, both experimental standalone owners. */
function probeInventory(second = false): DiscoveryResult {
  const value = standaloneInventory(true);
  if (second) {
    value.devices.push(solo);
    value.relationships.push({ deviceId: 'SOLO', kind: 'standalone', ownerId: 'SOLO', transport: 'experimental', descriptor });
  }
  return value;
}
/** A probe fixture that logs each connect, state refresh and probe in order. */
function probeFixture(probe: boolean | undefined, inventory = probeInventory()) {
  const f = fixture(undefined, undefined, true, probe);
  const order: string[] = [];
  f.client.discoverDevices = async () => inventory;
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string) => {
    order.push(`connect ${id}`);
    return connect();
  };
  const refresh = f.client.refreshStationState;
  f.client.refreshStationState = async (id?: string) => {
    order.push(`refresh_state ${id}`);
    return refresh();
  };
  const probeCall = f.client.probeStandaloneRecordings;
  f.client.probeStandaloneRecordings = async (id: string, options?: unknown) => {
    order.push(`probe ${id}`);
    return probeCall(id, options);
  };
  return { ...f, order };
}
test('EUFY_STANDALONE_RECORDING_PROBE accepts only true or false and defaults to off (#178)', () => {
  assert.equal(standaloneRecordingProbe(undefined), false);
  assert.equal(standaloneRecordingProbe(''), false);
  assert.equal(standaloneRecordingProbe(' '), false);
  assert.equal(standaloneRecordingProbe('false'), false);
  assert.equal(standaloneRecordingProbe('true'), true);
  assert.equal(standaloneRecordingProbe(' true '), true);
  for (const bad of ['TRUE', 'True', 'yes', '1', 'on', 'truee', 'false,true'])
    assert.throws(() => standaloneRecordingProbe(bad), /EUFY_STANDALONE_RECORDING_PROBE must be true or false/, bad);
  // The startup line says when the option is on, and that it does nothing without the standalone option.
  assert.equal(recordingProbeNotice(false, true), undefined);
  assert.equal(recordingProbeNotice(false, false), undefined);
  assert.match(recordingProbeNotice(true, true)!, /^Eufy standalone recording probe enabled: .*read-only.*15 seconds/);
  assert.match(recordingProbeNotice(true, false)!, /no effect.*nothing is probed.*EUFY_EXPERIMENTAL_STANDALONE=true/);
});
for (const probe of [undefined, false])
  test(`with the probe option ${String(probe)} discovery sends no probe and the summary says false (#178)`, async () => {
    const f = probeFixture(probe);
    try {
      assert.deepEqual(await f.backend.login(login), { state: 'connected' });
      assert.equal(f.backend.standaloneRecordingProbe, false);
      assert.deepEqual(f.probes, []);
      assert.deepEqual(f.order, ['connect BASE', 'refresh_state BASE', 'connect WALL']);
      assert.deepEqual(probeQueries(f.backend), []);
      assert.equal(f.backend.supportReport().last_discovery[0]!.standalone_recording_probe, false);
    } finally {
      await f.backend.close();
    }
  });
test('the login discovery probes a standalone camera once after its connect, HomeBase requests unchanged (#178)', async () => {
  const off = probeFixture(false);
  const f = probeFixture(true);
  const faults: string[] = [];
  f.backend.on('backend_fault', (code) => faults.push(code));
  const lines: string[] = [];
  f.backend.on('discovery_diagnostic', (line) => lines.push(line));
  const homebase = f.client.getCameraCapabilities;
  const allowed = { available: true, status: 'experimental' as const, reason: null as string | null };
  const refused = { available: false, status: 'unsupported' as const, reason: 'standalone_recordings_unverified' };
  for (const g of [off, f])
    g.client.getCameraCapabilities = async (id: string) =>
      id === 'WALL' ? { snapshot: { ...allowed }, live: { ...allowed }, recordings: { ...refused } } : homebase(id);
  const call = (name: string) => async () => {
    f.calls.push(name);
    return { complete: true, returned: 0, recordings: [] };
  };
  Object.assign(f.client, {
    listRecordings: call('listRecordings'),
    recordingCalendar: call('recordingCalendar'),
    recordingThumbnail: call('recordingThumbnail'),
    downloadRecording: call('downloadRecording'),
  });
  try {
    await off.backend.login(login);
    assert.deepEqual(await f.backend.login(login), { state: 'connected' });
    assert.equal(f.backend.standaloneRecordingProbe, true);
    // One probe, right after the camera's own connect. The HomeBase calls are those of a run without it.
    assert.deepEqual(f.order, ['connect BASE', 'refresh_state BASE', 'connect WALL', 'probe WALL']);
    assert.deepEqual(f.order.filter((entry) => !entry.startsWith('probe')), off.order);
    // Only the connection callbacks reach the client. Its own bounds apply, so the bridge passes no signal.
    assert.equal(f.probes.length, 1);
    assert.equal(f.probes[0]!.id, 'WALL');
    const options = f.probes[0]!.options as Record<string, unknown>;
    assert.deepEqual(Object.keys(options).sort(), ['onLookup', 'onProgress']);
    assert.equal(typeof options.onProgress, 'function');
    assert.equal(typeof options.onLookup, 'function');
    const report = f.backend.supportReport();
    const [record, ...more] = probeQueries(f.backend);
    assert.deepEqual(more, []);
    const summary = report.last_discovery[0]!;
    assert.equal(summary.standalone_recording_probe, true);
    assert.equal(summary.experimental_standalone, true);
    assert.deepEqual(
      [record!.report, record!.device_ref, record!.model, record!.owner, record!.status, record!.reason, record!.query_stage],
      [summary.report, 3, 'T84A1', 'standalone', 'completed', null, 'validate'],
    );
    assert.deepEqual([record!.pages, record!.query_limit, record!.query_answered, record!.query_rows, record!.returned], [1, 20, true, 0, null]);
    assert.equal('stage' in record!, false);
    // The record and the summary field reach the log lines. No ID, serial or name leaves the bridge.
    const logged = lines.map((line) => JSON.parse(line));
    assert.deepEqual(logged.filter((row) => row.query === 'probe'), [record]);
    assert.equal(logged.find((row) => row.event === 'summary').standalone_recording_probe, true);
    assert.doesNotMatch(lines.join('\n') + JSON.stringify(report), /WALL|BASE|CAM|Wall light|HomeBase|Camera/);
    assert.deepEqual(faults, []);
    // Recordings stay unavailable on the standalone camera, and its HTTP operations never reach the client.
    assert.deepEqual(f.backend.inventory().find((camera) => camera.serial === 'WALL')?.capabilities?.recordings, refused);
    const abort = new AbortController();
    for (const operation of [
      () => f.backend.recordings.list('WALL', '2026-10-16', abort.signal),
      () => f.backend.recordings.calendar(['WALL'], '2026-10', abort.signal),
      () => f.backend.recordings.thumbnail('WALL', 'missing', abort.signal),
      () => f.backend.recordings.video('WALL', 'missing', abort.signal, async () => {}),
    ])
      await assert.rejects(operation(), { code: 'capability_unavailable', status: 503 });
    assert.deepEqual(f.calls, []);
    assert.equal(f.backend.recordings.metrics.queries, 0);
    assert.equal(f.backend.canStartLive('WALL'), true);
  } finally {
    await off.backend.close();
    await f.backend.close();
  }
});
test('each standalone owner is probed once in its own turn, a HomeBase-only inventory never (#178)', async () => {
  const f = probeFixture(true, probeInventory(true));
  const homebase = probeFixture(true, { devices, relationships: [
    { deviceId: 'BASE', kind: 'station', ownerId: 'BASE' },
    { deviceId: 'CAM', kind: 'station', ownerId: 'BASE' },
  ], issues: [] });
  try {
    await f.backend.login(login);
    assert.deepEqual(f.order, ['connect BASE', 'refresh_state BASE', 'connect WALL', 'probe WALL', 'connect SOLO', 'probe SOLO']);
    assert.deepEqual(probeQueries(f.backend).map((row) => [row.device_ref, row.model]), [[3, 'T84A1'], [4, 'T8410']]);
    await homebase.backend.login(login);
    assert.deepEqual(homebase.order, ['connect BASE', 'refresh_state BASE']);
    assert.deepEqual(homebase.probes, []);
    assert.equal(homebase.backend.supportReport().last_discovery[0]!.standalone_recording_probe, true);
  } finally {
    await f.backend.close();
    await homebase.backend.close();
  }
});
test('a failed standalone connect is not probed and the next camera still is (#178)', async () => {
  const f = probeFixture(true, probeInventory(true));
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string) => {
    if (id === 'WALL') {
      f.order.push('connect WALL failed');
      throw new EufyError('device_request_timeout');
    }
    return connect(id);
  };
  try {
    assert.deepEqual(await f.backend.login(login), { state: 'connected' });
    assert.deepEqual(f.order, ['connect BASE', 'refresh_state BASE', 'connect WALL failed', 'connect SOLO', 'probe SOLO']);
    assert.deepEqual(probeQueries(f.backend).map((row) => row.model), ['T8410']);
  } finally {
    await f.backend.close();
  }
});
test('a discovery after a cloud reconnect never probes, a new login attempt probes again (#178)', async () => {
  const f = probeFixture(true);
  try {
    await f.backend.login(login);
    assert.deepEqual(f.probes.map((call) => call.id), ['WALL']);
    // The cloud session dropped. refresh() reconnects and runs discovery again while live view is allowed.
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.deepEqual(f.order.slice(4), ['connect BASE', 'refresh_state BASE', 'connect WALL']);
    assert.deepEqual(f.probes.map((call) => call.id), ['WALL']);
    const reports = f.backend.supportReport();
    assert.equal(reports.last_discovery[0]!.report, 2);
    assert.equal(reports.last_discovery[0]!.standalone_recording_probe, true);
    assert.equal(probeQueries(f.backend).length, 1);
  } finally {
    await f.backend.close();
  }
  // A login that failed after its discovery is retried on a new backend, which probes again.
  const g = probeFixture(true);
  g.client.startEvents = async () => {
    throw new EufyError('push_unavailable');
  };
  try {
    await assert.rejects(g.backend.login(login), { code: 'push_unavailable' });
    assert.deepEqual(g.probes.map((call) => call.id), ['WALL']);
  } finally {
    await g.backend.close();
  }
  g.client.startEvents = async () => {};
  const retry = new MegaBackend(g.storage, () => false, () => g.client as unknown as EufyMegaClient, undefined, undefined, undefined, true, true);
  try {
    assert.deepEqual(await retry.login(login), { state: 'connected' });
    assert.deepEqual(g.probes.map((call) => call.id), ['WALL', 'WALL']);
  } finally {
    await retry.close();
  }
});
test('a bridge closed during discovery sends no probe (#178)', async () => {
  const f = probeFixture(true);
  const connect = f.client.connectStation;
  let closing: Promise<void> | undefined;
  f.client.connectStation = async (id: string) => {
    if (id === 'WALL') closing = f.backend.close();
    return connect(id);
  };
  await assert.rejects(f.backend.login(login));
  await closing;
  assert.deepEqual(f.probes, []);
});
for (const [name, thrown, reason, remote] of [
  ['an out-of-scope refusal', new EufyError('operation_outside_hardware_scope'), 'operation_outside_hardware_scope', null],
  ['a client error with a remote code', new EufyError('client_closed', -7), 'client_closed', -7],
  ['an error that is no EufyError', new Error('PRIVATE WALL failure'), 'unclassified_error', null],
] as const)
  test(`a probe that throws ${name} is recorded and never fails login (#178)`, async () => {
    const f = probeFixture(true);
    const faults: string[] = [];
    f.backend.on('backend_fault', (code) => faults.push(code));
    f.client.probeStandaloneRecordings = async (id: string, options?: unknown) => {
      f.probes.push({ id, options });
      throw thrown;
    };
    try {
      assert.deepEqual(await f.backend.login(login), { state: 'connected' });
      assert.equal(f.backend.connected, true);
      const report = f.backend.supportReport();
      assert.equal(report.last_discovery[0]!.outcome, 'accepted');
      assert.equal(report.last_discovery.at(-1)!.event, 'end');
      const [record, ...more] = probeQueries(f.backend);
      assert.deepEqual(more, []);
      const { diagnostic: _d, schema: _s, timestamp: _t, elapsed_ms: elapsed, ...fields } = record!;
      assert.equal(typeof elapsed, 'number');
      assert.deepEqual(fields, {
        event: 'recording_query', report: 1, device_ref: 3, model: 'T84A1', query: 'probe', owner: 'standalone',
        status: 'error', reason, result_code: remote, session_open: null, query_stage: 'admission',
        pages: 0, history_pages: 0, query_limit: 0, query_answered: false, ack_code: null, query_result_code: null, query_rows: null,
        unhandled_replies: 0, unhandled_reason: null, unhandled_result_code: null, rows_own: 0,
        rows_other_device: 0, rows_station_mismatch: 0, rows_invalid_time: 0, rows_other_day: 0,
        rows_cipher_id: 0, returned: null,
      });
      assert.deepEqual(faults, []);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|WALL/);
    } finally {
      await f.backend.close();
    }
  });
test('an unreadable probe observation or a throwing recorder never fails login (#178)', async () => {
  const f = probeFixture(true);
  // Not thenable, so the promise resolves with it. Every other property throws.
  f.client.probeStandaloneRecordings = async () =>
    new Proxy({}, { get: (_target, key) => { if (key === 'then') return undefined; throw new Error('PRIVATE_TOKEN'); } }) as RecordingObservation;
  try {
    assert.deepEqual(await f.backend.login(login), { state: 'connected' });
    assert.deepEqual(probeQueries(f.backend), []);
    assert.equal(f.backend.supportReport().last_discovery[0]!.standalone_recording_probe, true);
  } finally {
    await f.backend.close();
  }
  // Even a recorder that throws cannot fail the discovery or the login.
  const g = probeFixture(true);
  (g.backend as unknown as { discoveryDiagnostics: { recording: () => void } }).discoveryDiagnostics.recording = () => {
    throw new Error('PRIVATE_TOKEN');
  };
  try {
    assert.deepEqual(await g.backend.login(login), { state: 'connected' });
    assert.deepEqual(g.probes.map((call) => call.id), ['WALL']);
    assert.equal(g.backend.supportReport().last_discovery[0]!.outcome, 'accepted');
  } finally {
    await g.backend.close();
  }
});
test('a probe that had to connect carries that connection stage and lookup (#178)', async () => {
  const f = probeFixture(true);
  f.client.probeStandaloneRecordings = async (_id: string, options?: unknown) => {
    const callbacks = options as RecordingOperationOptions;
    callbacks.onProgress?.({ stage: 'lookup', elapsedMs: 0, inventoryAddress: true });
    callbacks.onLookup?.({ ...lookupSeen, rounds: 10, broadcastTargets: 1 });
    return probeAnswer({ sessionOpen: false, stage: 'connect', code: 'device_request_timeout', elapsedMs: 20012, pages: [], rowClasses: null });
  };
  try {
    await f.backend.login(login);
    const [record] = probeQueries(f.backend);
    assert.deepEqual(
      [record!.status, record!.reason, record!.session_open, record!.query_stage, record!.stage, record!.inventory_address],
      ['error', 'device_request_timeout', false, 'connect', 'lookup', true],
    );
    assert.deepEqual([record!.lookup_rounds, record!.lookup_broadcast_targets, record!.pages, record!.query_limit, record!.returned], [10, 1, 0, 0, null]);
  } finally {
    await f.backend.close();
  }
});
test('the device row reports the session the client last observed, closed after a silent probe (#178)', async () => {
  const session = { id: 'WALL', connected: true, guardMode: null, currentMode: null, alarm: false, alarmDelay: 0, armDelay: 0, commandEncryption: 'lan-derived' as const };
  for (const silent of [false, true]) {
    const f = probeFixture(true);
    const connect = f.client.connectStation;
    f.client.connectStation = async (id: string, value?: any) => {
      if (id !== 'WALL') return connect(id);
      // Like the library, the session reports itself before the connect resolves,
      // and the connect record carries the attempt's lookup.
      value?.onLookup?.({ ...lookupSeen, rounds: 1, datagrams: 1, ownReplies: 1, ownRound: 0, inventoryReply: 'own' });
      f.client.emit('station', session);
      return session;
    };
    f.client.probeStandaloneRecordings = async () => {
      if (!silent) return probeAnswer();
      // The client closes the session of a probe without an answer before it resolves.
      f.client.emit('station', { ...session, connected: false, commandEncryption: null });
      return probeAnswer({ stage: 'query', code: 'device_request_timeout', elapsedMs: 15031,
        pages: [{ command: 10017, limit: 20, elapsedMs: 15030, answered: false, ackCode: 0, resultCode: null, rows: null }], rowClasses: null });
    };
    try {
      await f.backend.login(login);
      const report = f.backend.supportReport();
      const timeline = report.recent_events
        .filter((row) => row.device_ref === 3)
        .map((row) => [row.event, row.phase ?? row.query, row.status]);
      assert.deepEqual(timeline, [
        ['station_connection', 'observation', 'connected'],
        ['station_connection', 'connect', 'connected'],
        ...(silent ? [['station_connection', 'observation', 'disconnected']] : []),
        ['recording_query', 'probe', silent ? 'error' : 'completed'],
      ]);
      const row = report.last_discovery.find((r) => r.event === 'device' && r.model === 'T84A1')!;
      assert.deepEqual([row.owner_status, row.owner_connected], silent ? ['disconnected', false] : ['connected', true]);
    } finally {
      await f.backend.close();
    }
  }
});
// The probe rows of the fixture shared with the HA download tests.
type FixtureRow = Record<string, any>;
const sharedProbeRows = Object.entries((JSON.parse(readFileSync(
  new URL('../../tests/fixtures/recording-query.json', import.meta.url), 'utf8',
)) as { rows: Record<string, FixtureRow> }).rows).filter(([, row]) => row.query === 'probe');
test('each shared probe fixture row is what the bridge logs and keeps for its observation (#178)', async (t) => {
  const { Eufy } = await import('../src/eufy.js');
  const { logDiscoveryDiagnostic } = await import('../src/backend-log.js');
  assert.ok(sharedProbeRows.length >= 2);
  for (const [name, row] of sharedProbeRows) {
    // A probe sends one page. The fixture row stands for that observation without a connect.
    assert.equal(row.pages, 1, name);
    const observation: RecordingObservation = {
      operation: 'probe', owner: row.owner, sessionOpen: row.session_open, stage: row.query_stage, code: row.reason,
      remoteCode: row.result_code, elapsedMs: row.elapsed_ms,
      pages: [{ command: 10017, limit: row.query_limit, elapsedMs: row.elapsed_ms, answered: row.query_answered, ackCode: row.ack_code,
        resultCode: row.query_result_code, rows: row.query_rows }], historyPages: row.history_pages,
      unhandledReplies: row.unhandled_replies, unhandledReason: row.unhandled_reason,
      unhandledResultCode: row.unhandled_result_code,
      rowClasses: row.query_rows === null ? null : {
        own: row.rows_own, otherDevice: row.rows_other_device, stationMismatch: row.rows_station_mismatch,
        invalidTime: row.rows_invalid_time, otherDay: row.rows_other_day, cipherId: row.rows_cipher_id,
      },
    };
    const f = probeFixture(true);
    f.client.probeStandaloneRecordings = async () => observation;
    const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
    const output = t.mock.method(console, 'info', () => {});
    bridge.on('discovery_diagnostic', logDiscoveryDiagnostic);
    try {
      await bridge.login(login);
      const download = bridge.supportReport().recent_events.filter((r) => r.event === 'recording_query');
      const logged = output.mock.calls
        .filter((call) => call.arguments[0] === 'Eufy discovery:')
        .map((call) => JSON.parse(call.arguments[1] as string))
        .filter((r) => r.event === 'recording_query');
      assert.equal(download.length, 1, name);
      assert.deepEqual(logged, download, name);
      const { diagnostic: _d, schema: _s, timestamp: _t, ...fields } = download[0]!;
      // Only the report, reference and model of this inventory differ from the fixture.
      const expected = { ...row, report: 1, device_ref: 3, model: 'T84A1' };
      assert.deepEqual(fields, expected, name);
      assert.deepEqual(Object.keys(fields), Object.keys(expected), name);
      assert.doesNotMatch(JSON.stringify(output.mock.calls), /PRIVATE|WALL|BASE|CAM|fixture/);
    } finally {
      output.mock.restore();
      await bridge.close();
    }
  }
});

const presetLogin = { username: 'fixture', password: 'fixture', country: 'NL' };
const presetsAvailable = { available: true, status: 'experimental' as const, reason: null };
/** A fixture whose camera reports the given presets capability, or none like client 0.30.2 (#229). */
function presetFixture(presets?: { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null }) {
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), ...(presets ? { presets } : {}) });
  return f;
}
test('a preset move reaches the client once with a 50-second signal and resolves on acceptance (#229)', async (t) => {
  const f = presetFixture(presetsAvailable);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  try {
    await assert.rejects(f.backend.presets.move('CAM', 0), { code: 'not_connected', status: 503 });
    await f.backend.login(presetLogin);
    // The client's capability reaches the inventory unchanged, so HA can gate on it.
    assert.deepEqual(f.backend.inventory()[0]?.capabilities?.presets, presetsAvailable);
    let changes = 0;
    f.backend.on('change', () => changes++);
    timeouts.length = 0;
    for (const preset of [0, 1, 2, 3]) await f.backend.presets.move('CAM', preset);
    assert.deepEqual(f.moves.map(({ id, preset }) => [id, preset]), [['CAM', 0], ['CAM', 1], ['CAM', 2], ['CAM', 3]]);
    assert.ok(f.moves.every(({ signal }) => signal instanceof AbortSignal && !signal.aborted));
    assert.deepEqual(timeouts, [50000, 50000, 50000, 50000]);
    assert.equal(changes, 4);
    assert.deepEqual(f.backend.presets.metrics, { commands: 4, accepted: 4, rejected: 0, unconfirmed: 0, refused: 0 });
  } finally {
    await f.backend.close();
  }
});
test('a preset move is refused before the client for an invalid preset, a camera without presets or no connection (#229)', async () => {
  for (const presets of [undefined, { available: false, status: 'unsupported' as const, reason: 'operation_outside_hardware_scope' }]) {
    const f = presetFixture(presets);
    try {
      await f.backend.login(presetLogin);
      let changes = 0;
      f.backend.on('change', () => changes++);
      for (const bad of [undefined, null, '1', 'PRESET_1', true, 1.5, -1, 4, Number.NaN, Infinity, [0], {}])
        await assert.rejects(f.backend.presets.move('CAM', bad), { code: 'invalid_preset', status: 400 }, String(bad));
      // A camera reported without presets, like by client 0.30.2, is unavailable, as are unknown serials and HomeBases.
      for (const serial of ['CAM', 'OTHER', 'BASE'])
        await assert.rejects(f.backend.presets.move(serial, 0), { code: 'capability_unavailable', status: 503 }, serial);
      f.client.connected = false;
      await assert.rejects(f.backend.presets.move('CAM', 0), { code: 'not_connected', status: 503 });
      assert.deepEqual(f.moves, []);
      assert.equal(changes, 0);
      assert.deepEqual(f.backend.presets.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
    } finally {
      await f.backend.close();
    }
  }
});
test('a refreshed presets capability gates the next move without a client call (#229)', async () => {
  let presets = presetsAvailable as { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null };
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), presets });
  try {
    await f.backend.login(presetLogin);
    await f.backend.presets.move('CAM', 1);
    presets = { available: false, status: 'unsupported', reason: 'camera_media_unverified' };
    // The device event refreshes the capability in the background.
    f.client.emit('device', devices[1]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.backend.inventory()[0]?.capabilities?.presets?.available, false);
    await assert.rejects(f.backend.presets.move('CAM', 1), { code: 'capability_unavailable' });
    assert.deepEqual(f.moves.map(({ preset }) => preset), [1]);
  } finally {
    await f.backend.close();
  }
});
test('every library failure of a preset move becomes a fixed code and is counted once (#229)', async () => {
  const f = presetFixture(presetsAvailable);
  try {
    await f.backend.login(presetLogin);
    let changes = 0;
    f.backend.on('change', () => changes++);
    const cases: [unknown, string, number][] = [
      [new EufyError('preset_move_unconfirmed', -133), 'preset_unconfirmed', 504],
      [new EufyError('preset_move_unconfirmed', -134), 'preset_unconfirmed', 504],
      [new EufyError('preset_move_unconfirmed'), 'preset_unconfirmed', 504],
      [new EufyError('preset_move_rejected', -1), 'preset_rejected', 502],
      [new EufyError('station_busy'), 'station_busy', 409],
      [new EufyError('connection_busy'), 'station_busy', 409],
      [new EufyError('operation_outside_hardware_scope'), 'capability_unavailable', 503],
      [new EufyError('camera_media_unverified'), 'capability_unavailable', 503],
      [new EufyError('unknown_camera'), 'capability_unavailable', 503],
      [new EufyError('invalid_preset'), 'invalid_preset', 400],
      [new EufyError('cancelled'), 'preset_not_sent', 503],
      [new EufyError('preset_move_failed'), 'preset_not_sent', 503],
      [new EufyError('connection_timeout'), 'preset_not_sent', 503],
      [new EufyError('unknown_station'), 'preset_not_sent', 503],
      // Whether an unclassified failure sent the move is unknown.
      [new Error('PRIVATE detail'), 'preset_unconfirmed', 504],
    ];
    let total = 0;
    for (const [failure, code, status] of cases) {
      const label = `${(failure as EufyError).code ?? 'Error'} -> ${code}`;
      let calls = 0;
      f.client.moveToPreset = async () => {
        calls++;
        total++;
        throw failure;
      };
      await assert.rejects(
        f.backend.presets.move('CAM', 3),
        (error: Error & { code?: string; status?: number }) =>
          error.code === code && error.status === status && error.message === code,
        label,
      );
      // The bridge never retries, also not after an unconfirmed or unclassified failure.
      assert.equal(calls, 1, label);
    }
    assert.equal(total, cases.length);
    assert.equal(changes, cases.length);
    assert.deepEqual(f.backend.presets.metrics, { commands: 15, accepted: 0, rejected: 1, unconfirmed: 4, refused: 10 });
  } finally {
    await f.backend.close();
  }
});
test('every library failure of a guard mode change becomes a fixed code and is never retried (#349)', async () => {
  const f = presetFixture(presetsAvailable);
  try {
    await f.backend.login(presetLogin);
    let changes = 0;
    f.backend.on('change', () => changes++);
    const cases: [unknown, string, number][] = [
      [new EufyError('guard_mode_unconfirmed'), 'station_unconfirmed', 503],
      [new EufyError('guard_mode_rejected', -104), 'station_rejected', 503],
      [new EufyError('guard_mode_superseded'), 'station_superseded', 409],
      [new EufyError('station_busy'), 'station_busy', 409],
      [new EufyError('connection_busy'), 'station_busy', 409],
      [new EufyError('invalid_guard_mode'), 'invalid_mode', 400],
      [new EufyError('authentication_required'), 'station_unavailable', 503],
      [new EufyError('unknown_station'), 'station_unavailable', 503],
      [new EufyError('operation_outside_hardware_scope'), 'station_unavailable', 503],
      // The client sent nothing: no answer, also after its one reconnect.
      [new EufyError('device_request_timeout'), 'station_unreachable', 503],
      [new EufyError('device_disconnected'), 'station_unreachable', 503],
      [new EufyError('device_connection_failed'), 'station_unreachable', 503],
      [new EufyError('cancelled'), 'station_unreachable', 503],
      // Whether an unclassified failure sent the command is unknown.
      [new Error('PRIVATE detail'), 'station_unconfirmed', 503],
    ];
    for (const [failure, code, status] of cases) {
      const label = `${(failure as EufyError).code ?? 'Error'} -> ${code}`;
      let calls = 0;
      f.client.setGuardMode = async () => {
        calls++;
        throw failure;
      };
      await assert.rejects(
        f.backend.stations.setMode('BASE', 1),
        (error: Error & { code?: string; status?: number }) =>
          error.code === code && error.status === status && error.message === code,
        label,
      );
      assert.equal(calls, 1, label);
    }
    assert.equal(changes, cases.length);
    assert.deepEqual(f.backend.stations.metrics, { commands: cases.length, accepted: 0, failed: cases.length });
  } finally {
    await f.backend.close();
  }
});
test('the bridge bounds a guard mode change at 50 s, above the client and below the integration (#349)', async () => {
  const f = presetFixture(presetsAvailable);
  const timeout = AbortSignal.timeout;
  const bounds: number[] = [];
  try {
    await f.backend.login(presetLogin);
    let aborted: boolean | undefined;
    const set = f.client.setGuardMode;
    f.client.setGuardMode = async (id: string, mode: number, signal?: AbortSignal) => {
      aborted = signal?.aborted;
      return set(id, mode);
    };
    AbortSignal.timeout = (ms: number) => {
      bounds.push(ms);
      return timeout.call(AbortSignal, ms);
    };
    await f.backend.stations.setMode('BASE', 1);
    assert.equal(aborted, false);
    // The client's own bound is 45 s, one reconnect included. The integration waits 62 s.
    assert.deepEqual(bounds, [50_000]);
  } finally {
    AbortSignal.timeout = timeout;
    await f.backend.close();
  }
});
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};
/**
 * A bridge whose camera reached START and never answered, so no stop can
 * confirm it. The client freed its session and the hub keeps the camera
 * stopping. After three stop attempts three seconds apart a tick may start the
 * one-shot HomeBase recovery, which calls `recover` (#229).
 */
async function stoppingBridge(
  t: TestContext,
  recover: () => Promise<{ confirmed: boolean; reason: 'device' }>,
  setup?: (f: ReturnType<typeof presetFixture>) => void,
) {
  const { Eufy } = await import('../src/eufy.js');
  const f = presetFixture(presetsAvailable);
  let issued!: () => void;
  const reached = new Promise<void>((resolve) => {
    issued = resolve;
  });
  f.client.startLive = async (_id: string, options?: { signal?: AbortSignal; onProgress?: (progress: { stage: string; elapsedMs: number }) => void }) => {
    options?.onProgress?.({ stage: 'start_issued', elapsedMs: 1 });
    issued();
    return new Promise<never>((_resolve, reject) =>
      options?.signal?.addEventListener('abort', () => reject(new EufyError('cancelled')), { once: true }));
  };
  const recoveries: string[] = [];
  f.client.ensureLiveStopped = (id: string) => {
    recoveries.push(id);
    return recover();
  };
  let clock = performance.now();
  t.mock.method(performance, 'now', () => clock);
  setup?.(f);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  t.after(() => bridge.close());
  await bridge.login(presetLogin);
  const viewer = { bufferedAmount: 0, send: () => {}, close: () => {} };
  assert.equal(bridge.hub.attach('CAM', viewer), true);
  await reached;
  bridge.hub.detach('CAM', viewer);
  await settle();
  assert.equal(bridge.hub.phase('CAM'), 'stopping');
  assert.equal(bridge.hub.active, 0);
  assert.equal(bridge.hub.recoveringStation, false);
  const ticks = async (count: number) => {
    for (let i = 0; i < count; i++) {
      clock += 3000;
      bridge.hub.tick();
      await settle();
    }
  };
  return { f, bridge, recoveries, ticks };
}
const confirmed = async () => ({ confirmed: true, reason: 'device' as const });
const moved = (f: ReturnType<typeof presetFixture>) => f.moves.map(({ id, preset }) => [id, preset]);
test('a preset move while a camera is stopping and no recovery runs reaches the client once (#229)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed);
  assert.equal(bridge.hub.recoveryDue, false, 'The stop attempts are not done yet');
  await bridge.movePreset('CAM', 1);
  assert.deepEqual(moved(f), [['CAM', 1]]);
  assert.deepEqual(f.backend.presets.metrics, { commands: 1, accepted: 1, rejected: 0, unconfirmed: 0, refused: 0 });
  // A settled move leaves the HomeBase to the recovery.
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  assert.deepEqual(moved(f), [['CAM', 1]]);
});
test('a preset move during a running HomeBase recovery is refused before the client (#229)', async (t) => {
  let recover!: () => void;
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, () => new Promise((resolve) => {
    recover = () => resolve({ confirmed: true, reason: 'device' });
  }));
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.recoveringStation, true);
  await assert.rejects(bridge.movePreset('CAM', 1), { code: 'station_busy', status: 409 });
  // A recovery that is still running holds the HomeBase also after the camera confirmed its stop.
  bridge.hub.stopped('CAM');
  assert.equal(bridge.hub.phase('CAM'), undefined);
  await assert.rejects(bridge.movePreset('CAM', 2), { code: 'station_busy', status: 409 });
  assert.deepEqual(f.moves, [], 'No refused move reaches the client');
  assert.deepEqual(f.backend.presets.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
  recover();
  await settle();
  assert.equal(bridge.hub.recoveringStation, false);
  assert.equal(bridge.hub.quarantined, 0);
  await bridge.movePreset('CAM', 2);
  assert.deepEqual(moved(f), [['CAM', 2]]);
  assert.deepEqual(f.backend.presets.metrics, { commands: 1, accepted: 1, rejected: 0, unconfirmed: 0, refused: 0 });
});
test('a HomeBase recovery waits for a preset move in flight and starts on a later tick (#229)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed);
  let answer!: () => void;
  f.client.moveToPreset = async (id: string, preset: number, signal?: AbortSignal) => {
    f.moves.push({ id, preset, signal });
    // Only the first move hangs, so a move that wrongly passes the guard fails the test at once.
    if (f.moves.length > 1) return { preset, elapsedMs: 1 };
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    throw new EufyError('preset_move_unconfirmed');
  };
  const move = bridge.movePreset('CAM', 3);
  await settle();
  assert.deepEqual(moved(f), [['CAM', 3]]);
  // Well past the third stop attempt the move still holds the HomeBase.
  await ticks(6);
  assert.deepEqual(recoveries, [], 'No recovery races a move in flight');
  assert.equal(bridge.hub.recoveringStation, false);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 0, recovery_completed: 0, recovery_failed: 0 });
  // The due recovery refuses new moves, so moves cannot postpone it without bound.
  assert.equal(bridge.hub.recoveryDue, true);
  await assert.rejects(bridge.movePreset('CAM', 1), { code: 'station_busy', status: 409 });
  assert.deepEqual(moved(f), [['CAM', 3]], 'The refused move never reaches the client');
  // A failed move releases the HomeBase as well.
  answer();
  await assert.rejects(move, { code: 'preset_unconfirmed', status: 504 });
  assert.deepEqual(recoveries, []);
  await ticks(1);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  assert.equal(bridge.hub.phase('CAM'), undefined);
  assert.deepEqual(moved(f), [['CAM', 3]]);
});
test('a preset move after a failed HomeBase recovery reaches the client once (#229)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, async () => {
    throw new EufyError('station_busy');
  });
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 0, recovery_failed: 1 });
  // The hub keeps the camera stopping until a bridge restart and never retries the recovery.
  await ticks(10);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.phase('CAM'), 'stopping');
  assert.equal(bridge.hub.recoveringStation, false);
  assert.equal(bridge.hub.recoveryDue, false, 'A failed recovery is never due again');
  await bridge.movePreset('CAM', 0);
  assert.deepEqual(moved(f), [['CAM', 0]]);
  assert.deepEqual(f.backend.presets.metrics, { commands: 1, accepted: 1, rejected: 0, unconfirmed: 0, refused: 0 });
});
/**
 * Records each guard mode change the client receives as [HomeBase, mode]. The
 * first one waits for `answer` when `hang` is set. A HomeBase in `locked` is
 * refused with station_busy, as the client's own lock does during
 * ensureLiveStopped.
 */
function guardModes(f: ReturnType<typeof presetFixture>, hang = false, locked = new Set<string>()) {
  const modes: [string, number][] = [];
  const control = { answer: () => {} };
  const set = f.client.setGuardMode;
  f.client.setGuardMode = async (id: string, mode: number) => {
    modes.push([id, mode]);
    if (locked.has(id)) throw new EufyError('station_busy');
    // Only the first change hangs, so a change that wrongly passes the gate fails the test at once.
    if (hang && modes.length === 1) await new Promise<void>((resolve) => { control.answer = resolve; });
    return set(id, mode);
  };
  return { modes, control };
}
test('a HomeBase recovery waits for a guard mode change in flight and starts on a later tick', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed);
  const { modes, control } = guardModes(f, true);
  const change = bridge.setMode('BASE', 1);
  await settle();
  assert.deepEqual(modes, [['BASE', 1]]);
  // Well past the third stop attempt the change still holds the HomeBase.
  await ticks(6);
  assert.deepEqual(recoveries, [], 'No recovery races a guard mode change in flight');
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 0, recovery_completed: 0, recovery_failed: 0 });
  // The due recovery refuses new HomeBase commands, so they cannot postpone it without bound.
  assert.equal(bridge.hub.recoveryDue, true);
  await assert.rejects(bridge.setMode('BASE', 0), { code: 'station_busy', status: 409 });
  await assert.rejects(bridge.movePreset('CAM', 1), { code: 'station_busy', status: 409 });
  // A request that is invalid anyway keeps its own code. 6 (Off) is a valid
  // request since #275, so 7 stands for a mode no HomeBase accepts.
  await assert.rejects(bridge.setMode('BASE', 7), { code: 'invalid_mode', status: 400 });
  await assert.rejects(bridge.setMode('BASE', '1'), { code: 'invalid_mode', status: 400 });
  assert.deepEqual(modes, [['BASE', 1]], 'The refused change never reaches the client');
  assert.deepEqual(f.moves, []);
  control.answer();
  await change;
  assert.deepEqual(recoveries, []);
  await ticks(1);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  assert.equal(bridge.hub.phase('CAM'), undefined);
  await bridge.setMode('BASE', 0);
  assert.deepEqual(modes, [['BASE', 1], ['BASE', 0]]);
});
test('a guard mode change during a running HomeBase recovery is left to the client lock of that HomeBase', async (t) => {
  // As the client's ensureLiveStopped does, the recovery holds the lock of its HomeBase until it settles.
  const locked = new Set<string>();
  let recover!: () => void;
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, () => {
    locked.add('BASE');
    return new Promise((resolve) => {
      recover = () => {
        locked.delete('BASE');
        resolve({ confirmed: true, reason: 'device' });
      };
    });
  }, (f) => {
    const discover = f.client.discoverDevices;
    f.client.discoverDevices = async () => {
      const result = await discover();
      const base = result.devices.find((device) => device.id === 'BASE')!;
      return { ...result, devices: [...result.devices, { ...base, id: 'BASE2', stationId: 'BASE2', name: 'HomeBase 2' }] };
    };
  });
  const { modes } = guardModes(f, false, locked);
  assert.deepEqual(f.backend.stations.inventory().map((station) => station.serial), ['BASE', 'BASE2']);
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.recoveringStation, true);
  assert.equal(bridge.hub.recoveryDue, false);
  // The bridge does not refuse during a running recovery. Another HomeBase's change goes ahead.
  await bridge.setMode('BASE2', 1);
  // On the recovered HomeBase the client's lock refuses it, also with 409.
  await assert.rejects(bridge.setMode('BASE', 0), { code: 'station_busy', status: 409 });
  assert.deepEqual(modes, [['BASE2', 1], ['BASE', 0]]);
  assert.deepEqual(f.backend.stations.metrics, { commands: 2, accepted: 1, failed: 1 });
  assert.equal(bridge.hub.recoveringStation, true, 'Neither change ended the recovery');
  recover();
  await settle();
  assert.equal(bridge.hub.recoveringStation, false);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  await bridge.setMode('BASE', 2);
  assert.deepEqual(modes, [['BASE2', 1], ['BASE', 0], ['BASE', 2]]);
  assert.equal(f.backend.stations.inventory().find((station) => station.serial === 'BASE')?.guard_mode, 2);
});
test('a guard mode change while a camera is stopping and no recovery runs reaches the client once', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed);
  const { modes } = guardModes(f);
  assert.equal(bridge.hub.recoveryDue, false, 'The stop attempts are not done yet');
  await bridge.setMode('BASE', 1);
  assert.deepEqual(modes, [['BASE', 1]]);
  for (const bad of [6, '1', null, undefined, 1.5])
    await assert.rejects(bridge.setMode('BASE', bad), { code: 'invalid_mode', status: 400 }, String(bad));
  assert.deepEqual(modes, [['BASE', 1]], 'An invalid mode never reaches the client');
  // A settled change leaves the HomeBase to the recovery.
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  assert.deepEqual(modes, [['BASE', 1]]);
});

// #275: HomeBase accessories and recognized chimes. Synthetic serials only.
const accessoryRow = (
  device_sn: string,
  parent_sn: string,
  device_model: string,
  device_type: number,
  main_sw_version: string,
  device_channel: number,
) => ({
  category: 'eufy_security',
  device_sn,
  parent_sn,
  device_model,
  device_type,
  device_channel,
  main_sw_version,
  main_hw_version: '0.0.1',
  device_name: 'PRIVATE_NAME',
  p2p_did: 'PRIVATE_DID',
  p2p_license: 'PRIVATE_LICENSE',
  member: { admin_user_id: 'PRIVATE_ADMIN' },
  params: [{ param_type: 1176, param_value: '192.168.1.42' }],
});
// A raw inventory through the installed client, so a pin without the
// accessory profiles fails here even when its version string matches.
test('raw T8900, T8960 and T8026 rows through the shipped client become accessories, never cameras or HomeBases (#275)', async () => {
  const f = fixture();
  const faults: unknown[][] = [];
  f.backend.on('backend_fault', (...args) => faults.push(args));
  const connected: string[] = [];
  const connect = f.client.connectStation;
  f.client.connectStation = async (id: string) => {
    connected.push(id);
    return connect();
  };
  const rows = [
    accessoryRow('BASE', '', 'T8030', 18, '3.8.8.0', 0),
    accessoryRow('H3_CAM', 'BASE', 'T8215', 97, '2.0.1.4', 1),
    accessoryRow('H3_DOOR', 'BASE', 'T8900', 2, '', 2),
    accessoryRow('H3_KEYPAD', 'BASE', 'T8960', 11, '0.0.1.7', 3),
    accessoryRow('CHIME', 'CHIME', 'T8026', 600, '1.0.2.7', 0),
    // Rows the client keeps rejected: another type, a neighbour model, a
    // sensor without its HomeBase and a chime under a HomeBase.
    accessoryRow('H3_DOOR_TYPE', 'BASE', 'T8900', 3, '', 4),
    accessoryRow('H3_MOTION', 'BASE', 'T8910', 10, '', 5),
    accessoryRow('LOST_DOOR', 'NOWHERE', 'T8900', 2, '', 6),
    accessoryRow('CHIME_UNDER', 'BASE', 'T8026', 600, '1.0.2.7', 7),
  ];
  const actual = Object.assign(Object.create(EufyMegaClient.prototype), {
    experimentalStandalone: false,
    cloud: { call: async () => ({ devices: rows }) },
  }) as EufyMegaClient;
  f.client.discoverDevices = () => actual.discoverDevices();
  try {
    assert.equal((await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' })).state, 'connected');
    // Only the HomeBase is connected. No accessory or chime gets a session.
    assert.deepEqual(connected, ['BASE']);
    assert.deepEqual(f.backend.inventory().map((camera) => camera.model), ['T8215']);
    assert.deepEqual(f.backend.stations.inventory().map((station) => station.serial), ['BASE']);
    assert.deepEqual(
      f.backend.accessories().map((row) => [row.serial, row.model, row.category, row.station, row.software]),
      [
        ['H3_DOOR', 'T8900', 'entry_sensor', 'BASE', ''],
        ['H3_KEYPAD', 'T8960', 'keypad', 'BASE', '0.0.1.7'],
        ['CHIME', 'T8026', 'chime', null, '1.0.2.7'],
      ],
    );
    // Admitted accessories raise no fault. The rejected rows keep theirs, and
    // the sensor and chime outside their topology share one unsupported_station.
    assert.deepEqual(faults, [
      ['unsupported_device', 'device_model=T8900 device_type=3'],
      ['unsupported_device', 'device_model=T8910 device_type=10'],
      ['unsupported_station'],
    ]);
    const report = f.backend.supportReport();
    const summary = report.last_discovery.find((r) => r.event === 'summary')!;
    assert.equal(summary.cameras, 1);
    assert.equal(summary.stations, 1);
    assert.equal(summary.accessories, 3);
    const base = report.last_discovery.find((r) => r.event === 'device' && r.model === 'T8030')!;
    assert.deepEqual(
      report.last_discovery
        .filter((r) => r.event === 'accessory')
        .map((r) => [r.ref, r.inventory_row, r.category, r.model, r.device_type, r.firmware, r.has_station, r.owner_ref]),
      [
        [3, 2, 'entry_sensor', 'T8900', 2, 'unavailable', true, base.ref],
        [4, 3, 'keypad', 'T8960', 11, '0.0.1.7', true, base.ref],
        [5, 4, 'chime', 'T8026', 600, '1.0.2.7', false, undefined],
      ],
    );
    const end = report.last_discovery.find((r) => r.event === 'end')!;
    assert.equal(end.rows, report.last_discovery.length - 2);
    // Accessory rows are inventory rows, not recent events.
    assert.equal(report.recent_events.some((r) => r.event === 'accessory'), false);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|192\.168\.1\.42|BASE|H3_|CHIME|NOWHERE/);
  } finally {
    await f.backend.close();
  }
});
/** Client accessory rows and readings that give the shared integration fixture's frame. */
function fixtureAccessories() {
  const reading = (value: boolean, source: 'p2p' | 'push' | 'cloud', observedAt: string, live: boolean) => ({
    value,
    source,
    observedAt,
    live,
  });
  const accessories = [
    { id: 'SYNTHSENS001', index: 2, stationId: 'SYNTHHB30001', category: 'entry_sensor', model: 'T8900', deviceType: 2, name: 'Synthetic front door', firmware: null, hardware: '0.0.1' },
    { id: 'SYNTHSENS002', index: 3, stationId: 'SYNTHHB30001', category: 'entry_sensor', model: 'T8900', deviceType: 2, name: 'Synthetic back door', firmware: null, hardware: '0.0.1' },
    { id: 'SYNTHKEYP001', index: 4, stationId: 'SYNTHHB30001', category: 'keypad', model: 'T8960', deviceType: 11, name: 'Synthetic keypad', firmware: '0.0.1.7', hardware: '0.0.1' },
    { id: 'SYNTHCHIM001', index: 5, stationId: null, category: 'chime', model: 'T8026', deviceType: 600, name: 'Synthetic chime', firmware: '1.0.2.7', hardware: '1.0.0.0' },
  ] as const;
  const states = new Map<string, unknown>([
    ['SYNTHSENS001', { id: 'SYNTHSENS001', stationId: 'SYNTHHB30001', category: 'entry_sensor', readings: {
      open: reading(true, 'p2p', '2026-11-19T10:00:00.000Z', true),
      batteryLow: reading(false, 'cloud', '2026-11-19T09:00:00.000Z', false),
    } }],
    ['SYNTHSENS002', { id: 'SYNTHSENS002', stationId: 'SYNTHHB30001', category: 'entry_sensor', readings: {
      open: reading(false, 'cloud', '2026-11-19T09:00:00.000Z', false),
      batteryLow: null,
    } }],
    ['SYNTHKEYP001', { id: 'SYNTHKEYP001', stationId: 'SYNTHHB30001', category: 'keypad', readings: {
      batteryLow: reading(false, 'p2p', '2026-11-19T10:00:00.000Z', true),
      charging: reading(true, 'p2p', '2026-11-19T10:00:00.000Z', true),
    } }],
    ['SYNTHCHIM001', { id: 'SYNTHCHIM001', stationId: null, category: 'chime', readings: {} }],
  ]);
  return { accessories, states };
}
const sharedStateFrame = JSON.parse(
  readFileSync(new URL('../../tests/fixtures/state-accessories.json', import.meta.url), 'utf8'),
) as { accessories: unknown[]; stations: { modes: number[]; extra_modes: number[]; mode_names: Record<string, string> }[] };
test('accessory rows match the shared integration fixture and each changed reading sends one state frame (#275)', async () => {
  const f = fixture();
  const { accessories, states } = fixtureAccessories();
  const base = { ...devices[0]!, id: 'SYNTHHB30001', stationId: 'SYNTHHB30001' };
  const camera = { ...devices[1]!, stationId: 'SYNTHHB30001' };
  f.client.discoverDevices = async () => ({ devices: [base, camera], relationships: [], issues: [], accessories: [...accessories] }) as DiscoveryResult;
  const asked: string[] = [];
  Object.assign(f.client, {
    getAccessoryState: async (id: string) => {
      asked.push(id);
      return states.get(id);
    },
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(asked, accessories.map((row) => row.id));
    assert.deepEqual(f.backend.accessories(), sharedStateFrame.accessories);
    let changes = 0;
    f.backend.on('change', () => changes++);
    const closed = { id: 'SYNTHSENS001', stationId: 'SYNTHHB30001', category: 'entry_sensor', readings: {
      open: { value: true, source: 'p2p', observedAt: '2026-11-19T10:00:00.000Z', live: false },
      batteryLow: null,
    } };
    f.client.emit('accessory', closed);
    assert.equal(changes, 1);
    assert.deepEqual(f.backend.accessories()[0]!.readings, {
      open: { value: true, source: 'p2p', observed_at: '2026-11-19T10:00:00.000Z', live: false },
      battery_low: null,
    });
    // An accessory the latest discovery did not admit changes nothing.
    f.client.emit('accessory', { ...closed, id: 'UNKNOWN' });
    assert.equal(changes, 1);
    assert.equal(f.backend.accessories().length, 4);
    // A malformed reading is reported as unknown, the row stays.
    f.client.emit('accessory', { ...closed, readings: { open: { value: 'yes', source: 'p2p', observedAt: 'x', live: true }, batteryLow: { value: true, source: 'radio', observedAt: 'x', live: true } } });
    assert.equal(changes, 2);
    assert.deepEqual(f.backend.accessories()[0]!.readings, { open: null, battery_low: null });
    // A category this bridge does not know keeps the frame intact, without readings.
    assert.deepEqual(accessoryInfo({ ...accessories[0], category: 'siren' } as never, states.get('SYNTHSENS001') as never).readings, {});
    // A reading a category does not have never reaches the frame.
    f.client.emit('accessory', { ...states.get('SYNTHCHIM001') as object, readings: { open: closed.readings.open } });
    assert.deepEqual(f.backend.accessories()[3]!.readings, {});
    // An accessory is never a camera or a HomeBase.
    assert.equal(f.backend.hasCamera('SYNTHSENS001'), false);
    f.client.emit('station', { id: 'SYNTHKEYP001', connected: true, guardMode: 6, currentMode: 6, alarm: false, alarmDelay: 0, armDelay: 0, commandEncryption: null });
    assert.equal((f.backend as any).stationStates.has('SYNTHKEYP001'), false);
    assert.deepEqual(f.backend.stations.inventory().map((station) => station.serial), ['SYNTHHB30001']);
  } finally {
    await f.backend.close();
  }
  assert.deepEqual(f.backend.accessories(), []);
});
test('a rediscovery keeps the previous accessory readings until the new ones are read (#275)', async () => {
  const f = fixture();
  const { accessories, states } = fixtureAccessories();
  const base = { ...devices[0]!, id: 'SYNTHHB30001', stationId: 'SYNTHHB30001' };
  const camera = { ...devices[1]!, stationId: 'SYNTHHB30001' };
  f.client.discoverDevices = async () => ({ devices: [base, camera], relationships: [], issues: [], accessories: [...accessories] }) as DiscoveryResult;
  Object.assign(f.client, { getAccessoryState: async (id: string) => states.get(id) });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const before = f.backend.accessories();
    assert.deepEqual(before, sharedStateFrame.accessories);
    const during: unknown[] = [];
    const closed = { id: 'SYNTHSENS001', stationId: 'SYNTHHB30001', category: 'entry_sensor', readings: {
      open: { value: false, source: 'push', observedAt: '2026-11-19T10:05:00.000Z', live: true },
      batteryLow: null,
    } };
    Object.assign(f.client, {
      getAccessoryState: async (id: string) => {
        // A frame sent while discovery reads the readings, as a client event would trigger.
        during.push(f.backend.accessories());
        const state = states.get(id);
        // The sensor changes after its own reading was read, while the keypad is still read.
        if (id === 'SYNTHKEYP001') f.client.emit('accessory', closed);
        return state;
      },
    });
    await (f.backend as any).discover();
    for (const frame of during.slice(0, 2)) assert.deepEqual(frame, before);
    // The change during discovery is kept in the new readings.
    assert.deepEqual(f.backend.accessories()[0]!.readings, {
      open: { value: false, source: 'push', observed_at: '2026-11-19T10:05:00.000Z', live: true },
      battery_low: null,
    });
    assert.deepEqual(f.backend.accessories().slice(1), sharedStateFrame.accessories.slice(1));
  } finally {
    await f.backend.close();
  }
});
test('a rediscovery whose readings fail at transport level keeps the previous readings (#275)', async () => {
  const f = fixture();
  const { accessories, states } = fixtureAccessories();
  const base = { ...devices[0]!, id: 'SYNTHHB30001', stationId: 'SYNTHHB30001' };
  const camera = { ...devices[1]!, stationId: 'SYNTHHB30001' };
  f.client.discoverDevices = async () => ({ devices: [base, camera], relationships: [], issues: [], accessories: [...accessories] }) as DiscoveryResult;
  Object.assign(f.client, { getAccessoryState: async (id: string) => states.get(id) });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    const before = f.backend.accessories();
    assert.deepEqual(before, sharedStateFrame.accessories);
    // A command in flight makes the transport reload refuse every read.
    Object.assign(f.client, { getAccessoryState: async () => { throw new EufyError('devices_busy'); } });
    await (f.backend as any).discover().catch(() => undefined);
    assert.deepEqual(f.backend.accessories(), before);
  } finally {
    await f.backend.close();
  }
});
test('a client without accessory support gives an empty list and rows without readings (#275)', async () => {
  const f = fixture();
  const { accessories } = fixtureAccessories();
  f.client.discoverDevices = async () => ({ devices, relationships: [], issues: [], accessories: [accessories[0]] }) as DiscoveryResult;
  Object.assign(f.client, { getAccessoryState: async () => { throw new EufyError('unknown_device'); } });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.accessories().map((row) => row.readings), [{ open: null, battery_low: null }]);
  } finally {
    await f.backend.close();
  }
  const g = fixture();
  try {
    await g.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(g.backend.accessories(), []);
    assert.deepEqual(g.backend.stations.inventory().map((station) => station.extra_modes), [[]]);
    assert.equal(g.backend.supportReport().accessory_observations, null);
  } finally {
    await g.backend.close();
  }
});
test('HomeBase 2 uses only its own granted modes in a mixed account, including direct requests (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const sent: [string, number][] = [];
  const base: Device = { ...devices[0]!, id: 'B2', stationId: 'B2', name: 'Other', model: 'T8010',
    firmware: '3.4.2.6', guardModeNames: { 4: 'Night' } };
  // The published client can declare this station read-only. The candidate
  // also supplies the positive grant.
  Object.assign(base, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [...devices, base], relationships: [], issues: [] });
  const modes = [0, 1, 2, 4, 47, 63];
  const state = (id: string) => ({
    id, connected: true, guardMode: 2, currentMode: 1, alarm: false, alarmDelay: 0, armDelay: 0,
    commandEncryption: 'lan-derived' as const,
    availableModes: id === 'B2' ? [...modes, 4, 6, 99] : [0, 1, 2, 3, 4, 5, 6, 47, 63],
  });
  f.client.refreshStationState = async (id: string) => state(id);
  f.client.setGuardMode = async (id: string, mode: number) => {
    sent.push([id, mode]);
    return { confirmed: true, commandSent: true, state: { ...state(id), guardMode: mode } };
  };
  await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
  const row = (id = 'B2') => f.backend.stations.inventory().find((s) => s.serial === id)!;
  assert.deepEqual(row().modes, modes);
  assert.equal(row().listed_modes_only, true);
  assert.equal(row('BASE').listed_modes_only, undefined);
  assert.deepEqual(row().extra_modes, []);
  assert.deepEqual(row().mode_names, { 4: 'Night' });
  assert.deepEqual(row('BASE').extra_modes, [6]);
  for (const mode of [3, 5, 6, 99, '1'])
    await assert.rejects(f.backend.stations.setMode('B2', mode), { code: 'invalid_mode' });
  assert.deepEqual(sent, []);
  for (const mode of modes) {
    await f.backend.stations.setMode('B2', mode);
    assert.equal(row().guard_mode, mode);
    assert.equal(row().current_mode, 1);
  }
  assert.deepEqual(sent, modes.map((mode) => ['B2', mode]));
  for (const patch of [
    { availableModes: [] }, { availableModes: undefined }, { availableModes: '0' },
    { availableModes: ['0', false, 6, 99] }, { connected: false },
    { commandEncryption: null }, { commandEncryption: 'none' },
  ]) {
    f.client.emit('station', { ...state('B2'), ...patch });
    assert.deepEqual(row().modes, []);
    assert.deepEqual(row().extra_modes, []);
    await assert.rejects(f.backend.stations.setMode('B2', 0), { code: 'invalid_mode' });
  }
  f.client.emit('station', { ...state('B2'), commandEncryption: 'cipher' });
  assert.deepEqual(row().modes, modes);
  f.client.emit('device', { ...base, guardModeControl: false });
  assert.deepEqual(row().modes, []);
  await assert.rejects(f.backend.stations.setMode('B2', 1), { code: 'invalid_mode' });
  assert.equal(sent.length, modes.length);
  await f.backend.stations.setMode('BASE', 6);
  assert.deepEqual(sent.at(-1), ['BASE', 6]);
});
test('session loss before a queued HomeBase 2 write is distinct from lost confirmation (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const base: Device = { ...devices[0]!, model: 'T8010' };
  Object.assign(base, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [base, devices[1]!], relationships: [], issues: [] });
  const state = { ...await f.client.connectStation(), availableModes: [0, 1, 63] };
  f.client.refreshStationState = async () => state;
  await f.backend.login(login);
  let issue = 'invalid_guard_mode';
  f.client.setGuardMode = async () => {
    f.client.connected = false;
    throw new EufyError(issue);
  };
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'station_unavailable', status: 503 });
  assert.equal(f.backend.stations.inventory()[0]!.connected, false);
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'station_unavailable', status: 503 });
  assert.equal(f.backend.stations.metrics.commands, 1);
  f.client.connected = true;
  issue = 'guard_mode_unconfirmed';
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'station_unconfirmed', status: 503 });
  assert.equal(f.backend.stations.metrics.commands, 2);
});
test('a failed refresh or mismatched station state grants no modes on an explicit profile (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const base: Device = { ...devices[0]!, model: 'T8010' };
  Object.assign(base, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [base, devices[1]!], relationships: [], issues: [] });
  f.client.refreshStationState = async () => { throw new EufyError('device_request_timeout'); };
  await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
  assert.deepEqual(f.backend.stations.inventory()[0]!.modes, []);
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'invalid_mode' });
  const other = { ...await f.client.connectStation(), id: 'OTHER', availableModes: [63],
    alarm: true, alarmDelay: 10, armDelay: 8, guardMode: 63, currentMode: 63 };
  f.client.refreshStationState = async () => other;
  await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
  const row = f.backend.stations.inventory()[0]!;
  assert.deepEqual(row.modes, []);
  assert.deepEqual([row.connected, row.guard_mode, row.current_mode, row.alarm, row.alarm_delay, row.arm_delay],
    [false, null, null, false, 0, 0]);
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'invalid_mode' });
  assert.equal(f.backend.stations.metrics.commands, 0);
});
test('a HomeBase 2 without a discovery grant cannot inherit the legacy modes (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const base = { ...devices[0]!, model: 'T8010' };
  f.client.discoverDevices = async () => ({ devices: [base, devices[1]!], relationships: [], issues: [] });
  const state = { ...await f.client.connectStation(), availableModes: [1] };
  f.client.refreshStationState = async () => state;
  await f.backend.login(login);
  const row = f.backend.stations.inventory()[0]!;
  assert.deepEqual(row.modes, []);
  assert.equal(row.guard_mode, 1);
  for (const mode of [1, 63])
    await assert.rejects(f.backend.stations.setMode('BASE', mode), { code: 'invalid_mode' });
  assert.equal(f.backend.stations.metrics.commands, 0);
});
test('a provisional connection cannot enable Guard Mode and a failed refresh is retried (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const base: Device = { ...devices[0]!, model: 'T8010' };
  Object.assign(base, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [base, devices[1]!], relationships: [], issues: [] });
  const state = { ...await f.client.connectStation(), availableModes: [0, 1, 63] };
  f.client.refreshStationState = async () => state;
  await f.backend.login(login);
  const row = () => f.backend.stations.inventory()[0]!;
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  f.client.emit('station', { ...state, connected: false });
  let attempts = 0;
  const visible: number[][] = [];
  f.client.connectStation = async () => {
    attempts++;
    f.client.emit('station', state);
    visible.push(row().modes);
    return state;
  };
  f.client.refreshStationState = async () => {
    if (attempts === 1) throw new EufyError('device_request_timeout');
    return state;
  };
  await refresh();
  assert.equal(row().connected, false);
  assert.deepEqual(row().modes, []);
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'invalid_mode' });
  assert.equal(f.backend.stations.metrics.commands, 0);
  await refresh();
  assert.equal(attempts, 2);
  assert.deepEqual(visible, [[], []]);
  assert.equal(row().connected, true);
  assert.deepEqual(row().modes, [0, 1, 63]);
  // A confirmation naming someone else's station cannot change this panel.
  f.client.setGuardMode = async () => ({
    confirmed: true, commandSent: true, state: { ...state, id: 'OTHER', guardMode: 63 },
  });
  await assert.rejects(f.backend.stations.setMode('BASE', 63), { code: 'station_unconfirmed' });
  assert.equal(row().connected, false);
  assert.equal(row().guard_mode, null);
  assert.deepEqual(row().modes, []);
  // A close event while awaiting a read takes precedence over its stale answer.
  f.client.refreshStationState = async () => {
    f.client.emit('station', { ...state, connected: false });
    return state;
  };
  await refresh();
  assert.equal(row().connected, false);
  assert.deepEqual(row().modes, []);
});
test('a mixed account rediscovery keeps both connected stations and their alarms visible (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const second: Device = { ...devices[0]!, id: 'B2', stationId: 'B2', model: 'T8010' };
  Object.assign(second, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [...devices, second], relationships: [], issues: [] });
  const base = await f.client.connectStation();
  const state = (id: string) => ({
    ...base, id, availableModes: id === 'BASE' ? [0, 1, 6, 63] : [0, 1, 63],
  });
  f.client.refreshStationState = async (id: string) => state(id);
  await f.backend.login(login);
  const row = (id: string) => f.backend.stations.inventory().find((r) => r.serial === id)!;
  const frames: [boolean, number | null, number[], boolean][] = [];
  const secondFrames: [boolean, number | null, boolean][] = [];
  f.backend.on('change', () => {
    const station = row('BASE');
    if (station) frames.push([station.connected, station.guard_mode, station.extra_modes, station.alarm]);
    const other = row('B2');
    if (other) secondFrames.push([other.connected, other.guard_mode, other.alarm]);
  });
  const provisional: number[][] = [];
  const discoveryAlarms: [boolean, boolean, boolean][] = [];
  const discover = f.client.discoverDevices;
  f.client.discoverDevices = async () => {
    // Both edges of a short alarm can arrive before cloud discovery returns.
    for (const alarm of [true, false]) {
      f.client.emit('station', { ...state('B2'), alarm });
      discoveryAlarms.push([row('BASE').connected, row('B2').connected, row('B2').alarm]);
      provisional.push(row('B2').modes);
    }
    return discover();
  };
  f.client.connect = async () => {
    f.client.connected = true;
    return { state: 'connected' };
  };
  f.client.connectStation = async (id = 'BASE') => {
    f.client.emit('station', state(id));
    if (id === 'B2') provisional.push(row(id).modes);
    return state(id);
  };
  f.client.refreshStationState = async (id = 'BASE') => {
    f.client.emit('station', { ...state(id), alarm: true });
    if (id === 'B2') provisional.push(row(id).modes);
    return state(id);
  };
  f.client.connected = false;
  await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  assert.deepEqual(discoveryAlarms, [[true, true, true], [true, true, false]]);
  assert.deepEqual(provisional, [[], [], [], []]);
  assert.deepEqual(row('B2').modes, [0, 1, 63]);
  assert.ok(frames.length > 0);
  for (const [connected, guard, extra] of frames)
    assert.deepEqual([connected, guard, extra], [true, 1, [6]]);
  assert.ok(frames.some(([, , , alarm]) => alarm));
  for (const [connected, guard] of secondFrames)
    assert.deepEqual([connected, guard], [true, 1]);
  assert.ok(secondFrames.some(([, , alarm]) => alarm));
});
test('a disconnect during a read overrides stale success and both HomeBases retry (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const second: Device = { ...devices[0]!, id: 'B2', stationId: 'B2', model: 'T8010' };
  Object.assign(second, { guardModeControl: true });
  f.client.discoverDevices = async () => ({ devices: [second, ...devices], relationships: [], issues: [] });
  const base = await f.client.connectStation();
  const state = (id: string) => ({
    ...base, id, availableModes: id === 'BASE' ? [0, 1, 6, 63] : [0, 1, 63],
  });
  const calls: string[] = [];
  let disconnect = true;
  f.client.refreshStationState = async (id = 'BASE') => {
    calls.push(id);
    if (disconnect) f.client.emit('station', { ...state(id), connected: false });
    return state(id);
  };
  await f.backend.login(login);
  const inventory = () => f.backend.stations.inventory().map(row => [row.serial, row.connected, row.extra_modes]);
  assert.deepEqual(inventory(), [['B2', false, []], ['BASE', false, [6]]]);
  await assert.rejects(f.backend.stations.setMode('B2', 1), { code: 'invalid_mode' });
  disconnect = false;
  await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  assert.deepEqual(calls, ['B2', 'BASE', 'B2', 'BASE']);
  assert.deepEqual(inventory(), [['B2', true, []], ['BASE', true, [6]]]);
});
test('a failed idle reconnect retains only the original T8030 keypad permission (#554)', async (t) => {
  const f = fixture();
  t.after(() => f.backend.close());
  const state = { ...await f.client.connectStation(), availableModes: [0, 1, 6, 63] };
  f.client.refreshStationState = async () => state;
  await f.backend.login(login);
  const row = () => f.backend.stations.inventory()[0]!;
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  f.client.emit('station', { ...state, connected: false });
  f.client.refreshStationState = async () => { throw new EufyError('device_request_timeout'); };
  await refresh();
  assert.equal(row().connected, false);
  assert.deepEqual(row().extra_modes, [6]);
  await f.backend.stations.setMode('BASE', 6);
  assert.equal(f.backend.stations.metrics.accepted, 1);
  // An explicit revocation during a later disconnect must also be retained.
  f.client.emit('station', { ...state, connected: false });
  f.client.refreshStationState = async () => {
    f.client.emit('station', { ...state, connected: false, availableModes: [] });
    throw new EufyError('device_request_timeout');
  };
  await refresh();
  assert.deepEqual(row().modes, []);
  assert.deepEqual(row().extra_modes, []);
  await assert.rejects(f.backend.stations.setMode('BASE', 6), { code: 'invalid_mode' });
  // Fresh discovery cannot assume a previously admitted keypad is still paired.
  f.client.emit('station', { ...state, connected: false });
  f.client.refreshStationState = async () => { throw new EufyError('device_request_timeout'); };
  await f.backend.login();
  assert.deepEqual(row().extra_modes, []);
});
test('Off is offered and sent only where the client reports it settable, and modes never holds 6 (#275)', async () => {
  const f = fixture();
  const sent: [string, number][] = [];
  let available: number[] | undefined;
  const state = () => ({ id: 'BASE', connected: true, guardMode: 6, currentMode: 6, alarm: false, alarmDelay: 0, armDelay: 0, commandEncryption: 'lan-derived' as const, ...(available ? { availableModes: available } : {}) });
  f.client.connectStation = async () => state();
  f.client.refreshStationState = async () => state();
  let refuse = false;
  f.client.setGuardMode = async (id: string, mode: number) => {
    sent.push([id, mode]);
    if (refuse) throw new EufyError('invalid_guard_mode');
    return { confirmed: true, commandSent: true, state: { ...state(), guardMode: mode, currentMode: mode } };
  };
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    // A HomeBase in Off without a keypad reports Off, but does not offer it.
    let [row] = f.backend.stations.inventory();
    assert.equal(row!.guard_mode, 6);
    assert.deepEqual(row!.modes, [0, 1, 2, 3, 4, 5, 47, 63]);
    assert.deepEqual(row!.extra_modes, []);
    await assert.rejects(f.backend.stations.setMode('BASE', 6), { code: 'invalid_mode', status: 400 });
    assert.deepEqual(sent, []);
    assert.deepEqual(f.backend.stations.metrics, { commands: 0, accepted: 0, failed: 0 });
    available = [];
    f.client.emit('station', state());
    assert.deepEqual(f.backend.stations.inventory()[0]!.modes, []);
    await assert.rejects(f.backend.stations.setMode('BASE', 1), { code: 'invalid_mode' });
    assert.deepEqual(sent, []);
    // With a keypad the client reports 6 settable. Unknown modes it reports stay out.
    available = [0, 1, 2, 3, 4, 5, 6, 47, 63, 99];
    f.client.emit('station', state());
    [row] = f.backend.stations.inventory();
    assert.deepEqual(row!.modes, [0, 1, 2, 3, 4, 5, 47, 63]);
    assert.deepEqual(row!.extra_modes, [6]);
    await f.backend.stations.setMode('BASE', 6);
    assert.deepEqual(sent, [['BASE', 6]]);
    // The client's own refusal of a mode becomes invalid_mode, nothing else.
    refuse = true;
    await assert.rejects(f.backend.stations.setMode('BASE', 6), { code: 'invalid_mode', status: 400 });
    assert.deepEqual(f.backend.stations.metrics, { commands: 2, accepted: 1, failed: 1 });
    // The frame keeps the legacy list a 0.8.52 integration accepts, and matches the shared fixture.
    assert.deepEqual(row!.modes, sharedStateFrame.stations[0]!.modes);
    assert.deepEqual(row!.extra_modes, sharedStateFrame.stations[0]!.extra_modes);
  } finally {
    await f.backend.close();
  }
});
test('a HomeBase row carries the names of its custom guard modes, and no log or report does (#538)', async () => {
  const f = fixture();
  const discover = f.client.discoverDevices;
  let names: Record<number, string> | undefined;
  f.client.discoverDevices = async () => {
    const result = await discover();
    return {
      ...result,
      devices: result.devices.map((device: Device) =>
        device.kind === 'station' && names ? { ...device, guardModeNames: names } : device,
      ),
    };
  };
  const emitted: unknown[] = [];
  const emit = f.backend.emit.bind(f.backend);
  f.backend.emit = ((event: string, ...args: unknown[]) => {
    emitted.push([event, ...args]);
    return emit(event as never, ...(args as never[]));
  }) as typeof f.backend.emit;
  const login = () => f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
  try {
    await login();
    assert.deepEqual(f.backend.stations.inventory()[0]!.mode_names, {});
    names = { 3: 'Synthetic night' };
    await login();
    const [row] = f.backend.stations.inventory();
    assert.deepEqual(row!.mode_names, names);
    assert.deepEqual(JSON.parse(JSON.stringify(row!.mode_names)), sharedStateFrame.stations[0]!.mode_names);
    assert.doesNotMatch(JSON.stringify([emitted, f.backend.supportReport()]), /Synthetic night/);
  } finally {
    await f.backend.close();
  }
});
test('the support report carries the parameters of each keypad by inventory row, revalidated (#286)', async () => {
  const shared = JSON.parse(readFileSync(new URL('../../tests/fixtures/accessory-diagnostics.json', import.meta.url), 'utf8'));
  const [expected] = shared.keypad_parameters as { inventory_row: number; [route: string]: unknown }[];
  const f = fixture();
  const { accessories } = fixtureAccessories();
  const keypad = { ...accessories[2], index: expected!.inventory_row };
  const second = { ...keypad, id: 'SYNTHKEYP002', index: 9 };
  f.client.discoverDevices = async () =>
    ({ devices, relationships: [], issues: [], accessories: [accessories[0], keypad, accessories[3], second] }) as DiscoveryResult;
  const { inventory_row: _row, ...routes } = expected!;
  const asked: string[] = [];
  let answer: (id: string) => unknown = () => routes;
  Object.assign(f.client, {
    getAccessoryState: async () => { throw new EufyError('unknown_device'); },
    accessoryParameters: (id: string) => {
      asked.push(id);
      return answer(id);
    },
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    // Each keypad row carries its inventory row, never its serial. Entry sensors
    // are asked for their own list, and a chime is never asked.
    assert.deepEqual(f.backend.supportReport().keypad_parameters, [expected, { ...expected, inventory_row: 9 }]);
    assert.deepEqual(asked, ['SYNTHKEYP001', 'SYNTHKEYP002', 'SYNTHSENS001']);
    // Only the routes, bounded types and the four battery codes leave.
    answer = () => ({
      cloud: { types: [1655, 1655, -1, 70000, 1.5, 'PRIVATE', ...Array.from({ length: 80 }, (_, i) => 3000 + i)], codes: { 1655: '2', 1657: '1234', 1653: 'PRIVATE', 1101: '1234567', 1654: 'other' } },
      camera_info: 'PRIVATE',
      serial: 'PRIVATE',
    });
    const [hostile] = f.backend.supportReport().keypad_parameters!;
    assert.deepEqual(Object.keys(hostile!), ['inventory_row', 'cloud', 'camera_info', 'hub_notify']);
    assert.equal(hostile!.cloud.types.length, 68);
    assert.deepEqual(hostile!.cloud.types.slice(0, 2), [1655, 3000]);
    assert.deepEqual(hostile!.cloud.codes, { 1654: 'other', 1655: '2' });
    assert.deepEqual(hostile!.camera_info, { types: [], codes: {} });
    assert.doesNotMatch(JSON.stringify(hostile), /PRIVATE|1234/);
    // A keypad whose getter throws or answers no object is left out.
    answer = (id) => {
      if (id === 'SYNTHKEYP001') throw new Error('PRIVATE');
      return null;
    };
    assert.deepEqual(f.backend.supportReport().keypad_parameters, []);
  } finally {
    await f.backend.close();
  }
  // A client before 0.31.3 has no getter, so the report has none.
  const g = fixture();
  try {
    await g.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.equal(g.backend.supportReport().keypad_parameters, null);
  } finally {
    await g.backend.close();
  }
});
test('the support report carries the parameters of each entry sensor by inventory row, revalidated (#306)', async () => {
  const shared = JSON.parse(readFileSync(new URL('../../tests/fixtures/accessory-diagnostics.json', import.meta.url), 'utf8'));
  const [expected] = shared.entry_sensor_parameters as { inventory_row: number; [route: string]: unknown }[];
  const f = fixture();
  const { accessories } = fixtureAccessories();
  const sensor = { ...accessories[0], index: expected!.inventory_row };
  const many = Array.from({ length: 20 }, (_, i) => ({ ...accessories[1], id: `SYNTHSENS1${String(i).padStart(2, '0')}`, index: 20 + i }));
  f.client.discoverDevices = async () =>
    ({ devices, relationships: [], issues: [], accessories: [sensor, accessories[2], accessories[3], ...many] }) as DiscoveryResult;
  const { inventory_row: _row, ...routes } = expected!;
  let answer: (id: string) => unknown = (id) => (id.startsWith('SYNTHSENS') ? routes : null);
  Object.assign(f.client, {
    getAccessoryState: async () => { throw new EufyError('unknown_device'); },
    accessoryParameters: (id: string) => answer(id),
  });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    // At most sixteen entry sensors, each by inventory row. The keypad answers null and is left out.
    const rows = f.backend.supportReport().entry_sensor_parameters!;
    assert.equal(rows.length, 16);
    assert.deepEqual(rows[0], expected);
    assert.deepEqual(rows.slice(1).map((row) => row.inventory_row), Array.from({ length: 15 }, (_, i) => 20 + i));
    assert.deepEqual(f.backend.supportReport().keypad_parameters, []);
    // Only the routes, bounded types and the entry sensor battery codes leave.
    answer = () => ({
      cloud: { types: [1552, 1552, -1, 70000, 'PRIVATE', ...Array.from({ length: 80 }, (_, i) => 3000 + i)], codes: { 1552: '0', 1101: 'other', 1550: '1', 1551: '1700000000', 1653: '2' } },
      hub_notify: 'PRIVATE',
      serial: 'PRIVATE',
    });
    const [hostile] = f.backend.supportReport().entry_sensor_parameters!;
    assert.deepEqual(Object.keys(hostile!), ['inventory_row', 'cloud', 'camera_info', 'hub_notify']);
    assert.equal(hostile!.cloud.types.length, 66);
    assert.deepEqual(hostile!.cloud.codes, { 1101: 'other', 1552: '0' });
    assert.deepEqual(hostile!.hub_notify, { types: [], codes: {} });
    assert.doesNotMatch(JSON.stringify(hostile), /PRIVATE|1700000000/);
    // An entry sensor whose getter throws is left out.
    answer = () => { throw new Error('PRIVATE'); };
    assert.deepEqual(f.backend.supportReport().entry_sensor_parameters, []);
  } finally {
    await f.backend.close();
  }
  // A client before 0.31.3 has no getter, so the report has none.
  const g = fixture();
  try {
    await g.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.equal(g.backend.supportReport().entry_sensor_parameters, null);
  } finally {
    await g.backend.close();
  }
});
test('the support report carries the client accessory observation counts, revalidated (#275)', async () => {
  const f = fixture();
  const counts = { hub_notify: 3, sensor_status: 1, push_door_sensor: 2, camera_info: 0, cloud_seeded: 5, conflicts: 0, unknown_channel: 1 };
  let observation: unknown = counts;
  Object.defineProperty(f.client, 'accessoryObservation', { get: () => {
    if (observation instanceof Error) throw observation;
    return observation;
  }, configurable: true });
  try {
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.supportReport().accessory_observations, counts);
    // Only the known keys leave, each a bounded integer or null.
    observation = { ...counts, hub_notify: -1, sensor_status: 'PRIVATE', serial: 'PRIVATE', camera_info: 2 ** 40 };
    const hostile = f.backend.supportReport().accessory_observations!;
    assert.deepEqual(Object.keys(hostile), Object.keys(counts));
    assert.equal(hostile.hub_notify, null);
    assert.equal(hostile.sensor_status, null);
    assert.equal(hostile.camera_info, null);
    assert.doesNotMatch(JSON.stringify(hostile), /PRIVATE/);
    observation = new Error('PRIVATE');
    assert.equal(f.backend.supportReport().accessory_observations, null);
    observation = 'PRIVATE';
    assert.equal(f.backend.supportReport().accessory_observations, null);
  } finally {
    await f.backend.close();
  }
});

test('the support report carries the client snapshot refresh counts, revalidated (#293)', async () => {
  const shared = JSON.parse(readFileSync(new URL('../../tests/fixtures/snapshot-refresh-diagnostics.json', import.meta.url), 'utf8'));
  const f = fixture();
  let observation: unknown = shared.client;
  Object.defineProperty(f.client, 'snapshotRefreshStatus', { get: () => {
    if (observation instanceof Error) throw observation;
    return observation;
  }, configurable: true });
  try {
    assert.equal(f.backend.supportReport().snapshot_refresh, null, 'no client before login');
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.supportReport().snapshot_refresh, shared.support);
    observation = new Error('PRIVATE');
    assert.equal(f.backend.supportReport().snapshot_refresh, null);
    observation = undefined;
    assert.equal(f.backend.supportReport().snapshot_refresh, null, 'a client before 0.31.3-beta.3 has no getter');
  } finally {
    await f.backend.close();
  }
});

const lightAvailable = { available: true, status: 'experimental' as const, reason: null };
type Capability = { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null };
/** A fixture whose camera reports the given light capability, or none like client 0.31.8 (#360). */
function lightFixture(light?: Capability) {
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), ...(light ? { light } : {}) });
  return f;
}
const switched = (f: ReturnType<typeof fixture>) => f.switches.map(({ id, on }) => [id, on]);
/** The client's light state of a camera changed, as its device transport emits it (#388). */
function reportLight(f: ReturnType<typeof fixture>, id: string, light: boolean | null) {
  const row = { ...(f.rows.get(id) ?? devices.find((d) => d.id === id)!), light };
  f.rows.set(id, row);
  f.client.emit('device', row);
}
const lights = (f: ReturnType<typeof fixture>) => f.backend.inventory().map(({ serial, light }) => [serial, light]);
test('a light command reaches the client once with a 50-second signal, and the state is the client\'s (#360, #388)', async (t) => {
  const f = lightFixture(lightAvailable);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  try {
    await assert.rejects(f.backend.lights.set('CAM', true), { code: 'not_connected', status: 503 });
    await f.backend.login(presetLogin);
    // The client's capability reaches the inventory unchanged, so HA can gate on it.
    assert.deepEqual(f.backend.inventory()[0]?.capabilities?.light, lightAvailable);
    // The client reported no state yet, so it is unknown, also after a login.
    assert.equal(f.backend.inventory()[0]?.light, null);
    let changes = 0;
    f.backend.on('change', () => changes++);
    timeouts.length = 0;
    for (const on of [true, false, false, true]) await f.backend.lights.set('CAM', on);
    // The bridge never writes a requested or accepted value as the state.
    assert.equal(f.backend.inventory()[0]?.light, null);
    assert.deepEqual(switched(f), [['CAM', true], ['CAM', false], ['CAM', false], ['CAM', true]]);
    assert.ok(f.switches.every(({ signal }) => signal instanceof AbortSignal && !signal.aborted));
    assert.deepEqual(timeouts, [50000, 50000, 50000, 50000]);
    assert.equal(changes, 4);
    // The client's row carries the state, from an accepted command or a HomeBase report.
    f.backend.once('change', () => assert.equal(f.backend.inventory()[0]?.light, true, 'the frame of the change carries it'));
    reportLight(f, 'CAM', true);
    assert.equal(f.backend.inventory()[0]?.light, true);
    reportLight(f, 'CAM', false);
    assert.equal(f.backend.inventory()[0]?.light, false);
    reportLight(f, 'CAM', null);
    assert.equal(f.backend.inventory()[0]?.light, null);
    assert.deepEqual(f.backend.lights.metrics, { commands: 4, accepted: 4, rejected: 0, unconfirmed: 0, refused: 0 });
    // A preset move is a separate operation and leaves the light alone.
    assert.deepEqual(f.moves, []);
  } finally {
    await f.backend.close();
  }
});
test('a light command is refused before the client for a non-boolean, a camera without the light capability or no connection (#360)', async () => {
  for (const light of [undefined, { available: false, status: 'unsupported' as const, reason: 'operation_outside_hardware_scope' }]) {
    const f = lightFixture(light);
    try {
      await f.backend.login(presetLogin);
      // A camera without an available light capability has no light state.
      assert.equal('light' in f.backend.inventory()[0]!, false);
      let changes = 0;
      f.backend.on('change', () => changes++);
      for (const bad of [undefined, null, 1, 0, 'true', 'on', 'ON', [true], {}, Number.NaN])
        await assert.rejects(f.backend.lights.set('CAM', bad), { code: 'invalid_light', status: 400 }, String(bad));
      // A camera reported without the light, like by client 0.31.8, is unavailable, as are unknown serials and HomeBases.
      for (const serial of ['CAM', 'OTHER', 'BASE'])
        await assert.rejects(f.backend.lights.set(serial, true), { code: 'capability_unavailable', status: 503 }, serial);
      f.client.connected = false;
      await assert.rejects(f.backend.lights.set('CAM', false), { code: 'not_connected', status: 503 });
      assert.deepEqual(f.switches, []);
      assert.equal(changes, 0);
      assert.deepEqual(f.backend.lights.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
    } finally {
      await f.backend.close();
    }
  }
});
test('a refreshed light capability gates the next command and its state without a client call (#360)', async () => {
  let light: Capability = lightAvailable;
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), light });
  try {
    await f.backend.login(presetLogin);
    await f.backend.lights.set('CAM', true);
    reportLight(f, 'CAM', true);
    assert.equal(f.backend.inventory()[0]?.light, true);
    light = { available: false, status: 'unsupported', reason: 'camera_media_unverified' };
    // The device event refreshes the capability in the background.
    f.client.emit('device', f.rows.get('CAM')!);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.backend.inventory()[0]?.capabilities?.light?.available, false);
    assert.equal('light' in f.backend.inventory()[0]!, false);
    await assert.rejects(f.backend.lights.set('CAM', false), { code: 'capability_unavailable' });
    assert.deepEqual(switched(f), [['CAM', true]]);
    // A capability that returns shows the client's state again.
    light = lightAvailable;
    f.client.emit('device', f.rows.get('CAM')!);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.backend.inventory()[0]?.light, true);
  } finally {
    await f.backend.close();
  }
});
test('every library failure of a light command becomes a fixed code, is counted once and is never retried (#360)', async () => {
  const f = lightFixture(lightAvailable);
  try {
    await f.backend.login(presetLogin);
    reportLight(f, 'CAM', true);
    // The device event's capability refresh ends before the count starts.
    await new Promise((resolve) => setImmediate(resolve));
    let changes = 0;
    f.backend.on('change', () => changes++);
    const cases: [unknown, string, number][] = [
      [new EufyError('light_switch_unconfirmed', -133), 'light_unconfirmed', 504],
      [new EufyError('light_switch_unconfirmed', -134), 'light_unconfirmed', 504],
      [new EufyError('light_switch_unconfirmed'), 'light_unconfirmed', 504],
      [new EufyError('light_switch_rejected', -1), 'light_rejected', 502],
      [new EufyError('station_busy'), 'station_busy', 409],
      [new EufyError('connection_busy'), 'station_busy', 409],
      [new EufyError('operation_outside_hardware_scope'), 'capability_unavailable', 503],
      [new EufyError('camera_media_unverified'), 'capability_unavailable', 503],
      [new EufyError('unknown_camera'), 'capability_unavailable', 503],
      [new EufyError('invalid_light_value'), 'invalid_light', 400],
      [new EufyError('cancelled'), 'light_not_sent', 503],
      [new EufyError('light_switch_failed'), 'light_not_sent', 503],
      [new EufyError('connection_timeout'), 'light_not_sent', 503],
      [new EufyError('unknown_station'), 'light_not_sent', 503],
      [new EufyError('invalid_connection_credentials'), 'light_not_sent', 503],
      // Whether an unclassified failure sent the command is unknown.
      [new Error('PRIVATE detail'), 'light_unconfirmed', 504],
    ];
    for (const [failure, code, status] of cases) {
      const label = `${(failure as EufyError).code ?? 'Error'} -> ${code}`;
      // Each case starts from an accepted on.
      f.client.setLight = async (id: string, on: boolean) => ({ on, elapsedMs: id.length });
      await f.backend.lights.set('CAM', true);
      let calls = 0;
      f.client.setLight = async () => {
        calls++;
        throw failure;
      };
      await assert.rejects(
        f.backend.lights.set('CAM', false),
        (error: Error & { code?: string; status?: number }) =>
          error.code === code && error.status === status && error.message === code,
        label,
      );
      // The bridge never retries, also not after an unconfirmed or unclassified failure.
      assert.equal(calls, 1, label);
      // The state stays the client's, which makes it unknown itself after an unconfirmed command (#388).
      assert.equal(f.backend.inventory()[0]?.light, true, label);
    }
    assert.equal(changes, cases.length * 2);
    assert.deepEqual(f.backend.lights.metrics, { commands: 32, accepted: 16, rejected: 1, unconfirmed: 4, refused: 11 });
  } finally {
    await f.backend.close();
  }
});
test('the light state is per camera and survives a new discovery, whose rows have none (#360, #388)', async () => {
  const floodlight: Device = { ...devices[1]!, id: 'LIGHT2', name: 'Second floodlight', model: 'T8425', battery: null };
  const f = lightFixture(lightAvailable);
  let discoveries = 0;
  f.client.discoverDevices = async () => {
    discoveries++;
    return { devices: [...devices, floodlight], relationships: [], issues: [] };
  };
  // Both cameras are present in the transport cache.
  f.rows.set('CAM', devices[1]!).set('LIGHT2', floodlight);
  try {
    await f.backend.login(presetLogin);
    reportLight(f, 'LIGHT2', true);
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', true]]);
    // A cloud reconnect runs discovery again. Its rows have no light state, so
    // the bridge reads the client's row of each camera with the light.
    const before = discoveries;
    // While the discovery reads capabilities and rows, the known state and the
    // light stay in the inventory, as a state frame in between would show them.
    const seen: unknown[] = [];
    const look = () => seen.push(lights(f)[1]?.[1]);
    const capabilities = f.client.getCameraCapabilities,
      read = f.client.getDeviceState;
    f.client.getCameraCapabilities = async (id: string) => {
      look();
      return capabilities(id);
    };
    f.client.getDeviceState = async (id: string) => {
      look();
      return read(id);
    };
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    f.client.getCameraCapabilities = capabilities;
    f.client.getDeviceState = read;
    assert.equal(discoveries, before + 1);
    // Both capability reads and both row reads looked, as both cameras have the light here.
    assert.equal(seen.length, 4);
    assert.deepEqual([...new Set(seen)], [true]);
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', true]]);
    // A capability read that fails keeps every camera's previous admission and state.
    f.client.getCameraCapabilities = async () => {
      throw new EufyError('devices_busy');
    };
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    f.client.getCameraCapabilities = capabilities;
    assert.equal(discoveries, before + 2);
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', true]]);
    // A failed read keeps the previous state until the next device event.
    f.client.getDeviceState = async () => {
      throw new EufyError('devices_busy');
    };
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.equal(discoveries, before + 3);
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', true]]);
    // A camera the client replaced reads as unknown.
    f.client.getDeviceState = async (id: string) => ({ ...(id === 'LIGHT2' ? floodlight : devices[1]!), light: null });
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', null]]);
    reportLight(f, 'LIGHT2', false);
    assert.deepEqual(lights(f), [['CAM', null], ['LIGHT2', false]]);
  } finally {
    await f.backend.close();
  }
  // At login the client may already know the state from an earlier session.
  const known = lightFixture(lightAvailable);
  known.rows.set('CAM', { ...devices[1]!, light: false });
  try {
    await known.backend.login(presetLogin);
    assert.equal(known.backend.inventory()[0]?.light, false);
  } finally {
    await known.backend.close();
  }
  // The settings read does not grant a light capability (#563).
  const plain = lightFixture();
  let reads = 0;
  plain.client.getDeviceState = async (id: string) => {
    reads++;
    return { ...devices.find((d) => d.id === id)!, light: true };
  };
  try {
    await plain.backend.login(presetLogin);
    assert.equal(reads, 1);
    assert.equal('light' in plain.backend.inventory()[0]!, false);
  } finally {
    await plain.backend.close();
  }
  const restarted = lightFixture(lightAvailable);
  try {
    await restarted.backend.login(presetLogin);
    assert.equal(restarted.backend.inventory()[0]?.light, null);
  } finally {
    await restarted.backend.close();
  }
});
test('a row read that ends after close leaves the closed bridge without rows (#388)', async () => {
  const f = lightFixture(lightAvailable);
  await f.backend.login(presetLogin);
  let resolve!: (row: Device) => void;
  let started!: () => void;
  const reading = new Promise<void>((done) => (started = done));
  f.client.getDeviceState = () => {
    started();
    return new Promise<Device>((done) => (resolve = done));
  };
  // A cloud reconnect runs discovery, which waits on the row read.
  f.client.connected = false;
  const refreshing = (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  await reading;
  await f.backend.close();
  resolve({ ...devices[1]!, light: true });
  await refreshing;
  assert.deepEqual(f.backend.inventory(), []);
});
test('a light command during a running HomeBase recovery is refused before the client (#360)', async (t) => {
  let recover!: () => void;
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, () => new Promise((resolve) => {
    recover = () => resolve({ confirmed: true, reason: 'device' });
  }), (f) => {
    const media = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), light: lightAvailable });
  });
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.recoveringStation, true);
  await assert.rejects(bridge.setLight('CAM', true), { code: 'station_busy', status: 409 });
  // A request that is invalid anyway keeps its own code.
  await assert.rejects(bridge.setLight('CAM', 'on'), { code: 'invalid_light', status: 400 });
  assert.deepEqual(f.switches, [], 'No refused command reaches the client');
  assert.deepEqual(f.backend.lights.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
  recover();
  await settle();
  assert.equal(bridge.hub.recoveringStation, false);
  await bridge.setLight('CAM', true);
  assert.deepEqual(switched(f), [['CAM', true]]);
  assert.deepEqual(f.backend.lights.metrics, { commands: 1, accepted: 1, rejected: 0, unconfirmed: 0, refused: 0 });
});
test('a HomeBase recovery waits for a light command in flight and starts on a later tick (#360)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed, (f) => {
    const media = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), light: lightAvailable });
  });
  let answer!: () => void;
  f.client.setLight = async (id: string, on: boolean, signal?: AbortSignal) => {
    f.switches.push({ id, on, signal });
    // Only the first command hangs, so a command that wrongly passes the guard fails the test at once.
    if (f.switches.length > 1) return { on, elapsedMs: 1 };
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    return { on, elapsedMs: 30000 };
  };
  const command = bridge.setLight('CAM', true);
  await settle();
  assert.deepEqual(switched(f), [['CAM', true]]);
  // Well past the third stop attempt the command still holds the HomeBase.
  await ticks(6);
  assert.deepEqual(recoveries, [], 'No recovery races a light command in flight');
  assert.equal(bridge.hub.recoveringStation, false);
  // The due recovery refuses new commands, so they cannot postpone it without bound.
  assert.equal(bridge.hub.recoveryDue, true);
  await assert.rejects(bridge.setLight('CAM', false), { code: 'station_busy', status: 409 });
  await assert.rejects(bridge.movePreset('CAM', 1), { code: 'station_busy', status: 409 });
  assert.deepEqual(switched(f), [['CAM', true]], 'The refused command never reaches the client');
  answer();
  await command;
  assert.equal(f.backend.lights.metrics.accepted, 1);
  assert.deepEqual(recoveries, []);
  await ticks(1);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(bridge.hub.recoveryMetrics, { recovery_attempts: 1, recovery_completed: 1, recovery_failed: 0 });
  assert.equal(bridge.hub.phase('CAM'), undefined);
  assert.deepEqual(switched(f), [['CAM', true]]);
});
test('a light command while a camera is stopping and no recovery runs reaches the client once (#360)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed, (f) => {
    const media = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), light: lightAvailable });
  });
  assert.equal(bridge.hub.recoveryDue, false, 'The stop attempts are not done yet');
  await bridge.setLight('CAM', false);
  assert.deepEqual(switched(f), [['CAM', false]]);
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(switched(f), [['CAM', false]]);
});
test('the support report carries the client light report counts, revalidated (#360)', async () => {
  const shared = JSON.parse(readFileSync(new URL('../../tests/fixtures/light-report-diagnostics.json', import.meta.url), 'utf8'));
  const f = fixture();
  let observation: unknown = shared.client;
  Object.defineProperty(f.client, 'lightReportStatus', { get: () => {
    if (observation instanceof Error) throw observation;
    return observation;
  }, configurable: true });
  try {
    assert.equal(f.backend.supportReport().light_reports, null, 'no client before login');
    await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
    assert.deepEqual(f.backend.supportReport().light_reports, shared.support);
    observation = new Error('PRIVATE');
    assert.equal(f.backend.supportReport().light_reports, null);
    observation = undefined;
    assert.equal(f.backend.supportReport().light_reports, null, 'a client before 0.31.9 has no getter');
  } finally {
    await f.backend.close();
  }
});

const enableAvailable = { available: true, status: 'experimental' as const, reason: null };
/** A fixture whose camera reports the given enable capability, or none like client 0.31.10 (#396). */
function enableFixture(enable?: Capability, cloud?: boolean | null) {
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), ...(enable ? { enable } : {}) });
  // Discovery rows carry the cloud value of a camera with the camera switch profile.
  if (cloud !== undefined) {
    f.rows.set('CAM', { ...devices[1]!, enabled: cloud });
    f.client.discoverDevices = async () => ({
      devices: devices.map((d) => (d.kind === 'camera' ? { ...d, enabled: cloud } : d)),
      relationships: [],
      issues: [],
    });
  }
  return f;
}
/** The client's camera state changed, as its device transport emits it (#396). */
function reportEnabled(f: ReturnType<typeof fixture>, id: string, enabled: boolean | null) {
  const row = { ...(f.rows.get(id) ?? devices.find((d) => d.id === id)!), enabled };
  f.rows.set(id, row);
  f.client.emit('device', row);
}
const cameraStates = (f: ReturnType<typeof fixture>) => f.backend.inventory().map(({ serial, enabled }) => [serial, enabled]);
test('a camera switch command reaches the client once with a 50-second signal, and the state is the client\'s (#396)', async (t) => {
  const f = enableFixture(enableAvailable, true);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  try {
    await assert.rejects(f.backend.enables.set('CAM', false), { code: 'not_connected', status: 503 });
    await f.backend.login(presetLogin);
    assert.deepEqual(f.backend.inventory()[0]?.capabilities?.enable, enableAvailable);
    // The client's row, here the cloud value of the discovery.
    assert.equal(f.backend.inventory()[0]?.enabled, true);
    let changes = 0;
    f.backend.on('change', () => changes++);
    timeouts.length = 0;
    for (const enabled of [false, true]) await f.backend.enables.set('CAM', enabled);
    assert.deepEqual(f.enables.map(({ id, enabled }) => [id, enabled]), [['CAM', false], ['CAM', true]]);
    assert.ok(f.enables.every(({ signal }) => signal instanceof AbortSignal && !signal.aborted));
    assert.deepEqual(timeouts, [50000, 50000]);
    assert.equal(changes, 2);
    // The bridge never writes a requested or accepted value as the state.
    assert.equal(f.backend.inventory()[0]?.enabled, true);
    f.backend.once('change', () => assert.equal(f.backend.inventory()[0]?.enabled, false, 'the frame of the change carries it'));
    reportEnabled(f, 'CAM', false);
    assert.equal(f.backend.inventory()[0]?.enabled, false);
    reportEnabled(f, 'CAM', null);
    assert.equal(f.backend.inventory()[0]?.enabled, null);
    assert.deepEqual(f.backend.enables.metrics, { commands: 2, accepted: 2, rejected: 0, unconfirmed: 0, refused: 0 });
    // The light and preset moves are separate operations.
    assert.deepEqual(f.switches, []);
    assert.deepEqual(f.moves, []);
  } finally {
    await f.backend.close();
  }
});
test('a camera switch command is refused before the client for a non-boolean, a camera without the capability or no connection (#396)', async () => {
  for (const enable of [undefined, { available: false, status: 'unsupported' as const, reason: 'operation_outside_hardware_scope' }]) {
    const f = enableFixture(enable, false);
    try {
      await f.backend.login(presetLogin);
      // A camera without an available enable capability has no camera state.
      assert.equal('enabled' in f.backend.inventory()[0]!, false);
      let changes = 0;
      f.backend.on('change', () => changes++);
      for (const bad of [undefined, null, 1, 0, 'true', 'off', [false], {}, Number.NaN])
        await assert.rejects(f.backend.enables.set('CAM', bad), { code: 'invalid_enabled', status: 400 }, String(bad));
      for (const serial of ['CAM', 'OTHER', 'BASE'])
        await assert.rejects(f.backend.enables.set(serial, false), { code: 'capability_unavailable', status: 503 }, serial);
      f.client.connected = false;
      await assert.rejects(f.backend.enables.set('CAM', false), { code: 'not_connected', status: 503 });
      assert.deepEqual(f.enables, []);
      assert.equal(changes, 0);
      assert.deepEqual(f.backend.enables.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
    } finally {
      await f.backend.close();
    }
  }
});
test('every library failure of a camera switch command becomes a fixed code, is counted once and is never retried (#396)', async () => {
  const f = enableFixture(enableAvailable, true);
  try {
    await f.backend.login(presetLogin);
    let changes = 0;
    f.backend.on('change', () => changes++);
    const cases: [unknown, string, number][] = [
      [new EufyError('enable_switch_unconfirmed', -133), 'enable_unconfirmed', 504],
      [new EufyError('enable_switch_unconfirmed'), 'enable_unconfirmed', 504],
      [new EufyError('enable_switch_rejected', -1), 'enable_rejected', 502],
      [new EufyError('station_busy'), 'station_busy', 409],
      [new EufyError('connection_busy'), 'station_busy', 409],
      [new EufyError('operation_outside_hardware_scope'), 'capability_unavailable', 503],
      [new EufyError('camera_media_unverified'), 'capability_unavailable', 503],
      [new EufyError('unknown_camera'), 'capability_unavailable', 503],
      [new EufyError('invalid_enable_value'), 'invalid_enabled', 400],
      [new EufyError('cancelled'), 'enable_not_sent', 503],
      [new EufyError('enable_switch_failed'), 'enable_not_sent', 503],
      [new EufyError('connection_timeout'), 'enable_not_sent', 503],
      [new EufyError('unknown_station'), 'enable_not_sent', 503],
      // Whether an unclassified failure sent the command is unknown.
      [new Error('PRIVATE detail'), 'enable_unconfirmed', 504],
    ];
    for (const [failure, code, status] of cases) {
      const label = `${(failure as EufyError).code ?? 'Error'} -> ${code}`;
      let calls = 0;
      f.client.setEnabled = async () => {
        calls++;
        throw failure;
      };
      await assert.rejects(
        f.backend.enables.set('CAM', false),
        (error: Error & { code?: string; status?: number }) =>
          error.code === code && error.status === status && error.message === code,
        label,
      );
      assert.equal(calls, 1, label);
      // The state stays the client's, which makes it unknown itself after an unconfirmed command.
      assert.equal(f.backend.inventory()[0]?.enabled, true, label);
    }
    assert.equal(changes, cases.length);
    assert.deepEqual(f.backend.enables.metrics, { commands: 14, accepted: 0, rejected: 1, unconfirmed: 3, refused: 10 });
  } finally {
    await f.backend.close();
  }
});
test('a new discovery keeps the known camera state over its cloud value until the client row is read (#396)', async () => {
  let cloud: boolean | null = true;
  const f = enableFixture(enableAvailable, cloud);
  f.client.discoverDevices = async () => ({
    devices: devices.map((d) => (d.kind === 'camera' ? { ...d, enabled: cloud } : d)),
    relationships: [],
    issues: [],
  });
  try {
    await f.backend.login(presetLogin);
    assert.deepEqual(cameraStates(f), [['CAM', true]]);
    // An accepted off in the client's transport, while the cloud still says on.
    reportEnabled(f, 'CAM', false);
    const seen: unknown[] = [];
    const read = f.client.getDeviceState;
    f.client.getDeviceState = async (id: string) => {
      seen.push(cameraStates(f)[0]?.[1]);
      return read(id);
    };
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    // While the discovery reads the row, the known state stays, never the older cloud value.
    assert.deepEqual(seen, [false]);
    assert.deepEqual(cameraStates(f), [['CAM', false]]);
    // The client's row decides after the read, also when the client knows no more.
    f.rows.set('CAM', { ...devices[1]!, enabled: null });
    cloud = false;
    f.client.connected = false;
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.deepEqual(cameraStates(f), [['CAM', null]]);
  } finally {
    await f.backend.close();
  }
  // The settings read does not grant a camera switch capability (#563).
  const plain = enableFixture(undefined, true);
  let reads = 0;
  plain.client.getDeviceState = async (id: string) => {
    reads++;
    return { ...devices.find((d) => d.id === id)!, enabled: true };
  };
  try {
    await plain.backend.login(presetLogin);
    assert.equal(reads, 1);
    assert.equal('enabled' in plain.backend.inventory()[0]!, false);
  } finally {
    await plain.backend.close();
  }
});
test('a camera switch command during a running HomeBase recovery is refused before the client (#396)', async () => {
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const f = enableFixture(enableAvailable, true);
  await f.backend.login(presetLogin);
  const bridge = Object.assign(Object.create(Bridge.prototype) as InstanceType<typeof Bridge>, {
    backend: f.backend,
    commandsInFlight: 0,
    hub: { recoveringStation: true, recoveryDue: false },
  });
  try {
    await assert.rejects(bridge.setEnabled('CAM', false), { code: 'station_busy', status: 409 });
    (bridge as unknown as { hub: { recoveringStation: boolean } }).hub.recoveringStation = false;
    await bridge.setEnabled('CAM', false);
    assert.deepEqual(f.enables.map(({ id, enabled }) => [id, enabled]), [['CAM', false]]);
    await assert.rejects(bridge.setEnabled('CAM', 'false'), { code: 'invalid_enabled', status: 400 });
  } finally {
    await f.backend.close();
  }
});

const motionSetting = { key: 'motion_detection', type: 'switch', writable: true, value: true } as const;
const clipSetting = { key: 'recording_clip_length', type: 'number', writable: true, min: 5, max: 120, step: 1, value: 60 } as const;
const timeSetting = { key: 'time_format', type: 'select', writable: true, options: ['12h', '24h'], value: '24h' } as const;
const storageSetting = { key: 'storage_total', type: 'sensor', writable: false, value: 1024 } as const;
const rtspSetting = { key: 'rtsp_stream', type: 'switch', writable: true, value: true } as const;
const rtspAddress = { host: '10.23.42.7', port: 8554, path: '/live2' };

function settingsFixture(f = fixture()) {
  const edits: [string, string, SettingValue, AbortSignal | undefined][] = [];
  f.rows.set('CAM', { ...devices[1]!, settings: [motionSetting, clipSetting] });
  const client = Object.assign(f.client, {
    getStationState: async (id: string): Promise<StationState> => ({
      ...f.state, id, settings: [timeSetting, storageSetting],
    }),
    setDeviceSetting: async (id: string, key: string, value: SettingValue, signal?: AbortSignal) => {
      edits.push([id, key, value, signal]);
    },
  });
  return { ...f, client, edits };
}
function doorbellFixture() {
  const f = settingsFixture(enableFixture(enableAvailable));
  const camera = { ...devices[1]!, model: 'T8213', enabled: false };
  f.rows.set(camera.id, camera);
  f.client.discoverDevices = async () => ({
    devices: [devices[0]!, camera], issues: [],
    relationships: devices.map(({ id }) => ({ deviceId: id, kind: 'station', ownerId: 'BASE' })),
  });
  return f;
}

test('a later T8213 Package Guarding switch is independent of Delivery Guard and its schedule (#566)', async t => {
  const f = doorbellFixture();
  t.after(() => f.backend.close());
  const parent = { ...motionSetting, key: 'delivery_guard' };
  const time = { key: 'package_guarding_start', type: 'time', writable: true, value: '06:15' } as const;
  const neighbours = [parent, time, { ...time, key: 'package_guarding_end', value: '19:30' }];
  const camera = { ...f.rows.get('CAM')!, enabled: true, settings: neighbours };
  f.rows.set('CAM', camera);
  await f.backend.login(account);
  const rows = () => f.backend.inventory()[0]!.settings;
  const key = 'package_guarding';
  assert.deepEqual(rows(), neighbours);
  await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', key, false), { code: 'unsupported_setting' });
  for (const value of [false, true]) {
    const current = [...neighbours, { key, type: 'switch', value, writable: true }];
    f.client.emit('device', { ...camera, settings: current });
    assert.deepEqual(rows(), current);
  }
  f.client.emit('device', camera);
  assert.deepEqual(rows(), neighbours);
  assert.deepEqual(f.edits, []);
});

test('T8213 enable rejects unverified HomeBase routes even with a cached capability (#563)', async t => {
  const f = doorbellFixture();
  t.after(() => f.backend.close());
  const owner = devices[0]!, camera = f.rows.get('CAM')!;
  const cameras: Device[] = [
    { ...camera, id: 'SELF', stationId: 'SELF' },
    { ...camera, id: 'MISSING', stationId: 'ABSENT' },
    { ...camera, id: 'CHILD', stationId: 'SELF' },
    { ...camera, id: 'WRONG', stationId: 'BASE2' },
    { ...camera, id: 'VARIANT', variant: true },
    { ...camera, id: 'UNKNOWN', enabled: null },
  ];
  for (const row of cameras) f.rows.set(row.id, row);
  f.client.discoverDevices = async () => ({
    devices: [owner, { ...owner, model: 'T8010', id: 'BASE2', stationId: 'BASE2' }, ...cameras],
    relationships: [], issues: [],
  });
  await f.backend.login(account);
  for (const { id } of cameras) {
    await assert.rejects(f.backend.enables.set(id, true), { code: 'capability_unavailable' }, id);
    assert.equal(f.backend.cameraCapabilities(id)?.enable?.available, false, id);
  }
  assert.ok(f.backend.inventory().every(row => !('enabled' in row) && row.capabilities?.enable?.available === false));
  assert.deepEqual(f.enables, []);
});

test('T8213 enable needs an encrypted, confirmed HomeBase and a current camera report (#563)', async t => {
  const f = doorbellFixture();
  const { getState, post, expectError } = await settingsHttp(t, f);
  const enable = () => post('{"enabled":true}', 'cameras/CAM/enabled');
  const unavailable = async () => {
    await expectError(enable(), 503, 'capability_unavailable');
    const camera = (await getState()).cameras[0];
    assert.equal(camera.capabilities.enable.available, false);
    assert.equal('enabled' in camera, false);
    assert.equal(f.backend.cameraCapabilities('CAM')?.enable?.available, false);
    assert.equal(camera.capabilities.live.available, true);
  };
  assert.equal((await getState()).cameras[0].enabled, false);
  for (const changed of [{ connected: false }, { commandEncryption: null }, { commandEncryption: 'none' }]) {
    f.client.emit('station', { ...f.state, ...changed });
    await unavailable();
    f.client.emit('station', { ...f.state, commandEncryption: 'cipher' });
    await unavailable();
    reportEnabled(f, 'CAM', false);
    assert.equal((await getState()).cameras[0].enabled, false);
  }
  reportEnabled(f, 'CAM', null);
  await unavailable();
  reportEnabled(f, 'CAM', false);
  assert.equal((await enable()).status, 200);
  assert.deepEqual(f.enables.map(({ id, enabled }) => [id, enabled]), [['CAM', true]]);
});

test('T8213 power loss on reconnect cannot grant writes to the previous settings (#563)', async t => {
  const f = doorbellFixture();
  const camera = { ...f.rows.get('CAM')!, settings: [motionSetting] };
  f.rows.set(camera.id, camera);
  const { getState, post, motion, expectError } = await settingsHttp(t, f);
  for (const late of [false, true]) {
    f.client.emit('station', { ...f.state, connected: false });
    if (late) f.client.emit('device', { ...camera, enabled: true });
    f.client.emit('station', f.state);
    await expectError(post(motion), 503, 'unsupported_setting');
    const before = (await getState()).cameras[0];
    assert.equal(before.settings[0].writable, false);
    assert.equal(before.capabilities.enable.available, false);
    // The pinned client withdraws power until a new 1035 report. An
    // unrelated chime report still carries the withdrawn configuration.
    f.client.emit('device', { ...camera, enabled: null, settings: [{ ...motionSetting, writable: false }] });
    await expectError(post(motion), 503, 'unsupported_setting');
    await expectError(post('{"enabled":true}', 'cameras/CAM/enabled'), 503, 'capability_unavailable');
    reportEnabled(f, 'CAM', false);
    assert.equal((await getState()).cameras[0].enabled, false);
    await expectError(post(motion), 503, 'unsupported_setting');
    reportEnabled(f, 'CAM', true);
    assert.equal((await getState()).cameras[0].settings[0].writable, true);
    reportEnabled(f, 'CAM', false);
  }
  assert.deepEqual(f.edits, []);
  assert.deepEqual(f.enables, []);
});

test('T8213 enable stays revoked after reauthentication until rediscovery succeeds (#563)', async t => {
  const f = doorbellFixture();
  t.after(() => f.backend.close());
  await f.backend.login(account);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  const discover = f.client.discoverDevices;
  f.client.connect = async () => { f.client.connected = true; return { state: 'connected' }; };
  f.client.discoverDevices = async () => { throw new EufyError('http_error', 503); };
  f.client.connected = false;
  await refresh();
  f.client.emit('station', f.state);
  reportEnabled(f, 'CAM', false);
  assert.equal(f.backend.cameraCapabilities('CAM')?.enable?.available, false);
  assert.equal('enabled' in f.backend.inventory()[0]!, false);
  await assert.rejects(f.backend.enables.set('CAM', true), { code: 'capability_unavailable' });
  assert.deepEqual(f.enables, []);
  f.client.discoverDevices = discover;
  await refresh();
  assert.equal(f.backend.cameraCapabilities('CAM')?.enable?.available, true);
  await f.backend.enables.set('CAM', true);
  assert.equal(f.enables.length, 1);
});

test('a late T8213 capability from the previous session cannot grant the new owner a switch (#563)', async t => {
  const f = doorbellFixture();
  t.after(() => f.backend.close());
  await f.backend.login(account);
  const previous = await f.client.getCameraCapabilities('CAM');
  const reply = Promise.withResolvers<CameraCapabilities>();
  f.client.getCameraCapabilities = () => reply.promise;
  reportEnabled(f, 'CAM', true);
  const station = { ...devices[0]!, id: 'NEXT', stationId: 'NEXT' };
  const camera = { ...f.rows.get('CAM')!, stationId: station.id };
  f.rows.set(camera.id, camera);
  f.client.connect = async () => { f.client.connected = true; return { state: 'connected' }; };
  f.client.discoverDevices = async () => ({
    devices: [station, camera], issues: [],
    relationships: [station, camera].map(({ id }) => ({ deviceId: id, kind: 'station', ownerId: station.id })),
  });
  f.client.getCameraCapabilities = async () => ({
    ...previous, enable: { available: false, status: 'unsupported', reason: 'operation_outside_hardware_scope' },
  });
  f.client.connected = false;
  await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  assert.equal(f.backend.inventory()[0]?.station_serial, station.id);
  assert.equal(f.backend.cameraCapabilities('CAM')?.enable?.available, false);
  reply.resolve(previous);
  await settle();
  assert.equal(f.backend.cameraCapabilities('CAM')?.enable?.available, false);
  await assert.rejects(f.backend.enables.set('CAM', true), { code: 'capability_unavailable' });
  assert.deepEqual(f.enables, []);
});

test('settings come from transport rows on login and change with device and station events (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const order: string[] = [];
  const caps = f.client.getCameraCapabilities, read = f.client.getDeviceState;
  f.client.getCameraCapabilities = id => { order.push('capabilities'); return caps(id); };
  f.client.getDeviceState = id => { order.push('device'); return read(id); };
  const camera = () => f.backend.inventory()[0]!;
  const station = () => f.backend.stations.inventory()[0]!;
  await f.backend.login(account);
  assert.deepEqual(order, ['capabilities', 'device']);
  assert.equal(camera().station_serial, 'BASE');
  assert.deepEqual(camera().settings, [motionSetting, clipSetting]);
  assert.equal('enabled' in camera(), false);
  assert.equal('light' in camera(), false);
  assert.deepEqual(station().settings, [timeSetting, storageSetting]);
  const frames: unknown[] = [];
  f.backend.on('change', () => frames.push([camera().settings?.[0]?.value, station().settings?.[0]?.value]));
  f.client.emit('device', { ...devices[1]!, settings: [{ ...motionSetting, value: false }] });
  f.client.emit('station', { ...await f.client.getStationState('BASE'), settings: [{ ...timeSetting, value: '12h' }] });
  assert.deepEqual(frames, [[false, '24h'], [false, '12h']]);
  f.client.emit('device', devices[1]);
  f.client.emit('station', await f.client.refreshStationState());
  assert.equal('settings' in camera(), false);
  assert.equal('settings' in station(), false);
  await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', motionSetting.key, false), { code: 'unsupported_setting' });
  assert.deepEqual(f.edits, []);
});
test('only an active, writable RTSP camera reports a session address, never in diagnostics (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const active = { ...devices[1]!, settings: [rtspSetting], rtspEndpoint: rtspAddress };
  f.rows.set('CAM', active);
  const camera = () => f.backend.inventory()[0]!;
  const hidden = () => assert.equal('rtsp_endpoint' in camera(), false);
  await f.backend.login(account);
  assert.deepEqual(camera().rtsp_endpoint, rtspAddress);
  camera().rtsp_endpoint!.path = '/live9';
  assert.deepEqual(camera().rtsp_endpoint, rtspAddress);
  assert.equal(JSON.stringify(f.backend.supportReport()).includes(rtspAddress.host), false);
  for (const change of [
    { settings: undefined }, { settings: [motionSetting] }, { settings: [rtspSetting, rtspSetting] },
    { settings: [{ ...rtspSetting, value: false }] }, { settings: [{ ...rtspSetting, value: null }] },
    { settings: [{ ...rtspSetting, writable: false }] }, { availability: 'disabled' }, { availability: 'offline' },
    { enabled: false }, { rtspEndpoint: undefined }, { rtspEndpoint: { ...rtspAddress, private: 'PRIVATE' } },
    { rtspEndpoint: { ...rtspAddress, path: '/live?PRIVATE' } },
  ]) {
    f.client.emit('device', { ...active, ...change });
    hidden();
    f.client.emit('device', active);
    assert.deepEqual(camera().rtsp_endpoint, rtspAddress);
  }
  f.client.emit('station', { ...f.state, connected: false });
  hidden();
  f.client.emit('device', active);
  f.client.emit('station', f.state);
  hidden();
  f.client.emit('device', active);
  assert.deepEqual(camera().rtsp_endpoint, rtspAddress);
  f.client.emit('station', { ...f.state, connected: false });
  f.client.emit('station', f.state);
  hidden();
  f.client.emit('device', active);
  f.client.connected = false;
  hidden();
  f.client.emit('auth', { state: 'error' });
  f.client.connected = true;
  f.client.emit('auth', { state: 'connected' });
  hidden();
  assert.deepEqual(f.edits, []);
});
test('an unverified command session revokes settings and discards the RTSP address (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const active = { ...devices[1]!, settings: [rtspSetting], rtspEndpoint: rtspAddress };
  f.rows.set('CAM', active);
  await f.backend.login(account);
  for (const mode of ['none', null]) {
    f.client.emit('station', { ...f.state, commandEncryption: mode, settings: [timeSetting] });
    f.client.emit('device', active);
    assert.equal(f.backend.inventory()[0]?.settings?.[0]?.writable, false);
    assert.equal(f.backend.stations.inventory()[0]?.settings?.[0]?.writable, false);
    assert.equal(f.backend.inventory()[0]?.rtsp_endpoint, undefined);
    await assert.rejects(f.backend.setDeviceSetting('camera','CAM',rtspSetting.key,false),{ code:'device_disconnected' });
    f.client.emit('station', { ...f.state, commandEncryption: 'cipher' });
    assert.equal(f.backend.inventory()[0]?.rtsp_endpoint, undefined);
    f.client.emit('device', active);
    assert.deepEqual(f.backend.inventory()[0]?.rtsp_endpoint, rtspAddress);
  }
  assert.deepEqual(f.edits, []);
});
test('a later HomeBase event supersedes a pending settings read without revoking guard modes (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  f.client.discoverDevices = async () => ({
    devices: [{ ...devices[0]!, model: 'T8010', guardModeControl: true }, { ...devices[1]!, model: 'T8140-R' }],
    relationships: [], issues: [],
  });
  const observed = { ...f.state, availableModes: [0, 1, 63] };
  f.client.refreshStationState = async () => observed;
  f.client.getStationState = async () => {
    f.client.emit('station', { ...observed, alarm: true, settings: [storageSetting] });
    return { ...observed, settings: [timeSetting] };
  };
  await f.backend.login(account);
  const station = f.backend.stations.inventory()[0]!;
  assert.deepEqual(station.settings, [storageSetting]);
  assert.equal(station.alarm, true);
  assert.deepEqual(station.modes, [0, 1, 63]);
});
test('a replacement session cannot reuse old settings before its own discovery succeeds (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  await f.backend.login(account);
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  const discover = f.client.discoverDevices;
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<DiscoveryResult>();
  f.client.connect = async () => { f.client.connected = true; return { state: 'connected' }; };
  f.client.discoverDevices = () => { started.resolve(); return reply.promise; };
  f.client.connected = false;
  const replacing = refresh();
  await started.promise;
  const suspended = async () => {
    assert.equal('settings' in f.backend.inventory()[0]!, false);
    assert.equal('settings' in f.backend.stations.inventory()[0]!, false);
    await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', motionSetting.key, false), { code: 'not_connected' });
    await assert.rejects(f.backend.setDeviceSetting('station', 'BASE', timeSetting.key, '12h'), { code: 'not_connected' });
  };
  await suspended();
  reply.reject(new EufyError('http_error', 503));
  await replacing;
  await suspended();
  assert.deepEqual(f.edits, []);
  f.client.discoverDevices = discover;
  f.rows.set('CAM', { ...devices[1]!, settings: [clipSetting] });
  await refresh();
  assert.deepEqual(f.backend.inventory()[0]?.settings, [clipSetting]);
  await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', motionSetting.key, false), { code: 'unsupported_setting' });
  await f.backend.setDeviceSetting('camera', 'CAM', clipSetting.key, 5);
  assert.equal(f.edits.length, 1);
});
test('only known HomeBase links and the matching transport rows grant settings (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const rows: Device[] = [
    { ...devices[0]!, settings: [motionSetting] },
    ...['SELF', 'MISSING', 'SELF', 'BASE', 'BASE', 'BASE'].map((stationId, i) => ({
      ...devices[1]!, id: ['SELF', 'ORPHAN', 'CHILD', 'VARIANT', 'OTHER', 'FAILED'][i]!, stationId,
      ...(i === 3 ? { variant: true as const } : {}), settings: [motionSetting, rtspSetting], rtspEndpoint: rtspAddress,
    })),
  ];
  f.client.discoverDevices = async () => ({ devices: rows, relationships: [], issues: [] });
  for (const row of rows) f.rows.set(row.id, row);
  f.rows.set('OTHER', { ...devices[1]!, settings: [motionSetting] });
  f.rows.delete('FAILED');
  await f.backend.login(account);
  f.client.emit('device', { ...devices[1]!, id: 'FAILED', stationId: 'OTHER', settings: [motionSetting] });
  f.client.emit('station', { ...await f.client.getStationState('SELF'), settings: [timeSetting] });
  assert.deepEqual(f.backend.stations.inventory().map(row => row.settings), [[timeSetting, storageSetting]]);
  for (const row of f.backend.inventory()) {
    assert.equal(row.station_serial, ['OTHER', 'FAILED', 'VARIANT'].includes(row.serial) ? 'BASE' : undefined);
    assert.equal('settings' in row, false);
    assert.equal('rtsp_endpoint' in row, false);
    await assert.rejects(f.backend.setDeviceSetting('camera', row.serial, motionSetting.key, false), { code: 'unsupported_setting' });
  }
  assert.deepEqual(f.edits, []);
});
test('only the exact writable setting and its declared type, range and options can reach a connected owner (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const set = f.backend.setDeviceSetting.bind(f.backend);
  await assert.rejects(set('camera', 'CAM', motionSetting.key, true), { code: 'not_connected' });
  await f.backend.login(account);
  for (const [kind, serial] of [['station', 'CAM'], ['camera', 'BASE'], ['station', 'UNKNOWN']] as const)
    await assert.rejects(set(kind, serial, motionSetting.key, false), { code: 'not_found' });
  for (const value of ['false', 0, 1, null, [], {}])
    await assert.rejects(set('camera', 'CAM', motionSetting.key, value as never), { code: 'invalid_setting' });
  for (const value of [true, 4, 121, '60', 10.1, 2 ** 53, Infinity, NaN])
    await assert.rejects(set('camera', 'CAM', clipSetting.key, value), { code: 'invalid_setting' });
  for (const value of [false, 24, '24', '24H', 'none'])
    await assert.rejects(set('station', 'BASE', timeSetting.key, value), { code: 'invalid_setting' });
  await assert.rejects(set('station', 'BASE', storageSetting.key, 1024), { code: 'unsupported_setting' });
  await assert.rejects(set('camera', 'CAM', timeSetting.key, '12h'), { code: 'unsupported_setting' });
  f.client.emit('device', { ...devices[1]!, settings: [{ ...motionSetting, value: null }, { ...clipSetting, writable: false }] });
  await assert.rejects(set('camera', 'CAM', motionSetting.key, false), { code: 'unsupported_setting' });
  await assert.rejects(set('camera', 'CAM', clipSetting.key, 60), { code: 'unsupported_setting' });
  f.client.emit('device', f.rows.get('CAM'));
  f.client.emit('station', { ...await f.client.getStationState('BASE'), connected: false });
  assert.equal(f.backend.inventory()[0]?.settings?.[0]?.writable, false);
  assert.equal(f.backend.stations.inventory()[0]?.settings?.[0]?.writable, false);
  await assert.rejects(set('camera', 'CAM', motionSetting.key, false), { code: 'device_disconnected' });
  await assert.rejects(set('station', 'BASE', timeSetting.key, '12h'), { code: 'device_disconnected' });
  f.client.connected = false;
  await assert.rejects(set('camera', 'CAM', motionSetting.key, false), { code: 'not_connected' });
  assert.deepEqual(f.edits, []);
});
test('one bounded edit reads back the authoritative row and never echoes a requested value (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  await f.backend.login(account);
  const set = f.backend.setDeviceSetting.bind(f.backend);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { timeouts.push(ms); return timeout(ms); });
  await set('camera', 'CAM', motionSetting.key, false);
  assert.equal(f.backend.inventory()[0]?.settings?.[0]?.value, true);
  f.rows.set('CAM', { ...devices[1]!, settings: [{ ...clipSetting, value: 30 }] });
  await set('camera', 'CAM', clipSetting.key, 120);
  assert.equal(f.backend.inventory()[0]?.settings?.[0]?.value, 30);
  const state = await f.client.getStationState('BASE');
  f.client.getStationState = async () => ({ ...state, settings: [{ ...timeSetting, value: '12h' }] });
  await set('station', 'BASE', timeSetting.key, '12h');
  assert.equal(f.backend.stations.inventory()[0]?.settings?.[0]?.value, '12h');
  assert.deepEqual(f.edits.map(([id, key, value]) => [id, key, value]), [
    ['CAM', motionSetting.key, false], ['CAM', clipSetting.key, 120], ['BASE', timeSetting.key, '12h'],
  ]);
  assert.ok(f.edits.every(([, , , signal]) => signal instanceof AbortSignal && !signal.aborted));
  assert.deepEqual(timeouts, [50_000, 50_000, 50_000]);
  // A newer event arriving during the cache read supersedes its answer.
  f.client.getDeviceState = async () => {
    f.client.emit('device', { ...devices[1]!, settings: [{ ...clipSetting, value: 15 }] });
    return f.rows.get('CAM')!;
  };
  await set('camera', 'CAM', clipSetting.key, 5);
  assert.equal(f.backend.inventory()[0]?.settings?.[0]?.value, 15);
});
test('settings failures yield only fixed codes and never retry or log client details (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  await f.backend.login(account);
  const cases = [
    ['unsupported_setting', 503], ['invalid_setting', 400], ['station_busy', 409], ['setting_rejected', 502],
    ['device_request_timeout', 504], ['device_disconnected', 503], ['cancelled', 503],
    ['authentication_required', 503], ['unknown_device', 404],
  ] as const;
  const faults: unknown[] = [];
  f.backend.on('backend_fault', code => faults.push(code));
  for (const [failure, code, status] of [
    ...cases.map(([code, status]) => [new EufyError(code, 123), code, status] as const),
    [new Error('PRIVATE'), 'setting_failed', 502],
    [new EufyError('PRIVATE'), 'setting_failed', 502],
    [new EufyError('constructor'), 'setting_failed', 502],
  ] as const) {
    let calls = 0;
    f.client.setDeviceSetting = async () => { calls++; throw failure; };
    await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', motionSetting.key, false), { code, status, message: code });
    assert.equal(calls, 1);
  }
  assert.deepEqual(faults, []);
  assert.equal(f.backend.inventory()[0]?.settings?.[0]?.value, true);
  assert.doesNotMatch(JSON.stringify(f.backend.supportReport()), /PRIVATE|motion_detection/);
});
test('concurrent settings share a HomeBase lock and leave a different HomeBase free (#563)', async t => {
  const f = settingsFixture();
  t.after(() => f.backend.close());
  const sibling = { ...devices[1]!, id: 'SIBLING' };
  f.client.discoverDevices = async () => ({ devices: [...deleteDevices, sibling], relationships: [], issues: [] });
  f.rows.set(sibling.id, { ...sibling, settings: [motionSetting] });
  await f.backend.login(account);
  const gate = Promise.withResolvers<void>();
  const edit = f.client.setDeviceSetting;
  f.client.setDeviceSetting = async (...args) => {
    await edit(...args);
    if (args[0] === 'CAM') await gate.promise;
  };
  const set = f.backend.setDeviceSetting.bind(f.backend);
  const first = set('camera', 'CAM', motionSetting.key, false);
  await assert.rejects(set('camera', 'SIBLING', motionSetting.key, false), { code: 'station_busy' });
  await assert.rejects(set('station', 'BASE', timeSetting.key, '12h'), { code: 'station_busy' });
  await set('station', 'BASE2', timeSetting.key, '12h');
  gate.resolve();
  await first;
  await set('station', 'BASE', timeSetting.key, '12h');
  assert.deepEqual(f.edits.map(([id]) => id), ['CAM', 'BASE2', 'BASE']);
});
test('a setting holds off hub recovery, while a running or due recovery refuses a new edit (#563)', async t => {
  const gate = Promise.withResolvers<void>();
  const recovering = Promise.withResolvers<{ confirmed: boolean; reason: 'device' }>();
  let edits = 0;
  const { bridge, ticks, recoveries } = await stoppingBridge(t, () => recovering.promise, f => {
    settingsFixture(f).client.setDeviceSetting = async () => { edits++; await gate.promise; };
  });
  const write = () => bridge.setDeviceSetting('camera', 'CAM', motionSetting.key, false);
  const first = write();
  await assert.rejects(bridge.login(account), /Device command in progress/);
  await ticks(6);
  assert.deepEqual(recoveries, []);
  assert.equal(bridge.hub.recoveryDue, true);
  await assert.rejects(write(), { code: 'station_busy' });
  gate.resolve();
  await first;
  await ticks(1);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.recoveringStation, true);
  await assert.rejects(write(), { code: 'station_busy' });
  assert.equal(edits, 1);
  recovering.resolve(await confirmed());
  await settle();
});

async function settingsHttp(t: TestContext, f: ReturnType<typeof settingsFixture>) {
  const { createBridge } = await import('../src/server.js');
  const { Eufy } = await import('../src/eufy.js');
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  t.after(() => bridge.close());
  await bridge.login(account);
  const token = 'x'.repeat(32);
  const server = createBridge(bridge, token, 'bridge-test');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/v1/';
  const camera = 'cameras/CAM/settings', station = 'stations/BASE/settings';
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const post = (body: string, route = camera) => fetch(base + route, { method: 'POST', headers, body });
  const motion = JSON.stringify({ key: motionSetting.key, value: false });
  const expectError = async (result: Promise<Response>, status: number, error: string) => {
    const response = await result;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  };
  const getState = async () => (await fetch(base + 'state', { headers })).json();
  return { bridge, base, headers, camera, station, post, motion, expectError, getState };
}

for (const [model, owner] of [['T8160', 'T8030'], ['T8140-R', 'T8010']] as const) {
  test(model + ' settings turn read-only while offline or disabled, preserving switch admission (#563)', async t => {
    const hasSwitch = model === 'T8160';
    const f = settingsFixture(hasSwitch ? enableFixture(enableAvailable) : fixture());
    const camera = { ...devices[1]!, model, ...(hasSwitch ? { enabled: true } : {}),
      settings: [motionSetting, rtspSetting], rtspEndpoint: rtspAddress };
    f.rows.set('CAM', camera);
    f.client.discoverDevices = async () => ({
      devices: [{ ...devices[0]!, model: owner }, camera], relationships: [], issues: [],
    });
    const { getState, post, motion, expectError } = await settingsHttp(t, f);
    for (const change of [{ availability: 'offline' }, { availability: 'disabled' }, { enabled: false }]) {
      f.client.emit('device', { ...camera, ...change });
      await expectError(post(motion), 503, 'unsupported_setting');
      const state = await getState();
      assert.deepEqual(state.cameras[0].settings, camera.settings.map(row => ({ ...row, writable: false })));
      assert.equal('rtsp_endpoint' in state.cameras[0], false);
      assert.equal(state.stations[0].settings[0].writable, true);
      await assert.rejects(f.backend.setDeviceSetting('camera', 'CAM', motionSetting.key, false),
        { code: 'unsupported_setting' });
    }
    assert.deepEqual(f.edits, []);
    const enable = post('{"enabled":true}', 'cameras/CAM/enabled');
    if (hasSwitch) assert.equal((await enable).status, 200);
    else await expectError(enable, 503, 'capability_unavailable');
    assert.deepEqual(f.enables.map(({ id, enabled }) => [id, enabled]), hasSwitch ? [['CAM', true]] : []);
    f.client.emit('device', camera);
    assert.equal((await post(motion)).status, 200);
    assert.equal(f.edits.length, 1);
  });
}

test('direct POST cannot reach a setting omitted from the bounded state frame (#563)', async t => {
  const f = settingsFixture();
  const { getState, post, motion, expectError, bridge, station } = await settingsHttp(t, f);
  const clock = JSON.stringify({ key: timeSetting.key, value: '12h' });
  const metrics = Object.assign(bridge.metrics, { padding: '' });
  const complete = await getState();
  const size = Buffer.byteLength(JSON.stringify(complete));
  const sessions = t.mock.method(f.client, 'connectStation');
  const discoveries = t.mock.method(f.client, 'discoverDevices');
  metrics.padding = 'x'.repeat(1_048_576 - size);
  const trimmed = await getState();
  assert.equal('settings' in trimmed.cameras[0], false);
  assert.deepEqual(trimmed.stations[0].settings, [timeSetting, storageSetting]);
  await expectError(post(motion), 503, 'unsupported_setting');
  await expectError(post(motion, 'cameras/MISSING/settings'), 404, 'not_found');
  await expectError(post(motion, 'stations/CAM/settings'), 404, 'not_found');
  const edit = f.client.setDeviceSetting;
  const gate = Promise.withResolvers<void>();
  f.client.setDeviceSetting = async (...args) => { await edit(...args); await gate.promise; };
  const writing = f.backend.setDeviceSetting('station', 'BASE', timeSetting.key, '12h');
  try {
    await expectError(post(motion), 409, 'station_busy');
  } finally {
    gate.resolve();
    await writing;
    f.client.setDeviceSetting = edit;
  }
  assert.equal((await post(clock, station)).status, 200);
  metrics.padding += 'x'.repeat(Buffer.byteLength(JSON.stringify(complete.cameras[0].settings)) + 12);
  const noLists = await getState();
  assert.equal('settings' in noLists.stations[0], false);
  await expectError(post(clock, station), 503, 'unsupported_setting');
  f.client.emit('station', { ...f.state, connected: false });
  await expectError(post(motion), 503, 'device_disconnected');
  f.client.emit('station', { ...f.state, settings: [timeSetting, storageSetting] });
  metrics.padding = '';
  assert.equal((await post(motion)).status, 200);
  assert.deepEqual(f.edits.map(([id, key]) => [id, key]), [
    ['BASE', timeSetting.key], ['BASE', timeSetting.key], ['CAM', motionSetting.key],
  ]);
  assert.equal(sessions.mock.callCount(), 0);
  assert.equal(discoveries.mock.callCount(), 0);
});

test('authenticated camera and station settings POSTs enforce the advertised inventory end to end (#563)', async t => {
  const f = settingsFixture();
  const { bridge, base, headers, camera, station, post, motion, expectError, getState } = await settingsHttp(t, f);
  for (const route of [camera, station]) {
    await expectError(fetch(base + route, { method: 'POST', body: motion }), 401, 'unauthorized');
    await expectError(fetch(base + route, { headers }), 404, 'not_found');
    await expectError(fetch(base + route, { method: 'PUT', headers, body: motion }), 404, 'not_found');
  }
  for (const route of ['stations/CAM/settings', 'cameras/BASE/settings', 'stations/UNKNOWN/settings', 'cameras/UNKNOWN/settings',
    'cameras/CAM/settings/name', 'cameras/CAM/setting', 'stations/BA SE/settings', 'cameras/' + 'a'.repeat(65) + '/settings'])
    await expectError(post(motion, route), 404, 'not_found');
  for (const input of [
    '', 'PRIVATE', 'null', 'true', '[]', '{}', '{"key":"motion_detection"}', '{"value":true}',
    '{"key":"motion_detection","value":true,"raw":"PRIVATE"}', '{"key":"motion_detection","value":1e999}',
    '{"key":"raw","key":"motion_detection","value":false}', '{"key":"motion_detection","value":true,"value":false}',
    ' '.repeat(1024) + motion,
    ...[1, false, '1key', 'abc.def', 'a'.repeat(65), 'PRIVATE'].map(key => JSON.stringify({ key, value: true })),
    ...[null, [false], {}, 'PRIVATE', 'https://private', 'a'.repeat(65), 1.5, 2 ** 53].map(value =>
      JSON.stringify({ key: motionSetting.key, value })),
  ]) await expectError(post(input), 400, 'invalid_request');
  await expectError(post('{"key":"motion_detection","value":1}'), 400, 'invalid_setting');
  await expectError(post('{"key":"recording_clip_length","value":121}'), 400, 'invalid_setting');
  await expectError(post('{"key":"time_format","value":"1h"}', station), 400, 'invalid_setting');
  await expectError(post('{"key":"storage_total","value":0}', station), 503, 'unsupported_setting');
  await expectError(post('{"key":"raw_property","value":true}'), 503, 'unsupported_setting');
  assert.equal(f.edits.length, 0);
  for (const [route, body] of [[camera, motion], [camera, '{"key":"recording_clip_length","value":5}'],
    [station, '{"key":"time_format","value":"12h"}']] as const) {
    const response = await post(body, route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { accepted: true });
  }
  assert.deepEqual(f.edits.map(([id, key, value]) => [id, key, value]), [
    ['CAM', motionSetting.key, false], ['CAM', clipSetting.key, 5], ['BASE', timeSetting.key, '12h'],
  ]);
  const frame = await (await fetch(base + 'state', { headers })).json();
  assert.equal(frame.device_settings, 1);
  assert.equal(frame.cameras[0].station_serial, 'BASE');
  assert.deepEqual(frame.cameras[0].settings, [motionSetting, clipSetting]);
  assert.deepEqual(frame.stations[0].settings, [timeSetting, storageSetting]);
  const clock = {key:'ring_auto_response_start',type:'time',value:'08:05',writable:true} as const;
  f.rows.set('CAM', { ...devices[1]!, settings:[motionSetting, clock] });
  f.client.emit('device', f.rows.get('CAM'));
  const timed = await (await fetch(base + 'state',{headers})).json();
  assert.deepEqual(timed.cameras[0].settings,[motionSetting,clock]);
  const setTime = (value: unknown) => post(JSON.stringify({key:clock.key,value}));
  for (const bad of ['24:00', '11:60', '9:30', '12:00:00', '11:00Z', '１２:０５', '23:01\n'])
    await expectError(setTime(bad),400,'invalid_request');
  for (const bad of ['later', 1300, true])
    await expectError(setTime(bad),400,'invalid_setting');
  await expectError(post(JSON.stringify({key:motionSetting.key,value:'08:05'})),400,'invalid_setting');
  for (const value of ['00:00','23:59']) assert.equal((await setTime(value)).status,200);
  assert.deepEqual(f.edits.slice(3).map(([id,key,value])=>[id,key,value]),[
    ['CAM',clock.key,'00:00'], ['CAM',clock.key,'23:59'],
  ]);
  f.client.emit('device', { ...devices[1]!, settings:[motionSetting, {...clock,value:'08:05:00'}] });
  assert.deepEqual(f.backend.inventory()[0]?.settings,[motionSetting]);
  await expectError(setTime('07:05'),503,'unsupported_setting');
  f.client.setDeviceSetting = async () => { throw new EufyError('setting_rejected', 123); };
  await expectError(post(motion), 502, 'setting_rejected');
  f.client.emit('device', { ...devices[1]!, settings: [rtspSetting], rtspEndpoint: rtspAddress });
  assert.deepEqual((await getState()).cameras[0].rtsp_endpoint, rtspAddress);
  assert.equal(JSON.stringify(bridge.supportReport()).includes(rtspAddress.host), false);
  f.client.emit('station', { ...f.state, connected: false });
  assert.equal('rtsp_endpoint' in (await getState()).cameras[0], false);
  t.mock.method(f.backend, 'setDeviceSetting', async () => { throw new Error('PRIVATE'); });
  await expectError(post(motion), 502, 'setting_failed');
});

const panTiltAvailable = { available: true, status: 'experimental' as const, reason: null };
/** A fixture whose camera reports the given panTilt capability, or none like client 0.31.12 (#430). */
function panTiltFixture(panTilt?: { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null }) {
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), ...(panTilt ? { panTilt } : {}) });
  return f;
}
const stepped = (f: ReturnType<typeof panTiltFixture>) => f.steps.map(({ id, direction }) => [id, direction]);
test('a pan or tilt step reaches the client once with a 50-second signal and resolves on acceptance (#430)', async (t) => {
  const f = panTiltFixture(panTiltAvailable);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  try {
    await assert.rejects(f.backend.panTilts.step('CAM', 'left'), { code: 'not_connected', status: 503 });
    await f.backend.login(presetLogin);
    // The client's capability reaches the inventory unchanged, so HA can gate on it.
    assert.deepEqual(f.backend.inventory()[0]?.capabilities?.panTilt, panTiltAvailable);
    let changes = 0;
    f.backend.on('change', () => changes++);
    timeouts.length = 0;
    for (const direction of ['left', 'right', 'up', 'down']) await f.backend.panTilts.step('CAM', direction);
    assert.deepEqual(stepped(f), [['CAM', 'left'], ['CAM', 'right'], ['CAM', 'up'], ['CAM', 'down']]);
    assert.ok(f.steps.every(({ signal }) => signal instanceof AbortSignal && !signal.aborted));
    assert.deepEqual(timeouts, [50000, 50000, 50000, 50000]);
    assert.equal(changes, 4);
    assert.deepEqual(f.backend.panTilts.metrics, { commands: 4, accepted: 4, rejected: 0, unconfirmed: 0, refused: 0 });
    // A step never touches the preset moves.
    assert.deepEqual(f.moves, []);
  } finally {
    await f.backend.close();
  }
});
test('a step is refused before the client for an invalid direction, a camera without pan and tilt or no connection (#430)', async () => {
  for (const panTilt of [undefined, { available: false, status: 'unsupported' as const, reason: 'operation_outside_hardware_scope' }]) {
    const f = panTiltFixture(panTilt);
    try {
      await f.backend.login(presetLogin);
      let changes = 0;
      f.backend.on('change', () => changes++);
      for (const bad of [undefined, null, 'LEFT', ' left', 'rotate360', 'toString', '__proto__', 1, 0, true, ['left'], {}])
        await assert.rejects(f.backend.panTilts.step('CAM', bad), { code: 'invalid_direction', status: 400 }, String(bad));
      // A camera reported without panTilt, like by client 0.31.12, is unavailable, as are unknown serials and HomeBases.
      for (const serial of ['CAM', 'OTHER', 'BASE'])
        await assert.rejects(f.backend.panTilts.step(serial, 'up'), { code: 'capability_unavailable', status: 503 }, serial);
      f.client.connected = false;
      await assert.rejects(f.backend.panTilts.step('CAM', 'up'), { code: 'not_connected', status: 503 });
      assert.deepEqual(f.steps, []);
      assert.equal(changes, 0);
      assert.deepEqual(f.backend.panTilts.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
    } finally {
      await f.backend.close();
    }
  }
});
test('a refreshed panTilt capability gates the next step without a client call (#430)', async () => {
  let panTilt = panTiltAvailable as { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null };
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), panTilt });
  try {
    await f.backend.login(presetLogin);
    await f.backend.panTilts.step('CAM', 'down');
    panTilt = { available: false, status: 'unsupported', reason: 'camera_media_unverified' };
    // The device event refreshes the capability in the background.
    f.client.emit('device', devices[1]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.backend.inventory()[0]?.capabilities?.panTilt?.available, false);
    await assert.rejects(f.backend.panTilts.step('CAM', 'down'), { code: 'capability_unavailable' });
    assert.deepEqual(stepped(f), [['CAM', 'down']]);
  } finally {
    await f.backend.close();
  }
});
test('every library failure of a step becomes a fixed code, is counted once and is never retried (#430)', async () => {
  const f = panTiltFixture(panTiltAvailable);
  try {
    await f.backend.login(presetLogin);
    let changes = 0;
    f.backend.on('change', () => changes++);
    const cases: [unknown, string, number][] = [
      [new EufyError('pan_tilt_step_unconfirmed', -133), 'pan_tilt_unconfirmed', 504],
      [new EufyError('pan_tilt_step_unconfirmed', -134), 'pan_tilt_unconfirmed', 504],
      [new EufyError('pan_tilt_step_unconfirmed'), 'pan_tilt_unconfirmed', 504],
      [new EufyError('pan_tilt_step_rejected', -1), 'pan_tilt_rejected', 502],
      [new EufyError('station_busy'), 'station_busy', 409],
      [new EufyError('connection_busy'), 'station_busy', 409],
      [new EufyError('operation_outside_hardware_scope'), 'capability_unavailable', 503],
      [new EufyError('camera_media_unverified'), 'capability_unavailable', 503],
      [new EufyError('unknown_camera'), 'capability_unavailable', 503],
      [new EufyError('invalid_pan_tilt_direction'), 'invalid_direction', 400],
      [new EufyError('cancelled'), 'pan_tilt_not_sent', 503],
      [new EufyError('pan_tilt_step_failed'), 'pan_tilt_not_sent', 503],
      [new EufyError('connection_timeout'), 'pan_tilt_not_sent', 503],
      [new EufyError('unknown_station'), 'pan_tilt_not_sent', 503],
      // Whether an unclassified failure sent the step is unknown.
      [new Error('PRIVATE detail'), 'pan_tilt_unconfirmed', 504],
    ];
    let total = 0;
    for (const [failure, code, status] of cases) {
      const label = `${(failure as EufyError).code ?? 'Error'} -> ${code}`;
      let calls = 0;
      f.client.panTiltStep = async () => {
        calls++;
        total++;
        throw failure;
      };
      await assert.rejects(
        f.backend.panTilts.step('CAM', 'right'),
        (error: Error & { code?: string; status?: number }) =>
          error.code === code && error.status === status && error.message === code,
        label,
      );
      // The bridge never retries, also not after an unconfirmed or unclassified failure.
      assert.equal(calls, 1, label);
    }
    assert.equal(total, cases.length);
    assert.equal(changes, cases.length);
    assert.deepEqual(f.backend.panTilts.metrics, { commands: 15, accepted: 0, rejected: 1, unconfirmed: 4, refused: 10 });
  } finally {
    await f.backend.close();
  }
});
test('a step while the camera is live in the hub reaches the client, the client owns the session rule (#430)', async (t) => {
  const { Eufy } = await import('../src/eufy.js');
  const f = panTiltFixture(panTiltAvailable);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  t.after(() => bridge.close());
  await bridge.login(presetLogin);
  const viewer = { bufferedAmount: 0, send: () => {}, close: () => {} };
  assert.equal(bridge.hub.attach('CAM', viewer), true);
  assert.notEqual(bridge.hub.phase('CAM'), undefined);
  await bridge.panTiltStep('CAM', 'left');
  assert.deepEqual(stepped(f), [['CAM', 'left']]);
  await assert.rejects(bridge.panTiltStep('CAM', 'LEFT'), { code: 'invalid_direction', status: 400 });
  assert.deepEqual(stepped(f), [['CAM', 'left']]);
  bridge.hub.detach('CAM', viewer);
});
test('a step during a running HomeBase recovery is refused before the client (#430)', async (t) => {
  let recover!: () => void;
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, () => new Promise((resolve) => {
    recover = () => resolve({ confirmed: true, reason: 'device' });
  }), (f) => {
    const media = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), panTilt: panTiltAvailable });
  });
  await ticks(3);
  assert.deepEqual(recoveries, ['CAM']);
  assert.equal(bridge.hub.recoveringStation, true);
  await assert.rejects(bridge.panTiltStep('CAM', 'up'), { code: 'station_busy', status: 409 });
  assert.deepEqual(f.steps, [], 'No refused step reaches the client');
  assert.deepEqual(f.backend.panTilts.metrics, { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 });
  recover();
  await settle();
  assert.equal(bridge.hub.recoveringStation, false);
  await bridge.panTiltStep('CAM', 'up');
  assert.deepEqual(f.steps.map(({ id, direction }) => [id, direction]), [['CAM', 'up']]);
});
test('a HomeBase recovery waits for a step in flight and starts on a later tick (#430)', async (t) => {
  const { f, bridge, recoveries, ticks } = await stoppingBridge(t, confirmed, (f) => {
    const media = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), panTilt: panTiltAvailable });
  });
  let answer!: () => void;
  f.client.panTiltStep = async (id: string, direction: string, signal?: AbortSignal) => {
    f.steps.push({ id, direction, signal });
    // Only the first step hangs, so a step that wrongly passes the guard fails the test at once.
    if (f.steps.length > 1) return { direction, elapsedMs: 1 };
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    throw new EufyError('pan_tilt_step_unconfirmed');
  };
  const step = bridge.panTiltStep('CAM', 'right');
  await settle();
  // Well past the third stop attempt the step still holds the HomeBase.
  await ticks(6);
  assert.deepEqual(recoveries, [], 'No recovery races a step in flight');
  // The due recovery refuses new steps, so steps cannot postpone it without bound.
  assert.equal(bridge.hub.recoveryDue, true);
  await assert.rejects(bridge.panTiltStep('CAM', 'left'), { code: 'station_busy', status: 409 });
  answer();
  await assert.rejects(step, { code: 'pan_tilt_unconfirmed', status: 504 });
  await ticks(1);
  assert.deepEqual(recoveries, ['CAM']);
  assert.deepEqual(f.steps.map(({ id, direction }) => [id, direction]), [['CAM', 'right']]);
});

const talkbackAvailable = { available: true, status: 'experimental' as const, reason: null };
/** A fixture whose camera reports the given talkback capability, or none like client 0.31.13-beta.1 (#434). */
function talkbackFixture(talkback?: { available: boolean; status: 'experimental' | 'unsupported'; reason: string | null }) {
  const f = fixture();
  const media = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async (id: string) => ({ ...(await media(id)), ...(talkback ? { talkback } : {}) });
  return f;
}
test('a talkback start reaches the client once with a 20-second signal and counts the frames it sends (#434)', async (t) => {
  const f = talkbackFixture(talkbackAvailable);
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  try {
    await assert.rejects(f.backend.talkbacks.start('CAM'), { code: 'not_connected' });
    await f.backend.login(presetLogin);
    assert.deepEqual(f.backend.inventory()[0]?.capabilities?.talkback, talkbackAvailable);
    let changes = 0;
    f.backend.on('change', () => changes++);
    timeouts.length = 0;
    const session = await f.backend.talkbacks.start('CAM');
    assert.deepEqual(timeouts, [20000]);
    assert.deepEqual(f.talks.map(({ id }) => id), ['CAM']);
    assert.equal(session.write(Buffer.from([1, 2])), true);
    assert.equal(session.write(Buffer.alloc(0)), false);
    assert.deepEqual(f.talks[0]!.frames, [Buffer.from([1, 2]), Buffer.alloc(0)]);
    await session.stop();
    assert.equal(f.talks[0]!.stops, 1);
    assert.deepEqual(await session.ended, { confirmed: true, reason: 'stopped' });
    assert.equal(changes, 1);
    assert.deepEqual(f.backend.talkbacks.metrics, { sessions: 1, started: 1, rejected: 0, unconfirmed: 0, refused: 0, frames: 1 });
  } finally {
    await f.backend.close();
  }
});
test('a talkback start is refused before the client for a camera without talkback or no connection (#434)', async () => {
  for (const talkback of [undefined, { available: false, status: 'unsupported' as const, reason: 'operation_outside_hardware_scope' }]) {
    const f = talkbackFixture(talkback);
    try {
      await f.backend.login(presetLogin);
      for (const serial of ['CAM', 'OTHER', 'BASE'])
        await assert.rejects(f.backend.talkbacks.start(serial), { code: 'capability_unavailable' }, serial);
      f.client.connected = false;
      await assert.rejects(f.backend.talkbacks.start('CAM'), { code: 'not_connected' });
      assert.deepEqual(f.talks, []);
      assert.deepEqual(f.backend.talkbacks.metrics, { sessions: 0, started: 0, rejected: 0, unconfirmed: 0, refused: 0, frames: 0 });
    } finally {
      await f.backend.close();
    }
  }
});
test('every library failure of a talkback start becomes a fixed code, is counted once and is never retried (#434)', async () => {
  const f = talkbackFixture(talkbackAvailable);
  try {
    await f.backend.login(presetLogin);
    const cases: [unknown, string][] = [
      [new EufyError('talkback_start_unconfirmed'), 'talkback_unconfirmed'],
      [new EufyError('talkback_start_rejected'), 'talkback_rejected'],
      [new EufyError('live_not_running'), 'live_not_running'],
      [new EufyError('talkback_busy'), 'talkback_busy'],
      [new EufyError('station_busy'), 'station_busy'],
      [new EufyError('connection_busy'), 'station_busy'],
      [new EufyError('operation_outside_hardware_scope'), 'capability_unavailable'],
      [new EufyError('camera_media_unverified'), 'capability_unavailable'],
      [new EufyError('unknown_camera'), 'capability_unavailable'],
      [new EufyError('cancelled'), 'talkback_not_started'],
      [new EufyError('talkback_start_failed'), 'talkback_not_started'],
      [new Error('PRIVATE detail'), 'talkback_unconfirmed'],
    ];
    for (const [failure, code] of cases) {
      let calls = 0;
      f.client.startTalkback = async () => {
        calls++;
        throw failure;
      };
      await assert.rejects(
        f.backend.talkbacks.start('CAM'),
        (error: Error & { code?: string }) => error.code === code && error.message === code,
        code,
      );
      assert.equal(calls, 1, code);
    }
    assert.deepEqual(f.backend.talkbacks.metrics, { sessions: 12, started: 0, rejected: 1, unconfirmed: 2, refused: 9, frames: 0 });
  } finally {
    await f.backend.close();
  }
});
test('the bridge starts talkback only while the hub plays the camera, and never during a recovery (#434)', async (t) => {
  const { Eufy } = await import('../src/eufy.js');
  const f = talkbackFixture(talkbackAvailable);
  const bridge = new Eufy(f.storage, 'mega', false, () => f.backend);
  t.after(() => bridge.close());
  await bridge.login(presetLogin);
  await assert.rejects(bridge.startTalkback('CAM'), { code: 'live_not_running' });
  const viewer = { bufferedAmount: 0, send: () => {}, close: () => {} };
  assert.equal(bridge.hub.attach('CAM', viewer), true);
  for (let i = 0; i < 20 && bridge.hub.phase('CAM') !== 'playing'; i++) {
    (bridge.hub as unknown as { cameras: Map<string, { phase: string }> }).cameras.get('CAM')!.phase = 'playing';
    await settle();
  }
  Object.defineProperty(bridge.hub, 'recoveringStation', { value: true, configurable: true });
  await assert.rejects(bridge.startTalkback('CAM'), { code: 'station_busy' });
  delete (bridge.hub as { recoveringStation?: boolean }).recoveringStation;
  assert.deepEqual(f.talks, []);
  const launched: string[][] = [];
  const encoder = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, signalCode: null,
    kill: () => true,
  });
  encoder.stdin.on('finish', () => setImmediate(() => { (encoder as { exitCode: number | null }).exitCode = 0; encoder.emit('exit', 0, null); encoder.emit('close', 0, null); }));
  const relay = await bridge.startTalkback('CAM', { launch: (args) => { launched.push(args); return encoder as never; } });
  assert.equal(launched.length, 1);
  assert.deepEqual(f.talks.map(({ id }) => id), ['CAM']);
  await relay.close('stopped');
  assert.equal(f.talks[0]!.stops, 1);
  bridge.hub.detach('CAM', viewer);
});

test('refresh reconnects remaining HomeBases and starts events when one station fails', async () => {
  const f = fixture();
  f.client.discoverDevices = async () => ({
    devices: [
      { id: 'HB1', name: 'HB1', model: 'T8030', kind: 'station', stationId: 'HB1', battery: null, online: true, firmware: '3.8.6.0' },
      { id: 'HB2', name: 'HB2', model: 'T8030', kind: 'station', stationId: 'HB2', battery: null, online: true, firmware: '3.8.6.0' },
      { id: 'CAM', name: 'Cam', model: 'T8160', kind: 'camera', stationId: 'HB2', battery: 90, online: true, firmware: '1.0' },
    ],
    relationships: [],
    issues: [],
  });
  let failAll = true;
  const connectedStations: string[] = [];
  let startEventsCalls = 0;
  f.client.connectStation = async (id: string) => {
    if (failAll || id === 'HB1') throw new EufyError('station_unresponsive');
    connectedStations.push(id);
  };
  f.client.refreshStationState = async (id: string) => ({
    id, connected: true, guardMode: 1, currentMode: 1, alarm: false, alarmDelay: 0, armDelay: 0,
  });
  f.client.eventStatus = { connected: false, registered: false, persistentIds: 0 };
  f.client.startEvents = async () => {
    startEventsCalls++;
    f.client.eventStatus = { connected: true, registered: true, persistentIds: 0 };
  };
  const faults: string[] = [];
  f.backend.on('backend_fault', (code) => faults.push(code));
  try {
    await f.backend.login(presetLogin);
    failAll = false;
    startEventsCalls = 0;
    f.client.eventStatus = { connected: false, registered: false, persistentIds: 0 };
    await (f.backend as unknown as { refresh(): Promise<void> }).refresh();
    assert.deepEqual(connectedStations, ['HB2']);
    assert.equal(startEventsCalls, 1);
    assert.ok(faults.includes('station_unresponsive'));
  } finally {
    await f.backend.close();
  }
});

test('stopLive during getCameraCapabilities prevents client.startLive from being called', async () => {
  const f = fixture();
  let releaseCap!: () => void;
  let startCalls = 0;
  const baseCap = f.client.getCameraCapabilities;
  try {
    await f.backend.login(presetLogin);
    f.client.getCameraCapabilities = async (id: string) => {
      await new Promise<void>((resolve) => { releaseCap = resolve; });
      return baseCap(id);
    };
    f.client.startLive = async () => {
      startCalls++;
      throw new Error('should not start');
    };
    const starting = f.backend.startLive('CAM');
    await settle();
    const stopping = f.backend.stopLive('CAM');
    releaseCap();
    await assert.rejects(starting, /Camera unavailable/);
    await stopping;
    assert.equal(startCalls, 0);
  } finally {
    await f.backend.close();
  }
});

test('recording thumbnail and video report recording_unavailable instead of throwing when client is disconnected', async () => {
  const f = fixture();
  try {
    await f.backend.login(presetLogin);
    f.client.connected = false;
    await assert.rejects(
      f.backend.recordings.thumbnail('CAM', 'a'.repeat(32), new AbortController().signal),
      { code: 'recording_unavailable', status: 503 },
    );
    await assert.rejects(
      f.backend.recordings.video('CAM', 'a'.repeat(32), new AbortController().signal, async () => {}),
      { code: 'recording_unavailable', status: 503 },
    );
  } finally {
    await f.backend.close();
  }
});

test('unchanged capability refresh suppresses duplicate change events and O(1) camera lookups match inventory', async () => {
  const f = fixture();
  const baseCap = f.client.getCameraCapabilities;
  let liveAvailable = true;
  f.client.getCameraCapabilities = async (id: string) => {
    const caps = await baseCap(id);
    return { ...caps, live: { ...caps.live, available: liveAvailable } };
  };
  try {
    await f.backend.login(presetLogin);
    assert.equal(f.backend.cameraModel('CAM'), f.backend.inventory()[0]?.model);
    assert.equal(f.backend.cameraModel('BASE'), undefined);
    assert.equal(f.backend.cameraModel('UNKNOWN'), undefined);
    assert.equal(f.backend.cameraCapabilities('CAM')?.live.available, true);
    assert.equal(f.backend.cameraCapabilities('BASE'), undefined);
    let changes = 0;
    f.backend.on('change', () => changes++);
    // Unchanged capabilities after a device event emit only the device's own change, not a duplicate.
    f.client.emit('device', devices[1]);
    await settle();
    assert.equal(changes, 1);
    // Changed capabilities emit both the device change and the capability change.
    liveAvailable = false;
    f.client.emit('device', devices[1]);
    await settle();
    assert.equal(changes, 3);
    assert.equal(f.backend.cameraCapabilities('CAM')?.live.available, false);
  } finally {
    await f.backend.close();
  }
});

test('EUFY_HOMEBASE2_DELETION reaches client options only for explicit true', async () => {
  for (const raw of [undefined, 'false','true','yes','TRUE','1','']) {
    const warnings:string[]=[];
    const enabled=homeBase2Deletion({EUFY_HOMEBASE2_DELETION:raw},msg=>warnings.push(msg));
    const f=fixture(1,120,true,true,true,undefined,undefined,false,enabled);
    try {
      await f.backend.login({ username:'fixture',password:'fixture',country:'NL' });
      assert.equal(f.options[0]?.homeBase2Deletion,raw==='true');
      if (raw===undefined || raw==='false'|| raw==='true') assert.deepEqual(warnings,[]);
      else assert.match(warnings.join(),/EUFY_HOMEBASE2_DELETION.*disabled/);
    } finally { await f.backend.close(); }
  }
});

test('HomeBase 2 playback is explicit and independent of standalone options', async () => {
  for (const bad of ['yes','1','TRUE','on']) assert.throws(() => homeBase2Playback(bad), /EUFY_HOMEBASE2_PLAYBACK/);
  for (const raw of [undefined, '', 'false', 'true']) {
    const f = fixture(1,120,true,true,true,undefined,undefined,homeBase2Playback(raw));
    try {
      await f.backend.login({ username: 'fixture', password: 'fixture', country: 'NL' });
      assert.equal(f.options[0]?.homeBase2Playback,raw==='true');
    } finally { await f.backend.close(); }
  }
});

test('reauthentication withdraws bounded playback before a failed discovery and restores it only after verification', async () => {
  for (const reason of ['missing', 'busy']) {
    const f = fixture(1,120,false,false,true,undefined,undefined,true);
    const refresh = () => (f.backend as unknown as {refresh(): Promise<void>}).refresh();
    const context = () => f.backend.inventory().find(x => x.serial === 'CAM')?.recording_context;
    const changes: (string | undefined)[] = [];
    let failure = false, logins = 0;
    f.client.connect = async () => {
      logins++;
      f.client.connected = true;
      return {state: 'connected'};
    };
    f.client.discoverDevices = async () => {
      const stationId = failure && reason === 'busy' ? 'SECOND' : 'FIRST';
      const inventory = [
        {...devices[0]!, id:stationId, stationId, model:'T8010', firmware:'3.4.2.6'},
        {...devices[1]!, stationId, model:'T8140-R', firmware:'3.0.8.6'},
      ];
      return {devices: failure && reason === 'missing' ? [] : inventory, relationships:[], issues:[]};
    };
    const getCapabilities=f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async (id:string) => {
      if (failure) throw new EufyError('devices_busy');
      const caps=await getCapabilities(id);
      return {...caps,recordings:{available:false,status:'unsupported',reason:'camera_media_unverified'},
        recordingPreviews:caps.live,recordingPlayback:caps.live};
    };
    try {
      await f.backend.login(account);
      const old=context();
      assert.match(old!,/^[a-f0-9]{32}$/);
      f.backend.on('change',()=>changes.push(context()));
      failure = true;
      f.client.connected = false;
      await refresh();
      assert.ok(changes.length > 0);
      assert.equal(changes.at(-1),undefined,reason);
      assert.ok(!changes.includes(old),reason);
      assert.equal(context(),undefined,reason);
      assert.equal(f.backend.cameraCapabilities('CAM')?.live.available,true);
      failure = false;
      await refresh();
      assert.equal(logins,2);
      assert.match(changes.at(-1)!,/^[a-f0-9]{32}$/);
      assert.notEqual(changes.at(-1),old);
    } finally { await f.backend.close(); }
  }
});

function mixedRecordingFixture() {
  const f = fixture(1, 120, false, false, true, undefined, undefined, true);
  const counters = { discoveries: 0, reconnects: 0, events: 0 };
  const faults: string[] = [];
  let unavailable = false;
  const refresh = () => (f.backend as unknown as { refresh(): Promise<void> }).refresh();
  const caps = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async serial => {
    const current = await caps(serial);
    if (serial === 'CAM') return current;
    return {
      ...current,
      recordings: { available: false, status: 'unsupported', reason: 'camera_media_unverified' },
      recordingPreviews: current.live,
      recordingPlayback: current.live,
    };
  };
  f.client.connect = async () => {
    f.client.connected = true;
    return { state: 'connected' };
  };
  f.client.discoverDevices = async () => {
    counters.discoveries++;
    if (unavailable) throw new EufyError('http_error', 503);
    return {
      devices: [
        ...devices,
        { ...devices[0]!, id: 'SECOND', stationId: 'SECOND', model: 'T8010', firmware: '3.4.2.6' },
        { ...devices[1]!, id: 'PAIR', stationId: 'SECOND', model: 'T8140-R', firmware: '3.0.8.6' },
      ],
      relationships: [], issues: [],
    };
  };
  const connect = f.client.connectStation;
  f.client.connectStation = async () => {
    if (unavailable) counters.reconnects++;
    return connect();
  };
  f.client.startEvents = async () => {
    if (unavailable) counters.events++;
    f.client.eventStatus.connected = true;
  };
  f.backend.on('backend_fault', code => faults.push(code));
  return {
    ...f, counters, faults, refresh,
    async interrupt() {
      unavailable = true;
      f.client.connected = false;
      await refresh();
    },
    async recover() {
      unavailable = false;
      await refresh();
    },
  };
}

test('failed discovery hides both bounded permissions from a mixed timeline until rediscovery', async () => {
  const f = mixedRecordingFixture();
  const pair = () => f.backend.inventory().find(row => row.serial === 'PAIR')!;
  const readable = () => f.backend.inventory().filter(({ capabilities }) =>
    capabilities?.recordings.available !== false || capabilities?.recordingPreviews?.available
  ).map(row => row.serial);
  try {
    await f.backend.login(account);
    assert.deepEqual(readable(), ['CAM', 'PAIR']);
    await f.interrupt();
    assert.deepEqual(readable(), ['CAM']);
    assert.equal(pair().capabilities?.recordingPreviews?.available, false);
    assert.equal(pair().capabilities?.recordingPlayback?.available, false);
    assert.equal(pair().recording_context, undefined);
    assert.deepEqual(pair().capabilities, f.backend.cameraCapabilities('PAIR'));
    assert.equal(f.backend.cameraCapabilities('CAM')?.recordings.available, true);
    assert.equal(pair().capabilities?.live.available, true);
    await f.recover();
    assert.deepEqual(readable(), ['CAM', 'PAIR']);
    assert.equal(pair().capabilities?.recordingPlayback?.available, true);
    assert.ok(pair().recording_context);
  } finally { await f.backend.close(); }
});

test('a failing preview discovery retry does not starve other station and push recovery', async () => {
  const f = mixedRecordingFixture();
  try {
    await f.backend.login(account);
    await f.interrupt();
    f.client.eventStatus.connected = false;
    f.client.emit('station', { ...await f.client.refreshStationState(), id: 'BASE', connected: false });
    await f.refresh();
    await f.refresh();
    assert.deepEqual(f.counters, { discoveries: 4, reconnects: 1, events: 1 });
    assert.deepEqual(f.faults, ['http_error', 'http_error', 'http_error']);
    assert.equal(f.backend.stations.inventory().find(row => row.serial === 'BASE')?.connected, true);
    assert.equal(f.backend.cameraCapabilities('PAIR')?.recordingPreviews?.available, false);
    await f.recover();
    assert.equal(f.backend.cameraCapabilities('PAIR')?.recordingPreviews?.available, true);
  } finally { await f.backend.close(); }
});

test('a refused inventory retry cannot restart push or reconnect using the rejected inventory', async () => {
  const f = mixedRecordingFixture();
  try {
    await f.backend.login(account);
    await f.interrupt();
    f.client.eventStatus.connected = false;
    f.client.emit('station', { ...await f.client.refreshStationState(), id: 'BASE', connected: false });
    f.client.discoverDevices = async () => { throw new EufyError('http_error', 403); };
    await f.refresh();
    assert.equal(f.counters.reconnects, 0);
    assert.equal(f.counters.events, 0);
    assert.equal(f.backend.cameraCapabilities('PAIR')?.recordingPreviews?.available, false);
  } finally { await f.backend.close(); }
});

test('a later transport error cannot activate a rejected inventory during reconnect or push recovery', async () => {
  const f = mixedRecordingFixture();
  const discover = f.client.discoverDevices;
  try {
    await f.backend.login(account);
    const old = f.backend.inventory().find(row => row.serial === 'PAIR')!.recording_context;
    f.client.discoverDevices = async () => ({ devices: [], relationships: [], issues: [] });
    await f.interrupt();
    f.client.discoverDevices = discover;
    f.client.eventStatus.connected = false;
    f.client.emit('station', { ...await f.client.refreshStationState(), id: 'BASE', connected: false });
    await f.refresh();
    await f.refresh();
    assert.equal(f.counters.reconnects, 0);
    assert.equal(f.counters.events, 0);
    assert.equal(f.client.eventStatus.connected, false);
    assert.equal(f.backend.inventory().find(row => row.serial === 'PAIR')!.recording_context, undefined);
    assert.equal(f.backend.canStartLive('CAM'), false);
    await assert.rejects(f.backend.startLive('CAM'), /Camera unavailable/);
    let capabilityReads = 0;
    const get = f.client.getCameraCapabilities;
    f.client.getCameraCapabilities = async serial => { capabilityReads++; return get(serial); };
    f.client.emit('device', devices[1]);
    await assert.rejects(f.backend.recordings.calendar(['CAM'], '2026-09', new AbortController().signal),
      { code: 'recording_unavailable', status: 503 });
    assert.equal(capabilityReads, 0);
    await f.recover();
    assert.equal(f.client.eventStatus.connected, true);
    assert.ok(f.backend.canStartLive('CAM'));
    const restored = f.backend.inventory().find(row => row.serial === 'PAIR')!.recording_context;
    assert.ok(restored && restored !== old);
    assert.equal(f.backend.cameraCapabilities('CAM')?.recordings.available, true);
  } finally { await f.backend.close(); }
});

test('a calendar cannot start between fetching and verifying a replacement inventory', async () => {
  for (const empty of [true, false]) {
    const f = mixedRecordingFixture();
    const discover = f.client.discoverDevices;
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<DiscoveryResult>();
    const reads: string[] = [];
    Object.assign(f.client, {
      recordingCalendar: async (station: string) => { reads.push(station); return ['2026-09-10']; },
    });
    const calendar = () => f.backend.recordings.calendar(['CAM'], '2026-09', new AbortController().signal);
    try {
      await f.backend.login(account);
      f.client.discoverDevices = () => { started.resolve(); return reply.promise; };
      const changes: boolean[] = [];
      f.backend.on('change', () => changes.push(f.backend.stations.inventory().some(row => row.connected)));
      const changing = f.interrupt();
      await started.promise;
      f.client.emit('station', await f.client.refreshStationState());
      assert.equal(changes.at(-1), true);
      await assert.rejects(f.backend.stations.setMode('BASE', 1), { code: 'station_unavailable' });
      assert.equal(f.backend.stations.metrics.commands, 0);
      const during = calendar();
      if (empty) reply.resolve({ devices: [], relationships: [], issues: [] });
      else reply.reject(new EufyError('http_error', 503));
      await Promise.all([changing, assert.rejects(during, { code: 'recording_unavailable', status: 503 })]);
      assert.deepEqual(reads, []);
      assert.equal(changes.at(-1), !empty);
      if (empty) {
        f.client.emit('station', await f.client.refreshStationState());
        assert.equal(changes.at(-1), false);
        await assert.rejects(f.backend.stations.setMode('BASE', 1), { code: 'station_unavailable' });
      }
      if (empty) await assert.rejects(calendar(), { code: 'recording_unavailable', status: 503 });
      else assert.deepEqual(await calendar(), { days: ['2026-09-10'] });
      f.client.discoverDevices = discover;
      await f.recover();
      assert.deepEqual(await calendar(), { days: ['2026-09-10'] });
      assert.deepEqual(reads, empty ? ['BASE'] : ['BASE', 'BASE']);
    } finally { await f.backend.close(); }
  }
});

test('automatic refresh cannot replace an inventory during a verification login', async () => {
  const f = mixedRecordingFixture();
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<DiscoveryResult>();
  const discover = f.client.discoverDevices;
  let attempts = 0;
  try {
    await f.backend.login(account);
    f.client.discoverDevices = async () => {
      if (++attempts > 1) return { devices: [], relationships: [], issues: [] };
      started.resolve();
      return first.promise;
    };
    const verification = f.backend.login(undefined, { verifyCode: 'fixture' });
    await started.promise;
    await f.refresh();
    first.reject(new EufyError('http_error', 503));
    await assert.rejects(verification, { code: 'http_error' });
    assert.equal(attempts, 1);
    f.client.discoverDevices = discover;
    await f.refresh();
    assert.ok(f.backend.inventory().find(row => row.serial === 'PAIR')!.recording_context);
  } finally { await f.backend.close(); }
});

test('verification waits for an active refresh and cannot reuse its rejected inventory', async () => {
  const f = mixedRecordingFixture();
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<DiscoveryResult>();
  const discover = f.client.discoverDevices;
  const connect = f.client.connect;
  const steps: string[] = [];
  try {
    await f.backend.login(account);
    f.client.connect = async () => { steps.push('connect'); return connect(); };
    f.client.discoverDevices = async () => {
      if (steps.includes('discover')) {
        steps.push('retry');
        throw new EufyError('http_error', 503);
      }
      steps.push('discover');
      started.resolve();
      return first.promise;
    };
    f.client.connected = false;
    const refreshing = f.refresh();
    await started.promise;
    const verification = assert.rejects(f.backend.login(undefined, { verifyCode: 'fixture' }), { code: 'http_error' });
    await Promise.resolve();
    steps.push('reject');
    first.resolve({ devices: [], relationships: [], issues: [] });
    await Promise.all([refreshing, verification]);
    assert.deepEqual(steps, ['connect', 'discover', 'reject', 'connect', 'retry']);
    assert.equal(f.backend.canStartLive('CAM'), false);
    await assert.rejects(f.backend.recordings.calendar(['CAM'], '2026-09', new AbortController().signal),
      { code: 'recording_unavailable', status: 503 });
    f.client.discoverDevices = discover;
    await f.refresh();
    assert.ok(f.backend.canStartLive('CAM'));
  } finally { await f.backend.close(); }
});

test('close prevents a queued verification from signing in after refresh and duplicate answers are refused', async () => {
  const f = mixedRecordingFixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<DiscoveryResult>();
  const connect = f.client.connect;
  let connects = 0;
  await f.backend.login(account);
  f.client.connect = async () => { connects++; return connect(); };
  f.client.discoverDevices = () => { started.resolve(); return response.promise; };
  f.client.connected = false;
  const refreshing = f.refresh();
  await started.promise;
  const verification = assert.rejects(f.backend.login(undefined, { verifyCode: 'fixture' }), /Bridge closed/);
  try {
    await assert.rejects(f.backend.login(undefined, { verifyCode: 'duplicate' }), { code: 'authentication_busy' });
  } finally {
    await f.backend.close();
    response.reject(new EufyError('client_closed'));
  }
  await Promise.all([refreshing, verification]);
  assert.equal(connects, 1);
});

test('HomeBase 2 downloads isolate owners, validate fields and rate limit only explicit reads', async (t) => {
  const f = fixture();
  const base = {...devices[0]!, model:'T8010', firmware:'3.4.2.6'};
  f.client.discoverDevices = async () => ({devices:[base, {...devices[1]!,model:'T8140-R'},
    {...base,id:'SECOND',stationId:'SECOND'}, {...devices[0]!,id:'THIRD',stationId:'THIRD'}],relationships:[],issues:[]});
  try {
    await f.backend.login(presetLogin);
    assert.equal(f.backend.supportReport().homebase2_switch_reports, null);
    const row = {channel:0, status:'observed', receivedAt:123456, sample:3, 99904:0, 1035:1, 2001:'other'};
    let value: unknown = [{...row,serial:'PRIVATE',1234:'PRIVATE'}, {...row,channel:255}, {...row,sample:0},
      {...row,channel:2,1035:'PRIVATE',99904:true}];
    Object.assign(f.client,{homeBase2SwitchReports(id:string) {
      if (value instanceof Error) throw value;
      return id === 'BASE' ? value : [row];
    }});
    const calls: string[] = [];
    const state = await f.client.refreshStationState();
    Object.assign(f.client,{async refreshStationState(id:string,signal:AbortSignal,options:unknown){
      assert.deepEqual(options,{diagnosticsOnly:true});
      assert.ok(signal instanceof AbortSignal);
      calls.push(id);
      if (id === 'SECOND') throw new EufyError('device_request_timeout');
      return state;
    }});
    const download = async () => f.backend.supportReport(await f.backend.refreshDiagnostics()).homebase2_switch_reports;
    const expected = {channel:0,owner_ref:1,received_at_ms:123456,sample:3,status:'observed',refresh:'cached',99904:0,1035:1,2001:'other'};
    assert.deepEqual(f.backend.supportReport().homebase2_switch_reports, [expected,
      {...expected,channel:2,99904:null,1035:null},{...expected,owner_ref:3}]);
    assert.deepEqual(calls,[]);
    const time = t.mock.method(performance,'now',()=>100);
    assert.deepEqual((await download())?.map(r=>r.refresh),['refreshed','refreshed','failed']);
    assert.deepEqual((await download())?.map(r=>r.refresh),['limited','limited','limited']);
    assert.deepEqual(calls,['BASE','SECOND']);
    time.mock.mockImplementation(()=>30100);
    f.client.emit('station',{...state,id:'SECOND',connected:false});
    assert.deepEqual((await download())?.map(r=>r.refresh),['refreshed','refreshed','disconnected']);
    assert.deepEqual(calls,['BASE','SECOND','BASE']);
    value = 'not_loaded';
    assert.equal((await download())?.[0]?.status,'not_loaded');
    value = [];
    assert.equal((await download())?.[0]?.status,'no_camera');
    value = [{channel:0,status:'other_firmware',99904:1}];
    assert.equal((await download())?.[0]?.[99904],null);
    value = Array(300).fill(row);
    assert.equal(f.backend.supportReport().homebase2_switch_reports?.length,255);
    value = new Error('PRIVATE');
    assert.equal(f.backend.supportReport().homebase2_switch_reports,null);
    assert.deepEqual(f.enables,[]);
  } finally { await f.backend.close(); }
});

test('HA diagnostics skip busy sessions and a stalled read returns cached evidence without login', async t => {
  const { Eufy } = await import('../src/eufy.js');
  const f = fixture();
  f.client.discoverDevices = async () => ({devices:[{...devices[0]!,model:'T8010'},
    {...devices[1]!,model:'T8140-R'}],relationships:[],issues:[]});
  const bridge = new Eufy(f.storage,'mega',false,()=>f.backend);
  try {
    await bridge.login(presetLogin);
    let reads = 0;
    const previous = {channel:0,status:'observed',receivedAt:12345,sample:2,99904:1};
    Object.assign(f.client, {
      homeBase2SwitchReports: () => [previous],
      refreshStationState: () => { reads++; return new Promise(()=>{}); },
      connect: () => assert.fail('diagnostics must not authenticate'),
    });
    const flags = f.backend as unknown as {loginBusy:boolean; streams:Map<string,unknown>};
    const outer = bridge as unknown as {loginBusy:boolean};
    outer.loginBusy = true;
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    outer.loginBusy = false;
    flags.loginBusy = true;
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    flags.loginBusy = false;
    flags.streams.set('CAM',{});
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    flags.streams.clear();
    const busy = f.backend as unknown as {refreshing?:Promise<void>; liveBusy:()=>boolean};
    busy.refreshing = Promise.resolve();
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    delete busy.refreshing;
    const live = t.mock.method(busy,'liveBusy',()=>true);
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    live.mock.restore();
    const recording = t.mock.getter(f.backend.recordings,'busy',()=>true);
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    recording.mock.restore();
    assert.equal(reads,0);
    const occupied = t.mock.method(f.client,'refreshStationState',async()=>{throw new EufyError('station_busy');});
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_reports?.[0]?.refresh,'busy');
    assert.equal(occupied.mock.callCount(),1);
    occupied.mock.restore();
    const signal = new AbortController();
    const limit = t.mock.method(AbortSignal,'timeout',(ms:number)=>{assert.equal(ms,3000);return signal.signal;});
    const pending = bridge.downloadDiagnostics();
    assert.equal(reads,1);
    signal.abort();
    const row = (await pending).homebase2_switch_reports?.[0];
    limit.mock.restore();
    assert.equal(row?.refresh,'failed');
    assert.equal(row?.[99904],1);
    assert.equal(row?.received_at_ms,12345);
  } finally { await bridge.close(); }
});

test('a login that starts during an HA download reports busy', async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = fixture();
  const bridge = new Eufy(f.storage,'mega',false,()=>f.backend);
  await bridge.login(presetLogin);
  const flags = bridge as unknown as {loginBusy: boolean};
  try {
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_refresh,undefined);
    f.backend.refreshDiagnostics = async () => { flags.loginBusy = true; return new Map(); };
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_refresh,'busy');
  } finally {
    flags.loginBusy = false;
    await bridge.close();
  }
});
test('HA downloads during login report busy before discovery and while devices load', async () => {
  const { Eufy } = await import('../src/eufy.js');
  const f = fixture();
  const bridge = new Eufy(f.storage,'mega',false,()=>f.backend);
  const discovery = Promise.withResolvers<void>();
  const devicesLoading = Promise.withResolvers<void>();
  const finishDiscovery = Promise.withResolvers<void>();
  const finishLoading = Promise.withResolvers<void>();
  f.client.discoverDevices = async () => {
    discovery.resolve();
    await finishDiscovery.promise;
    return {devices:[{...devices[0]!,model:'T8010'}, {...devices[1]!,model:'T8140-R'}],relationships:[],issues:[]};
  };
  const capabilities = f.client.getCameraCapabilities;
  f.client.getCameraCapabilities = async id => {
    devicesLoading.resolve();
    await finishLoading.promise;
    return capabilities(id);
  };
  Object.assign(f.client,{homeBase2SwitchReports:()=> 'not_loaded'});
  const login = bridge.login(presetLogin);
  // No backend exists yet.
  const first = bridge.downloadDiagnostics();
  try {
    assert.equal((await first).homebase2_switch_refresh,'busy');
    await discovery.promise;
    assert.equal((await bridge.downloadDiagnostics()).homebase2_switch_refresh,'busy');
    assert.equal(await f.backend.refreshDiagnostics(),'busy');
    finishDiscovery.resolve();
    await devicesLoading.promise;
    const report = await bridge.downloadDiagnostics();
    assert.equal(report.homebase2_switch_refresh,'busy');
    assert.equal(report.homebase2_switch_reports?.[0]?.refresh,'busy');
    assert.equal(report.homebase2_switch_reports?.[0]?.status,'not_loaded');
  } finally {
    finishDiscovery.resolve();
    finishLoading.resolve();
    await login;
    await bridge.close();
  }
});

test('tracking remaps forward links per HomeBase, only on explicit non-summary lists', async () => {
  const calls: (boolean|undefined)[] = [];
  const row = (id: string, deviceId: string, stationId: string, trackNextId: string) => ({
    id, deviceId, stationId, trackNextId, start: `2026-12-03T10:00:0${id.slice(-1)}`,
    end: '2026-12-03T10:00:30', bytes: 1, thumbnail: false, ring: false,
  });
  const client = {
    connected: true,
    listRecordings: async (station:string, _day:string, _cams:string[], options:RecordingOperationOptions) => {
      calls.push(options.tracking);
      const recordings = station === 'BASE'
        ? [row('raw1','CAM','BASE','raw2'),row('raw2','SIDE','BASE','raw3'),row('raw4','SIDE','BASE','raw2')]
        : [row('raw3','CAM2','BASE2','raw4')];
      return { complete:true, recordings, returned:recordings.length };
    },
  };
  const inventory = [...deleteDevices,{...devices[1]!,id:'SIDE'}];
  const api = new MegaRecordings(() => client as unknown as EufyMegaClient, () => inventory, () => false);
  const list = (summary:boolean, tracking:boolean) => api.timeline(['CAM','SIDE','CAM2'],'2026-12-03',new AbortController().signal,summary,tracking);
  for (const result of [await list(false,false),await list(true,true)])
    assert.ok(result.recordings.every(row=>!row.track_next_id));
  const result = await list(false,true);
  assert.deepEqual(calls,[undefined,undefined,undefined,undefined,true,undefined]);
  assert.deepEqual(result.recordings.map(row=>row.track_next_id),[undefined,undefined,undefined,result.recordings[2]!.id]);
  assert.ok(!JSON.stringify(result).includes('raw'));
});
