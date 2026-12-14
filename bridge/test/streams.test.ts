import { test } from "node:test";
import assert from "node:assert/strict";
import { StartNotIssued, StreamHub, STATION_LIMIT_CLOSE_CODE, type Peer } from "../src/streams.js";
import { JpegFramer } from "../src/jpeg.js";

function fixture() {
  let now = 0;
  const starts: string[] = [], stops: string[] = [], disposed: string[] = [];
  const hub = new StreamHub({ start: async s => { starts.push(s); }, stop: async s => { stops.push(s); }, disposeMedia: s => { disposed.push(s); } }, () => now);
  const peer = () => { const frames: Buffer[] = [], closed: string[] = []; return { frames, closed, bufferedAmount: 0, send: (f: Buffer) => frames.push(f), close: (_code: number, reason: string) => closed.push(reason) }; };
  return { hub, starts, stops, disposed, peer, time: (t: number) => { now = t; } };
}

test("idle has no starts; shared viewers start once and final close stops", () => {
  const { hub, starts, stops, peer } = fixture(); const a = peer(), b = peer();
  hub.tick(); assert.equal(starts.length, 0);
  hub.attach("a", a); hub.attach("a", b); assert.deepEqual(starts, ["a"]);
  hub.detach("a", a); assert.equal(stops.length, 0);
  hub.detach("a", b); assert.deepEqual(stops, ["a"]);
});
test("frozen viewer expires even while video and synthetic heartbeat continue", () => {
  const { hub, time, peer, stops } = fixture(); const p = peer(); hub.attach("a", p);
  time(19_000); hub.ack("a", p); // Nothing delivered: no renewal.
  time(20_000); hub.tick(); assert.deepEqual(stops, ["a"]);
});
test("one outstanding frame, duplicate acknowledgements do not extend lease", () => {
  const { hub, time, peer, stops } = fixture(); const p = peer(); hub.attach("a", p);
  hub.frame("a", Buffer.from("one")); hub.frame("a", Buffer.from("two")); assert.equal(p.frames.length, 1);
  time(5000); hub.ack("a", p); time(14000); hub.ack("a", p);
  time(15000); hub.tick(); assert.deepEqual(stops, ["a"]);
});
test("late start after close is stopped; quarantined camera cannot be restarted", () => {
  const { hub, peer, starts, stops } = fixture(); const p = peer(); hub.attach("a", p); hub.detach("a", p);
  assert.equal(hub.started("a"), false); assert.equal(stops.length, 2);
  assert.equal(hub.attach("a", peer()), false); assert.equal(starts.length, 1);
  hub.stopped("a"); assert.equal(hub.attach("a", peer()), true); assert.equal(starts.length, 2);
});
test("a start that failed before START reached the device releases the camera without a stop", async () => {
  let now = 0; let starts = 0; const events: string[] = [], stops: string[] = [], disposed: string[] = [];
  const hub = new StreamHub({
    diagnostic: (_serial, event) => { events.push(event); },
    start: async () => { starts++; throw new StartNotIssued(new Error("device_request_timeout")); },
    stop: async s => { stops.push(s); }, disposeMedia: s => { disposed.push(s); }, recover: async () => [],
  }, () => now);
  const p = fixture().peer(); assert.equal(hub.attach("b", p), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.active, 0); assert.equal(hub.quarantined, 0);
  assert.deepEqual(p.closed, ["Camera start failed"]); assert.deepEqual(events, ["stream_failure"]); assert.deepEqual(disposed, ["b"]);
  for (now = 3000; now <= 30_000; now += 3000) hub.tick();
  assert.deepEqual(stops, []); assert.equal(hub.recoveryMetrics.recovery_attempts, 0);
  assert.equal(hub.attach("b", fixture().peer()), true); assert.equal(starts, 2);
});
test("a viewer leaving during a start that never reached the device leaves no quarantine", async () => {
  let now = 0; let recoveries = 0; let fail!: (error: unknown) => void; const stops: string[] = [];
  const hub = new StreamHub({
    start: () => new Promise<void>((_resolve, reject) => { fail = reject; }),
    stop: async s => { stops.push(s); }, disposeMedia: () => {}, recover: async () => { recoveries++; return []; },
  }, () => now);
  const p = fixture().peer(); hub.attach("b", p); hub.detach("b", p);
  assert.equal(hub.quarantined, 1); assert.deepEqual(stops, ["b"]);
  fail(new StartNotIssued(new Error("cancelled"))); await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.quarantined, 0);
  for (now = 3000; now <= 30_000; now += 3000) hub.tick();
  assert.deepEqual(stops, ["b"]); assert.equal(recoveries, 0);
  assert.equal(hub.attach("b", fixture().peer()), true);
});
test("a start that failed after START reached the device stays quarantined until its stop is confirmed", async () => {
  const stops: string[] = [];
  const hub = new StreamHub({ start: async () => { throw new Error("device_request_timeout"); }, stop: async s => { stops.push(s); }, disposeMedia: () => {} }, () => 0);
  hub.attach("b", fixture().peer()); await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.quarantined, 1); assert.deepEqual(stops, ["b"]);
  assert.equal(hub.attach("b", fixture().peer()), false);
  hub.stopped("b"); assert.equal(hub.attach("b", fixture().peer()), true);
});
test("absolute cap wins over active acknowledgements", () => {
  const { hub, time, peer, stops } = fixture(); const p = peer(); hub.attach("a", p);
  for (let t = 0; t <= 120_000; t += 1000) { time(t); hub.frame("a", Buffer.from("frame")); hub.ack("a", p); hub.tick(); }
  assert.deepEqual(stops, ["a"]);
});
test("a per-camera bound from the control raises the cap, clamped to one hour", () => {
  let now = 0; const stops: string[] = [];
  const bounds: Record<string, number> = { mains: 600_000, huge: 9_000_000, low: 5_000 };
  const hub = new StreamHub({ start: async () => {}, stop: async s => { stops.push(s); }, disposeMedia: () => {}, bound: s => bounds[s] ?? 120_000 }, () => now);
  const peer = () => { const frames: Buffer[] = []; return { frames, bufferedAmount: 0, send: (f: Buffer) => { frames.push(f); }, close: () => {} }; };
  const run = (serial: string, until: number) => {
    now = 0; const p = peer(); hub.attach(serial, p);
    for (let t = 0; t < until; t += 1000) { now = t; hub.frame(serial, Buffer.from("f")); hub.ack(serial, p); hub.tick(); }
    now = until; hub.tick(); hub.stopped(serial);
  };
  run("mains", 599_000); assert.deepEqual(stops, []);
  run("mains", 600_000); assert.deepEqual(stops, ["mains"]);
  run("huge", 3_599_000); assert.deepEqual(stops, ["mains"]);
  run("huge", 3_600_000); assert.deepEqual(stops, ["mains", "huge"]);
  run("low", 119_000); assert.deepEqual(stops, ["mains", "huge"]);
  run("low", 120_000); assert.deepEqual(stops, ["mains", "huge", "low"]);
  run("other", 120_000); assert.deepEqual(stops, ["mains", "huge", "low", "other"]);
});
test("stop retries bounded and quarantine retained until physical stop event", () => {
  const { hub, time, peer, stops } = fixture(); const p = peer(); hub.attach("a", p); hub.detach("a", p);
  for (let t = 0; t < 30_000; t += 1000) { time(t); hub.tick(); }
  assert.equal(stops.length, 3); assert.equal(hub.quarantined, 1);
  hub.stopped("a"); assert.equal(hub.quarantined, 0);
});
test("slow or disconnected viewer does not affect other viewer", () => {
  const { hub, peer, time, stops } = fixture(); const a = peer(), b = peer(); hub.attach("a", a); hub.attach("a", b);
  for (let t = 0; t <= 20_000; t += 1000) { time(t); hub.frame("a", Buffer.from("frame")); hub.ack("a", b); hub.tick(); }
  assert.equal(a.frames.length, 1); assert.ok(b.frames.length > 10); assert.equal(stops.length, 0);
  hub.detach("a", b); assert.equal(stops.length, 1);
});
test("rejected start stops owned camera and closes viewer", async () => {
  const stops: string[] = []; const p: Peer = { bufferedAmount: 0, send: () => {}, close: () => {} };
  const hub = new StreamHub({ start: async () => { throw new Error("failure"); }, stop: async s => { stops.push(s); }, disposeMedia: () => {} });
  hub.attach("a", p); await Promise.resolve(); await Promise.resolve(); assert.deepEqual(stops, ["a"]);
});
test("JPEG parser handles split markers, concatenated frames and oversized data", () => {
  const frames: Buffer[] = []; const parser = new JpegFramer(f => frames.push(f));
  const jpeg = Buffer.from([255, 216, 1, 2, 255, 217]);
  for (const byte of Buffer.concat([jpeg, jpeg])) parser.push(Buffer.from([byte]));
  assert.equal(frames.length, 2); assert.deepEqual(frames[0], jpeg);
  // Single-chunk frame carved out of a larger unpooled buffer does not retain the slab.
  const slab = Buffer.concat([Buffer.alloc(16384, 0xaa), jpeg, Buffer.alloc(16384, 0xbb)]);
  parser.push(slab);
  assert.equal(frames.length, 3);
  assert.deepEqual(frames[2], jpeg);
  assert.notEqual(frames[2]!.buffer, slab.buffer);
  // Split SOI and split EOI across chunk boundaries with trailing bytes.
  parser.push(Buffer.from([0x11, 0xff]));
  parser.push(Buffer.from([0xd8, 0x22, 0x33, 0xff]));
  parser.push(Buffer.from([0xd9, 0xff, 0xd8, 0x44, 0xff, 0xd9]));
  assert.equal(frames.length, 5);
  assert.deepEqual(frames[3], Buffer.from([0xff, 0xd8, 0x22, 0x33, 0xff, 0xd9]));
  assert.deepEqual(frames[4], Buffer.from([0xff, 0xd8, 0x44, 0xff, 0xd9]));
  // Oversized JPEG throws transport limit across both single- and multi-chunk paths.
  const oversized = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(256_000, 1), Buffer.from([0xff, 0xd9])]);
  assert.throws(() => new JpegFramer(() => {}).push(oversized), /JPEG exceeds transport limit/);
  const multi = new JpegFramer(() => {});
  multi.push(oversized.subarray(0, 100_000));
  assert.throws(() => multi.push(oversized.subarray(100_000)), /JPEG exceeds transport limit/);
  assert.throws(() => parser.push(Buffer.alloc(1_048_577)));
});

