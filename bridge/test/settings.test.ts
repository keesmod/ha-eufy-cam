import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rtspEndpoint, settingFields } from '../src/settings.js';

const motion = { key: 'motion_detection', type: 'switch', writable: true, value: true };
const length = { key: 'recording_clip_length', type: 'number', writable: true, min: 5, max: 120, step: 1, value: 60 };
const format = { key: 'time_format', type: 'select', writable: true, options: ['12h', '24h'], value: '24h' };
const storage = { key: 'storage_total', type: 'sensor', writable: false, value: 1024 };

test('RTSP readout accepts only a private IPv4 literal, a port and a local live path (#563)', () => {
  const endpoint = { host: '10.23.42.7', port: 8554, path: '/live2' };
  for (const address of [
    endpoint,
    { host: '172.16.0.1', port: 1, path: '/live' },
    { host: '172.31.255.254', port: 65535, path: '/live999' },
    { host: '192.168.244.8', port: 554, path: '/live0' },
  ]) {
    const result = rtspEndpoint(address);
    assert.deepEqual(result, address);
    assert.notEqual(result, address);
  }
  for (const input of [
    undefined, null, [], {}, endpoint.host, { ...endpoint, extra: 'PRIVATE' }, { ...endpoint, [Symbol()]: 'PRIVATE' },
    { ...endpoint, get host() { throw new Error('PRIVATE'); } }, Object.create(endpoint),
    ...[undefined, null, 123, '127.0.0.1', '172.15.255.254', '172.32.0.1', '192.169.0.1', '203.0.113.1',
      '169.254.1.1', '10.01.2.3', '10.1', '10.1.2.256', '10.1.2.3 ', 'host.test', '::1', '::ffff:10.1.2.3',
      '10.1.2.3:554', '@10.1.2.3', '10.1.2.3\n'].map(host => ({ ...endpoint, host })),
    ...[undefined, '554', false, null, 0, -1, 0.5, 65536, Infinity, NaN].map(port => ({ ...endpoint, port })),
    ...[undefined, 1, '', 'live', '//live', '/Live', '/live1234', '/live-', '/live2/', '/live1?x', '/live#x',
      '/live/../x', '/live%31', '/live1\n'].map(path => ({ ...endpoint, path })),
  ]) assert.equal(rtspEndpoint(input), undefined);
});

test('settings expose only typed public fields and independent copies of select options (#563)', () => {
  const rows = [motion, length, format, storage];
  const input = rows.map(row => ({ ...row, private: 'PRIVATE', toJSON: () => 'PRIVATE' }));
  const fields = settingFields(input, true);
  assert.deepEqual(fields, { settings: rows });
  assert.doesNotMatch(JSON.stringify(fields), /PRIVATE/);
  assert.notEqual((fields.settings![2] as typeof format).options, format.options);
  const unknown = rows.map(item => ({ ...item, value: null }));
  assert.deepEqual(settingFields(unknown, true), { settings: unknown });
  assert.deepEqual(settingFields(rows, false), { settings: rows.map(item => ({ ...item, writable: false })) });
});

test('malformed or ambiguous settings grant nothing and leave valid neighbours intact (#563)', () => {
  const invalid = [
    null, undefined, true, 'raw', [], {}, { ...motion, key: '1a' }, { ...motion, key: 'raw.property' },
    { ...motion, key: 'a'.repeat(65) }, { ...motion, type: 'text' }, { ...motion, value: 1 },
    { ...motion, writable: 'true' }, { ...motion, value: undefined }, { ...motion, writable: undefined },
    { ...length, min: 121, value: null }, { ...length, min: 120, value: 120 },
    { ...length, min: Infinity }, { ...length, max: 2 ** 53 },
    { ...length, step: 2 }, { ...length, step: 0 }, { ...length, value: '60' }, { ...length, value: 7.5 },
    { ...length, value: 4 }, { ...length, value: 121 }, { ...format, value: 'other' },
    { ...format, value: 0 }, { ...format, options: '24h' }, { ...format, options: [], value: null },
    { ...format, options: ['24h', '24h'] }, { ...format, options: ['24h', 'PRIVATE NAME'] },
    { ...format, options: ['24h', 'https://private'] }, { ...format, options: ['24h', 'a'.repeat(65)] },
    { ...format, options: ['24h', ...Array.from({ length: 64 }, (_, i) => String(i))] },
    { ...storage, value: Number.NaN }, { ...storage, value: -1 }, { ...storage, value: true }, { ...storage, writable: true },
  ];
  const other = { ...motion, key: 'microphone' };
  for (const bad of invalid) assert.deepEqual(settingFields([bad, other], true), { settings: [other] });
  assert.deepEqual(settingFields([motion, other, { ...motion, value: false }], true), { settings: [other] });
  for (const empty of [null, {}, false, undefined, []]) assert.deepEqual(settingFields(empty, true), {});
});

test('settings enforce the wire limits without silently accepting a prefix (#563)', () => {
  const rows = Array.from({ length: 128 }, (_, i) => ({ ...motion, key: 'k' + String(i).padStart(63, '0') }));
  assert.deepEqual(settingFields(rows, true), { settings: rows });
  assert.deepEqual(settingFields([...rows, motion], true), {});
  const options = Array.from({ length: 64 }, (_, i) => String(i).padStart(64, '0'));
  const select = { ...format, options, value: options.at(-1) };
  assert.deepEqual(settingFields([select], true), { settings: [select] });
});
