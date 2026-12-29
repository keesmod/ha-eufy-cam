import { isIPv4 } from 'node:net';
import type { Device, DeviceSetting, SettingValue } from '@keesmod/eufy-mega-client';
import { SettingError } from './errors.js';

const KEY = /^[a-z][a-z0-9_]{0,63}$/;
const OPTION = /^[a-z0-9][a-z0-9_]{0,63}$/;
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const clockTime = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
const option = (value: unknown): value is string => typeof value === 'string' && OPTION.test(value);

/** The client verifies the HomeBase's address. Accept only the three public
 * data fields from that session, never a URL, a getter or extra metadata. */
export function rtspEndpoint(raw: unknown): Device['rtspEndpoint'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Reflect.ownKeys(raw).length !== 3) return;
  const host: unknown = Object.getOwnPropertyDescriptor(raw, 'host')?.value;
  const port: unknown = Object.getOwnPropertyDescriptor(raw, 'port')?.value;
  const path: unknown = Object.getOwnPropertyDescriptor(raw, 'path')?.value;
  if (typeof host !== 'string' || !isIPv4(host) || !/^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(host) ||
      !integer(port) || port < 1 || port > 65535 || typeof path !== 'string' || !/^\/live[0-9]{0,3}$/.test(path)) return;
  return { host, port, path };
}

export function rtspEnabled(settings: readonly DeviceSetting[]): boolean {
  return settings.some(s => s.key === 'rtsp_stream' && s.type === 'switch' && s.writable === true && s.value === true);
}

/** Project only public fields. The client owns the model, route and reported options. */
function setting(row: Record<string, unknown>, key: string, connected: boolean): DeviceSetting | undefined {
  const { type, value } = row;
  if (typeof row.writable !== 'boolean') return;
  const writable = row.writable && connected;
  switch (type) {
    case 'switch':
      if (value === null || typeof value === 'boolean') return { key, type, writable, value };
      return;
    case 'time':
      if (value === null || clockTime(value)) return { key, type, writable, value };
      return;
    case 'number': {
      const { min, max, step } = row;
      if (integer(min) && integer(max) && min < max && step === 1 &&
          (value === null || (integer(value) && value >= min && value <= max)))
        return { key, type, writable, min, max, step, value };
      return;
    }
    case 'select': {
      const { options } = row;
      if (!Array.isArray(options) || !options.length || options.length > 64) return;
      const choices = new Set<string>();
      for (const choice of options) {
        if (!option(choice) || choices.has(choice)) return;
        choices.add(choice);
      }
      if (value === null || (typeof value === 'string' && choices.has(value)))
        return { key, type, writable, options: [...choices], value };
      return;
    }
    case 'sensor':
      // Storage readings are non-negative MiB.
      if (!row.writable && (value === null || (integer(value) && value >= 0))) return { key, type, writable: false, value };
  }
}

/** An ambiguous key grants neither an entity nor a command. Keep unrelated valid entries. */
export function settingFields(rows: unknown, connected: boolean): { settings?: DeviceSetting[] } {
  if (!Array.isArray(rows) || !rows.length || rows.length > 128) return {};
  const byKey = new Map<string, DeviceSetting | undefined>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const key: unknown = row.key;
    if (typeof key !== 'string' || !KEY.test(key)) continue;
    byKey.set(key, byKey.has(key) ? undefined : setting(row, key, connected));
  }
  const settings = [...byKey.values()].filter(item => item !== undefined);
  return settings.length ? { settings } : {};
}

/** The authenticated v1 command accepts exactly one identifier and one scalar. */
export function settingRequest(text: string): { key: string; value: SettingValue } {
  const input: unknown = JSON.parse(text);
  // Neither the key nor its value can contain a comma. A second comma also catches duplicate
  // members that JSON.parse would silently replace before validation.
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'key') || !Object.hasOwn(input, 'value') ||
      text.indexOf(',') !== text.lastIndexOf(',')) throw new SettingError('invalid_request');
  const { key, value } = input as Record<string, unknown>;
  if (typeof key !== 'string' || !KEY.test(key) ||
      !(typeof value === 'boolean' || integer(value) || option(value) || clockTime(value)))
    throw new SettingError('invalid_request');
  return { key, value };
}

/** Commands use the same validated inventory as the state frame, including parent-mode restrictions. */
export function checkSetting(settings: readonly DeviceSetting[] | undefined, key: string, value: SettingValue): void {
  const entry = settings?.find(item => item.key === key);
  if (!entry?.writable || entry.value === null) throw new SettingError('unsupported_setting');
  if (entry.type === 'switch' && typeof value === 'boolean') return;
  if (entry.type === 'time' && clockTime(value)) return;
  if (entry.type === 'number' && integer(value) && value >= entry.min && value <= entry.max) return;
  if (entry.type === 'select' && typeof value === 'string' && entry.options.includes(value)) return;
  throw new SettingError('invalid_setting');
}