test("station limit refusal closes with its own code and creates no camera or quarantine", () => {
  const closes: [number, string][] = [];
  const hub = new StreamHub({ admit: () => "station_limit", start: async () => { assert.fail("must not start"); }, stop: async () => { assert.fail("must not stop"); }, disposeMedia: () => {} });
  const peer: Peer = { bufferedAmount: 0, send: () => {}, close: (code, reason) => { closes.push([code, reason]); } };
  assert.equal(hub.attach("a", peer), false);
  assert.deepEqual(closes, [[4013, "HomeBase live limit reached"]]);
  assert.equal(STATION_LIMIT_CLOSE_CODE, 4013);
  assert.equal(hub.active, 0); assert.equal(hub.quarantined, 0);
});

test("recording admission rejection creates no camera or quarantine", () => {
  const hub = new StreamHub({ admit: () => false, start: async () => { assert.fail("must not start"); }, stop: async () => { assert.fail("must not stop"); }, disposeMedia: () => {} });
  assert.equal(hub.attach("a", fixture().peer()), false);
  assert.equal(hub.active, 0); assert.equal(hub.quarantined, 0);
});

test("missing stop event resets idle transport once; admission remains blocked until confirmed", async () => {
  let now = 0; let recoveries = 0;
  let confirm!: (serials: string[]) => void;
  const hub = new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {}, recover: async () => { recoveries++; return new Promise(resolve => { confirm = resolve; }); } }, () => now);
  const a = fixture().peer(); hub.attach("a", a); hub.detach("a", a);
  await new Promise(resolve => setImmediate(resolve));
  for (now = 3000; now <= 9000; now += 3000) hub.tick();
  assert.equal(recoveries, 1); assert.equal(hub.quarantined, 1);
  assert.equal(hub.attach("b", fixture().peer()), false);
  hub.stopped("a"); assert.equal(hub.quarantined, 1); // SDK may emit this during transport close.
  confirm(["a"]); await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.quarantined, 0); assert.equal(hub.recoveryMetrics.recovery_completed, 1);
  assert.equal(hub.attach("b", fixture().peer()), true);
});

