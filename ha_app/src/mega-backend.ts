import type { DiagnosticEvent } from './diagnostics.js';
import { LiveAudioDiagnostics, type LiveAudioObservation } from './live-audio-diagnostics.js';
import { EventEmitter } from 'node:events';
import {
  EufyMegaClient,
  EufyError,
  type ClientOptions,
  type Device,
  type SettingValue,
  type DiscoveryIssue,
  type DiscoveryResult,
  type StationState,
  type Accessory,
  type AccessoryCategory,
  type AccessoryReading,
  type AccessoryState,
  type LiveStream,
  type LiveStartProgress,
  type AuthAnswer,
  type AuthState as MegaAuth,
} from '@keesmod/eufy-mega-client';
import { Storage } from './storage.js';
import { migrationInventory, verifyInventory, type MigrationInventory } from './migration.js';
import {
  DiscoveryDiagnostics,
  connectionAttempt as connectionStages,
  diagnosticCode,
  experimentalOwner,
  diagnosticModel,
  standalonePushReport,
  accessoryObservationReport,
  snapshotRefreshReport,
  homeBase2SwitchReports, type SwitchRefresh, type HomeBase2SwitchRow,
  lightReportsReport,
  type LightReportsReport,
  type SnapshotRefreshReport,
  keypadParametersReport,
  entrySensorParametersReport,
  KEYPAD_PARAMETER_ROWS,
  ENTRY_SENSOR_PARAMETER_ROWS,
  type AccessoryParameterReport,
  type AccessoryObservationReport,
  type RecordingQueryReport,
  type StandalonePushReport,
  type LiveMaxSecondsCamerasReport,
} from './discovery-diagnostics.js';
import { RecordingTranscoder } from './recording-media.js';
import { LIVE_AUDIO_ELD_LEAD_MS, LIVE_AUDIO_LEAD_MS, LIVE_MAX_BEHIND_MS, LIVE_PLAYOUT_DELAY_MS, LivePacing } from './camera-clock.js';
import { LiveAudioUnits, LiveEldAudio, type LiveEldOptions } from './live-eld-audio.js';
import { MegaRecordings } from './mega-recordings.js';
import { EnableError, LightError, PanTiltError, PresetError, RecordingError, SettingError, StationError, TalkbackError, enabledValue, extraGuardModes, guardMode, guardModes, lightValue, panTiltDirection, presetIndex } from './errors.js';
import { checkSetting, rtspEnabled, rtspEndpoint, settingFields } from './settings.js';
import type { LiveAdmission } from './streams.js';
import type {
  AccessoryInfo,
  AccessoryReadingInfo,
  Backend,
  BackendEnables,
  BackendLights,
  BackendPresets,
  BackendPanTilts,
  BackendTalkbacks,
  BackendStations,
  Credentials,
  LoginOptions,
  AuthState,
  CameraInfo,
  CameraCapabilities,
  LiveMedia,
  Picture,
  StationInfo,
} from './backend.js';

function capabilitiesEqual(a: CameraCapabilities | undefined, b: CameraCapabilities): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a) as (keyof CameraCapabilities)[];
  const bKeys = Object.keys(b) as (keyof CameraCapabilities)[];
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const x = a[key], y = b[key];
    if (x === y) continue;
    if (!x || !y || x.available !== y.available || x.status !== y.status || x.reason !== y.reason) return false;
  }
  return true;
}

/**
 * Parse EUFY_LIVE_MAX_STREAMS_PER_STATION, an integer from 1 to 4. Unset keeps
 * one live camera per HomeBase, the behaviour verified before client 0.13.0.
 */
export function liveStreamsPerStation(value?: string): number {
  if (value === undefined || value.trim() === '') return 1;
  const limit = /^[1-4]$/.test(value.trim()) ? Number(value.trim()) : 0;
  if (!limit) throw new Error('EUFY_LIVE_MAX_STREAMS_PER_STATION must be a whole number from 1 to 4');
  return limit;
}
/** The session cap for battery cameras and the default for every camera, 120 seconds. */
export const LIVE_BOUND_DEFAULT_MS = 120000;
/**
 * Parse EUFY_LIVE_MAX_SECONDS_MAINS, a whole number of seconds from 120 to 3600
 * for cameras the inventory reports without a battery value. Unset keeps 120.
 */
export function liveMaxSecondsMains(value?: string): number {
  if (value === undefined || value.trim() === '') return 120;
  const seconds = /^[1-9]\d{2,3}$/.test(value.trim()) ? Number(value.trim()) : 0;
  if (seconds < 120 || seconds > 3600)
    throw new Error('EUFY_LIVE_MAX_SECONDS_MAINS must be a whole number of seconds from 120 to 3600');
  return seconds;
}
/** At most this many cameras in EUFY_LIVE_MAX_SECONDS_CAMERAS, as many as the state frame carries (#381). */
export const LIVE_MAX_SECONDS_CAMERAS_LIMIT = 100;
/** A camera serial as the integration accepts it in the state frame. */
const CAMERA_SERIAL = /^[A-Za-z0-9_-]{1,64}$/;
const liveCamerasError = (reason: string) =>
  new Error(
    `EUFY_LIVE_MAX_SECONDS_CAMERAS must be a comma-separated list of SERIAL=SECONDS entries, such as T8214XXXXXXXXXXX=300, with a camera serial of letters, digits, _ or -, a whole number of seconds from 120 to 3600, each serial once and at most ${LIVE_MAX_SECONDS_CAMERAS_LIMIT} entries (${reason})`,
  );
/**
 * Parse EUFY_LIVE_MAX_SECONDS_CAMERAS, comma-separated SERIAL=SECONDS entries
 * such as T8214XXXXXXXXXXX=300 (#381). Each listed camera gets exactly its own
 * session cap, also when it reports a battery. Unset or blank lists none. An
 * error names the entry by position only, because serials are private.
 */
export function liveMaxSecondsCameras(value?: string): ReadonlyMap<string, number> {
  const cameras = new Map<string, number>();
  const text = value?.trim() ?? '';
  if (text === '') return cameras;
  const entries = text.split(',');
  if (entries.length > LIVE_MAX_SECONDS_CAMERAS_LIMIT) throw liveCamerasError(`more than ${LIVE_MAX_SECONDS_CAMERAS_LIMIT} entries`);
  entries.forEach((entry, index) => {
    const match = /^([^=\s]+)\s*=\s*([1-9]\d{2,3})$/.exec(entry.trim());
    const serial = match?.[1] ?? '';
    const seconds = match ? Number(match[2]) : 0;
    if (!CAMERA_SERIAL.test(serial) || seconds < 120 || seconds > 3600)
      throw liveCamerasError(`entry ${index + 1} is not SERIAL=SECONDS`);
    if (cameras.has(serial)) throw liveCamerasError(`entry ${index + 1} repeats a serial`);
    cameras.set(serial, seconds);
  });
  return cameras;
}
/**
 * The longest session any camera may get, in seconds: the mains bound or the
 * highest listed one (#381). The client accepts no start above it, and the
 * live evidence windows cover it.
 */
export function liveCeilingSeconds(mains: number, cameras: ReadonlyMap<string, number>): number {
  return Math.max(mains, ...cameras.values());
}
/** The startup line for the listed cameras, none without one. Counts only, never a serial (#381). */
export function liveMaxSecondsCamerasNotice(cameras: ReadonlyMap<string, number>): string | undefined {
  if (!cameras.size) return undefined;
  const count = cameras.size === 1 ? '1 listed camera has its own limit' : `${cameras.size} listed cameras have their own limit`;
  return `Eufy live bound: ${count} from live_max_seconds_cameras, up to ${Math.max(...cameras.values())} seconds, also with a battery value, see docs/USAGE.md`;
}
export function homeBase2Deletion(env: NodeJS.ProcessEnv, warn: (message: string) => void = console.warn): boolean {
  const value = env.EUFY_HOMEBASE2_DELETION;
  if (value === 'true') return true;
  if (value !== undefined && value !== 'false')
    warn('EUFY_HOMEBASE2_DELETION must be true or false. HomeBase 2 deletion is disabled.');
  return false;
}
/** Never infer permission to request recording keys from other options. */
export function homeBase2Playback(value?: string): boolean {
  const text = value?.trim() ?? '';
  if (text === '' || text === 'false') return false;
  if (text === 'true') return true;
  throw new Error('EUFY_HOMEBASE2_PLAYBACK must be true or false');
}
/**
 * Parse EUFY_EXPERIMENTAL_STANDALONE, true or false. Unset keeps it off. With it,
 * a standalone camera whose library profile allows it, T84A1, T8400, T8410, T8410C,
 * T8419, T8W11C and T8424 today, tries its own local session. The hardware status per model is in
 * docs/COMPATIBILITY.md. A standalone T84A1 also delivers
 * motion and person events from client 0.30.1, without a hardware result (#185).
 */
export function experimentalStandalone(value?: string): boolean {
  const text = value?.trim() ?? '';
  if (text === '' || text === 'false') return false;
  if (text === 'true') return true;
  throw new Error('EUFY_EXPERIMENTAL_STANDALONE must be true or false');
}
/**
 * Parse EUFY_STANDALONE_RECORDING_PROBE, true or false. Unset keeps it off. With
 * it and EUFY_EXPERIMENTAL_STANDALONE, the login discovery sends one read-only
 * recording query to each experimental standalone camera after its connection
 * and records how the camera answered (#178).
 */
export function standaloneRecordingProbe(value?: string): boolean {
  const text = value?.trim() ?? '';
  if (text === '' || text === 'false') return false;
  if (text === 'true') return true;
  throw new Error('EUFY_STANDALONE_RECORDING_PROBE must be true or false');
}
/** A range of local UDP ports, both ends included (#323). */
export interface LocalP2pPorts {
  first: number;
  last: number;
}
/**
 * Parse EUFY_LOCAL_P2P_PORTS, a range such as 40100-40109 of whole ports from
 * 1024 to 65535 with at least two ports. Unset keeps a port the system picks
 * for every P2P session. With it, every session binds a port of the range, so a
 * firewall or NAT between the bridge host and the HomeBase can let its answers
 * through (#323).
 */
