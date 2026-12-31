import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { createBridge } from '../src/server.js';
import { StreamHub } from '../src/streams.js';
import type { Eufy } from '../src/eufy.js';

const token = 'x'.repeat(32);

test('migration transfer requires authentication and reports only fixed refusal codes', async () => {
  const { MigrationError } = await import('../src/migration.js');
  const accepted: unknown[] = [];
  const fake = Object.assign(new EventEmitter(), {
    auth: {state:'error'}, backendName:'mega', migrationError:'inventory_required',
    inventory: () => [], accessories: () => [], pictures: new Map(),
    hub: new StreamHub({start:async()=>{},stop:async()=>{},disposeMedia:()=>{}}),
    acceptMigration: async (value: unknown) => {
      if ((value as {bridge_id:string}).bridge_id !== 'bridge-test') throw new MigrationError('bridge_identity_mismatch');
      accepted.push(value);
    },
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/v1/migration`;
  try {
    assert.equal((await fetch(url,{method:'POST',body:'{}'})).status,401);
    assert.deepEqual(accepted,[]);
    const headers = {Authorization:`Bearer ${token}`};
    const wrong = await fetch(url,{method:'POST',headers,body:'{"bridge_id":"other"}'});
    assert.equal(wrong.status,409);
    assert.deepEqual(await wrong.json(),{error:'bridge_identity_mismatch'});
    const baseline = {bridge_id:'bridge-test',version:1,backend:'legacy',cameras:['CAM'],stations:[]};
    const result = await fetch(url,{method:'POST',headers,body:JSON.stringify(baseline)});
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{accepted:true});
    assert.deepEqual(accepted,[baseline]);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server,'close'); }
});

test('state reports the configured per-station live limit and each camera\'s own bound', async () => {
  // Since bridge 0.8.55 every camera row carries the bound the bridge enforces for it (#381).
  const rows = [
    { serial: 'DOORBELL', name: 'Doorbell', model: 'T8214', hardware: '', software: '', battery: 100, live_max_seconds: 300, snapshot_received_at: null },
    { serial: 'CAM', name: 'Camera', model: 'T8160', hardware: '', software: '', battery: 90, live_max_seconds: 120, snapshot_received_at: null },
  ];
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, backendName: 'mega', migrationError: null, inventory: () => rows, accessories: () => [], pictures: new Map(),
    liveStreamsPerStation: 2, liveMaxSecondsMains: 1800, metrics: {}, hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/state`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    const state = await response.json() as { live_max_streams_per_station: number; live_max_seconds_mains: number; protocol: number; snapshot_refresh: number; preset_move: number; light_switch: number; cameras: { serial: string; live_max_seconds: number }[] };
    assert.equal(state.protocol, 1);
    assert.equal(state.snapshot_refresh, 1, 'The integration offers the refresh only when the bridge advertises it');
    assert.equal(state.preset_move, 1, 'The integration offers preset buttons only when the bridge advertises the route');
    assert.equal('preset_metrics' in state, false, 'Without a backend there are no preset metrics');
    assert.equal(state.light_switch, 1, 'The integration offers a floodlight only when the bridge advertises the route (#360)');
    assert.equal((state as unknown as { camera_switch: number }).camera_switch, 1, 'The integration offers a camera switch only when the bridge advertises the route (#396)');
    assert.equal('enable_metrics' in state, false, 'Without a backend there are no camera switch metrics');
    assert.equal('light_metrics' in state, false, 'Without a backend there are no light metrics');
    assert.equal(state.live_max_streams_per_station, 2);
    assert.equal(state.live_max_seconds_mains, 1800);
    assert.deepEqual(state.cameras.map(camera => [camera.serial, camera.live_max_seconds]), [['DOORBELL', 300], ['CAM', 120]]);
  } finally { server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

test('large settings inventories stay below the HA frame limit on GET and each push (#563)', async () => {
  const options = Array.from({ length: 64 }, (_, i) => String(i).padStart(64, '0'));
  const large = [...Array.from({ length: 127 }, (_, i) => ({
    key: 'option_' + i, type: 'select', options, value: options[0], writable: true,
  })), { key: 'rtsp_stream', type: 'switch', value: true, writable: true }];
  const small = [{ key: 'motion_detection', type: 'switch', value: true, writable: true }];
  const stations = [{ serial: 'BASE', connected: true, settings: [{ key: 'storage_free', type: 'sensor', value: 128, writable: false }] }];
  const cameras = [large, large, small].map((settings, i) => ({
    serial: 'CAM' + i, station_serial: 'BASE', name: '🎥'.repeat(256), settings,
    ...(i === 1 ? { rtsp_endpoint: { host: '10.23.42.7', port: 8554, path: '/live2' } } : {}),
  }));
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => cameras, stations: { inventory: () => stations }, metrics: { padding: '' },
    accessories: () => [], hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const headers = { Authorization: 'Bearer ' + token };
  const host = '127.0.0.1:' + address.port;
  try {
    assert.ok(Buffer.byteLength(JSON.stringify(cameras)) > 1_048_576);
    const raw = await (await fetch('http://' + host + '/v1/state', { headers })).text();
    assert.ok(Buffer.byteLength(raw) < 1_048_576);
    const frame = JSON.parse(raw);
    assert.equal(frame.device_settings, 1);
    assert.deepEqual(frame.stations, stations);
    assert.deepEqual(frame.cameras, [cameras[0], {
      serial: 'CAM1', station_serial: 'BASE', name: cameras[1]!.name,
    }, cameras[2]]);
    assert.equal(cameras[1]!.settings.length, 128, 'the source inventory is not modified');
    const socket = new WebSocket('ws://' + host + '/v1/events', { headers, maxPayload: 1_048_575 });
    const [initial] = await once(socket, 'message');
    assert.equal(initial.toString(), raw);
    const next = once(socket, 'message');
    small[0]!.value = false;
    fake.emit('change');
    const [change] = await next;
    assert.ok(change.length < 1_048_576);
    assert.equal(JSON.parse(change.toString()).cameras[2].settings[0].value, false);
    const restored = once(socket, 'message');
    cameras[0]!.settings = small;
    fake.emit('change');
    const [updated] = await restored;
    const legacy = JSON.parse(updated.toString());
    assert.deepEqual(legacy.cameras, cameras);
    socket.close();
    fake.auth.state = 'error';
    const disconnected = await (await fetch('http://' + host + '/v1/state', { headers })).json();
    assert.equal('rtsp_endpoint' in disconnected.cameras[1], false);
    fake.auth.state = 'connected';
    // The final camera's settings fit, but its address would exceed the limit by one byte.
    const tail = cameras.pop()!;
    const state = () => fetch('http://' + host + '/v1/state', { headers }).then(response => response.text());
    const complete = await state();
    assert.deepEqual(JSON.parse(complete).cameras[1].rtsp_endpoint, cameras[1]!.rtsp_endpoint);
    fake.metrics.padding = 'x'.repeat(1_048_576 - Buffer.byteLength(complete));
    const trimmed = await state();
    assert.ok(Buffer.byteLength(trimmed) < 1_048_576);
    assert.deepEqual(JSON.parse(trimmed).cameras[1].settings, large);
    assert.equal('rtsp_endpoint' in JSON.parse(trimmed).cameras[1], false);
    cameras.push(tail);
    // Simulate a pre-settings payload with only a few bytes of headroom.
    delete legacy.device_settings;
    for (const row of [...legacy.cameras, ...legacy.stations]) { delete row.settings; delete row.station_serial; delete row.rtsp_endpoint; }
    fake.metrics.padding = 'x'.repeat(1_048_574 - Buffer.byteLength(JSON.stringify(legacy)));
    legacy.stream_metrics.padding = fake.metrics.padding;
    const full = await (await fetch('http://' + host + '/v1/state', { headers })).text();
    assert.ok(Buffer.byteLength(full) < 1_048_576);
    assert.deepEqual(JSON.parse(full), legacy);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

// #275: the shared integration fixture is the frame. Accessories and extra_modes
// pass through unchanged, also on the push socket, and Off reaches the backend.
test('state carries accessories and extra_modes on GET and on the push socket, and Off passes the route (#275)', async () => {
  const { readFileSync } = await import('node:fs');
  const frame = JSON.parse(readFileSync(new URL('../../tests/fixtures/state-accessories.json', import.meta.url), 'utf8'));
  const modes: unknown[] = [];
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, backendName: 'mega', migrationError: null, inventory: () => frame.cameras,
    accessories: () => frame.accessories, pictures: new Map(), metrics: {},
    stations: { inventory: () => frame.stations, setMode: async () => {}, metrics: { commands: 0, accepted: 0, failed: 0 } },
    hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }),
    setMode: async (serial: string, mode: unknown) => { modes.push([serial, mode]); },
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-123');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const state = await (await fetch(`http://127.0.0.1:${address.port}/v1/state`, { headers })).json() as Record<string, unknown>;
    assert.deepEqual(state.accessories, frame.accessories);
    assert.deepEqual(state.stations, frame.stations);
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/v1/events`, { headers });
    const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
      socket.once('message', (data) => resolve(JSON.parse(data.toString())));
      socket.once('error', reject);
    });
    assert.deepEqual(first.accessories, frame.accessories);
    // A changed reading is one change event, which sends the next frame.
    const next = new Promise<Record<string, unknown>>((resolve) => socket.once('message', (data) => resolve(JSON.parse(data.toString()))));
    frame.accessories[0].readings.open.value = false;
    fake.emit('change');
    assert.equal(((await next).accessories as { readings: { open: { value: boolean } } }[])[0]!.readings.open.value, false);
    socket.close();
    const off = await fetch(`http://127.0.0.1:${address.port}/v1/stations/SYNTHHB30001/mode`, { method: 'POST', headers, body: '{"mode":6}' });
    assert.equal(off.status, 200);
    assert.deepEqual(modes, [['SYNTHHB30001', 6]]);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('authenticated bridge snapshots never start; websocket close stops last viewer', async () => {
  const calls: string[] = [];
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123',
    pictures: new Map([['CAM123', { data: Buffer.from([255, 216, 255, 217]), mime: 'image/jpeg' }]]),
    hub: new StreamHub({ start: async s => { calls.push(`start:${s}`); }, stop: async s => { calls.push(`stop:${s}`); }, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await fetch(`${base}/v1/state`)).status, 401);
    const headers = { Authorization: `Bearer ${token}` };
    assert.equal((await fetch(`${base}/v1/snapshot/CAM123`, { headers })).status, 200);
    assert.deepEqual(calls, []);
    const ws = new WebSocket(`${base}/v1/live/CAM123`, { headers });
    await once(ws, 'open'); assert.deepEqual(calls, ['start:CAM123']);
    const delivered = once(ws, 'message');
    fake.hub.frame('CAM123', Buffer.from('frame'));
    const [data] = await delivered; assert.equal(data.toString(), 'frame');
    ws.send('ack');
    const stopped = new Promise<void>(resolve => { const original = fake.hub.detach.bind(fake.hub); fake.hub.detach = (s, p) => { original(s, p); resolve(); }; });
    ws.close(); await stopped;
    assert.deepEqual(calls, ['start:CAM123', 'stop:CAM123']);
  } finally { server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

// Whatever the library classified at startup, the main stream is video-only,
// so ready always reports audio=false and the integration never adds an audio
// source to it. AAC is announced separately through audio_ready.
test('WebRTC grants report audio=false before the first JPEG frame and expire with their owner', { timeout: 5000 }, async t => {
  const { MediaRelay } = await import('../src/media.js');
  const calls: string[] = [];
  const media = new MediaRelay(() => {});
  let active = false;
  t.mock.method(media, 'active', () => active);
  const hub = new StreamHub({ start: async s => { calls.push(`start:${s}`); }, stop: async s => { calls.push(`stop:${s}`); }, disposeMedia: s => media.stop(s) });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(), hub, media, metrics: {}, audioAttempt: () => 123 });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let ws: WebSocket | undefined;
  try {
    assert.equal((await fetch(`${base}/v1/media/${'a'.repeat(64)}`)).status, 404);
    assert.deepEqual(calls, []);
    ws = new WebSocket(`${base}/v1/live/CAM123?transport=webrtc`, { headers: { Authorization: `Bearer ${token}` } });
    const messages: { data: string; binary: boolean }[] = [];
    let receivedBoth!: () => void;
    const bothMessages = new Promise<void>(resolve => { receivedBoth = resolve; });
    ws.on('message', (data, binary) => {
      messages.push({ data: data.toString(), binary });
      if (messages.length === 2) receivedBoth();
    });
    await once(ws, 'open');
    assert.deepEqual(messages, [], 'No fabricated readiness before the encoder exists');
    fake.emit('media-ready', 'CAM123'); // Not active yet: nothing is sent.
    const first = once(ws, 'message');
    active = true;
    fake.emit('media-ready', 'OTHER');
    fake.emit('media-ready', 'CAM123');
    const [ready] = await first;
    const message = JSON.parse(ready.toString());
    assert.equal(message.type, 'ready'); assert.match(message.path, /^\/v1\/media\/[a-f0-9]{64}$/);
    assert.deepEqual(calls, ['start:CAM123']);
    assert.equal(message.audio, false, 'The main stream never carries audio');
    assert.equal(message.audio_attempt, 123);
    assert.equal(messages.length, 1, 'Ready does not fabricate a delivered frame');
    assert.equal(fake.listenerCount('media-ready'), 0);
    fake.emit('media-ready', 'CAM123');
    hub.frame('CAM123', Buffer.from('jpeg-not-forwarded'));
    await bothMessages;
    assert.equal(messages.length, 2);
    assert.equal(messages[1]!.binary, false);
    assert.deepEqual(JSON.parse(messages[1]!.data), { type: 'tick' });
    const detached = new Promise<void>(resolve => { const original = hub.detach.bind(hub); hub.detach = (s, peer) => { original(s, peer); resolve(); }; });
    ws.close(); await Promise.all([once(ws, 'close'), detached]);
    assert.deepEqual(calls, ['start:CAM123', 'stop:CAM123']);
    assert.equal((await fetch(base + message.path)).status, 404);
    assert.equal(hub.active, 0);
  } finally { ws?.terminate(); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

test('timeline, calendar and stored thumbnails require auth and known camera IDs',async()=>{
  const calls:string[]=[];const hub=new StreamHub({start:async()=>{},stop:async()=>{},disposeMedia:()=>{}});
  const fake=Object.assign(new EventEmitter(),{auth:{state:'connected'},inventory:()=>[],accessories:()=>[],hasCamera:(s:string)=>s==='CAM123',hub,recordings:{
    previewPaging:async(serial:string,date:string)=>{assert.equal(serial,'CAM123');assert.equal(date,'2026-09-05');return {pages:1,rows:[0],advances:0,end:'end_reached'};},
    timeline:async(serials:string[],date:string,_signal:AbortSignal,summary:boolean,tracking:boolean)=>{calls.push(summary?'summary':tracking?'tracking':'timeline');assert.deepEqual(serials,['CAM123']);assert.equal(date,'2026-09-05');return {recordings:[],complete:true};},
    video:async(_serial:string,_id:string,signal:AbortSignal,consume:any,format:string,hevc:boolean,_started:unknown,context?:string)=>{calls.push('video:'+format);assert.equal(typeof hevc,'boolean');const dir=mkdtempSync(join(tmpdir(),'recording-test-'));const path=join(dir,'mp4');writeFileSync(path,'mp4');try {await consume({path,size:3,media:{source:'h264',output:'h264',processing:'remux',fallback:false}},signal,context);}finally{rmSync(dir,{recursive:true});}},
    calendar:async()=>{calls.push('calendar');return {days:['2026-09-05']};},thumbnail:async()=>{calls.push('thumbnail');return Buffer.from([255,216,255]);}
  }});
  const server=createBridge(fake as unknown as Eufy,token,'fixture');server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`,headers={Authorization:`Bearer ${token}`};
  try{
    const path='/v1/recordings?cameras=CAM123&date=2026-09-05';assert.equal((await fetch(base+path)).status,401);assert.equal((await fetch(base+path.replace('CAM123','UNKNOWN'),{headers})).status,400);assert.deepEqual(calls,[]);
    assert.equal((await fetch(base+path+'&summary=paging')).status,401);
    assert.deepEqual(await (await fetch(base+path+'&summary=paging',{headers})).json(),{pages:1,rows:[0],advances:0,end:'end_reached'});
    assert.equal((await fetch(base+path,{headers})).status,200);assert.equal((await fetch(base+'/v1/recording-days?cameras=CAM123&month=2026-09',{headers})).status,200);
    const image=await fetch(base+'/v1/recordings/CAM123/'+'a'.repeat(32)+'/thumbnail',{headers});assert.equal(image.headers.get('content-type'),'image/jpeg');assert.equal((await image.arrayBuffer()).byteLength,3);assert.deepEqual(calls,['timeline','calendar','thumbnail']);
    assert.equal((await fetch(base+path+'&tracking=1',{headers})).status,200);
    assert.equal(calls.pop(),'tracking');
    const clip=base+'/v1/recordings/CAM123/'+'a'.repeat(32)+'/video';
    assert.equal((await fetch(clip+'?format=native')).status,401);
    assert.equal((await fetch(clip+'?format=bad',{headers})).status,400);
    assert.equal((await fetch(clip+'?format=native',{headers})).status,200);
    assert.equal((await fetch(clip,{headers})).status,200);
    assert.deepEqual(calls.slice(3),['video:native','video:h264']);
    const auto = await fetch(clip+'?format=auto&hevc_supported=true',{headers});
    assert.equal(auto.status,200); assert.equal(await auto.text(),'mp4');
    assert.deepEqual(JSON.parse(auto.headers.get('x-eufy-recording-media')!),{source:'h264',output:'h264',processing:'remux',fallback:false});
    assert.equal(calls.at(-1),'video:auto');
    const header='X-Eufy-Recording-Context';
    assert.equal(auto.headers.has(header),false);
    const context='e'.repeat(32);
    const bounded=await fetch(clip,{headers:{...headers,[header]:context}});
    assert.equal(bounded.headers.get(header),context);
    assert.equal(await bounded.text(),'mp4');
    const count=calls.length;
    assert.equal((await fetch(clip,{headers:{...headers,[header]:'invalid'}})).status,400);

    assert.equal((await fetch(clip+'?format=auto&hevc_supported=maybe',{headers})).status,400);
    assert.equal(calls.length,count);
    assert.equal((await fetch(base+path+'&summary=types',{headers})).status,200);
    assert.equal(calls.at(-1),'summary');
  }finally{server.emit('shutdown');server.close();await once(server,'close');}
});

test('recording delete requires auth, known cameras and a recordings list, and is not cancelled by a leaving client (#499)', async () => {
  const calls: unknown[] = [];
  let hold: Promise<void> | undefined, started: () => void = () => {}, signals: AbortSignal[] = [], finished = 0;
  const hub = new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', hub, recordings: {
    deleteSelected: async (item: unknown) => { calls.push(item); return {outcome:'unknown',reason:'uncertain',sends:1,resultCode:-5}; },
    delete: async (items: unknown, signal: AbortSignal) => {
      calls.push(items); signals.push(signal); started();
      if (hold) await hold;
      finished++;
      return { deleted: 1 };
    },
  } });
  const server = createBridge(fake as unknown as Eufy, token, 'fixture'); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/v1/recordings/delete`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const post = (value: unknown, auth = true) => fetch(url, { method: 'POST', headers: auth ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const id = 'a'.repeat(32);
  try {
    const selected = (value: unknown, auth = true) => fetch(url+'-selected', {
      method:'POST', headers:auth?headers:{}, body:JSON.stringify(value),
    });
    const one = {serial:'CAM123',id};
    assert.equal((await selected(one,false)).status,401);
    assert.equal((await selected({recordings:[one]})).status,400);
    assert.equal((await selected({...one,extra:id})).status,400);
    const log = test.mock.method(console,'info',()=>{});
    try {
      assert.deepEqual(await (await selected(one)).json(),{outcome:'unknown',reason:'uncertain'});
      const report=log.mock.calls.find(c=>c.arguments[0]==='HomeBase 2 recording deletion')!.arguments[1];
      assert.deepEqual(report,{outcome:'unknown',reason:'uncertain',sends:1,resultCode:-5,durationMs:report.durationMs});
      assert.ok(Number.isInteger(report.durationMs));
    } finally { log.mock.restore(); }
    assert.deepEqual(calls.splice(0),[one]);
    assert.equal((await post({ recordings: [{ serial: 'CAM123', id }] }, false)).status, 401);
    for (const invalid of [{}, { recordings: 'x' }, { recordings: [{ serial: 'UNKNOWN', id }] }, { recordings: [{ serial: 'CAM123' }] }, { recordings: [null] }])
      assert.equal((await post(invalid)).status, 400);
    assert.deepEqual(calls, []);
    const done = await post({ recordings: [{ serial: 'CAM123', id, extra: true }] });
    assert.equal(done.status, 200);
    assert.deepEqual(await done.json(), { deleted: 1 });
    assert.deepEqual(calls, [[{ serial: 'CAM123', id }]]);
    const state = await (await fetch(`http://127.0.0.1:${address.port}/v1/state`, { headers })).json();
    assert.equal(state.recording_delete, 1);
    // A client that leaves during a delete neither cancels nor repeats it.
    let release: () => void = () => {};
    hold = new Promise<void>(resolve => { release = resolve; });
    const begun = new Promise<void>(resolve => { started = resolve; });
    const leaving = new AbortController();
    const request = fetch(url, { method: 'POST', headers, body: JSON.stringify({ recordings: [{ serial: 'CAM123', id }] }), signal: leaving.signal });
    await begun;
    leaving.abort();
    await assert.rejects(request);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(signals.at(-1)!.aborted, false);
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(finished, 2);
    assert.equal(calls.length, 2);
  } finally { server.emit('shutdown'); server.close(); server.closeAllConnections(); await once(server, 'close'); }
});
test('notification frames require opt-in and subscriptions are removed on disconnect', async () => {
  const hub = new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} });
  const fake = Object.assign(new EventEmitter(), {auth: {state: 'connected'}, inventory: () => [], accessories: () => [], hub});
  const server = createBridge(fake as unknown as Eufy, token, 'fixture');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `ws://127.0.0.1:${address.port}/v1/events`;
  const clients: WebSocket[] = [];
  try {
    for (const suffix of ['', '?notifications=1']) {
      const ws = new WebSocket(base + suffix, {headers: {Authorization: `Bearer ${token}`}});
      clients.push(ws);
      const first = once(ws, 'message'); await once(ws, 'open');
      assert.equal(JSON.parse((await first)[0].toString()).protocol, 1);
    }
    assert.equal(fake.listenerCount('notification'), 1);
    const next = once(clients[1]!, 'message');
    fake.emit('notification', {id: 'one', serial: 'CAM123', event_type: 'ring'});
    assert.equal(JSON.parse((await next)[0].toString()).event_type, 'ring');
    const removed = new Promise<void>(resolve => { fake.on('removeListener', name => { if (name === 'notification') resolve(); }); });
    const gone = once(clients[1]!, 'close'); clients[1]!.close(); await Promise.all([gone, removed]);
    assert.equal(fake.listenerCount('notification'), 0);
  } finally { clients.forEach(ws => ws.terminate()); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

for (const acknowledge of [false, true]) test(`JPEG downgrade preserves one camera owner and its deadline, ack=${acknowledge}`, { timeout: 5000 }, async t => {
  const { MediaRelay } = await import('../src/media.js');
  const calls: string[] = [];
  let now = 0, acknowledgements = 0;
  const media = new MediaRelay(() => {});
  t.mock.method(media, 'active', () => true);
  const hub = new StreamHub({ start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); hub.stopped('CAM123'); }, disposeMedia: s => media.stop(s) }, () => now);
  const originalAck = hub.ack.bind(hub);
  t.mock.method(hub, 'ack', (s, peer) => { const accepted = originalAck(s, peer); if (accepted) acknowledgements++; return accepted; });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(), hub, media, metrics: {} });
  const server = createBridge(fake as unknown as Eufy, token, 'test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const ws = new WebSocket(`${base}/v1/live/CAM123?transport=webrtc`, { headers: { Authorization: `Bearer ${token}` } });
  const messages: { data: Buffer; binary: boolean }[] = [];
  ws.on('message', (data, binary) => messages.push({ data: data as Buffer, binary }));
  const until = async (count: number) => { while (messages.length < count) await once(ws, 'message'); };
  const ack = async () => { const next = acknowledgements + 1; ws.send('ack:jpeg'); while (acknowledgements < next) await new Promise(r => setTimeout(r, 1)); };
  try {
    await once(ws, 'open'); now = 14000;
    hub.frame('CAM123', Buffer.from('actual-jpeg-frame')); await until(2);
    const ready = JSON.parse(messages[0]!.data.toString()); assert.equal(ready.fallback, true);
    ws.send('fallback:connection_failed'); await until(4);
    assert.deepEqual(JSON.parse(messages[2]!.data.toString()), { type: 'fallback', reason: 'connection_failed' });
    assert.equal(messages[3]!.binary, true); assert.equal(messages[3]!.data.toString(), 'actual-jpeg-frame');
    assert.equal((await fetch(base + ready.path)).status, 404);
    assert.deepEqual(calls, ['start']);
    ws.send('ack'); // A delayed WebRTC ACK must not acknowledge the JPEG replay.
    const pong = once(ws, 'pong'); ws.ping(); await pong;
    assert.equal(acknowledgements, 0);
    const closed = once(ws, 'close');
    if (acknowledge) {
      await ack();
      for (now = 19000; now < 120000; now += 5000) {
        const next = messages.length + 1; hub.frame('CAM123', Buffer.from('next-frame')); await until(next);
        assert.equal(messages.at(-1)!.binary, true); await ack();
      }
      now = 120000; hub.tick(); // Absolute lifetime wins over recent real ACKs.
    } else { now = 20000; hub.tick(); }
    await closed;
    assert.deepEqual(calls, ['start', 'stop']);
    assert.equal(hub.active, 0); assert.equal(hub.quarantined, 0);
  } finally { ws.terminate(); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

test('one viewer downgrades while another keeps WebRTC on the same camera', { timeout: 5000 }, async t => {
  const { MediaRelay } = await import('../src/media.js');
  let starts = 0, stops = 0;
  let stopObserved!: () => void;
  const stopComplete = new Promise<void>(resolve => { stopObserved = resolve; });
  const media = new MediaRelay(() => {});
  t.mock.method(media, 'active', () => true);
  const hub = new StreamHub({ start: async () => { starts++; }, stop: async () => { stops++; hub.stopped('CAM123'); stopObserved(); }, disposeMedia: s => media.stop(s) });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(), hub, media, metrics: {} });
  const server = createBridge(fake as unknown as Eufy, token, 'test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const sockets = [0, 1].map(() => new WebSocket(`${base}/v1/live/CAM123?transport=webrtc`, { headers: { Authorization: `Bearer ${token}` } }));
  const messages: Buffer[][] = [[], []];
  sockets.forEach((ws, i) => ws.on('message', data => messages[i]!.push(data as Buffer)));
  const until = async (i: number, n: number) => { while (messages[i]!.length < n) await once(sockets[i]!, 'message'); };
  try {
    await Promise.all(sockets.map(ws => once(ws, 'open')));
    hub.frame('CAM123', Buffer.from('jpeg')); await Promise.all([until(0, 2), until(1, 2)]);
    assert.ok(JSON.parse(messages[0]![0]!.toString()).fallback_after_ms <= 15000);
    assert.ok(JSON.parse(messages[1]![0]!.toString()).fallback_after_ms <= 5000);
    const secondGrant = JSON.parse(messages[1]![0]!.toString()).path.split('/').at(-1);
    sockets[0]!.send('fallback:connection_failed'); await until(0, 4);
    assert.equal(starts, 1); assert.equal(stops, 0);
    assert.equal(messages[1]!.length, 2);
    // Only the first viewer's grant is revoked. The second still serves media.
    const reader = Object.assign(new EventEmitter(), { writeHead() {}, destroy() {}, writableLength: 0 });
    assert.equal(media.serve(secondGrant, reader as any), true);
    const firstClosed = once(sockets[0]!, 'close'); sockets[0]!.close(); await firstClosed;
    const pong = once(sockets[1]!, 'pong'); sockets[1]!.ping(); await pong;
    assert.equal(stops, 0); assert.equal(hub.active, 1);
    const secondClosed = once(sockets[1]!, 'close'); sockets[1]!.close(); await Promise.all([secondClosed, stopComplete]);
    assert.equal(starts, 1); assert.equal(stops, 1); assert.equal(hub.active, 0);
  } finally { sockets.forEach(ws => ws.terminate()); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

test('explicit unavailable capabilities reject cached snapshots and websocket media before the hub', async () => {
  let starts = 0;
  const denied = { available: false, status: 'unsupported', reason: 'camera_media_unverified' };
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' },
    inventory: () => [{ serial: 'CAM123', capabilities: { snapshot: denied, live: denied, recordings: denied } }],
    accessories: () => [],
    hasCamera: (serial: string) => serial === 'CAM123',
    pictures: new Map([['CAM123', { data: Buffer.from('stale'), mime: 'image/jpeg' }]]),
    hub: new StreamHub({ start: async () => { starts++; }, stop: async () => {}, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const response = await fetch(`${base}/v1/snapshot/CAM123`, { headers });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'capability_unavailable' });
    for (const suffix of ['', '?transport=webrtc']) {
      const socket = new WebSocket(`${base}/v1/live/CAM123${suffix}`, { headers });
      const closed = once(socket, 'close');
      const [code, reason] = await closed;
      assert.equal(code, 1008);
      assert.equal(reason.toString(), 'capability_unavailable');
    }
    assert.equal(starts, 0);
    assert.equal(fake.hub.active, 0);
  } finally { server.emit('shutdown'); server.close(); await once(server, 'close'); }
});

test('support download is authenticated, available during failed setup and starts no operations', async () => {
  const report={schema:2,generated_at:new Date().toISOString(),last_discovery:[{event:'summary',outcome:'camera_inventory_empty'}],recent_events:[]};
  let reads=0;
  const fake=Object.assign(new EventEmitter(),{auth:{state:'error'},supportReport:()=>report,
    downloadDiagnostics:async()=>{reads++;return report;}});

  const server=createBridge(fake as unknown as Eufy,token,'PRIVATE_BRIDGE');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const url=`http://127.0.0.1:${address.port}/v1/diagnostics`;
  try {
    assert.equal((await fetch(url)).status,401);
    const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`}});
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-disposition')!,/eufy-diagnostics\.json/);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),report);
    const refresh = url+'?refresh=homebase2';
    assert.equal((await fetch(refresh)).status,401);
    assert.equal(reads,0);
    assert.equal((await fetch(refresh,{headers:{Authorization:'Bearer '+token}})).status,200);
    assert.equal(reads,1);
  } finally {server.emit('shutdown');server.closeAllConnections();server.close();await once(server,'close');}
});

test('closing before live metadata removes readiness listeners and never renews ownership', { timeout: 5000 }, async () => {
  const { MediaRelay } = await import('../src/media.js');
  let stops = 0;
  let stopped!: () => void;
  const stopComplete = new Promise<void>(resolve => { stopped = resolve; });
  const media = new MediaRelay(() => {});
  const hub = new StreamHub({ start: async () => {}, stop: async () => { stops++; hub.stopped('CAM123'); stopped(); }, disposeMedia: s => media.stop(s) });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: () => true, pictures: new Map(), hub, media, metrics: {} });
  const server = createBridge(fake as unknown as Eufy, token, 'test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const ws = new WebSocket(`http://127.0.0.1:${address.port}/v1/live/CAM123?transport=webrtc`, { headers: { Authorization: `Bearer ${token}` } });
  const messages: unknown[] = []; ws.on('message', data => messages.push(data));
  try {
    await once(ws, 'open');
    assert.equal(fake.listenerCount('media-ready'), 1);
    ws.send('ack'); // No delivered frame means no lease renewal.
    const pong = once(ws, 'pong'); ws.ping(); await pong;
    const closed = once(ws, 'close'); ws.close(); await Promise.all([closed, stopComplete]);
    assert.equal(fake.listenerCount('media-ready'), 0);
    fake.emit('media-ready', 'CAM123');
    assert.deepEqual(messages, []); assert.equal(stops, 1); assert.equal(hub.active, 0);
  } finally { ws.terminate(); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});


for (const optIn of [false, true]) for (const audioFirst of [false, true]) test(`late audio control requires viewer opt-in=${optIn}, audio before ready=${audioFirst}, and never restarts ownership`, async t => {
  const { MediaRelay } = await import('../src/media.js');
  const media = new MediaRelay(() => {});
  let active = false, available = false, starts = 0, stops = 0;
  t.mock.method(media, 'active', () => active);
  t.mock.method(media, 'lateAudioSupported', () => available);
  let stopped!: () => void;
  const stopComplete = new Promise<void>(resolve => { stopped = resolve; });
  const hub = new StreamHub({start:async()=>{starts++;},stop:async()=>{stops++;stopped();},disposeMedia:s=>media.stop(s)});
  const fake = Object.assign(new EventEmitter(), {auth:{state:'connected'},inventory:()=>[],accessories:()=>[],hasCamera:()=>true,pictures:new Map(),hub,media,metrics:{}});
  const server = createBridge(fake as unknown as Eufy,token,'fixture');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const base=`http://127.0.0.1:${address.port}`;
  const ws=new WebSocket(base+'/v1/live/CAM123?transport=webrtc'+(optIn?'&late_audio=1':''),{headers:{Authorization:`Bearer ${token}`}});
  const messages: any[]=[];ws.on('message',raw=>messages.push(JSON.parse(raw.toString())));
  try {
    await once(ws,'open');
    if (audioFirst) {
      // A warm start has AAC 40 ms after video: it is ready before the viewer is.
      available=true;fake.emit('audio-ready','CAM123');
      const pong=once(ws,'pong');ws.ping();await pong;
      assert.deepEqual(messages,[],'Audio never precedes readiness');
    }
    const ready=once(ws,'message');active=true;fake.emit('media-ready','CAM123');await ready;
    assert.equal(messages[0].audio,false);
    if (!audioFirst) { assert.equal(messages.length,1); available=true;fake.emit('audio-ready','CAM123'); }
    if(optIn) {
      while (messages.length<2) await once(ws,'message');
      assert.deepEqual(messages[1],{type:'audio_ready',path:messages[0].path+'/audio'});
      assert.equal(fake.listenerCount('audio-ready'),0);
    }
    fake.emit('audio-ready','CAM123');fake.emit('audio-ready','other');
    const tick=once(ws,'message');hub.frame('CAM123',Buffer.from('jpeg'));await tick;
    assert.equal(messages.length,optIn?3:2);
    assert.equal(messages.at(-1).type,'tick');
    assert.equal(starts,1);assert.equal(stops,0);
    const closed=once(ws,'close');ws.close();await Promise.all([closed,stopComplete]);
    assert.equal(stops,1);assert.equal(fake.listenerCount('audio-ready'),0);
    assert.equal((await fetch(base+messages[0].path+'/audio')).status,404);
  } finally {ws.terminate();server.emit('shutdown');server.closeAllConnections();server.close();await once(server,'close');}
});

test('failed recording requests keep the exact 503 body and leave a recording_query row in the download (#152)', async () => {
  const { MegaRecordings } = await import('../src/mega-recordings.js');
  const { DiscoveryDiagnostics } = await import('../src/discovery-diagnostics.js');
  const { EufyError } = await import('@keesmod/eufy-mega-client');
  const diagnostics = new DiscoveryDiagnostics(() => {});
  diagnostics.inventory({
    devices: [{ id: 'CAM123', stationId: 'CAM123', kind: 'camera', model: 'T8410', name: 'PRIVATE_NAME', firmware: '2.3.2.4', hardware: '1', battery: null }],
    relationships: [{ deviceId: 'CAM123', kind: 'standalone', ownerId: 'CAM123', transport: 'experimental', descriptor: { did: true, license: true, adminUser: true, lanAddress: true } }],
    issues: [],
  }, 'accepted', undefined, true, new Map(), new Map(), true);
  let connected = true;
  const silent = (options: any) => {
    options.onObservation({ operation: 'list', owner: 'standalone', sessionOpen: true, stage: 'query', code: 'device_request_timeout',
      remoteCode: null, elapsedMs: 15053, pages: [{ limit: 100, elapsedMs: 15050, answered: false, ackCode: null, resultCode: null, rows: null }],
      unhandledReplies: 0, unhandledReason: null, unhandledResultCode: null, rowClasses: null });
    throw new EufyError('device_request_timeout');
  };
  const client = { get connected() { return connected; },
    listRecordings: async (_id: string, _day: string, _cameras: string[], options: any) => silent(options),
    recordingCalendar: async (_id: string, _month: string, options: any) => silent(options) };
  const recordings = new MegaRecordings(() => client as any, () => [{ id: 'CAM123', kind: 'camera', stationId: 'CAM123' }] as any,
    () => false, undefined, undefined, (owner, report) => diagnostics.recording(owner, report));
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123',
    pictures: new Map(), recordings, supportReport: () => diagnostics.report(),
    hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }) });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Authorization: `Bearer ${token}` };
  try {
    for (const path of ['/v1/recordings/CAM123?date=2026-10-15', '/v1/recordings?cameras=CAM123&date=2026-10-15', '/v1/recording-days?cameras=CAM123&month=2026-10']) {
      const response = await fetch(base + path, { headers });
      assert.equal(response.status, 503, path);
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.equal(await response.text(), '{"error":"recording_unavailable"}', path);
    }
    connected = false;
    const refused = await fetch(base + '/v1/recordings/CAM123?date=2026-10-15', { headers });
    assert.equal(refused.status, 503);
    assert.equal(await refused.text(), '{"error":"recording_unavailable"}');
    const report = await (await fetch(base + '/v1/diagnostics', { headers })).json() as { recent_events: Record<string, unknown>[] };
    const rows = report.recent_events.filter((row) => row.event === 'recording_query');
    // The second list is a repeat of the first and left out.
    assert.deepEqual(rows.map((row) => [row.query, row.owner, row.reason, row.query_stage, row.returned]), [
      ['list', 'standalone', 'device_request_timeout', 'query', 503],
      ['calendar', 'standalone', 'device_request_timeout', 'query', 503],
      ['list', 'standalone', 'client_disconnected', 'admission', 503],
    ]);
    assert.doesNotMatch(JSON.stringify(report), /CAM123|PRIVATE/);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('snapshot refresh is an authenticated POST for a known camera that maps refusals to fixed codes (#182)', async () => {
  const { SnapshotError } = await import('../src/errors.js');
  const calls: string[] = [];
  let next: (signal: AbortSignal) => Promise<{ received: string }> = async () => ({ received: '2026-10-18T10:00:00.000Z' });
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123',
    pictures: new Map([['CAM123', { data: Buffer.from([255, 216, 255, 217]), mime: 'image/jpeg' }]]),
    hub: new StreamHub({ start: async () => { assert.fail('The route never starts the hub itself'); }, stop: async () => {}, disposeMedia: () => {} }),
    refreshSnapshot: (serial: string, signal: AbortSignal) => { calls.push(serial); return next(signal); },
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const url = `${base}/v1/snapshot/CAM123/refresh`;
  const headers = { Authorization: `Bearer ${token}` };
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    const unknown = await fetch(`${base}/v1/snapshot/OTHER/refresh`, { method: 'POST', headers });
    assert.equal(unknown.status, 404); assert.deepEqual(await unknown.json(), { error: 'not_found' });
    for (const [method, path] of [['GET', '/v1/snapshot/CAM123/refresh'], ['POST', '/v1/snapshot/CAM123'], ['POST', '/v1/snapshot/CAM123/refresh/x']]) {
      const response = await fetch(base + path, { method, headers });
      assert.equal(response.status, 404, `${method} ${path}`); assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    assert.deepEqual(calls, []);
    const refreshed = await fetch(url, { method: 'POST', headers, body: 'ignored' });
    assert.equal(refreshed.status, 200); assert.equal(refreshed.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await refreshed.json(), { snapshot_received_at: '2026-10-18T10:00:00.000Z' });
    assert.deepEqual(calls, ['CAM123']);
    const image = await fetch(`${base}/v1/snapshot/CAM123`, { headers });
    assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.equal((await image.arrayBuffer()).byteLength, 4);
    for (const [code, status] of [['capability_unavailable', 503], ['not_connected', 503], ['recording_busy', 409], ['live_stopping', 409],
      ['station_limit', 409], ['camera_busy', 409], ['refresh_timeout', 504], ['refresh_failed', 502]] as const) {
      next = async () => { throw new SnapshotError(code); };
      const response = await fetch(url, { method: 'POST', headers });
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    const failed = await fetch(url, { method: 'POST', headers });
    assert.equal(failed.status, 400); assert.equal(await failed.text(), '{"error":"request_failed"}');
    // A client that goes away aborts the refresh.
    let entered!: () => void, aborted!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const cancelled = new Promise<void>(resolve => { aborted = resolve; });
    next = signal => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { aborted(); reject(signal.reason); }); entered(); });
    const client = new AbortController();
    const pending = fetch(url, { method: 'POST', headers, signal: client.signal }).then(() => 'answered', () => 'cancelled');
    await waiting; client.abort();
    assert.equal(await pending, 'cancelled');
    await cancelled;
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('a guard mode change goes through the bridge gate against a HomeBase recovery', async () => {
  const { StationError } = await import('../src/errors.js');
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const calls: unknown[][] = [];
  let next: () => Promise<void> = async () => {};
  const fake: EventEmitter & { stations?: unknown; hub: StreamHub } = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('A guard mode change never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    stations: { inventory: () => [], setMode: (...args: unknown[]) => { calls.push(args); return next(); } } as unknown,
    setMode: Bridge.prototype.setMode,
    stationCommand: Bridge.prototype['stationCommand'],
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/v1/stations/BASE1/mode`;
  const post = (body: string) => fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
  try {
    const changed = await post('{"mode":1}');
    assert.equal(changed.status, 200); assert.deepEqual(await changed.json(), { accepted: true });
    assert.deepEqual(calls, [['BASE1', 1]]);
    // A due HomeBase recovery refuses the change before the backend, after the mode check.
    Object.defineProperty(fake.hub, 'recoveryDue', { value: true, configurable: true });
    const due = await post('{"mode":0}');
    assert.equal(due.status, 409); assert.deepEqual(await due.json(), { error: 'station_busy' });
    // 6 (Off) is a valid request since #275. The HomeBase's own modes decide it later.
    for (const value of ['{}', '{"mode":7}', '{"mode":"1"}', '{"mode":null}']) {
      const response = await post(value);
      assert.equal(response.status, 400, value); assert.deepEqual(await response.json(), { error: 'invalid_mode' }, value);
    }
    delete (fake.hub as { recoveryDue?: boolean }).recoveryDue;
    assert.equal(calls.length, 1);
    // A running recovery leaves the change to the client, whose lock refuses it on the recovered HomeBase.
    Object.defineProperty(fake.hub, 'recoveringStation', { value: true, configurable: true });
    const recovering = await post('{"mode":0}');
    assert.equal(recovering.status, 200);
    delete (fake.hub as { recoveringStation?: boolean }).recoveringStation;
    assert.deepEqual(calls, [['BASE1', 1], ['BASE1', 0]]);
    // Backend refusals keep their fixed codes.
    for (const [code, status] of [['station_unavailable', 503], ['station_unreachable', 503], ['station_busy', 409], ['station_superseded', 409], ['station_rejected', 503], ['station_unconfirmed', 503]] as const) {
      next = async () => { throw new StationError(code, status); };
      const response = await post('{"mode":0}');
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    // Without a backend the route refuses before any change.
    fake.stations = undefined;
    calls.length = 0;
    const disconnected = await post('{"mode":0}');
    assert.equal(disconnected.status, 503); assert.deepEqual(await disconnected.json(), { error: 'station_unavailable' });
    assert.deepEqual(calls, []);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('preset move is an authenticated POST for a known camera that accepts only 0..3 and maps refusals to fixed codes (#229)', async () => {
  const { PresetError } = await import('../src/errors.js');
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const calls: unknown[][] = [];
  let next: () => Promise<void> = async () => {};
  const metrics = { commands: 7, accepted: 3, rejected: 1, unconfirmed: 1, refused: 2 };
  const fake: EventEmitter & { presets?: unknown; hub: StreamHub } = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('A preset move never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    presets: { metrics, move: (...args: unknown[]) => { calls.push(args); return next(); } } as unknown,
    // The route moves through the bridge's own guard against the hub.
    movePreset: Bridge.prototype.movePreset,
    stationCommand: Bridge.prototype['stationCommand'],
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const url = `${base}/v1/cameras/CAM123/preset`;
  const headers = { Authorization: `Bearer ${token}` };
  const post = (body: string, target = url) => fetch(target, { method: 'POST', headers, body });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{"preset":0}' })).status, 401);
    const unknown = await post('{"preset":0}', `${base}/v1/cameras/OTHER/preset`);
    assert.equal(unknown.status, 404); assert.deepEqual(await unknown.json(), { error: 'not_found' });
    for (const [method, path] of [['GET', '/v1/cameras/CAM123/preset'], ['PUT', '/v1/cameras/CAM123/preset'], ['POST', '/v1/cameras/CAM123'],
      ['POST', '/v1/cameras/CAM123/preset/x'], ['POST', '/v1/camera/CAM123/preset'], ['POST', '/v1/cameras/CAM 123/preset']]) {
      const response = await fetch(base + path, { method, headers, ...(method === 'GET' ? {} : { body: '{"preset":0}' }) });
      assert.equal(response.status, 404, `${method} ${path}`); assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    // Only a JSON integer from 0 to 3 is a preset, never its app number or an enum name.
    for (const value of ['{}', '{"preset":4}', '{"preset":-1}', '{"preset":1.5}', '{"preset":"1"}', '{"preset":true}', '{"preset":"PRESET_1"}', '{"preset":null}', '{"preset":[0]}', '{"preset":1e400}']) {
      const response = await post(value);
      assert.equal(response.status, 400, value); assert.deepEqual(await response.json(), { error: 'invalid_preset' }, value);
    }
    for (const value of ['', 'not json', '4', 'null', '[0]', '"preset"', JSON.stringify({ preset: 0, padding: 'x'.repeat(8192) })]) {
      const response = await post(value);
      assert.equal(response.status, 400, value.slice(0, 20)); assert.equal(await response.text(), '{"error":"request_failed"}');
    }
    assert.deepEqual(calls, []);
    for (const preset of [0, 1, 2, 3]) {
      const moved = await post(JSON.stringify({ preset }));
      assert.equal(moved.status, 200); assert.equal(moved.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await moved.json(), { accepted: true });
    }
    // The move gets no signal, so a client that leaves cannot recall it.
    assert.deepEqual(calls, [['CAM123', 0], ['CAM123', 1], ['CAM123', 2], ['CAM123', 3]]);
    // A HomeBase recovery refuses the move before the backend.
    Object.defineProperty(fake.hub, 'recoveringStation', { value: true, configurable: true });
    const recovering = await post('{"preset":1}');
    assert.equal(recovering.status, 409); assert.deepEqual(await recovering.json(), { error: 'station_busy' });
    delete (fake.hub as { recoveringStation?: boolean }).recoveringStation;
    assert.equal(calls.length, 4);
    for (const [code, status] of [['invalid_preset', 400], ['capability_unavailable', 503], ['not_connected', 503], ['preset_not_sent', 503],
      ['station_busy', 409], ['preset_rejected', 502], ['preset_unconfirmed', 504]] as const) {
      next = async () => { throw new PresetError(code); };
      const response = await post('{"preset":2}');
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    const failed = await post('{"preset":2}');
    assert.equal(failed.status, 400); assert.equal(await failed.text(), '{"error":"request_failed"}');
    const state = await (await fetch(`${base}/v1/state`, { headers })).json() as { preset_move: number; preset_metrics: unknown };
    assert.equal(state.preset_move, 1); assert.deepEqual(state.preset_metrics, metrics);
    // Without a backend the route refuses before any move.
    fake.presets = undefined;
    calls.length = 0;
    const disconnected = await post('{"preset":0}');
    assert.equal(disconnected.status, 503); assert.deepEqual(await disconnected.json(), { error: 'not_connected' });
    assert.deepEqual(calls, []);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('pan and tilt is an authenticated POST for a known camera that accepts only four directions and maps refusals to fixed codes (#430)', async () => {
  const { PanTiltError } = await import('../src/errors.js');
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const calls: unknown[][] = [];
  let next: () => Promise<void> = async () => {};
  const metrics = { commands: 6, accepted: 3, rejected: 1, unconfirmed: 1, refused: 1 };
  const fake: EventEmitter & { panTilts?: unknown; hub: StreamHub } = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('A step never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    panTilts: { metrics, step: (...args: unknown[]) => { calls.push(args); return next(); } } as unknown,
    // The route steps through the bridge's own guard against the hub.
    panTiltStep: Bridge.prototype.panTiltStep,
    stationCommand: Bridge.prototype['stationCommand'],
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const url = `${base}/v1/cameras/CAM123/pan_tilt`;
  const headers = { Authorization: `Bearer ${token}` };
  const post = (body: string, target = url) => fetch(target, { method: 'POST', headers, body });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{"direction":"left"}' })).status, 401);
    const unknown = await post('{"direction":"left"}', `${base}/v1/cameras/OTHER/pan_tilt`);
    assert.equal(unknown.status, 404); assert.deepEqual(await unknown.json(), { error: 'not_found' });
    for (const [method, path] of [['GET', '/v1/cameras/CAM123/pan_tilt'], ['PUT', '/v1/cameras/CAM123/pan_tilt'], ['POST', '/v1/cameras/CAM123/pan-tilt'],
      ['POST', '/v1/cameras/CAM123/pan_tilt/x'], ['POST', '/v1/camera/CAM123/pan_tilt'], ['POST', '/v1/cameras/CAM 123/pan_tilt']]) {
      const response = await fetch(base + path, { method, headers, ...(method === 'GET' ? {} : { body: '{"direction":"left"}' }) });
      assert.equal(response.status, 404, `${method} ${path}`); assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    // Only one of the four lower-case direction strings, never a number, an enum name or a 360° rotation.
    for (const value of ['{}', '{"direction":"LEFT"}', '{"direction":"rotate360"}', '{"direction":1}', '{"direction":0}', '{"direction":null}',
      '{"direction":["left"]}', '{"direction":"toString"}', '{"direction":" left"}', '{"direction":true}']) {
      const response = await post(value);
      assert.equal(response.status, 400, value); assert.deepEqual(await response.json(), { error: 'invalid_direction' }, value);
    }
    for (const value of ['', 'not json', '"left"', 'null', '["left"]', JSON.stringify({ direction: 'left', padding: 'x'.repeat(8192) })]) {
      const response = await post(value);
      assert.equal(response.status, 400, value.slice(0, 20)); assert.equal(await response.text(), '{"error":"request_failed"}');
    }
    assert.deepEqual(calls, []);
    for (const direction of ['left', 'right', 'up', 'down']) {
      const stepped = await post(JSON.stringify({ direction }));
      assert.equal(stepped.status, 200); assert.equal(stepped.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await stepped.json(), { accepted: true });
    }
    // The step gets no signal, so a client that leaves cannot recall it.
    assert.deepEqual(calls, [['CAM123', 'left'], ['CAM123', 'right'], ['CAM123', 'up'], ['CAM123', 'down']]);
    // A HomeBase recovery refuses the step before the backend.
    Object.defineProperty(fake.hub, 'recoveringStation', { value: true, configurable: true });
    const recovering = await post('{"direction":"up"}');
    assert.equal(recovering.status, 409); assert.deepEqual(await recovering.json(), { error: 'station_busy' });
    delete (fake.hub as { recoveringStation?: boolean }).recoveringStation;
    assert.equal(calls.length, 4);
    for (const [code, status] of [['invalid_direction', 400], ['capability_unavailable', 503], ['not_connected', 503], ['pan_tilt_not_sent', 503],
      ['station_busy', 409], ['pan_tilt_rejected', 502], ['pan_tilt_unconfirmed', 504]] as const) {
      next = async () => { throw new PanTiltError(code); };
      const response = await post('{"direction":"down"}');
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    const failed = await post('{"direction":"down"}');
    assert.equal(failed.status, 400); assert.equal(await failed.text(), '{"error":"request_failed"}');
    const state = await (await fetch(`${base}/v1/state`, { headers })).json() as { pan_tilt: number; pan_tilt_metrics: unknown };
    assert.equal(state.pan_tilt, 1); assert.deepEqual(state.pan_tilt_metrics, metrics);
    // Without a backend the route refuses before any step.
    fake.panTilts = undefined;
    calls.length = 0;
    const disconnected = await post('{"direction":"left"}');
    assert.equal(disconnected.status, 503); assert.deepEqual(await disconnected.json(), { error: 'not_connected' });
    assert.deepEqual(calls, []);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('camera switch is an authenticated POST for a known camera that accepts only a boolean and maps refusals to fixed codes (#396)', async () => {
  const { EnableError } = await import('../src/errors.js');
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const calls: unknown[][] = [];
  let next: () => Promise<void> = async () => {};
  const metrics = { commands: 5, accepted: 2, rejected: 1, unconfirmed: 1, refused: 1 };
  const cameras = [{ serial: 'CAM123', enabled: false }];
  const fake: EventEmitter & { enables?: unknown; hub: StreamHub } = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => cameras, accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('A camera switch command never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    enables: { metrics, set: (...args: unknown[]) => { calls.push(args); return next(); } } as unknown,
    // The route switches through the bridge's own guard against the hub.
    setEnabled: Bridge.prototype.setEnabled,
    stationCommand: Bridge.prototype['stationCommand'],
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const url = `${base}/v1/cameras/CAM123/enabled`;
  const headers = { Authorization: `Bearer ${token}` };
  const post = (body: string, target = url) => fetch(target, { method: 'POST', headers, body });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{"enabled":true}' })).status, 401);
    const unknown = await post('{"enabled":true}', `${base}/v1/cameras/OTHER/enabled`);
    assert.equal(unknown.status, 404); assert.deepEqual(await unknown.json(), { error: 'not_found' });
    for (const [method, path] of [['GET', '/v1/cameras/CAM123/enabled'], ['PUT', '/v1/cameras/CAM123/enabled'], ['POST', '/v1/cameras/CAM123/enable'],
      ['POST', '/v1/cameras/CAM123/enabled/x'], ['POST', '/v1/camera/CAM123/enabled'], ['POST', '/v1/cameras/CAM 123/enabled']]) {
      const response = await fetch(base + path, { method, headers, ...(method === 'GET' ? {} : { body: '{"enabled":true}' }) });
      assert.equal(response.status, 404, `${method} ${path}`); assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    // Only a JSON boolean is a camera switch value, never a number or a word.
    for (const value of ['{}', '{"enabled":1}', '{"enabled":0}', '{"enabled":"true"}', '{"enabled":"off"}', '{"enabled":null}', '{"enabled":[true]}', '{"on":true}']) {
      const response = await post(value);
      assert.equal(response.status, 400, value); assert.deepEqual(await response.json(), { error: 'invalid_enabled' }, value);
    }
    for (const value of ['', 'not json', 'true', 'null', '[true]', JSON.stringify({ enabled: true, padding: 'x'.repeat(8192) })]) {
      const response = await post(value);
      assert.equal(response.status, 400, value.slice(0, 20)); assert.equal(await response.text(), '{"error":"request_failed"}');
    }
    assert.deepEqual(calls, []);
    for (const enabled of [false, true]) {
      const switched = await post(JSON.stringify({ enabled }));
      assert.equal(switched.status, 200); assert.equal(switched.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await switched.json(), { accepted: true });
    }
    // The command gets no signal, so a client that leaves cannot recall it.
    assert.deepEqual(calls, [['CAM123', false], ['CAM123', true]]);
    // A HomeBase recovery refuses the command before the backend.
    Object.defineProperty(fake.hub, 'recoveringStation', { value: true, configurable: true });
    const recovering = await post('{"enabled":true}');
    assert.equal(recovering.status, 409); assert.deepEqual(await recovering.json(), { error: 'station_busy' });
    delete (fake.hub as { recoveringStation?: boolean }).recoveringStation;
    assert.equal(calls.length, 2);
    for (const [code, status] of [['invalid_enabled', 400], ['capability_unavailable', 503], ['not_connected', 503], ['enable_not_sent', 503],
      ['station_busy', 409], ['enable_rejected', 502], ['enable_unconfirmed', 504]] as const) {
      next = async () => { throw new EnableError(code); };
      const response = await post('{"enabled":false}');
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    const failed = await post('{"enabled":false}');
    assert.equal(failed.status, 400); assert.equal(await failed.text(), '{"error":"request_failed"}');
    const state = await (await fetch(`${base}/v1/state`, { headers })).json() as { camera_switch: number; enable_metrics: unknown; cameras: unknown };
    assert.equal(state.camera_switch, 1); assert.deepEqual(state.enable_metrics, metrics);
    // The camera state passes through on the camera row.
    assert.deepEqual(state.cameras, cameras);
    // Without a backend the route refuses before any command.
    fake.enables = undefined;
    calls.length = 0;
    const disconnected = await post('{"enabled":true}');
    assert.equal(disconnected.status, 503); assert.deepEqual(await disconnected.json(), { error: 'not_connected' });
    assert.deepEqual(calls, []);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});
test('light switch is an authenticated POST for a known camera that accepts only a boolean and maps refusals to fixed codes (#360)', async () => {
  const { LightError } = await import('../src/errors.js');
  const { Eufy: Bridge } = await import('../src/eufy.js');
  const calls: unknown[][] = [];
  let next: () => Promise<void> = async () => {};
  const metrics = { commands: 7, accepted: 3, rejected: 1, unconfirmed: 1, refused: 2 };
  const cameras = [{ serial: 'CAM123', light: true }];
  const fake: EventEmitter & { lights?: unknown; hub: StreamHub } = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => cameras, accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('A light command never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    lights: { metrics, set: (...args: unknown[]) => { calls.push(args); return next(); } } as unknown,
    // The route switches through the bridge's own guard against the hub.
    setLight: Bridge.prototype.setLight,
    stationCommand: Bridge.prototype['stationCommand'],
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const url = `${base}/v1/cameras/CAM123/light`;
  const headers = { Authorization: `Bearer ${token}` };
  const post = (body: string, target = url) => fetch(target, { method: 'POST', headers, body });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{"on":true}' })).status, 401);
    const unknown = await post('{"on":true}', `${base}/v1/cameras/OTHER/light`);
    assert.equal(unknown.status, 404); assert.deepEqual(await unknown.json(), { error: 'not_found' });
    for (const [method, path] of [['GET', '/v1/cameras/CAM123/light'], ['PUT', '/v1/cameras/CAM123/light'], ['POST', '/v1/cameras/CAM123/lights'],
      ['POST', '/v1/cameras/CAM123/light/x'], ['POST', '/v1/camera/CAM123/light'], ['POST', '/v1/cameras/CAM 123/light']]) {
      const response = await fetch(base + path, { method, headers, ...(method === 'GET' ? {} : { body: '{"on":true}' }) });
      assert.equal(response.status, 404, `${method} ${path}`); assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    // Only a JSON boolean is a light value, never a number or a word.
    for (const value of ['{}', '{"on":1}', '{"on":0}', '{"on":"true"}', '{"on":"on"}', '{"on":null}', '{"on":[true]}', '{"light":true}', '{"state":"on"}']) {
      const response = await post(value);
      assert.equal(response.status, 400, value); assert.deepEqual(await response.json(), { error: 'invalid_light' }, value);
    }
    for (const value of ['', 'not json', 'true', 'null', '[true]', '"on"', JSON.stringify({ on: true, padding: 'x'.repeat(8192) })]) {
      const response = await post(value);
      assert.equal(response.status, 400, value.slice(0, 20)); assert.equal(await response.text(), '{"error":"request_failed"}');
    }
    assert.deepEqual(calls, []);
    for (const on of [true, false]) {
      const switched = await post(JSON.stringify({ on }));
      assert.equal(switched.status, 200); assert.equal(switched.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await switched.json(), { accepted: true });
    }
    // The command gets no signal, so a client that leaves cannot recall it.
    assert.deepEqual(calls, [['CAM123', true], ['CAM123', false]]);
    // A HomeBase recovery refuses the command before the backend.
    Object.defineProperty(fake.hub, 'recoveringStation', { value: true, configurable: true });
    const recovering = await post('{"on":true}');
    assert.equal(recovering.status, 409); assert.deepEqual(await recovering.json(), { error: 'station_busy' });
    delete (fake.hub as { recoveringStation?: boolean }).recoveringStation;
    assert.equal(calls.length, 2);
    for (const [code, status] of [['invalid_light', 400], ['capability_unavailable', 503], ['not_connected', 503], ['light_not_sent', 503],
      ['station_busy', 409], ['light_rejected', 502], ['light_unconfirmed', 504]] as const) {
      next = async () => { throw new LightError(code); };
      const response = await post('{"on":false}');
      assert.equal(response.status, status, code); assert.deepEqual(await response.json(), { error: code });
    }
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    const failed = await post('{"on":false}');
    assert.equal(failed.status, 400); assert.equal(await failed.text(), '{"error":"request_failed"}');
    const state = await (await fetch(`${base}/v1/state`, { headers })).json() as { light_switch: number; light_metrics: unknown; cameras: unknown };
    assert.equal(state.light_switch, 1); assert.deepEqual(state.light_metrics, metrics);
    // The assumed state passes through on the camera row.
    assert.deepEqual(state.cameras, cameras);
    // Without a backend the route refuses before any command.
    fake.lights = undefined;
    calls.length = 0;
    const disconnected = await post('{"on":true}');
    assert.equal(disconnected.status, 503); assert.deepEqual(await disconnected.json(), { error: 'not_connected' });
    assert.deepEqual(calls, []);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('talkback is an authenticated WebSocket per known camera that relays PCM and closes with fixed reasons (#434)', async () => {
  const { TalkbackError } = await import('../src/errors.js');
  const starts: string[] = [];
  let next: () => Promise<unknown> = async () => undefined;
  const relays: { pcm: Buffer[]; closes: string[]; end: (reason: string) => void }[] = [];
  const metrics = { sessions: 2, started: 1, rejected: 0, unconfirmed: 0, refused: 1, frames: 40 };
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(),
    hub: new StreamHub({ start: async () => { assert.fail('Talkback never starts live view'); }, stop: async () => {}, disposeMedia: () => {} }),
    talkbacks: { metrics },
    startTalkback: async (serial: string) => {
      starts.push(serial);
      await next();
      let end!: (reason: string) => void;
      const ended = new Promise<string>(resolve => { end = resolve; });
      const relay = { pcm: [] as Buffer[], closes: [] as string[], end: (reason: string) => end(reason) };
      relays.push(relay);
      return {
        ended,
        pcm: (chunk: Buffer) => { relay.pcm.push(chunk); return true; },
        // Like the relay, only the first close counts.
        close: async (reason: string) => { if (!relay.closes.length) { relay.closes.push(reason); end(reason); } },
      };
    },
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `ws://127.0.0.1:${address.port}`;
  const headers = { Authorization: `Bearer ${token}` };
  const closed = (ws: WebSocket) => new Promise<[number, string]>(resolve => ws.once('close', (code, reason) => resolve([code, reason.toString()])));
  const refused = (ws: WebSocket) => new Promise<void>(resolve => { ws.once('error', () => resolve()); ws.once('unexpected-response', () => resolve()); });
  try {
    // Without the token, for an unknown camera or another path the upgrade fails.
    for (const [url, options] of [[`${base}/v1/talkback/CAM123`, {}], [`${base}/v1/talkback/OTHER`, { headers }], [`${base}/v1/talkback/CAM123/x`, { headers }]] as const)
      await refused(new WebSocket(url, options));
    assert.deepEqual(starts, []);
    // A refused start closes the socket with the fixed code as reason.
    next = async () => { throw new TalkbackError('live_not_running'); };
    let ws = new WebSocket(`${base}/v1/talkback/CAM123`, { headers });
    assert.deepEqual(await closed(ws), [4000, 'live_not_running']);
    next = async () => { throw new Error('PRIVATE upstream detail'); };
    ws = new WebSocket(`${base}/v1/talkback/CAM123`, { headers });
    assert.deepEqual(await closed(ws), [4000, 'talkback_not_started']);
    // A started session says ready, takes binary PCM and ends on "stop".
    next = async () => undefined;
    ws = new WebSocket(`${base}/v1/talkback/CAM123`, { headers });
    const [ready] = await once(ws, 'message');
    assert.deepEqual(JSON.parse(ready.toString()), { type: 'ready' });
    ws.send(Buffer.alloc(3200, 7));
    ws.send(Buffer.alloc(320, 8));
    const ending = closed(ws);
    ws.send('stop');
    assert.deepEqual(await ending, [1000, 'stopped']);
    assert.deepEqual(relays[0]!.pcm, [Buffer.alloc(3200, 7), Buffer.alloc(320, 8)]);
    assert.deepEqual(relays[0]!.closes, ['stopped']);
    // The relay's own end closes the socket with its reason.
    ws = new WebSocket(`${base}/v1/talkback/CAM123`, { headers });
    await once(ws, 'message');
    const lost = closed(ws);
    relays[1]!.end('live_ended');
    assert.deepEqual(await lost, [4000, 'live_ended']);
    // A socket that closes ends the relay, and a message above the limit ends the socket.
    ws = new WebSocket(`${base}/v1/talkback/CAM123`, { headers });
    await once(ws, 'message');
    const big = closed(ws);
    ws.send(Buffer.alloc(8194));
    assert.equal((await big)[0], 1009);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(relays[2]!.closes, ['stopped']);
    assert.deepEqual(relays[2]!.pcm, []);
    const state = await (await fetch(`http://127.0.0.1:${address.port}/v1/state`, { headers })).json() as { talkback: number; talkback_metrics: unknown };
    assert.equal(state.talkback, 1); assert.deepEqual(state.talkback_metrics, metrics);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('silent /v1/events sockets are terminated on missed pong while responding sockets stay open', async () => {
  const net = await import('node:net');
  const token = 't'.repeat(32);
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: () => false, pictures: new Map(),
    hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test', 40);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const healthy = new WebSocket(`ws://127.0.0.1:${address.port}/v1/events?notifications=1`, { headers });
    await once(healthy, 'message');
    // Raw WebSocket upgrade that never replies to ping frames.
    const silent = net.connect(address.port, '127.0.0.1');
    silent.resume();
    await once(silent, 'connect');
    const silentClosed = once(silent, 'close');
    silent.write(
      `GET /v1/events?notifications=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ${token}\r\n\r\n`,
    );
    // Wait until the server terminates the unresponsive socket after missed pong.
    await Promise.race([silentClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('silent socket not evicted')), 1000))]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(healthy.readyState, WebSocket.OPEN);
    assert.equal(fake.listenerCount('change'), 1);
    assert.equal(fake.listenerCount('notification'), 1);
    healthy.close();
    await once(healthy, 'close');
    for (let i = 0; i < 20 && fake.listenerCount('change') > 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fake.listenerCount('change'), 0);
    assert.equal(fake.listenerCount('notification'), 0);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('/v1/events serializes state once per change across multiple clients and uses O(1) cameraCapabilities when present', async () => {
  let inventoryCalls = 0;
  let capCalls = 0;
  const fake = Object.assign(new EventEmitter(), {
    auth: { state: 'connected' },
    inventory: () => { inventoryCalls++; return []; },
    cameraCapabilities: (serial: string) => {
      capCalls++;
      return serial === 'CAM1' ? { snapshot: { available: false, status: 'unsupported', reason: 'test' }, live: { available: true, status: 'experimental', reason: null }, recordings: { available: false, status: 'unsupported', reason: 'test' } } : undefined;
    },
    accessories: () => [],
    hasCamera: (serial: string) => serial === 'CAM1',
    pictures: new Map(),
    hub: new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {} }),
  });
  const server = createBridge(fake as unknown as Eufy, token, 'bridge-test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const a = new WebSocket(`ws://127.0.0.1:${address.port}/v1/events`, { headers });
    const b = new WebSocket(`ws://127.0.0.1:${address.port}/v1/events`, { headers });
    await Promise.all([once(a, 'message'), once(b, 'message')]);
    assert.equal(fake.listenerCount('change'), 1);
    inventoryCalls = 0;
    const next = Promise.all([once(a, 'message'), once(b, 'message')]);
    fake.emit('change');
    await next;
    assert.equal(inventoryCalls, 1, 'state is serialized once per change for all /v1/events clients');
    // Snapshot route uses cameraCapabilities without scanning inventory().
    const snap = await fetch(`http://127.0.0.1:${address.port}/v1/snapshot/CAM1`, { headers });
    assert.equal(snap.status, 503);
    assert.equal(capCalls, 1);
    assert.equal(inventoryCalls, 1);
    a.close(); b.close();
    await Promise.all([once(a, 'close'), once(b, 'close')]);
    for (let i = 0; i < 20 && fake.listenerCount('change') > 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fake.listenerCount('change'), 0);
  } finally { server.emit('shutdown'); server.closeAllConnections(); server.close(); await once(server, 'close'); }
});

test('WebRTC fallback without pending JPEG starts on-demand JPEG and preserves deadline on same owner', { timeout: 5000 }, async t => {
  const { MediaRelay } = await import('../src/media.js');
  const events: string[] = [];
  let now = 0, acknowledgements = 0;
  const media = new MediaRelay(() => {});
  t.mock.method(media, 'active', () => true);
  const hub = new StreamHub({
    start: async () => { events.push('start'); },
    stop: async () => { events.push('stop'); hub.stopped('CAM123'); },
    disposeMedia: s => media.stop(s),
    onJpegDemand: s => events.push(`demand:${s}`),
  }, () => now);
  const originalAck = hub.ack.bind(hub);
  t.mock.method(hub, 'ack', (s, peer) => { const ok = originalAck(s, peer); if (ok) acknowledgements++; return ok; });
  const fake = Object.assign(new EventEmitter(), { auth: { state: 'connected' }, inventory: () => [], accessories: () => [], hasCamera: (s: string) => s === 'CAM123', pictures: new Map(), hub, media, metrics: {} });
  const server = createBridge(fake as unknown as Eufy, token, 'test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const ws = new WebSocket(`${base}/v1/live/CAM123?transport=webrtc`, { headers: { Authorization: `Bearer ${token}` } });
  const messages: { data: Buffer; binary: boolean }[] = [];
  ws.on('message', (data, binary) => messages.push({ data: data as Buffer, binary }));
  const until = async (count: number) => { while (messages.length < count) await once(ws, 'message'); };
  try {
    await once(ws, 'open');
    await until(1); // ready
    now = 14_000;
    hub.mediaTick('CAM123'); // Tick with no JPEG encoder running.
    await until(2);
    assert.deepEqual(JSON.parse(messages[1]!.data.toString()), { type: 'tick' });
    ws.send('fallback:playback_error');
    await until(3);
    assert.deepEqual(JSON.parse(messages[2]!.data.toString()), { type: 'fallback', reason: 'playback_error' });
    assert.deepEqual(events, ['start', 'demand:CAM123']);
    // Premature ack and ack:jpeg before any real JPEG frame must not extend the lease.
    ws.send('ack');
    ws.send('ack:jpeg');
    const pong = once(ws, 'pong'); ws.ping(); await pong;
    assert.equal(acknowledgements, 0);
    // Lazily started MJPEG emits its first frame; viewer receives it and acks.
    hub.frame('CAM123', Buffer.from('lazy-jpeg'));
    await until(4);
    assert.equal(messages[3]!.binary, true);
    assert.equal(messages[3]!.data.toString(), 'lazy-jpeg');
    ws.send('ack:jpeg');
    while (acknowledgements < 1) await new Promise(r => setTimeout(r, 1));
    assert.equal(acknowledgements, 1);
    assert.deepEqual(events, ['start', 'demand:CAM123']);
  } finally { ws.terminate(); server.emit('shutdown'); server.close(); await once(server, 'close'); }
});