test("recovery waits for other viewers and pending starts; failed reset retains quarantine without a retry loop", async () => {
  let now = 0; let resolveStart!: () => void; let recoveries = 0;
  const hub = new StreamHub({ start: async s => { if (s === "a") await new Promise<void>(resolve => { resolveStart = resolve; }); }, stop: async () => {}, disposeMedia: () => {}, recover: async () => { recoveries++; throw new Error("unconfirmed"); } }, () => now);
  const a = fixture().peer(), b = fixture().peer(); hub.attach("a", a); hub.detach("a", a); hub.attach("b", b);
  for (now = 3000; now <= 9000; now += 3000) hub.tick();
  assert.equal(recoveries, 0);
  hub.stopped("b"); hub.tick(); assert.equal(recoveries, 0);
  resolveStart(); await new Promise(resolve => setImmediate(resolve)); hub.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recoveries, 1); assert.equal(hub.quarantined, 1);
  for (now = 15000; now < 60000; now += 3000) hub.tick();
  assert.equal(recoveries, 1); assert.equal(hub.recoveryMetrics.recovery_failed, 1);
});

test("recovery waits while the control reports a command in flight and starts on a later idle tick (#229)", async () => {
  let now = 0; let idle = false; let recoveries = 0; let checks = 0;
  const hub = new StreamHub({ start: async () => {}, stop: async () => {}, disposeMedia: () => {}, idle: () => { checks++; return idle; }, recover: async () => { recoveries++; return new Promise(() => {}); } }, () => now);
  const a = fixture().peer(); hub.attach("a", a); hub.detach("a", a);
  await new Promise(resolve => setImmediate(resolve));
  now = 3000; hub.tick(); assert.equal(hub.recoveryDue, false);
  for (now = 6000; now <= 30_000; now += 3000) hub.tick();
  assert.ok(checks > 0); assert.equal(recoveries, 0); assert.equal(hub.recoveringStation, false);
  assert.equal(hub.recoveryMetrics.recovery_attempts, 0); assert.equal(hub.quarantined, 1);
  assert.equal(hub.recoveryDue, true);
  idle = true; hub.tick();
  assert.equal(recoveries, 1); assert.equal(hub.recoveringStation, true); assert.equal(hub.recoveryMetrics.recovery_attempts, 1);
  assert.equal(hub.recoveryDue, false);
});