export function localP2pPorts(value?: string): LocalP2pPorts | undefined {
  const text = value?.trim() ?? '';
  if (text === '') return undefined;
  const match = /^([1-9]\d{3,4})\s*-\s*([1-9]\d{3,4})$/.exec(text);
  const first = match ? Number(match[1]) : 0;
  const last = match ? Number(match[2]) : 0;
  if (first < 1024 || last > 65535 || first >= last)
    throw new Error('EUFY_LOCAL_P2P_PORTS must be a range of at least two ports from 1024 to 65535, such as 40100-40109');
  return { first, last };
}
/** The startup line for the local P2P ports option, none while it is off (#323). */
export function localP2pPortsNotice(ports: LocalP2pPorts | undefined): string | undefined {
  if (!ports) return undefined;
  return `Eufy local P2P ports: ${ports.first}-${ports.last}. Each HomeBase or camera session binds a free port of this range, so a firewall or NAT can let the HomeBase answer through, see docs/INSTALLATION.md`;
}
/** The startup line for the recording probe option, none while it is off (#178). */
export function recordingProbeNotice(probe: boolean, standalone: boolean): string | undefined {
  if (probe !== true) return undefined;
  return standalone === true
    ? 'Eufy standalone recording probe enabled: the login discovery sends one read-only recording query to each experimental standalone camera after its connection and logs the answer. Startup waits up to about 15 seconds plus the connection per camera, see docs/DISCOVERY_DIAGNOSTICS.md'
    : 'Eufy standalone recording probe enabled, but it has no effect without experimental standalone cameras, so nothing is probed. Turn on experimental_standalone (EUFY_EXPERIMENTAL_STANDALONE=true) as well';
}
function discoveryDetail(issue: DiscoveryIssue): string | undefined {
  if (issue.code !== 'unsupported_device') return undefined;
  // Revalidate even library-sanitized values at this logging boundary. These
  // bounds affect diagnostics only. Never stringify the issue or its identity.
  const model = diagnosticModel(issue.deviceModel);
  const type =
    typeof issue.deviceType === 'number' &&
    Number.isInteger(issue.deviceType) &&
    issue.deviceType >= 0 &&
    issue.deviceType <= 65535
      ? issue.deviceType
      : 'unavailable';
  return `device_model=${model} device_type=${type}`;
}
/** The cloud refused the session token, and the client ended that session (#417). */
const sessionRefused = (error: unknown): boolean =>
  error instanceof EufyError && error.code === 'authentication_required';
/** These discovery failures do not reject the credentials or the saved inventory. */
function temporaryDiscoveryFailure(error: unknown): error is EufyError {
  if (!(error instanceof EufyError)) return false;
  if (error.code !== 'http_error') return ['request_failed', 'request_timeout', 'devices_busy'].includes(error.code);
  const status = error.remoteCode ?? 0;
  return status === 408 || status === 429 || (status >= 500 && status < 600);
}
const authState = (state: MegaAuth): AuthState => {
  switch (state.state) {
    case 'connected':
      return { state: 'connected' };
    case 'captcha_required':
      return {
        state: 'captcha',
        captcha: state.image,
        captchaId: state.captchaId,
      };
    case 'verification_required':
      return { state: 'verify' };
    default:
      return { state: 'error' };
  }
};
/** The state frame carries at most this many accessories, like cameras and stations. */
const ACCESSORY_LIMIT = 100;
/** A client reading as the state frame carries it, null for anything malformed (#275). */
function readingInfo(reading: AccessoryReading<boolean> | null | undefined): AccessoryReadingInfo | null {
  if (!reading || typeof reading !== 'object') return null;
  const { value, source, observedAt, live } = reading;
  if (typeof value !== 'boolean' || !['p2p', 'push', 'cloud'].includes(source)) return null;
  if (typeof observedAt !== 'string' || observedAt.length > 64 || typeof live !== 'boolean') return null;
  return { value, source, observed_at: observedAt, live };
}
/** The readings each category has. Others are left out (#275). */
const categoryReadings = {
  entry_sensor: ['open', 'battery_low'],
  keypad: ['battery_low', 'charging'],
  chime: [],
} as const satisfies Record<AccessoryCategory, readonly ('open' | 'battery_low' | 'charging')[]>;
/** The state frame row of one accessory, from discovery and the client's last readings (#275). */
export function accessoryInfo(accessory: Accessory, state: AccessoryState | undefined): AccessoryInfo {
  const readings = state?.readings;
  const values = {
    open: readingInfo(readings?.open),
    battery_low: readingInfo(readings?.batteryLow),
    charging: readingInfo(readings?.charging),
  };
  return {
    serial: accessory.id,
    name: accessory.name,
    model: accessory.model,
    hardware: accessory.hardware ?? '',
    software: accessory.firmware ?? '',
    category: accessory.category,
    station: accessory.category === 'chime' ? null : accessory.stationId,
    // A category this bridge does not know gets no readings, and the integration drops its row.
    readings: Object.fromEntries(
      (Object.hasOwn(categoryReadings, accessory.category) ? categoryReadings[accessory.category] : []).map(
        (key) => [key, values[key]],
      ),
    ),
  };
}
/** Only discovery can change the kind, model or connection owner of a row. */
function sameDevice(known: Device | undefined, row: Device): boolean {
  return known !== undefined && known.kind === row.kind && known.stationId === row.stationId &&
    known.model === row.model && known.variant === row.variant;
}
function settingsSession(state?: StationState): boolean {
  return state?.connected === true && (state.commandEncryption === 'cipher' || state.commandEncryption === 'lan-derived');
}
/** An explicit camera shutdown blocks configuration, including its RTSP readout. */
function cameraActive(device: Device): boolean {
  return device.availability !== 'offline' && device.availability !== 'disabled' && device.enabled !== false;
}
/** The T8213 switch is granted by a local report on the current HomeBase 3 session. */
function reportedSwitch(device: Device): boolean {
  return device.kind === 'camera' && device.model === 'T8213';
}
/** Losing power evidence must not turn a previously disabled doorbell
 * into an editable one. The client will publish a fresh row on confirmation. */
function unverifiedDoorbell(device: Device): Device {
  return { ...device, enabled: null, rtspEndpoint: undefined, settings: settingFields(device.settings, false).settings };
}
function disconnectedStation(id: string): StationState {
  return {
    id, connected: false, guardMode: null, currentMode: null, alarm: false,
    alarmDelay: 0, armDelay: 0, commandEncryption: null,
  };
}
/** Only the original T8030 profile predates explicit guard mode grants. */
function legacyStation(device?: Device): boolean {
  return device?.model === 'T8030' && !('guardModeControl' in device);
}
/** One policy for both the state frame and a direct mode request (#554). */
function stationModes(device: Device, state?: StationState): Pick<StationInfo, 'modes' | 'extra_modes' | 'listed_modes_only'> {
  const available = state?.availableModes;
  if (!legacyStation(device)) {
    // Explicit control needs a positive grant and the station's own current
    // list. A failed refresh or a missing list never grants the legacy set.
    const control: unknown = 'guardModeControl' in device && device.guardModeControl;
    if (control !== true || state?.id !== device.id || state.connected !== true ||
        (state.commandEncryption !== 'lan-derived' && state.commandEncryption !== 'cipher') ||
        !Array.isArray(available))
      return { modes: [], extra_modes: [], listed_modes_only: true };
    return { modes: guardModes.filter((mode) => available.includes(mode)), extra_modes: [], listed_modes_only: true };
  }
  // Existing stations retain their standard modes and keypad-only Off (#275).
  return {
    modes: available?.length === 0 ? [] : [...guardModes],
    extra_modes: Array.isArray(available) ? extraGuardModes.filter((mode) => available.includes(mode)) : [],
  };
}
class MegaStations implements BackendStations {
  readonly metrics = { commands: 0, accepted: 0, failed: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    private telemetryConnected: () => boolean,
    private devices: () => Device[],
    private states: Map<string, StationState>,
    private storeState: (state: StationState) => void,
    private settings: (device: Device) => Pick<StationInfo, 'settings'>,
    private changed: () => void,
  ) {}
  inventory(): StationInfo[] {
    const connected = this.telemetryConnected();
    const writable = this.client()?.connected === true;
    return this.devices()
      .filter((d) => d.kind === 'station')
      .map((device) => {
        const state = this.states.get(device.id);
        return {
          serial: device.id,
          name: device.name,
          model: device.model,
          hardware: device.hardware ?? '',
          software: device.firmware ?? '',
          connected: connected && !!state?.connected,
          guard_mode: state?.guardMode ?? null,
          current_mode: state?.currentMode ?? null,
          alarm: state?.alarm ?? false,
          alarm_delay: state?.alarmDelay ?? 0,
          arm_delay: state?.armDelay ?? 0,
          ...stationModes(device, writable || legacyStation(device) ? state : undefined),
          mode_names: { ...device.guardModeNames },
          ...this.settings(device),
        };
      });
  }
  async setMode(serial: string, value: unknown): Promise<void> {
    const mode = guardMode(value);
    const client = this.client();
    const device = this.devices().find((d) => d.kind === 'station' && d.id === serial);
    if (!client?.connected || !device)
      throw new StationError('station_unavailable');
    const { modes, extra_modes } = stationModes(device, this.states.get(serial));
    if (!modes.includes(mode) && !extra_modes.includes(mode))
      throw new StationError('invalid_mode', 400);
    this.metrics.commands++;
    try {
      const result = await client.setGuardMode(serial, mode, AbortSignal.timeout(GUARD_MODE_TIMEOUT_MS));
      if (!result.confirmed) throw new StationError('station_unconfirmed');
      if (result.state?.id !== serial) {
        this.storeState(disconnectedStation(serial));
        throw new StationError('station_unconfirmed');
      }
      this.storeState(result.state);
      this.metrics.accepted++;
    } catch (error) {
      this.metrics.failed++;
      throw error instanceof StationError ? error : new StationError(stationCode(error, client.connected));
    } finally {
      this.changed();
    }
  }
  close(): void {
    this.states.clear();
  }
}
/**
 * The bridge's bound for a guard mode change (#349). The client bounds the
 * change itself at 45 seconds, one reconnect included, so its own result
 * arrives first. The integration waits 62 seconds for the answer.
 */
const GUARD_MODE_TIMEOUT_MS = 50_000;
/**
 * The fixed bridge code for a failed guard mode change (#349). Only
 * guard_mode_rejected and guard_mode_unconfirmed follow a send, and a replaced
 * change may have been sent before. Every other library code is raised before
 * the send, so nothing changed.
 */
function stationCode(error: unknown, connected: boolean): StationError['code'] {
  // An error the library did not classify leaves open whether the command was sent.
  if (!(error instanceof EufyError)) return 'station_unconfirmed';
  switch (error.code) {
    case 'guard_mode_unconfirmed':
      return 'station_unconfirmed';
    case 'guard_mode_rejected':
      return 'station_rejected';
    case 'guard_mode_superseded':
      return 'station_superseded';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    // The owner's session can expire while a locally connected station waits
    // to send. Only a pre-dispatch refusal can become "nothing was sent".
    case 'invalid_guard_mode':
      return connected ? 'invalid_mode' : 'station_unavailable';
    case 'authentication_required':
    case 'unknown_station':
    case 'operation_outside_hardware_scope':
      return 'station_unavailable';
    default:
      return 'station_unreachable';
  }
}
/**
 * The fixed bridge code for a failed preset move (#229). Only preset_rejected
 * and preset_unconfirmed can follow a send. Every other library code is raised
 * before it, so nothing moved.
 */
