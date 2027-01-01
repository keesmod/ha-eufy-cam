import type { RecordingFormat, RecordingResult } from './recording-media.js';
import type { DiagnosticEvent } from './diagnostics.js';
import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import type { LiveAdmission } from './streams.js';
import type { Device, DeviceSetting, RecordingDeletionResult, LiveStartProgress, SettingValue } from '@keesmod/eufy-mega-client';

// A client exception without a report cannot establish a transmission count.
export type SelectedDeletion = RecordingDeletionResult |
  { outcome:'unknown'; reason:'uncertain'; sends:null; resultCode:null };

export interface Credentials {
  username: string;
  password: string;
  country: string;
}
export interface LoginOptions {
  verifyCode?: string;
  captcha?: { captchaCode: string; captchaId: string };
  force?: boolean;
}
export type AuthState = {
  state: 'unconfigured' | 'connected' | 'connecting' | 'error' | 'verify' | 'captcha';
  captcha?: string;
  captchaId?: string;
};
export interface MediaCapability {
  available: boolean;
  status: 'experimental' | 'unsupported';
  reason: string | null;
}
export type CameraCapabilities = Record<'snapshot' | 'live' | 'recordings', MediaCapability> & {
  /** Separate bounded history and playback. Missing fields are unavailable. */
  recordingPreviews?: MediaCapability;
  recordingPlayback?: MediaCapability;
  /** Preset moves from client 0.30.3. Absent from older clients, which is unavailable (#229). */
  presets?: MediaCapability;
  /** Pan and tilt steps from client 0.31.13. Absent from older clients, which is unavailable (#430). */
  panTilt?: MediaCapability;
  /** Talkback from client 0.31.13. Absent from older clients, which is unavailable (#434). */
  talkback?: MediaCapability;
  /** The floodlight switch from client 0.31.9. Absent from older clients, which is unavailable (#360). */
  light?: MediaCapability;
  /** The camera switch from client 0.31.11. Absent from older clients, which is unavailable (#396). */
  enable?: MediaCapability;
};
export interface CameraInfo {
  serial: string;
  /** Present only for a camera assigned to a HomeBase in this inventory. */
  station_serial?: string;
  settings?: readonly DeviceSetting[];
  /** Session-local NAS address, without credentials, while the RTSP switch is on. */
  rtsp_endpoint?: Device['rtspEndpoint'];
  name: string;
  model: string;
  hardware: string;
  software: string;
  battery: number | null;
  /**
   * The live session cap the bridge enforces for this camera, whole seconds
   * from 120 to 3600, since bridge 0.8.55 (#381). Integration 0.8.64 follows it.
   */
  live_max_seconds?: number;
  snapshot_received_at: string | null;
  /** Opaque binding for memory-only playback on the current camera and owner. */
  recording_context?: string;
  capabilities?: CameraCapabilities;
  /**
   * The floodlight's last known state, null while unknown (#360, #388): the
   * client's `Device.light`, which follows the HomeBase's light reports and
   * accepted commands. Present only while the camera's light capability is
   * available.
   */
  light?: boolean | null;
  /**
   * Whether the camera itself is on, null while unknown (#396): the client's
   * `Device.enabled`, which follows the connection owner's device information,
   * accepted commands and before them the cloud row. Present only while the
   * camera's enable capability is available.
   */
  enabled?: boolean | null;
}
export interface StationInfo {
  serial: string;
  settings?: readonly DeviceSetting[];
  name: string;
  model: string;
  hardware: string;
  software: string;
  connected: boolean;
  guard_mode: number | null;
  current_mode: number | null;
  alarm: boolean;
  alarm_delay: number;
  arm_delay: number;
  /** The legacy settable modes. Never 6, because integrations before 0.8.53 reject the frame then. */
  modes: number[];
  /** Further settable modes, today only 6 (Off) on a HomeBase with an admitted keypad (#275). */
  extra_modes: number[];
  /** Do not append a reported but unselectable keypad mode to the selector (#554). */
  listed_modes_only?: true;
  /** The names from the Eufy app of the custom modes 3, 4 and 5, by mode number (#538). Empty without names. */
  mode_names: Record<string, string>;
}
/** One value of a HomeBase accessory as the client last saw it (#275). */
export interface AccessoryReadingInfo {
  value: boolean;
  source: 'p2p' | 'push' | 'cloud';
  observed_at: string;
  /** Observed by P2P or push since the HomeBase session last closed. */
  live: boolean;
}
/**
 * A HomeBase accessory or a recognized chime (#275). It is no camera and no
 * station, has no media and accepts no command.
 */