test("phase and station recovery are readable and reading them changes no session", async () => {
  let now = 0; let confirm!: (serials: string[]) => void; const stops: string[] = [];
  const hub = new StreamHub({ start: async () => {}, stop: async s => { stops.push(s); }, disposeMedia: () => {}, recover: async () => new Promise(resolve => { confirm = resolve; }) }, () => now);
  const p = fixture().peer();
  assert.equal(hub.phase("a"), undefined); assert.equal(hub.recoveringStation, false);
  hub.attach("a", p); assert.equal(hub.phase("a"), "starting");
  hub.frame("a", Buffer.from("frame")); assert.equal(hub.phase("a"), "playing"); assert.equal(hub.phase("b"), undefined);
  assert.equal(hub.active, 1); assert.equal(p.frames.length, 1); assert.deepEqual(stops, []);
  hub.detach("a", p); assert.equal(hub.phase("a"), "stopping");
  await new Promise(resolve => setImmediate(resolve));
  for (now = 3000; now <= 9000; now += 3000) hub.tick();
  assert.equal(hub.recoveringStation, true); assert.equal(hub.phase("a"), "stopping");
  confirm(["a"]); await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.recoveringStation, false); assert.equal(hub.phase("a"), undefined);
});

test("mediaTick drives WebRTC viewers without JPEG frames and ignores JPEG-only cameras", () => {
  let now = 0;
  const events: string[] = [];
  const hub = new StreamHub({
    start: async () => {},
    stop: async () => {},
    disposeMedia: () => {},
    onJpegDemand: s => events.push(`demand:${s}`),
    onJpegIdle: s => events.push(`idle:${s}`),
  }, () => now);
  let ticks = 0, closed = "";
  const webrtcPeer = {
    needsJpeg: false,
    bufferedAmount: 0,
    send: () => { throw new Error("should not send binary JPEG during mediaTick"); },
    sendTick: () => { ticks++; },
    close: (_c: number, reason: string) => { closed = reason; },
  };
  assert.equal(hub.attach("cam", webrtcPeer), true);
  assert.equal(hub.needsJpeg("cam"), false);
  now = 1000;
  hub.mediaTick("cam");
  assert.equal(hub.phase("cam"), "playing");
  assert.equal(ticks, 1);
  now = 2000;
  assert.equal(hub.ack("cam", webrtcPeer), true);
  // Stall of mediaTick ends the camera after 10 s (before viewer's 12 s deadline).
  now = 11_000;
  hub.tick();
  assert.equal(closed, "Viewing time limit or stalled camera");
  hub.stopped("cam");

  // JPEG-only camera: mediaTick must NOT mark it playing or refresh lastFrame.
  const jpegPeer = { bufferedAmount: 0, send: () => {}, close: () => {} };
  const jpegPeer2 = { bufferedAmount: 0, send: () => {}, close: (_c: number, reason: string) => { closed = reason; } };
  closed = "";
  now = 20_000;
  assert.equal(hub.attach("cam", jpegPeer), true);
  assert.equal(hub.needsJpeg("cam"), true);
  now = 35_000;
  hub.mediaTick("cam");
  assert.equal(hub.phase("cam"), "starting");
  assert.equal(hub.attach("cam", jpegPeer2), true);
  now = 40_000;
  hub.tick();
  assert.equal(closed, "Viewing time limit or stalled camera");
  hub.stopped("cam");
  assert.deepEqual(events, ["demand:cam"]);
});