function presetCode(error: unknown): PresetError['code'] {
  // An error the library did not classify leaves open whether the move was sent.
  if (!(error instanceof EufyError)) return 'preset_unconfirmed';
  switch (error.code) {
    case 'preset_move_unconfirmed':
      return 'preset_unconfirmed';
    case 'preset_move_rejected':
      return 'preset_rejected';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    case 'operation_outside_hardware_scope':
    case 'camera_media_unverified':
    case 'unknown_camera':
      return 'capability_unavailable';
    case 'invalid_preset':
      return 'invalid_preset';
    default:
      return 'preset_not_sent';
  }
}
/**
 * Preset moves (#229). The library owns admission, the busy rule, the single
 * send and its 40-second result bound. The bridge refuses a camera without an
 * available presets capability before the client and never retries or queues a
 * move. A result is HomeBase acceptance, not move completion.
 */
class MegaPresets implements BackendPresets {
  /** Requests that reached the client, then their outcome. Numbers only. */
  readonly metrics = { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    /** True only for a known camera whose last presets capability is available. */
    private admitted: (serial: string) => boolean,
    private changed: () => void,
  ) {}
  async move(serial: string, preset: unknown): Promise<void> {
    const index = presetIndex(preset);
    const client = this.client();
    if (!client?.connected) throw new PresetError('not_connected');
    if (!this.admitted(serial)) throw new PresetError('capability_unavailable');
    this.metrics.commands++;
    try {
      // Room for a connect before the client's own 40-second bound. An abort
      // after the send still ends unconfirmed in the client.
      await client.moveToPreset(serial, index, AbortSignal.timeout(50000));
      this.metrics.accepted++;
    } catch (error) {
      const code = presetCode(error);
      if (code === 'preset_rejected') this.metrics.rejected++;
      else if (code === 'preset_unconfirmed') this.metrics.unconfirmed++;
      else this.metrics.refused++;
      throw new PresetError(code);
    } finally {
      this.changed();
    }
  }
}

/**
 * The fixed bridge code for a failed pan or tilt step (#430). Only
 * pan_tilt_rejected and pan_tilt_unconfirmed can follow a send. Every other
 * library code is raised before it, so nothing turned.
 */
function panTiltCode(error: unknown): PanTiltError['code'] {
  // An error the library did not classify leaves open whether the step was sent.
  if (!(error instanceof EufyError)) return 'pan_tilt_unconfirmed';
  switch (error.code) {
    case 'pan_tilt_step_unconfirmed':
      return 'pan_tilt_unconfirmed';
    case 'pan_tilt_step_rejected':
      return 'pan_tilt_rejected';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    case 'operation_outside_hardware_scope':
    case 'camera_media_unverified':
    case 'unknown_camera':
      return 'capability_unavailable';
    case 'invalid_pan_tilt_direction':
      return 'invalid_direction';
    default:
      return 'pan_tilt_not_sent';
  }
}
/**
 * Pan and tilt steps (#430), under the rules of preset moves. The library owns
 * admission, the busy rule, the single send and its 40-second result bound. It
 * also lets a step join the camera's own live view on the primary session. The
 * bridge refuses a camera without an available panTilt capability before the
 * client and never retries or queues a step. A result is acceptance by the
 * HomeBase or a standalone camera, not step completion.
 */
class MegaPanTilts implements BackendPanTilts {
  /** Requests that reached the client, then their outcome. Numbers only. */
  readonly metrics = { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    /** True only for a known camera whose last panTilt capability is available. */
    private admitted: (serial: string) => boolean,
    private changed: () => void,
  ) {}
  async step(serial: string, direction: unknown): Promise<void> {
    const value = panTiltDirection(direction);
    const client = this.client();
    if (!client?.connected) throw new PanTiltError('not_connected');
    if (!this.admitted(serial)) throw new PanTiltError('capability_unavailable');
    this.metrics.commands++;
    try {
      // Room for a connect before the client's own 40-second bound. An abort
      // after the send still ends unconfirmed in the client.
      await client.panTiltStep(serial, value, AbortSignal.timeout(50000));
      this.metrics.accepted++;
    } catch (error) {
      const code = panTiltCode(error);
      if (code === 'pan_tilt_rejected') this.metrics.rejected++;
      else if (code === 'pan_tilt_unconfirmed') this.metrics.unconfirmed++;
      else this.metrics.refused++;
      throw new PanTiltError(code);
    } finally {
      this.changed();
    }
  }
}

/** The fixed bridge code for a talkback start that failed (#434). */
function talkbackCode(error: unknown): TalkbackError['code'] {
  // An error the library did not classify leaves open whether the start was sent.
  if (!(error instanceof EufyError)) return 'talkback_unconfirmed';
  switch (error.code) {
    case 'talkback_start_unconfirmed':
      return 'talkback_unconfirmed';
    case 'talkback_start_rejected':
      return 'talkback_rejected';
    case 'live_not_running':
      return 'live_not_running';
    case 'talkback_busy':
      return 'talkback_busy';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    case 'operation_outside_hardware_scope':
    case 'camera_media_unverified':
    case 'unknown_camera':
      return 'capability_unavailable';
    default:
      return 'talkback_not_started';
  }
}
/**
 * Talkback (#434). The library owns admission, the live stream rule, the one
 * session per stream and the start and stop bounds. The bridge refuses a
 * camera without an available talkback capability before the client, starts
 * once and never retries. It counts the frames it hands the library.
 */
class MegaTalkbacks implements BackendTalkbacks {
  /** Starts that reached the client, their outcome, and frames sent. Numbers only. */
  readonly metrics = { sessions: 0, started: 0, rejected: 0, unconfirmed: 0, refused: 0, frames: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    /** True only for a known camera whose last talkback capability is available. */
    private admitted: (serial: string) => boolean,
    private changed: () => void,
  ) {}
  async start(serial: string): Promise<import('./talkback.js').TalkbackTarget> {
    const client = this.client();
    if (!client?.connected) throw new TalkbackError('not_connected');
    if (!this.admitted(serial)) throw new TalkbackError('capability_unavailable');
    this.metrics.sessions++;
    try {
      // Room for the client's own 10-second start bound.
      const session = await client.startTalkback(serial, AbortSignal.timeout(20000));
      this.metrics.started++;
      return {
        write: (frame: Buffer) => {
          const sent = session.write(frame);
          if (sent) this.metrics.frames++;
          return sent;
        },
        stop: () => session.stop(),
        ended: session.ended,
      };
    } catch (error) {
      const code = talkbackCode(error);
      if (code === 'talkback_rejected') this.metrics.rejected++;
      else if (code === 'talkback_unconfirmed') this.metrics.unconfirmed++;
      else this.metrics.refused++;
      throw new TalkbackError(code);
    } finally {
      this.changed();
    }
  }
}

/**
 * The fixed bridge code for a failed floodlight command (#360). Only
 * light_rejected and light_unconfirmed can follow a send. Every other library
 * code is raised before it, so nothing switched.
 */
function lightCode(error: unknown): LightError['code'] {
  // An error the library did not classify leaves open whether the command was sent.
  if (!(error instanceof EufyError)) return 'light_unconfirmed';
  switch (error.code) {
    case 'light_switch_unconfirmed':
      return 'light_unconfirmed';
    case 'light_switch_rejected':
      return 'light_rejected';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    case 'operation_outside_hardware_scope':
    case 'camera_media_unverified':
    case 'unknown_camera':
      return 'capability_unavailable';
    case 'invalid_light_value':
      return 'invalid_light';
    default:
      return 'light_not_sent';
  }
}
/**
 * Floodlight commands (#360). The library owns admission, the busy rule, the
 * single send and its 40-second result bound. The bridge refuses a camera
 * without an available light capability before the client and never retries or
 * queues a command. A result is HomeBase acceptance, not the light's state.
 * The state is the client's `Device.light` (#388), which an accepted command
 * sets and an unconfirmed one makes unknown.
 */
class MegaLights implements BackendLights {
  /** Requests that reached the client, then their outcome. Numbers only. */
  readonly metrics = { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    /** True only for a known camera whose last light capability is available. */
    private admitted: (serial: string) => boolean,
    private changed: () => void,
  ) {}
  async set(serial: string, on: unknown): Promise<void> {
    const value = lightValue(on);
    const client = this.client();
    if (!client?.connected) throw new LightError('not_connected');
    if (!this.admitted(serial)) throw new LightError('capability_unavailable');
    this.metrics.commands++;
    try {
      // Room for a connect before the client's own 40-second bound. An abort
      // after the send still ends unconfirmed in the client.
      await client.setLight(serial, value, AbortSignal.timeout(50000));
      this.metrics.accepted++;
    } catch (error) {
      const code = lightCode(error);
      if (code === 'light_rejected') this.metrics.rejected++;
      else if (code === 'light_unconfirmed') this.metrics.unconfirmed++;
      else this.metrics.refused++;
      throw new LightError(code);
    } finally {
      this.changed();
    }
  }
}

/**
 * The fixed bridge code for a failed camera switch command (#396). Only
 * enable_rejected and enable_unconfirmed can follow a send. Every other library
 * code is raised before it, so nothing switched.
 */
function enableCode(error: unknown): EnableError['code'] {
  // An error the library did not classify leaves open whether the command was sent.
  if (!(error instanceof EufyError)) return 'enable_unconfirmed';
  switch (error.code) {
    case 'enable_switch_unconfirmed':
      return 'enable_unconfirmed';
    case 'enable_switch_rejected':
      return 'enable_rejected';
    case 'station_busy':
    case 'connection_busy':
      return 'station_busy';
    case 'operation_outside_hardware_scope':
    case 'camera_media_unverified':
    case 'unknown_camera':
      return 'capability_unavailable';
    case 'invalid_enable_value':
      return 'invalid_enabled';
    default:
      return 'enable_not_sent';
  }
}
/**
 * Camera switch commands (#396), under the floodlight rules. The library owns
 * admission, the busy rule, the single send and its 40-second result bound.
 * The bridge refuses a camera without an available enable capability before
 * the client and never retries or queues a command. A result is acceptance,
 * not the camera's state. The state is the client's `Device.enabled`, which an
 * accepted command sets and an unconfirmed one makes unknown.
 */