export interface AccessoryInfo {
  serial: string;
  name: string;
  model: string;
  hardware: string;
  software: string;
  category: 'entry_sensor' | 'keypad' | 'chime';
  /** The HomeBase of an entry sensor or keypad, null for a chime. */
  station: string | null;
  readings: Partial<Record<'open' | 'battery_low' | 'charging', AccessoryReadingInfo | null>>;
}
export interface Picture {
  data: Buffer;
  mime: string;
  received: string;
}
/** #499: a recording of a bridge list, by its camera and ID. */
export interface RecordingRef {
  serial: string;
  id: string;
}
export interface Recording {
  id: string;
  serial: string;
  start: string;
  end: string;
  bytes: number;
  thumbnail: boolean;
  /** Present only for bounded previews. Never send the client's playback ID. */
  playback_id?: string;
  deletion_id?: string;
  track_next_id?: string;
  /** HomeBase 3 marked this recording as started by an automation. */
  linked?: true;
  /** #400: the HomeBase recorded the clip for a doorbell press, from its own row. */
  ring: boolean;
}
export type RecordingPage = { recordings: Recording[]; returned: number } & (
  | { complete: true }
  | { complete: false; preview_cameras: string[]; truncated: boolean;
      /** Every HomeBase 2 query ended normally. This never proves a complete day. */
      previews_ended: boolean }
);
export interface BackendRecordings {
  previewPaging?(serial: string, date: string, signal: AbortSignal): Promise<{
    pages: number; rows: number[]; advances: number; end: string; classes?: Record<string, number>;
  }>;
  readonly busy: boolean;
  readonly metrics: {
    queries: number;
    downloads: number;
    completed: number;
    remuxed: number;
    transcoded: number;
    cancelled: number;
  };
  list(
    serial: string,
    date: string,
    signal: AbortSignal,
  ): Promise<{ recordings: Recording[]; returned: number }>;
  timeline(
    serials: string[],
    date: string,
    signal: AbortSignal,
    summary?: boolean,
    tracking?: boolean,
  ): Promise<RecordingPage>;
  calendar(serials: string[], month: string, signal: AbortSignal): Promise<{ days: string[] }>;
  thumbnail(serial: string, id: string, signal: AbortSignal): Promise<Buffer>;
  video(serial: string, id: string, signal: AbortSignal,
    consume: (result: RecordingResult, signal: AbortSignal, context?: string) => Promise<void>,
    format?: RecordingFormat, hevcSupported?: boolean, started?: (attempt: number) => void, context?: string): Promise<void>;
  /**
   * #499: deletes listed recordings from their HomeBase storage. Each item names
   * a camera and a recording ID of a bridge list. Resolves with the number of
   * records deleted once every HomeBase confirmed its delete commands.
   */
  deleteSelected?(item: RecordingRef, signal: AbortSignal): Promise<SelectedDeletion>;
  delete(items: RecordingRef[], signal: AbortSignal): Promise<{ deleted: number }>;
  close(): void;
}
export interface BackendStations {
  readonly metrics: { commands: number; accepted: number; failed: number };
  inventory(): StationInfo[];
  setMode(serial: string, mode: unknown): Promise<void>;
  close(): void;
}
/** Preset moves for cameras whose `presets` capability is available (#229). */
export interface BackendPresets {
  readonly metrics: { commands: number; accepted: number; rejected: number; unconfirmed: number; refused: number };
  /** Resolves once the HomeBase accepted the move, which is not move completion. */
  move(serial: string, preset: unknown): Promise<void>;
}
/** Pan and tilt steps for cameras whose `panTilt` capability is available (#430). */
export interface BackendPanTilts {
  readonly metrics: { commands: number; accepted: number; rejected: number; unconfirmed: number; refused: number };
  /** Resolves once the HomeBase accepted the step, which is not step completion. */
  step(serial: string, direction: unknown): Promise<void>;
}
/** Talkback for cameras whose `talkback` capability is available, during their own live view (#434). */
export interface BackendTalkbacks {
  readonly metrics: { sessions: number; started: number; rejected: number; unconfirmed: number; refused: number; frames: number };
  /** Resolves with the library's session once the camera started talkback. */
  start(serial: string): Promise<import('./talkback.js').TalkbackTarget>;
}
/** Floodlight commands for cameras whose `light` capability is available (#360). */
export interface BackendLights {
  readonly metrics: { commands: number; accepted: number; rejected: number; unconfirmed: number; refused: number };
  /** Resolves once the HomeBase accepted the command, which is not proof of the light's state. */
  set(serial: string, on: unknown): Promise<void>;
}
/** Camera switch commands for cameras whose `enable` capability is available (#396). */
export interface BackendEnables {
  readonly metrics: { commands: number; accepted: number; rejected: number; unconfirmed: number; refused: number };
  /** Resolves once the connection owner accepted the command, which is not proof of the camera's state. */
  set(serial: string, enabled: unknown): Promise<void>;
}
export interface NotificationMetrics {
  push_connected: boolean;
  received: number;
  duplicates: number;
  last_received_at: string | null;
}
export interface LiveMedia {
  serial: string;
  videoCodec: 'h264' | 'hevc' | null;
  audioSupported: boolean;
  fps: number;
  video: Readable;
  audio: Readable;
  /**
   * The library's own streams when `video` and `audio` are paced on the
   * camera's clock. Diagnostics observe the P2P input here.
   */
  source?: { video: Readable; audio: Readable };
  /** The paced video's skips to a key frame when its consumers fall behind (#430). */
  catchUp?: { report(): import('./camera-clock.js').LiveCatchUpReport; onCatchUp(listener: () => void): void };
}
export interface Backend extends EventEmitter {
  recordAudioEvent?(serial: string, event: DiagnosticEvent): void;
  audioAttempt?(serial: string): number | undefined;
  refreshDiagnostics?(loginBusy: boolean): Promise<'busy' | Map<string, import('./discovery-diagnostics.js').SwitchRefresh>>;
  supportReport?(refresh?: 'busy' | ReadonlyMap<string, import('./discovery-diagnostics.js').SwitchRefresh>): import('./discovery-diagnostics.js').SupportReport;
  readonly connected: boolean;
  readonly auth: AuthState;
  readonly recordings: BackendRecordings;
  readonly stations: BackendStations | undefined;
  readonly presets?: BackendPresets;
  readonly panTilts?: BackendPanTilts;
  readonly talkbacks?: BackendTalkbacks;
  readonly lights?: BackendLights;
  readonly enables?: BackendEnables;
  readonly notifications: { metrics: NotificationMetrics; close(): void };
  readonly pictures: Map<string, Picture>;
  login(credentials?: Credentials, options?: LoginOptions): Promise<AuthState>;
  inventory(): CameraInfo[];
  /** HTTP supplies a synchronous check against its bounded state, after the device and ownership checks. */
  setDeviceSetting?(kind: 'camera' | 'station', serial: string, key: string, value: SettingValue, offered?: () => boolean): Promise<void>;
  /** O(1) capability lookup for a single camera, when the backend indexes cameras. */
  cameraCapabilities?(serial: string): CameraCapabilities | undefined;
  /** O(1) model lookup for a single camera, when the backend indexes cameras. */
  cameraModel?(serial: string): string | undefined;
  /** HomeBase accessories and recognized chimes, without I/O (#275). */
  accessories?(): AccessoryInfo[];
  hasCamera(serial: string): boolean;
  canStartLive(serial: string): LiveAdmission;
  /**
   * `onProgress` receives the library's start stages for the camera's live video
   * row. It must report `start_issued` before START reaches the device, because
   * the live hub releases a camera whose start failed without that stage.
   */
  startLive(serial: string, maxDurationMs?: number, onProgress?: (progress: LiveStartProgress) => void): Promise<void>;
  /** Upper bound in milliseconds for one live session of this camera, 120000 unless the backend allows more. */
  liveBoundMs?(serial: string): number;
  stopLive(serial: string): Promise<void>;
  recoverStation(serial: string): Promise<string[]>;
  close(): Promise<void>;
}
export type BackendName = 'mega';
export function backendName(value: string | undefined): BackendName {
  if (value === undefined || value === 'mega') return 'mega';
  throw new Error('Only Mega is supported. Legacy users must follow docs/MEGA_MIGRATION.md before upgrading.');
}