test("onJpegDemand, onJpegIdle and requestJpeg preserve deadlines across fallback and late JPEG viewers", () => {
  let now = 0;
  const events: string[] = [];
  const hub = new StreamHub({
    start: async () => {},
    stop: async () => {},
    disposeMedia: () => {},
    onJpegDemand: s => events.push(`demand:${s}`),
    onJpegIdle: s => events.push(`idle:${s}`),
  }, () => now);
  let webrtc = true, ticks = 0;
  const frames: Buffer[] = [];
  const peer = {
    get needsJpeg() { return !webrtc; },
    bufferedAmount: 0,
    send: (frame: Buffer) => { frames.push(frame); },
    sendTick: () => { ticks++; },
    close: () => {},
  };
  assert.equal(hub.attach("cam", peer), true);
  now = 14_000;
  hub.mediaTick("cam");
  assert.equal(ticks, 1);
  // Downgrade with no pending JPEG payload: clears outstanding without extending the 20 s deadline.
  webrtc = false;
  hub.requestJpeg("cam", peer, false);
  assert.deepEqual(events, ["demand:cam"]);
  assert.equal(hub.remaining("cam", peer), 6_000);
  // Premature ack before a JPEG frame arrives is rejected.
  assert.equal(hub.ack("cam", peer), false);
  // First lazily decoded JPEG arrives and can now be acknowledged.
  hub.frame("cam", Buffer.from("lazy-jpeg"));
  assert.equal(frames.length, 1);
  assert.equal(hub.ack("cam", peer), true);
  assert.equal(hub.remaining("cam", peer), 10_000);
  hub.detach("cam", peer);
  hub.stopped("cam");

  // Mixed viewers: JPEG peer joins WebRTC peer -> demand, then detaches -> idle.
  events.length = 0;
  webrtc = true;
  const webrtcOnly = { needsJpeg: false, bufferedAmount: 0, send: () => {}, sendTick: () => {}, close: () => {} };
  const jpegJoiner = { bufferedAmount: 0, send: () => {}, close: () => {} };
  hub.attach("cam", webrtcOnly);
  hub.attach("cam", jpegJoiner);
  assert.equal(hub.needsJpeg("cam"), true);
  hub.detach("cam", jpegJoiner);
  assert.equal(hub.needsJpeg("cam"), false);
  assert.deepEqual(events, ["demand:cam", "idle:cam"]);
  hub.detach("cam", webrtcOnly);
  hub.stopped("cam");
});
