export class RecordingError extends Error {
  constructor(
    readonly code:
      | 'live_busy'
      | 'live_stopping'
      | 'recording_busy'
      | 'recording_unavailable'
      | 'recording_storage_unavailable'
      | 'recording_expired'
      | 'history_incomplete'
      | 'thumbnail_unavailable'
      | 'capability_unavailable'
      | 'recording_delete_failed',
    readonly status: number,
  ) {
    super(code);
  }
}
const stationStatus = {
  invalid_mode: 400,
  station_unavailable: 503,
  station_unreachable: 503,
  station_busy: 409,
  station_superseded: 409,
  station_rejected: 503,
  station_unconfirmed: 503,
} as const;
/**
 * A guard mode change refused or failed (#349). `station_unreachable`,
 * `station_busy`, `station_unavailable` and `invalid_mode` sent nothing.
 * `station_rejected` follows a send. `station_unconfirmed` follows a send or
 * an unclassified failure, which leaves the send open. A `station_superseded`
 * change may have been sent before a newer one replaced it.
 */
export class StationError extends Error {
  constructor(
    readonly code: keyof typeof stationStatus,
    readonly status: number = stationStatus[code],
  ) {
    super(code);
  }
}
const snapshotStatus = {
  capability_unavailable: 503,
  not_connected: 503,
  recording_busy: 409,
  live_stopping: 409,
  station_limit: 409,
  camera_busy: 409,
  refresh_timeout: 504,
  refresh_failed: 502,
} as const;
export class SnapshotError extends Error {
  constructor(
    readonly code: keyof typeof snapshotStatus,
    readonly status: number = snapshotStatus[code],
  ) {
    super(code);
  }
}
const presetStatus = {
  invalid_preset: 400,
  capability_unavailable: 503,
  not_connected: 503,
  preset_not_sent: 503,
  station_busy: 409,
  preset_rejected: 502,
  preset_unconfirmed: 504,
} as const;
/** A preset move refused before the send, or after it without HomeBase acceptance (#229). */
export class PresetError extends Error {
  constructor(
    readonly code: keyof typeof presetStatus,
    readonly status: number = presetStatus[code],
  ) {
    super(code);
  }
}
const panTiltStatus = {
  invalid_direction: 400,
  capability_unavailable: 503,
  not_connected: 503,
  pan_tilt_not_sent: 503,
  station_busy: 409,
  pan_tilt_rejected: 502,
  pan_tilt_unconfirmed: 504,
} as const;
/** A pan or tilt step refused before the send, or after it without HomeBase acceptance (#430). */
export class PanTiltError extends Error {
  constructor(
    readonly code: keyof typeof panTiltStatus,
    readonly status: number = panTiltStatus[code],
  ) {
    super(code);
  }
}
const lightStatus = {
  invalid_light: 400,
  capability_unavailable: 503,
  not_connected: 503,
  light_not_sent: 503,
  station_busy: 409,
  light_rejected: 502,
  light_unconfirmed: 504,
} as const;
/** A floodlight command refused before the send, or after it without HomeBase acceptance (#360). */
export class LightError extends Error {
  constructor(
    readonly code: keyof typeof lightStatus,
    readonly status: number = lightStatus[code],
  ) {
    super(code);
  }
}
/**
 * A talkback start refused before the session started, or a session the
 * library did not confirm (#434). The code becomes the reason of the talkback
 * WebSocket's close.
 */
export class TalkbackError extends Error {
  constructor(
    readonly code:
      | 'capability_unavailable'
      | 'not_connected'
      | 'live_not_running'
      | 'talkback_busy'
      | 'station_busy'
      | 'talkback_not_started'
      | 'talkback_rejected'
      | 'talkback_unconfirmed',
  ) {
    super(code);
  }
}
const enableStatus = {
  invalid_enabled: 400,
  capability_unavailable: 503,
  not_connected: 503,
  enable_not_sent: 503,
  station_busy: 409,
  enable_rejected: 502,
  enable_unconfirmed: 504,
} as const;
/** A camera switch command refused before the send, or after it without acceptance (#396). */
export class EnableError extends Error {
  constructor(
    readonly code: keyof typeof enableStatus,
    readonly status: number = enableStatus[code],
  ) {
    super(code);
  }
}
const settingStatus = {
  invalid_request: 400,
  invalid_setting: 400,
  not_found: 404,
  unknown_device: 404,
  station_busy: 409,
  setting_rejected: 502,
  setting_failed: 502,
  not_connected: 503,
  device_disconnected: 503,
  authentication_required: 503,
  unsupported_setting: 503,
  cancelled: 503,
  device_request_timeout: 504,
} as const;
/** Only these codes cross the settings endpoint. Never forward a client error message. */
export class SettingError extends Error {
  readonly status: number;
  constructor(readonly code: keyof typeof settingStatus) {
    super(code);
    this.status = settingStatus[code];
  }
  static fromClient(code: unknown): SettingError {
    return new SettingError(typeof code === 'string' && Object.hasOwn(settingStatus, code)
      ? code as keyof typeof settingStatus : 'setting_failed');
  }
}
/**
 * The recognized guard modes, in the order the inventory offers
 * them. State reports them as `modes`, which never holds 6, because
 * integrations before 0.8.53 reject a state frame whose `modes` holds it.
 */
export const guardModes: readonly number[] = [0, 1, 2, 3, 4, 5, 47, 63];
/**
 * Modes a HomeBase accepts only when the client says so, reported as
 * `extra_modes`. 6 is Off, settable on a HomeBase with an admitted keypad (#275).
 */
export const extraGuardModes: readonly number[] = [6];
/**
 * The guard mode of a request. Anything else is invalid_mode. Whether this
 * HomeBase accepts the selected mode is checked later against its state.
 */
export function guardMode(value: unknown): number {
  if (typeof value !== 'number' || (!guardModes.includes(value) && !extraGuardModes.includes(value)))
    throw new StationError('invalid_mode', 400);
  return value;
}
/** The wire index 0..3 of a preset request. Anything else, also `'1'` or `'PRESET_1'`, is invalid_preset. */
export function presetIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3)
    throw new PresetError('invalid_preset');
  return value;
}
/** The step directions of a pan and tilt request (#430). */
export const panTiltDirections: readonly string[] = ['left', 'right', 'up', 'down'];
/** The direction of a pan and tilt request. Only these four strings, never `'LEFT'` or `1`, else invalid_direction. */
export function panTiltDirection(value: unknown): 'left' | 'right' | 'up' | 'down' {
  if (typeof value !== 'string' || !panTiltDirections.includes(value)) throw new PanTiltError('invalid_direction');
  return value as 'left' | 'right' | 'up' | 'down';
}
/** The value of a camera switch request. Only a JSON boolean, never `1`, `'on'` or `'true'`, else invalid_enabled. */
export function enabledValue(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new EnableError('invalid_enabled');
  return value;
}
/** The value of a light request. Only a JSON boolean, never `1`, `'on'` or `'true'`, else invalid_light. */
export function lightValue(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new LightError('invalid_light');
  return value;
}