class MegaEnables implements BackendEnables {
  /** Requests that reached the client, then their outcome. Numbers only. */
  readonly metrics = { commands: 0, accepted: 0, rejected: 0, unconfirmed: 0, refused: 0 };
  constructor(
    private client: () => EufyMegaClient | undefined,
    /** True only for a known camera whose last enable capability is available. */
    private admitted: (serial: string) => boolean,
    private changed: () => void,
  ) {}
  async set(serial: string, enabled: unknown): Promise<void> {
    const value = enabledValue(enabled);
    const client = this.client();
    if (!client?.connected) throw new EnableError('not_connected');
    if (!this.admitted(serial)) throw new EnableError('capability_unavailable');
    this.metrics.commands++;
    try {
      // Room for a connect before the client's own 40-second bound. An abort
      // after the send still ends unconfirmed in the client.
      await client.setEnabled(serial, value, AbortSignal.timeout(50000));
      this.metrics.accepted++;
    } catch (error) {
      const code = enableCode(error);
      if (code === 'enable_rejected') this.metrics.rejected++;
      else if (code === 'enable_unconfirmed') this.metrics.unconfirmed++;
      else this.metrics.refused++;
      throw new EnableError(code);
    } finally {
      this.changed();
    }
  }
}

/** Only library-owned types enter the bridge. This adapter has no SDK fallback. */
export class MegaBackend extends EventEmitter implements Backend {
  private client?: EufyMegaClient;
  private devices = new Map<string, Device>();
  private capabilities = new Map<string, CameraCapabilities>();
  private stationStates = new Map<string, StationState>();
  /** A camera and its siblings share one command owner. Never queue a second edit. */
  private readonly settingOwners = new Set<string>();
  /** Latest observation during each read, including a close before its reply. */
  private readonly readingStations = new Map<string, StationState | undefined>();
  /** Admitted HomeBase accessories and recognized chimes of the latest discovery (#275). */
  private accessoryRows = new Map<string, Accessory>();
  /** The client's last readings per accessory, from discovery and its accessory events. */
  private accessoryStates = new Map<string, AccessoryState>();
  /** Rows and readings of a discovery in progress. Events during it land here too. */
  private pendingAccessories: { rows: Map<string, Accessory>; states: Map<string, AccessoryState> } | null = null;
  private streams = new Map<
    string,
    { abort: AbortController; handle?: LiveStream; starting: Promise<void>; audio?: LiveAudioObservation; eld?: LiveEldAudio }
  >();
  /** Process launch and log line of the AAC-ELD live audio stage (#269). Tests replace them. */
  liveEld: LiveEldOptions = {};
  private closed = false;
  private ready = false;
  /** A replacement session has not yet verified the owners of the bounded cameras. */
  private pendingRecordingDiscovery = false;
  /** A replacement session must also re-establish settings on its own device routes. */
  private pendingSettingsDiscovery = false;
  /** Automatic refresh may still display the last accepted stations. Only
   * an accepted inventory can be used to send commands or access media. */
  private inventoryStatus: 'accepted' | 'refreshing' | 'unverified' = 'unverified';
  private get inventoryUnverified(): boolean {
    return this.inventoryStatus !== 'accepted';
  }
  private get deviceClient(): EufyMegaClient | undefined {
    return this.inventoryUnverified ? undefined : this.client;
  }
  /** Whether the listed cameras without a match were logged (#381). */
  private unmatchedReported = false;
  private readonly liveAudio = new LiveAudioDiagnostics();
  private readonly discoveryDiagnostics = new DiscoveryDiagnostics((line) =>
    this.emit('discovery_diagnostic', line),
  );
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private loginBusy = false;
  /** The cloud refused the session of a new sign-in, so the refresh stops signing in (#417). */
  private refused = false;
  auth: AuthState = { state: 'unconfigured' };
  readonly pictures = new Map<string, Picture>();
  readonly recordings: MegaRecordings;
  readonly stations: MegaStations;
  readonly presets: MegaPresets;
  readonly panTilts: MegaPanTilts;
  readonly talkbacks: MegaTalkbacks;
  readonly lights: MegaLights;
  readonly enables: MegaEnables;
  constructor(
    private storage: Storage,
    private readonly liveBusy: () => boolean | 'live_busy' | 'live_stopping',
    private factory: (options: ClientOptions) => EufyMegaClient = (options) =>
      new EufyMegaClient(options),
    recordingMedia = new RecordingTranscoder(),
    /** Concurrent live cameras per HomeBase, forwarded to the client as its own limit. */
    readonly liveStreamsPerStation = 1,
    /** Session cap in seconds for cameras without a battery value, 120 to 3600. */
    readonly liveMaxSecondsMains = 120,
    /** Forwarded to the client as its experimentalStandalone opt-in. */
    readonly experimentalStandalone = false,
    /** Probe the recordings of each experimental standalone camera in the login discovery (#178). */
    readonly standaloneRecordingProbe = false,
    /** Release live frames on the camera's clock (#231). */
    readonly liveSmoothing = true,
    /** Forwarded to the client as its localP2pPorts range (#323). */
    readonly localP2pPorts?: LocalP2pPorts,
    /** Own session cap in seconds, 120 to 3600, per listed camera serial, battery or not (#381). */
    readonly liveMaxSecondsCameras: ReadonlyMap<string, number> = new Map(),
    readonly homeBase2Playback = false,
    readonly homeBase2Deletion = false,
  ) {
    super();
    if (!Number.isInteger(liveStreamsPerStation) || liveStreamsPerStation < 1 || liveStreamsPerStation > 4)
      throw new Error('liveStreamsPerStation must be a whole number from 1 to 4');
    if (!Number.isInteger(liveMaxSecondsMains) || liveMaxSecondsMains < 120 || liveMaxSecondsMains > 3600)
      throw new Error('liveMaxSecondsMains must be a whole number of seconds from 120 to 3600');
    if (
      !(liveMaxSecondsCameras instanceof Map) ||
      liveMaxSecondsCameras.size > LIVE_MAX_SECONDS_CAMERAS_LIMIT ||
      [...liveMaxSecondsCameras].some(
        ([serial, seconds]) =>
          typeof serial !== 'string' || !CAMERA_SERIAL.test(serial) || !Number.isInteger(seconds) || seconds < 120 || seconds > 3600,
      )
    )
      throw new Error('liveMaxSecondsCameras must map at most 100 camera serials to whole numbers of seconds from 120 to 3600');
    this.on('backend_fault', (code) => this.discoveryDiagnostics.fault(code));
    this.recordings = new MegaRecordings(
      () => this.deviceClient,
      () => [...this.devices.values()],
      liveBusy,
      async (serial) => {
        const client = this.deviceClient;
        if (!client) throw new RecordingError('recording_unavailable', 503);
        const capabilities = await client.getCameraCapabilities(serial);
        if (capabilities.recordings.available) return 'full';
        if (!this.pendingRecordingDiscovery && capabilities.recordingPreviews?.available === true)
          return this.homeBase2Playback && capabilities.recordingPlayback?.available === true ? 'playback' : 'preview';
        throw new RecordingError('capability_unavailable', 503);
      },
      recordingMedia,
      // Each recording operation on its owner, in recent_events and on the log line (#152).
      (owner, report) => this.discoveryDiagnostics.recording(owner, report),
      this.homeBase2Deletion,
    );
    this.stations = new MegaStations(
      () => this.deviceClient,
      () => this.inventoryStatus !== 'unverified' && this.client?.connected === true,
      () => [...this.devices.values()],
      this.stationStates,
      (state) => this.storeStation(state),
      (device) => this.deviceSettings(device),
      () => this.emit('change'),
    );
    this.presets = new MegaPresets(
      () => this.deviceClient,
      (serial) => this.hasCamera(serial) && this.capabilities.get(serial)?.presets?.available === true,
      () => this.emit('change'),
    );
    this.panTilts = new MegaPanTilts(
      () => this.deviceClient,
      (serial) => this.hasCamera(serial) && this.capabilities.get(serial)?.panTilt?.available === true,
      () => this.emit('change'),
    );
    this.talkbacks = new MegaTalkbacks(
      () => this.deviceClient,
      (serial) => this.hasCamera(serial) && this.capabilities.get(serial)?.talkback?.available === true,
      () => this.emit('change'),
    );
    this.lights = new MegaLights(
      () => this.deviceClient,
      (serial) => this.lightAvailable(serial),
      () => this.emit('change'),
    );
    this.enables = new MegaEnables(
      () => this.deviceClient,
      (serial) => this.enableAvailable(serial),
      () => this.emit('change'),
    );
  }
  /** True only for a known camera whose last light capability is available (#360). */
  private lightAvailable(serial: string): boolean {
    return this.hasCamera(serial) && this.capabilities.get(serial)?.light?.available === true;
  }
  /** One check for advertised capabilities, the switch value and direct commands. */
  private enableAvailable(serial: string): boolean {
    const device = this.devices.get(serial);
    if (device?.kind !== 'camera' || this.capabilities.get(serial)?.enable?.available !== true) return false;
    if (!reportedSwitch(device)) return true;
    const station = this.devices.get(device.stationId);
    return station?.kind === 'station' && station.model === 'T8030' && station.stationId === station.id &&
      device.variant !== true && typeof device.enabled === 'boolean' &&
      !this.inventoryUnverified && !this.pendingSettingsDiscovery && this.settingsConnected(station.id);
  }
  private settingsConnected(owner: string): boolean {
    return !this.closed && this.connected && this.auth.state === 'connected' &&
      settingsSession(this.stationStates.get(owner)) && !this.readingStations.has(owner);
  }
  /** Standalone cameras and missing or non-station parents have no HomeBase link. */
  private homeBase(device: Device): string | undefined {
    if (device.kind === 'station') return device.id;
    return device.stationId !== device.id && this.devices.get(device.stationId)?.kind === 'station'
      ? device.stationId : undefined;
  }
  /** A reconnect cannot revive an earlier RTSP address or reported camera switch. */
  private storeStation(state: StationState): void {
    this.stationStates.set(state.id, state);
    if (settingsSession(state)) return;
    for (const [id, device] of this.devices) {
      if (device.stationId !== state.id) continue;
      if (reportedSwitch(device))
        this.devices.set(id, unverifiedDoorbell(device));
      else if (device.rtspEndpoint)
        this.devices.set(id, { ...device, rtspEndpoint: undefined });
    }
  }
  private storeDevice(device: Device): void {
    const owner = this.homeBase(device);
    const state = owner && (this.readingStations.get(owner) ?? this.stationStates.get(owner));
    const current = device.kind === 'camera' && owner && this.client?.connected && !this.inventoryUnverified &&
      (!state || settingsSession(state));
    const endpoint = current && cameraActive(device) ? rtspEndpoint(device.rtspEndpoint) : undefined;
    const row = !current && reportedSwitch(device) ? unverifiedDoorbell(device) : { ...device, rtspEndpoint: endpoint };
    this.devices.set(device.id, row);
  }
  private deviceSettings(device: Device): Pick<CameraInfo, 'settings' | 'rtsp_endpoint'> {
    const owner = this.homeBase(device);
    if (!owner || this.inventoryUnverified || this.pendingSettingsDiscovery || device.variant === true) return {};
    const writable = this.settingsConnected(owner) && typeof this.client?.setDeviceSetting === 'function' &&
      (device.kind !== 'camera' || cameraActive(device));
    const fields = settingFields(device.kind === 'camera' ? device.settings : this.stationStates.get(owner)?.settings, writable);
    if (device.kind === 'camera' && device.rtspEndpoint && fields.settings && rtspEnabled(fields.settings))
      return { ...fields, rtsp_endpoint: { ...device.rtspEndpoint } };
    return fields;
  }
  /** Validate against the same target and row that HA sees. The client also enforces its transport locks. */
  async setDeviceSetting(kind: Device['kind'], serial: string, key: string, value: SettingValue, offered?: () => boolean): Promise<void> {
    const client = this.deviceClient;
    if (!client || !this.connected || this.closed || this.loginBusy || this.pendingSettingsDiscovery || this.auth.state !== 'connected')
      throw new SettingError('not_connected');
    const device = this.devices.get(serial);
    if (!device || device.kind !== kind) throw new SettingError('not_found');
    const owner = this.homeBase(device);
    if (!owner) throw new SettingError('unsupported_setting');
    const state = this.stationStates.get(owner);
    if (!settingsSession(state)) throw new SettingError('device_disconnected');
    if (this.settingOwners.has(owner) || this.readingStations.has(owner)) throw new SettingError('station_busy');
    checkSetting(this.deviceSettings(device).settings, key, value);
    if (offered && !offered()) throw new SettingError('unsupported_setting');
    this.settingOwners.add(owner);
    try {
      await client.setDeviceSetting(serial, key, value, AbortSignal.timeout(50_000));
      // Events already carry the full row. If none arrived, sample the client's
      // cache once. Acceptance alone never supplies a value and is never retried.
      if (this.deviceClient !== client || this.closed || this.devices.get(serial) !== device) return;
      if (kind === 'camera') await this.readDevice(client, serial);
      else if (this.stationStates.get(serial) === state) await this.readStationSettings(client, serial);
      this.emit('change');
    } catch (error) {
      throw SettingError.fromClient(error instanceof EufyError ? error.code : undefined);
    } finally {
      this.settingOwners.delete(owner);
    }
  }
  supportReport(refresh?: 'busy' | ReadonlyMap<string, SwitchRefresh>) { return { ...this.discoveryDiagnostics.report(), live_audio: this.liveAudio.report(this.liveCeilingMs + 900_000), recording: this.recordings.diagnostics.report(), standalone_pushes: this.standalonePushes(), accessory_observations: this.accessoryObservations(), keypad_parameters: this.accessoryParameters('keypad'), entry_sensor_parameters: this.accessoryParameters('entry_sensor'), snapshot_refresh: this.snapshotRefresh(), light_reports: this.lightReports(), homebase2_switch_reports: this.switchReports(refresh), ...(refresh === 'busy' ? {homebase2_switch_refresh:'busy' as const} : {}), live_max_seconds_cameras: this.listedCameras() }; }
  /** The longest session any camera may get, in milliseconds: the client's ceiling and the evidence window (#381). */
  get liveCeilingMs(): number {
    return liveCeilingSeconds(this.liveMaxSecondsMains, this.liveMaxSecondsCameras) * 1000;
  }
  /**
   * How many cameras live_max_seconds_cameras lists and how many of them are a
   * camera of the latest inventory (#381). Counts only, never a serial.
   */
  private listedCameras(): LiveMaxSecondsCamerasReport {
    let matched = 0;
    for (const serial of this.liveMaxSecondsCameras.keys()) if (this.hasCamera(serial)) matched++;
    return { listed: this.liveMaxSecondsCameras.size, matched };
  }
  /**
   * The parameters and battery codes the client saw for each admitted keypad
   * (#286) or entry sensor (#306), revalidated at this library boundary and
   * keyed by inventory row. Null without a client or before client 0.31.3. An
   * accessory whose getter throws is left out, and the download never fails.
   */
  private accessoryParameters(category: 'keypad' | 'entry_sensor'): AccessoryParameterReport[] | null {
    const client = this.client;
    if (!client || typeof (client as { accessoryParameters?: unknown }).accessoryParameters !== 'function') return null;
    const [project, limit] = category === 'keypad'
      ? [keypadParametersReport, KEYPAD_PARAMETER_ROWS]
      : [entrySensorParametersReport, ENTRY_SENSOR_PARAMETER_ROWS];
    const rows: AccessoryParameterReport[] = [];
    for (const accessory of this.accessoryRows.values()) {
      if (accessory.category !== category || rows.length >= limit) continue;
      try {
        const row = project(accessory.index, client.accessoryParameters(accessory.id));
        if (row) rows.push(row);
      } catch {
        // Left out, like an accessory without evidence.
      }
    }
    return rows;
  }
  /**
   * The client's accessory observation counts (#275), revalidated at this
   * library boundary. Null without a client or before client 0.31.0. A getter
   * that throws gives null and never fails the download.
   */
  private accessoryObservations(): AccessoryObservationReport | null {
    if (!this.client) return null;
    try {
      return accessoryObservationReport(this.client.accessoryObservation);
    } catch {
      return null;
    }
  }
  /**
   * The client's snapshot refresh counts (#293), revalidated at this library
   * boundary. Null without a client or before client 0.31.3. A getter that
   * throws gives null and never fails the download.
   */
  private snapshotRefresh(): SnapshotRefreshReport | null {
    if (!this.client) return null;
    try {
      return snapshotRefreshReport(this.client.snapshotRefreshStatus);
    } catch {
      return null;
    }
  }
  private readonly diagnosticReads = new Map<string, number>();
  private switchReports(refresh?: 'busy' | ReadonlyMap<string, SwitchRefresh>): HomeBase2SwitchRow[] | null {
    try {
      // Only a client with the new per-owner method supports diagnostics-only reads.
      const client = this.client as {homeBase2SwitchReports?(id: string): unknown} | undefined;
      if (!client?.homeBase2SwitchReports || this.closed || this.inventoryUnverified) return null;
      const rows: HomeBase2SwitchRow[] = [];
      for (const {id, kind, model} of this.devices.values()) {
        const ref = this.discoveryDiagnostics.ownerRef(id);
        if (kind !== 'station' || model !== 'T8010' || !ref) continue;
        rows.push(...homeBase2SwitchReports(client.homeBase2SwitchReports(id), ref, refresh === 'busy' ? 'busy' : refresh?.get(id) ?? 'cached'));
      }
      return rows.slice(0, 255);
    } catch { return null; }
  }

