import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GopBuffer } from '../src/gop-buffer.js';

const nal = (start: number[], header: number, size = 16) => {
  const buf = Buffer.alloc(start.length + 1 + size, 0x11);
  Buffer.from(start).copy(buf, 0);
  buf[start.length] = header;
  return buf;
};

test('GopBuffer resets on H.264 SPS keyframes and replays current GOP', () => {
  const gop = new GopBuffer('h264');
  const kf1 = nal([0, 0, 0, 1], 0x67, 5000);
  const p1 = nal([0, 0, 0, 1], 0x41, 100);
  const kf2 = nal([0, 0, 0, 1], 0x67, 5000);
  const p2 = nal([0, 0, 1], 0x41, 200);
  gop.push(p1); // Ignored before first keyframe.
  assert.equal(gop.bytes, 0);
  gop.push(kf1);
  gop.push(p1);
  assert.equal(gop.bytes, kf1.length + p1.length);
  gop.push(kf2);
  gop.push(p2);
  assert.deepEqual(gop.drain(), [kf2, p2]);
  assert.equal(gop.bytes, 0);
});

test('GopBuffer preserves split SPS+PPS parameter sets across bare IDR keyframes', () => {
  const gop = new GopBuffer('h264');
  const sps = nal([0, 0, 0, 1], 0x67, 24);
  const pps = nal([0, 0, 0, 1], 0x68, 8);
  const idr1 = nal([0, 0, 0, 1], 0x65, 2000);
  const p1 = nal([0, 0, 0, 1], 0x41, 300);
  const idr2 = nal([0, 0, 0, 1], 0x65, 2500);
  gop.push(sps);
  gop.push(pps);
  gop.push(idr1);
  gop.push(p1);
  assert.deepEqual(gop.drain(), [sps, pps, idr1, p1]);
  // Standalone parameter sets survive drain(), so the very first bare IDR after drain() is kept.
  gop.push(idr2);
  assert.deepEqual(gop.drain(), [sps, pps, idr2]);
});

test('GopBuffer classifies small bundled keyframes as frames rather than standalone parameter sets', () => {
  const h264 = new GopBuffer('h264');
  const bundled1 = Buffer.concat([nal([0, 0, 0, 1], 0x67, 16), nal([0, 0, 0, 1], 0x68, 8), nal([0, 0, 0, 1], 0x65, 64)]);
  const bareIdr = nal([0, 0, 0, 1], 0x65, 80);
  h264.push(bundled1);
  assert.deepEqual(h264.drain(), [bundled1]);
  // A small bundled SPS+PPS+IDR must not be stored in params, so a later bare IDR cannot replay it.
  h264.push(bareIdr);
  assert.deepEqual(h264.drain(), []);

  // Standalone SPS followed by bundled PPS+IDR must clear incomplete params rather than replaying SPS alone.
  const splitBundled = new GopBuffer('h264');
  const sps = nal([0, 0, 0, 1], 0x67, 16);
  const ppsAndIdr = Buffer.concat([nal([0, 0, 0, 1], 0x68, 8), nal([0, 0, 0, 1], 0x65, 64)]);
  splitBundled.push(sps);
  splitBundled.push(ppsAndIdr);
  assert.deepEqual(splitBundled.drain(), [sps, ppsAndIdr]);
  splitBundled.push(bareIdr);
  assert.deepEqual(splitBundled.drain(), []);

  // HEVC small bundled VPS+SPS+PPS+IDR sets hasFrame=true so a following SPS-led keyframe resets the GOP.
  const hevc = new GopBuffer('hevc');
  const hevcBundled1 = Buffer.concat([nal([0, 0, 0, 1], 0x40, 16), nal([0, 0, 0, 1], 0x42, 16), nal([0, 0, 0, 1], 0x26, 64)]);
  const hevcSpsKey = Buffer.concat([nal([0, 0, 0, 1], 0x42, 16), nal([0, 0, 0, 1], 0x26, 64)]);
  hevc.push(hevcBundled1);
  hevc.push(hevcSpsKey);
  assert.deepEqual(hevc.drain(), [hevcSpsKey]);
});

test('GopBuffer handles HEVC VPS+SPS+PPS splits and leading AUD/SEI NALs', () => {
  const gop = new GopBuffer('hevc');
  const vps = nal([0, 0, 0, 1], 0x40, 20);
  const sps = nal([0, 0, 0, 1], 0x42, 30);
  const pps = nal([0, 0, 0, 1], 0x44, 10);
  const idr = nal([0, 0, 0, 1], 0x26, 2000); // HEVC IDR_W_RADL (type 19 -> 19<<1 = 0x26)
  const delta = nal([0, 0, 0, 1], 0x02, 400);
  gop.push(vps);
  gop.push(sps);
  gop.push(pps);
  gop.push(idr);
  gop.push(delta);
  assert.deepEqual(gop.drain(), [vps, sps, pps, idr, delta]);

  // Leading AUD + SEI before H.264 SPS resets cleanly.
  const h264 = new GopBuffer('h264');
  const kf1 = nal([0, 0, 0, 1], 0x67, 5000);
  const audAndSps = Buffer.concat([
    Buffer.from([0, 0, 0, 1, 0x09, 0x10]),
    Buffer.from([0, 0, 0, 1, 0x06, 0x05, 0x01, 0x00]),
    nal([0, 0, 0, 1], 0x67, 5000),
  ]);
  h264.push(kf1);
  h264.push(audAndSps);
  assert.deepEqual(h264.drain(), [audAndSps]);
});

test('GopBuffer drops oversized GOPs and recovers at the next keyframe', () => {
  const gop = new GopBuffer('h264', 1024);
  const kf1 = nal([0, 0, 0, 1], 0x67, 600);
  const p1 = nal([0, 0, 0, 1], 0x41, 600);
  const p2 = nal([0, 0, 0, 1], 0x41, 100);
  const kf2 = nal([0, 0, 0, 1], 0x67, 400);
  gop.push(kf1);
  gop.push(p1); // Exceeds 1024 bytes -> drops GOP.
  assert.equal(gop.bytes, 0);
  gop.push(p2); // Ignored until next keyframe.
  assert.equal(gop.bytes, 0);
  gop.push(kf2);
  assert.deepEqual(gop.drain(), [kf2]);
});