  /** Only the explicit HA download requests a read. No timer or login. */
  async refreshDiagnostics(loginBusy = false): Promise<'busy' | Map<string, SwitchRefresh>> {
    if (loginBusy || this.loginBusy) return 'busy';
    const result = new Map<string, SwitchRefresh>();
    const client = this.client;
    const rows = this.switchReports();
    if (!client || !rows) return result;
    const now = performance.now();
    for (const [id, at] of this.diagnosticReads) if (now - at >= 30000) this.diagnosticReads.delete(id);
    await Promise.all([...this.devices.values()].map(async ({id,kind,model}) => {
      if (kind !== 'station' || model !== 'T8010') return;
      const ref = this.discoveryDiagnostics.ownerRef(id);
      if (!rows.some(row => row.owner_ref === ref && (row.status === 'observed' || row.status === 'no_reply'))) return;
      if (this.refreshing || this.streams.size || this.liveBusy() || this.recordings.busy) {
        result.set(id, 'busy'); return;
      }
      if (!client.connected || !this.stationStates.get(id)?.connected) { result.set(id, 'disconnected'); return; }
      if (this.diagnosticReads.has(id)) { result.set(id, 'limited'); return; }
      this.diagnosticReads.set(id, now);
      const signal = AbortSignal.timeout(3000);
      try {
        const reader = client as unknown as {
          refreshStationState(id: string, signal: AbortSignal, options: { diagnosticsOnly: true }): Promise<StationState>;
        };
        await Promise.race([
          reader.refreshStationState(id, signal, {diagnosticsOnly:true}),
          new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true})),
        ]);
        result.set(id, 'refreshed');
      } catch (error) {
        if (error instanceof EufyError && error.code === 'station_busy') {
          this.diagnosticReads.delete(id);
          result.set(id, 'busy');
        } else result.set(id, 'failed');
      }
    }));
    return result;
  }
  /**
   * The client's light report counts (#360), revalidated at this library
   * boundary. Null without a client or before client 0.31.9. A getter that
   * throws gives null and never fails the download.
   */
  private lightReports(): LightReportsReport | null {
    if (!this.client) return null;
    try {
      return lightReportsReport(this.client.lightReportStatus);
    } catch {
      return null;
    }
  }
  /**
   * The client's standalone push counts (#185), revalidated at this library
   * boundary. Null without a client. A getter that throws gives null and never
   * fails the download.
   */
  private standalonePushes(): StandalonePushReport | null {
    if (!this.client) return null;
    try {
      return standalonePushReport(this.client.standalonePushStatus);
    } catch {
      return null;
    }
  }
  recordAudioEvent(serial: string, event: DiagnosticEvent): void { this.streams.get(serial)?.audio?.mark(event); }
  audioAttempt(serial: string): number | undefined { return this.streams.get(serial)?.audio?.report.attempt; }
  get connected(): boolean {
    return this.ready && (this.client?.connected ?? false);
  }
  get notifications() {
    const owner = this;
    return {
      get metrics() {
        const status = owner.client?.eventStatus;
        return {
          push_connected: status?.connected ?? false,
          received: status?.received ?? 0,
          duplicates: status?.duplicates ?? 0,
          last_received_at: status?.lastReceivedAt ?? null,
        };
      },
      close() {},
    };
  }
  async login(credentials?: Credentials, options?: LoginOptions): Promise<AuthState> {
    // Login and the timer both replace the client's inventory. A user answer
    // waits for a running refresh and takes priority over subsequent ticks.
    if (this.loginBusy) throw new EufyError('authentication_busy');
    this.loginBusy = true;
    try {
      if (this.refreshing) await this.refreshing;
      if (this.closed) throw new Error('Bridge closed');
      return await this.loginAccount(credentials, options);
    } finally {
      this.loginBusy = false;
    }
  }
  private async loginAccount(credentials?: Credentials, options?: LoginOptions): Promise<AuthState> {
    if (credentials) {
      this.client = this.factory({
        diagnostics: (event) => this.discoveryDiagnostics.cloud(event),
        maxLiveStreamsPerStation: this.liveStreamsPerStation,
        // The highest bound of any camera, so a listed camera above the mains bound starts (#381).
        liveUpperBoundMs: this.liveCeilingMs,
        experimentalStandalone: this.experimentalStandalone,
        homeBase2Deletion: this.homeBase2Deletion === true,
        homeBase2Playback: this.homeBase2Playback === true,
        ...(this.localP2pPorts ? { localP2pPorts: { ...this.localP2pPorts } } : {}),
        credentials: {
          email: credentials.username,
          password: credentials.password,
          country: credentials.country,
        },
        sessionStore: {
          load: async () => {
            const raw = await this.storage.read('mega-session.json');
            return raw ? JSON.parse(raw) : undefined;
          },
          save: (session) => this.storage.write('mega-session.json', JSON.stringify(session)),
        },
      });
      this.bind(this.client);
    }
    const client = this.client;
    if (!client || this.closed) throw new Error('Credentials required');
    this.auth = { state: 'connecting' };
    const answer = options?.verifyCode
      ? { verifyCode: options.verifyCode }
      : options?.captcha
        ? {
            captchaId: options.captcha.captchaId,
            answer: options.captcha.captchaCode,
          }
        : undefined;
    let authenticated = await this.authenticate(client, answer);
    // The cloud may refuse the saved session, at discovery or at the push
    // registration, and the client then ends it (#417). Sign in once with the
    // password. If the cloud refuses that new session too, Home Assistant asks
    // for the account instead of a retry loop.
    for (let attempt = 0; ; attempt++) {
      if (authenticated.state !== 'connected') {
        this.auth = authenticated;
        return this.auth;
      }
      const live = client.connected;
      try {
        await this.discover();
        await this.openEvents(client);
        break;
      } catch (error) {
        // Only a session that was usable before this attempt counts as refused.
        // A session that is already over, for example by a clock far ahead, is not.
        if (this.closed || !live || !(sessionRefused(error) || !client.connected)) throw error;
        if (attempt > 0) return this.refuseSession();
        authenticated = await this.authenticate(client);
      }
    }
    if (this.closed) {
      await client.shutdown();
      throw new Error('Bridge closed');
    }
    if (!this.timer) {
      this.timer = setInterval(() => void this.refresh(), 60000);
      this.timer.unref();
    }
    this.ready = true;
    this.refused = false;
    this.auth = { state: 'connected' };
    this.emit('change');
    return this.auth;
  }
  private async openEvents(client: EufyMegaClient): Promise<void> {
    try {
      await client.startEvents();
      this.discoveryDiagnostics.connection('events', 'connected', client.eventStatus?.connected === true);
    } catch (error) {
      this.discoveryDiagnostics.connection(
        'events',
        error instanceof EufyError ? error.code : 'unclassified_error',
        false,
      );
      throw error;
    }
  }
  /** The cloud refused the session of a new sign-in too (#417). Stop signing in and let Home Assistant ask. */
  private refuseSession(): AuthState {
    this.refused = true;
    this.discoveryDiagnostics.connection('authentication', 'session_refused', false);
    this.auth = { state: 'error' };
    this.emit('change');
    return this.auth;
  }
  /** Invalidate before signing in. Even a rejected inventory must retire prepared media. */
  private suspendInventoryGrants(): boolean {
    const settings = this.ready && !this.pendingSettingsDiscovery &&
      (typeof this.client?.setDeviceSetting === 'function' || [...this.devices.values()].some(reportedSwitch));
    if (settings) this.pendingSettingsDiscovery = true;
    if (this.pendingRecordingDiscovery ||
        ![...this.capabilities.values()].some(c => c.recordingPreviews?.available)) return settings;
    this.pendingRecordingDiscovery = true;
    this.recordings.revokePreviews();
    return true;
  }
  /** One connect of the client with its connection record. A refused login is an error state. */
  private async authenticate(client: EufyMegaClient, answer?: AuthAnswer): Promise<AuthState> {
    if (this.suspendInventoryGrants()) this.emit('change');
    try {
      const authenticated = authState(await client.connect(answer));
      this.discoveryDiagnostics.connection(
        'authentication',
        authenticated.state,
        client.eventStatus?.connected === true,
      );
      return authenticated;
    } catch (error) {
      this.discoveryDiagnostics.connection(
        'authentication',
        error instanceof EufyError ? error.code : 'unclassified_error',
        false,
      );
      if (
        error instanceof EufyError &&
        ['authentication_rejected', 'invalid_authentication'].includes(error.code)
      )
        return { state: 'error' };
      throw error;
    }
  }
  private async discover(): Promise<void> {
    const client = this.client!;
    let result: DiscoveryResult | undefined;
    let expected: MigrationInventory | undefined;
    let baselineChecked = false;
    let outcome = 'accepted';
    const reportedCapabilities = new Map<string, CameraCapabilities>();
    const reportedStates = new Map<string, StationState>();
    // Discovery and a multi-station request must not race. The client can
    // replace its inventory before this await resumes. Keep admission closed
    // until the new rows pass, or restore the prior decision on a transport error.
    if (this.recordings.busy || this.settingOwners.size) throw new EufyError('devices_busy');
    const previous = this.inventoryStatus;
    this.inventoryStatus = previous === 'accepted' && this.ready && this.refreshing
      ? 'refreshing' : 'unverified';
    try {
      result = await client.discoverDevices();
      this.discoveryDiagnostics.prepare(result);
      const { devices, issues } = result;
      const reported = new Set<string>();
      for (const issue of issues) {
        const detail = discoveryDetail(issue);
        const key = `${issue.code} ${detail ?? ''}`;
        if (reported.has(key)) continue;
        reported.add(key);
        this.emit('backend_fault', issue.code, ...(detail ? [detail] : []));
      }
      // From client 0.31.18: name each model the library admitted by its camera type
      // only, once per bounded model code, never its ID or name.
      for (const model of new Set(devices.filter((d) => d.variant === true).map((d) => diagnosticModel(d.model))))
        this.emit('model_variant', model);
      // With the option on, name each standalone camera the library kept off the
      // experimental route, one event per device row and by bounded model code
      // only, never its ID or name (#154). The library decides admission.
      if (this.experimentalStandalone === true)
        for (const device of devices.slice(0, 99)) {
          const relationship = result.relationships.find((row) => row.deviceId === device.id);
          if (
            relationship?.kind === 'standalone' &&
            !experimentalOwner(relationship) &&
            'reason' in relationship &&
            relationship.reason === 'standalone_transport_unverified'
          )
            this.emit('standalone_not_admitted', diagnosticModel(device.model));
        }
      expected = await migrationInventory(this.storage);
      baselineChecked = true;
      verifyInventory(expected, devices);
      this.inventoryStatus = 'accepted';
      // A discovery row has no light state, and its camera state is the cloud
      // value, which can lag an accepted command. Keep the known ones until the
      // client's row is read below (#388, #396).
      const next = new Map(
        devices.map((d) => {
          const previous = this.devices.get(d.id);
          // A T8213 grant requires a report on this route, never the cloud value.
          const enabled = reportedSwitch(d) ? null : previous?.enabled;
          return [
            d.id,
            {
              ...d,
              // Only the transport row can grant settings on the new route.
              settings: undefined,
              rtspEndpoint: undefined,
              ...(previous?.light !== undefined ? { light: previous.light } : {}),
              ...(enabled !== undefined ? { enabled } : {}),
            },
          ];
        }),
      );
      for (const device of this.devices.values()) {
        if (device.kind !== 'camera') continue;
        if (next.get(device.id)?.stationId !== device.stationId) this.recordings.forgetCamera(device.id);
        if (!next.has(device.id)) {
          this.pictures.delete(device.id);
          this.emit('camera-removed', device.id);
        }
      }
      this.devices = next;
      for (const id of this.stationStates.keys())
        if (next.get(id)?.kind !== 'station') this.stationStates.delete(id);
      this.reportUnmatchedCameras();
      // Accessories have no owner of their own and no media. Their readings come
      // from the HomeBase sessions below and the push stream (#275).
      // Rows and readings are built aside and replace the previous ones at once,
      // so a frame sent while they load keeps the previous readings.
      const rows = new Map(
        (result.accessories ?? []).slice(0, ACCESSORY_LIMIT).map((accessory) => [accessory.id, accessory]),
      );
      const states = new Map<string, AccessoryState>();
      this.pendingAccessories = { rows, states };
      try {
        for (const accessory of rows.values()) {
          try {
            states.set(accessory.id, await client.getAccessoryState(accessory.id));
          } catch {
            // Admitted rows fail here only at transport level, for example
            // devices_busy, so keep the readings the bridge already had. A row
            // without earlier readings is reported without them.
            const previous = this.accessoryStates.get(accessory.id);
            if (previous && !states.has(accessory.id)) states.set(accessory.id, previous);
          }
        }
      } finally {
        this.pendingAccessories = null;
      }
      this.accessoryRows = rows;
      this.accessoryStates = states;
      // Built aside and replaced at once, so a frame sent during the reads keeps
      // the previous admissions, and a failed read keeps them all (#388).
      const capabilities = new Map<string, CameraCapabilities>();
      for (const device of devices.filter((d) => d.kind === 'camera')) {
        const capability = await client.getCameraCapabilities(device.id);
        capabilities.set(device.id, capability);
        reportedCapabilities.set(device.id, capability);
        // Settings, light and the latest camera switch are on the transport
        // row. A camera with neither switch can still have settings (#563).
        await this.readDevice(client, device.id);
      }
      this.capabilities = capabilities;
      for (const station of devices.filter((d) => d.kind === 'station'))
        reportedStates.set(station.id, await this.readStation(client, station.id, 'discovery'));
      // An opted-in standalone camera is its own owner. Connect it at each
      // discovery so the report says how far its session got. With the option
      // on, a silent camera adds up to the library's 20-second connect bound to
      // startup. It never becomes a HomeBase.
      for (const relationship of result.relationships) {
        if (!experimentalOwner(relationship)) continue;
        const stages = connectionStages();
        let connected = false;
        try {
          await client.connectStation(relationship.ownerId, { onProgress: stages.onProgress, onLookup: stages.onLookup, onKeySetup: stages.onKeySetup });
          this.discoveryDiagnostics.station(relationship.ownerId, 'connect', 'connected', undefined, stages.detail);
          connected = true;
        } catch (error) {
          const code = error instanceof EufyError ? error.code : 'connection_failed';
          this.discoveryDiagnostics.station(relationship.ownerId, 'connect', 'error', code, stages.detail);
          this.emit('backend_fault', code);
        }
        // The opt-in probe runs only in the login discovery, never in one after
        // a cloud reconnect while live view is already allowed (#178).
        if (connected && this.standaloneRecordingProbe === true && !this.ready && !this.closed)
          await this.probeRecordings(client, relationship.ownerId);
      }
      if (client === this.client && client.connected && !this.closed) {
        this.pendingRecordingDiscovery = false;
        this.pendingSettingsDiscovery = false;
      }
      // HomeBase connection already requests existing cover images. This does not
      // start cameras or manufacture a new snapshot by briefly opening live video.
      this.emit('change');
    } catch (error) {
      outcome = diagnosticCode(
        error && typeof error === 'object' && 'code' in error ? error.code : undefined,
      );
      throw error;
    } finally {
      if (!result) {
        this.inventoryStatus = previous;
        // Station updates during the fetch could have published the temporary gate.
        if (this.ready && !this.closed && previous === 'accepted') this.emit('change');
      } else if (this.inventoryStatus === 'refreshing') {
        // The client has replaced its rows, but they failed verification.
        // Retire the earlier readings even if no more station events arrive.
        this.inventoryStatus = 'unverified';
        if (!this.closed) this.emit('change');
      }
      this.discoveryDiagnostics.inventory(
        result,
        outcome,
        expected,
        baselineChecked,
        reportedCapabilities,
        reportedStates,
        this.experimentalStandalone,
        this.standaloneRecordingProbe,
      );
    }
  }
  /**
   * Once per backend, after the first discovery in which some cameras of
   * live_max_seconds_cameras are not in the inventory, emit how many, so a
   * mistyped serial shows in the log (#381). Counts only, never a serial.
   */
  private reportUnmatchedCameras(): void {
    if (this.unmatchedReported) return;
    const { listed, matched } = this.listedCameras();
    if (matched === listed) return;
    this.unmatchedReported = true;
    this.emit('live_limit_unmatched', listed - matched, listed);
  }
  /**
   * Issue #178: one read-only recording query to an experimental standalone
   * owner, recorded as a recording_query record with query probe. The client
   * bounds it, so the bridge adds no timeout. It never throws: a failure is
   * recorded and the discovery goes on, so it cannot fail discovery or login.
   */
  private async probeRecordings(client: EufyMegaClient, owner: string): Promise<void> {
    const stages = connectionStages();
    const started = performance.now();
    try {
      let report: RecordingQueryReport;
      try {
        const observation = await client.probeStandaloneRecordings(owner, {
          onProgress: stages.onProgress,
          onLookup: stages.onLookup,
        });
        report = { query: 'probe', observation, connection: stages.detail };
      } catch (error) {
        // A refusal before the client's recording access reports no observation.
        report = {
          query: 'probe',
          reason: error instanceof EufyError ? error.code : 'unclassified_error',
          remoteCode: error instanceof EufyError ? error.remoteCode : undefined,
          elapsedMs: Math.round(performance.now() - started),
          connection: stages.detail,
        };
      }
      this.discoveryDiagnostics.recording(owner, report);
    } catch {
      // The probe is a diagnostic. Nothing it does may alter discovery or login.
    }
  }
  /** Initial discovery and idle reconnect require the same station-specific reply. */
  private async readStation(client: EufyMegaClient, id: string, reason: 'discovery' | 'reconnect'): Promise<StationState> {
    const observed = await this.readStationTelemetry(client, id, reason);
    // End the provisional guard-mode read before sampling the local settings
    // cache. A concurrent station event can then supersede the entire row.
    await this.readStationSettings(client, id);
    return this.stationStates.get(id) ?? observed;
  }
  private async readStationTelemetry(client: EufyMegaClient, id: string, reason: 'discovery' | 'reconnect'): Promise<StationState> {
    const stages = connectionStages();
    let phase: 'connect' | 'refresh_state' = 'connect';
    const offline = disconnectedStation(id);
    const legacy = legacyStation(this.devices.get(id));
    // Keep the last reading visible while rechecking an explicit grant.
    const previous = this.stationStates.get(id);
    if (!legacy && previous) this.stationStates.set(id, { ...previous, availableModes: [] });
    this.readingStations.set(id, undefined);
    try {
      await client.connectStation(id, { onProgress: stages.onProgress, onLookup: stages.onLookup, onKeySetup: stages.onKeySetup });
      if (this.closed || client !== this.client) return offline;
      phase = 'refresh_state';
      const observed = await client.refreshStationState(id);
      if (this.closed || client !== this.client) return offline;
      if (observed.id !== id) throw new EufyError('invalid_station_state');
      const last = this.readingStations.get(id);
      const state = last?.connected === false ? last : observed;
      this.storeStation(state);
      // The refresh record carries the lookup of the connect attempt before it.
      this.discoveryDiagnostics.station(id, phase, state.connected ? 'connected' : 'disconnected', undefined, stages.detail);
      return state;
    } catch (error) {
      if (!this.closed && client === this.client) {
        // Only a retry within the same inventory can reuse keypad admission.
        // Respect changes the T8030 reported while the read was pending.
        const last = this.stationStates.get(id);
        if (legacy && reason === 'reconnect' && last?.id === id && last.availableModes)
          offline.availableModes = last.availableModes;
        this.storeStation(offline);
        const code = error instanceof EufyError ? error.code : 'connection_failed';
        this.discoveryDiagnostics.station(id, phase, 'error', code, stages.detail);
        this.emit('backend_fault', code);
      }
      return offline;
    } finally {
      this.readingStations.delete(id);
    }
  }
  private async refresh(): Promise<void> {
    if (this.closed || this.loginBusy || this.refreshing || this.refused || this.settingOwners.size || !this.client) return;
    let finished!: () => void;
    this.refreshing = new Promise<void>(resolve => { finished = resolve; });
    // Whether this refresh signed in and got a session.
    let signedIn = false;
    try {
      if (!this.client.connected) {
        this.auth = await this.authenticate(this.client);
        // A rejected password, for example after a password change, or a lock
        // stops the signing in every minute too (#417).
        if (this.auth.state === 'error') this.refused = true;
        this.emit('change');
        if (this.auth.state !== 'connected') return;
        signedIn = this.client.connected;
        if (!this.streams.size && !this.recordings.busy) await this.discover();
      } else if ((this.pendingRecordingDiscovery || this.pendingSettingsDiscovery || this.inventoryUnverified) &&
          !this.streams.size && !this.recordings.busy && !this.liveBusy()) {
        // A temporary inventory failure keeps previews revoked. Still let other
        // stations and push recover on this authenticated session.
        try {
          await this.discover();
        } catch (error) {
          if (this.closed || !this.client.connected || !temporaryDiscoveryFailure(error)) throw error;
          this.emit('backend_fault', error.code);
        }
      }
      if (this.inventoryUnverified) return;
      if (!this.streams.size && !this.recordings.busy && !this.liveBusy()) {
        for (const [id, state] of this.stationStates) {
          if (this.closed) return;
          if (this.streams.size || this.recordings.busy || this.liveBusy()) break;
          if (state.connected) continue;
          // Error/cancellation cleanup deliberately closes the device session.
          // Restore station telemetry while idle without waking a camera. Its
          // records carry the attempt's stage and lookup like a discovery connect.
          await this.readStation(this.client, id, 'reconnect');
          if (this.closed) return;
          this.emit('change');
        }
      }
      if (this.closed) return;
      if (this.client.eventStatus?.connected !== true) await this.client.startEvents();
    } catch (error) {
      // The client ended the session of this new sign-in at once, because the
      // cloud refused it, for example at discovery or at the push registration
      // (#417). Stop signing in every minute and let Home Assistant ask for the account.
      if (signedIn && !this.client.connected && !this.closed) this.refuseSession();
      this.emit('backend_fault', error instanceof EufyError ? error.code : 'connection_failed');
    } finally {
      this.refreshing = undefined;
      finished();
    }
  }
  /** The client's current row of a known device. A failure keeps the row the bridge has. */
  private async readDevice(client: EufyMegaClient, id: string): Promise<void> {
    const previous = this.devices.get(id);
    try {
      const device = await client.getDeviceState(id);
      if (!this.closed && this.client === client && this.devices.get(id) === previous &&
          device.id === id && sameDevice(previous, device)) this.storeDevice(device);
    } catch {
      // The next device event of the client brings the row.
    }
  }
  /** A settings read cannot grant a connection or change the station's guard mode or alarm. */
  private async readStationSettings(client: EufyMegaClient, id: string): Promise<void> {
    const previous = this.stationStates.get(id);
    if (this.closed || this.client !== client || !previous?.connected || typeof client.getStationState !== 'function') return;
    try {
      const state = await client.getStationState(id);
      if (!this.closed && this.client === client && this.stationStates.get(id) === previous && state.id === id)
        this.storeStation({ ...previous, connected: state.connected === true,
          commandEncryption: settingsSession(state) ? previous.commandEncryption : null, settings: state.settings });
    } catch {
      // A settings read failure must not invalidate a successful guard mode read.
    }
  }
  private async refreshCapabilities(id: string): Promise<void> {
    const client = this.deviceClient;
    const device = this.devices.get(id);
    if (!client || !device) return;
    try {
      const capabilities = await client.getCameraCapabilities(id);
      // A newer report or discovery can revoke the switch or replace its owner.
      if (!this.closed && this.client === client && this.devices.get(id) === device) {
        const previous = this.capabilities.get(id);
        this.capabilities.set(id, capabilities);
        if (!capabilitiesEqual(previous, capabilities)) this.emit('change');
      }
    } catch {
      // Preserve the last software admission. Operations recheck the client guard.
    }
  }
  private bind(client: EufyMegaClient): void {
    client.on('auth', (state) => {
      if (state.state !== 'connected' && client === this.client) this.suspendInventoryGrants();
      this.discoveryDiagnostics.connection('authentication', state.state, client.eventStatus?.connected === true);
      if (state.state !== 'connected' || this.ready) this.auth = authState(state);
      this.emit('change');
    });
    client.on('device', (device) => {
      if (!this.closed && this.client === client && sameDevice(this.devices.get(device.id), device)) {
        this.storeDevice(device);
        if (device.kind === 'camera') void this.refreshCapabilities(device.id);
        this.emit('change');
      }
    });
    client.on('station', (state) => {
      if (this.closed || this.client !== client) return;
      // An experimental standalone camera reports its own session here. It is no
      // HomeBase, so it gets no alarm state and no idle reconnect. Neither does
      // anything else that is not a HomeBase of the inventory (#275).
      const reading = this.readingStations.has(state.id);
      if (reading) this.readingStations.set(state.id, state);
      const device = this.devices.get(state.id);
      if (device?.kind === 'station') {
        if (!reading || legacyStation(device)) this.storeStation(state);
        // A live station still reports alarms and disconnects during a refresh.
        // A first connect is provisional until the station read completes.
        else if (!state.connected || this.stationStates.get(state.id)?.connected)
          this.storeStation({ ...state, availableModes: [] });
      }
      this.discoveryDiagnostics.station(state.id, 'observation', state.connected ? 'connected' : 'disconnected');
      this.emit('change');
    });
    // A changed reading of an accessory of the latest discovery. The client emits
    // it only on a change, and each one sends a state frame (#275).
    client.on('accessory', (state) => {
      const pending = this.pendingAccessories;
      if (pending?.rows.has(state.id)) pending.states.set(state.id, state);
      if (!this.accessoryRows.has(state.id)) return;
      this.accessoryStates.set(state.id, state);
      this.emit('change');
    });
    client.on('snapshot', (snapshot) => {
      this.pictures.set(snapshot.deviceId, {
        data: snapshot.data,
        mime: snapshot.mime,
        received: snapshot.receivedAt,
      });
      this.emit('change');
    });
    client.on('events-connection', (connected) => {
      this.discoveryDiagnostics.connection('events', connected ? 'connected' : 'disconnected', connected === true);
      this.emit('change');
    });
    client.on('live-stop', (result) => {
      // A cancelled start can stop the device before returning a media handle.
      // Established handles already deliver their result through handle.ended.
      const owned = this.streams.get(result.deviceId);
      if (owned && !owned.handle)
        this.emit('live-stop', {
          serial: result.deviceId,
          confirmed: result.confirmed,
        });
    });
    client.on('event', (event) => {
      this.emit('notification', {
        id: event.id,
        serial: event.deviceId,
        event_type: event.type,
        received_at: event.receivedAt,
        source: event.source,
        person_name: event.personName,
        recognition: event.recognition,
        occurred_at: event.occurredAt,
        ...(event.vendorEventType === undefined ? {} : { eufy_event_type: event.vendorEventType }),
      });
      this.emit('change');
    });
    // #283: a push that produced no event, numbers and model only. Logged, rate-limited.
    client.on('push-unrouted', (push) => this.discoveryDiagnostics.unroutedPush(push));
    client.on('fault', (error) =>
      this.emit('backend_fault', error instanceof EufyError ? error.code : 'device_failed'),
    );
  }
  canStartLive(serial: string): LiveAdmission {
    if (this.inventoryUnverified || !this.capabilities.get(serial)?.live.available || this.streams.has(serial)) return false;
    const station = this.devices.get(serial)?.stationId;
    if (!station) return false;
    // Starting cameras count: the client rejects a start beyond its own limit
    // with station_busy, so admission mirrors it before a start is issued.
    let owned = 0;
    for (const id of this.streams.keys()) if (this.devices.get(id)?.stationId === station) owned++;
    return owned < this.liveStreamsPerStation ? true : 'station_limit';
  }
  /**
   * A camera that live_max_seconds_cameras lists gets exactly its own bound,
   * with or without a battery value, so a listed mains camera can also be
   * lowered (#381). Otherwise only a camera the inventory reports without a
   * battery value may stream up to the mains bound, and a camera with a
   * battery keeps 120 seconds. Anything that is no camera keeps 120 seconds.
   */
  liveBoundMs(serial: string): number {
    const device = this.devices.get(serial);
    if (device?.kind !== 'camera') return LIVE_BOUND_DEFAULT_MS;
    const listed = this.liveMaxSecondsCameras.get(serial);
    if (listed !== undefined) return listed * 1000;
    if (device.battery !== null) return LIVE_BOUND_DEFAULT_MS;
    return this.liveMaxSecondsMains * 1000;
  }
  async startLive(serial: string, maxDurationMs?: number, onProgress?: (progress: LiveStartProgress) => void): Promise<void> {
    const client = this.deviceClient;
    if (!client || !this.hasCamera(serial) || this.streams.has(serial))
      throw new Error('Camera unavailable');
    // The caller may lower the bound, never raise it above this camera's own.
    const bound = Math.min(maxDurationMs ?? this.liveBoundMs(serial), this.liveBoundMs(serial));
    const abort = new AbortController();
    const owned: {
      abort: AbortController;
      handle?: LiveStream;
      starting: Promise<void>;
      audio?: LiveAudioObservation;
      eld?: LiveEldAudio;
    } = {
      abort,
      starting: Promise.resolve(),
    };
    this.streams.set(serial, owned);
    owned.starting = (async () => {
      try {
        const capability = (await client.getCameraCapabilities(serial)).live;
        if (this.closed || this.client !== client || abort.signal.aborted)
          throw new Error('Camera unavailable');
        if (!capability.available) throw new Error(capability.reason ?? 'capability_unavailable');
        const device = this.devices.get(serial);
        const owner = device?.stationId ? this.devices.get(device.stationId) : undefined;
        const audioObservation = this.liveAudio.begin(device?.model ?? '', {
          firmware: device?.firmware ?? undefined,
          owner_model: owner?.model,
          owner_firmware: owner?.firmware ?? undefined,
        });
        owned.audio = audioObservation;
        const pacing = this.liveSmoothing
          ? new LivePacing(LIVE_PLAYOUT_DELAY_MS, undefined, LIVE_MAX_BEHIND_MS, () =>
            owned.handle?.metadata.audioCodec === 'aac-eld' ? LIVE_AUDIO_ELD_LEAD_MS : LIVE_AUDIO_LEAD_MS)
          : undefined;
        // The AAC-ELD stage needs the audio unit boundaries, with or without pacing (#269).
        const units = new LiveAudioUnits();
        const handle = await client.startLive(serial, {
          signal: abort.signal,
          maxDurationMs: bound,
          onProgress,
          onFrameTiming: (timing) => {
            pacing?.timing(timing);
            units.timing(timing);
          },
        });
        owned.handle = handle;
        void handle.ended.then((result) => {
          void owned.eld?.stop();
          owned.audio?.finish('ended', result.confirmed);
          if (this.streams.get(serial) === owned) this.streams.delete(serial);
          this.emit('live-stop', { serial, confirmed: result.confirmed });
        });
        const metadata = handle.metadata;
        const paced = pacing?.attach(handle.video, handle.audio);
        const audio = paced?.audio ?? handle.audio;
        // ADTS audio keeps its path. AAC-ELD goes through the decoding stage,
        // and so does audio whose codec only its first frame will name.
        if (metadata.audioCodec === 'aac' || metadata.audioCodec === 'aac-lc') units.close();
        else owned.eld = new LiveEldAudio(audio, units, () => handle.metadata.audioCodec, this.liveEld);
        const media: LiveMedia = {
          serial,
          videoCodec:
            metadata.videoCodec === 'h264'
              ? 'h264'
              : metadata.videoCodec === 'h265'
                ? 'hevc'
                : null,
          audioSupported: ['aac', 'aac-lc', 'aac-eld'].includes(metadata.audioCodec),
          fps: metadata.fps,
          video: paced?.video ?? handle.video,
          audio: owned.eld?.output ?? audio,
          ...(paced || owned.eld ? { source: { video: handle.video, audio: handle.audio } } : {}),
          ...(pacing ? { catchUp: { report: () => pacing.catchUpReport(), onCatchUp: (listener: () => void) => pacing.onCatchUp(listener) } } : {}),
        };
        owned.audio?.attach(handle.audio, metadata.audioCodec, media.audioSupported, () => handle.metadata.audioCodec);
        this.emit('live-start', media);
      } catch (error) {
        owned.audio?.finish('failed');
        if (this.streams.get(serial) === owned) this.streams.delete(serial);
        throw error;
      }
    })();
    return owned.starting;
  }
  async stopLive(serial: string): Promise<void> {
    const owned = this.streams.get(serial);
    if (!owned) return;
    if (!owned.handle) {
      owned.abort.abort();
      await owned.starting.catch(() => {});
    }
    if (owned.handle) {
      const result = await owned.handle.stop();
      if (!result.confirmed) throw new Error('Device stop unconfirmed');
    }
  }
  async recoverStation(serial: string): Promise<string[]> {
    if (!this.client || this.streams.size || this.recordings.busy)
      throw new Error('Station still owned');
    const result = await this.client.ensureLiveStopped(serial, AbortSignal.timeout(28000));
    if (!result.confirmed) throw new Error('Device stop unconfirmed');
    return [serial];
  }
  inventory(): CameraInfo[] {
    return [...this.devices.values()]
      .filter((d) => d.kind === 'camera')
      .map((d) => ({
        serial: d.id,
        ...(this.homeBase(d) ? { station_serial: d.stationId } : {}),
        ...this.deviceSettings(d),
        name: d.name,
        model: d.model,
        hardware: d.hardware ?? '',
        software: d.firmware ?? '',
        battery: d.battery,
        // The bound the bridge enforces for this camera, in whole seconds (#381).
        live_max_seconds: Math.round(this.liveBoundMs(d.id) / 1000),
        capabilities: this.cameraCapabilities(d.id),
        ...(!this.pendingRecordingDiscovery && this.capabilities.get(d.id)?.recordingPreviews?.available
          ? { recording_context: this.recordings.context(d.id, d.stationId) } : {}),
        snapshot_received_at: this.pictures.get(d.id)?.received ?? null,
        // The light state only where HA may show a light (#360, #388).
        ...(this.lightAvailable(d.id) ? { light: d.light ?? null } : {}),
        // The camera state only where HA may show the camera switch (#396).
        ...(this.enableAvailable(d.id) ? { enabled: d.enabled ?? null } : {}),
      }));
  }
  cameraCapabilities(serial: string): CameraCapabilities | undefined {
    const caps = this.devices.get(serial)?.kind === 'camera' ? this.capabilities.get(serial) : undefined;
    if (!caps) return;
    const hideEnable = caps.enable?.available && !this.enableAvailable(serial);
    const hidePreviews = this.pendingRecordingDiscovery && caps.recordingPreviews?.available;
    if (!hideEnable && !hidePreviews) return caps;
    // The Events card queries all readable cameras before filtering. Keep
    // full-history siblings usable while the bounded owner is unverified.
    const unavailable = { available: false, status: 'unsupported', reason: 'device_initialization_failed' } as const;
    return {
      ...caps,
      ...(hideEnable ? { enable: unavailable } : {}),
      ...(hidePreviews ? { recordingPreviews: unavailable } : {}),
      ...(hidePreviews && caps.recordingPlayback?.available ? { recordingPlayback: unavailable } : {}),
    };
  }
  cameraModel(serial: string): string | undefined {
    const device = this.devices.get(serial);
    return device?.kind === 'camera' ? device.model : undefined;
  }
  hasCamera(serial: string): boolean {
    return this.devices.get(serial)?.kind === 'camera';
  }
  accessories(): AccessoryInfo[] {
    return [...this.accessoryRows.values()].map((accessory) =>
      accessoryInfo(accessory, this.accessoryStates.get(accessory.id)),
    );
  }
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.recordings.close();
    const stages = [...this.streams.values()].flatMap((owned) => (owned.eld ? [owned.eld] : []));
    await Promise.allSettled([...this.streams.keys()].map((serial) => this.stopLive(serial)));
    // Each decoding stage confirms that its processes are gone, within its cleanup limit.
    await Promise.allSettled(stages.map((stage) => stage.stop()));
    try {
      await this.client?.shutdown();
    } finally {
      this.liveAudio.close();
      this.stations.close();
      this.devices.clear();
      this.accessoryRows.clear();
      this.accessoryStates.clear();
      this.pictures.clear();
      await this.storage.flush();
      this.removeAllListeners();
    }
  }
}
