import type { SelectedDeletion } from './backend.js';
import { RecordingDiagnostics } from './recording-diagnostics.js';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { memoryRecordingWorkspace, recordingWorkspace } from './recording-workspace.js';
import { randomBytes } from 'node:crypto';
import {
  EufyError,
  type EufyMegaClient,
  type Device,
  type Recording as MegaRecording,
  type RecordingDownload,
  type RecordingDeletionResult,
  type RecordingObservation,
  type RecordingOperationOptions,
} from '@keesmod/eufy-mega-client';
import { RecordingError } from './errors.js';
import { RecordingTranscoder, VideoFrameLog, type RecordingFormat, type RecordingResult } from './recording-media.js';
import { AudioFrameLog } from './eld-audio.js';
import type { BackendRecordings, RecordingPage, RecordingRef } from './backend.js';
import {
  connectionAttempt,
  hasPreviewOnly,
  type RecordingQuery,
  type RecordingQueryReport,
  type StationConnectionDetail,
} from './discovery-diagnostics.js';

/** Receives each recorded recording operation with the ID of its owner (#152). */
export type RecordingQueryRecorder = (owner: string, report: RecordingQueryReport) => void;
/** One client recording operation of a request and what the client reported about it. */
interface RecordingCall {
  owner: string;
  connection: StationConnectionDetail;
  observation?: RecordingObservation;
}
const elapsed = (from: number) => Math.min(3600000, Math.max(0, Math.round(performance.now() - from)));
/** The row counts of the client's last page, bounded to one HomeBase 2 page and without identifiers. */
const previewClasses = (observation: RecordingObservation): Record<string, number> | undefined => {
  try {
    const { own, otherDevice, stationMismatch, invalidTime, otherDay } = observation.rowClasses!;
    const counts = {
      own, other_device: otherDevice, station_mismatch: stationMismatch,
      invalid_time: invalidTime, other_day: otherDay,
    };
    return Object.values(counts).every((n) => Number.isInteger(n) && n >= 0 && n <= 20) ? counts : undefined;
  } catch {
    return undefined;
  }
};
/** #499: the most recordings one delete request takes, the client's own bound. */
export const DELETE_LIMIT = 100;
const RECORDING_ID = /^[a-f0-9]{32}$/;
/** The HomeBase database delete command, the only page of a delete that can remove a recording. */
const DELETE_COMMAND = 10001;
/**
 * Whether a list read its capped HomeBase 3 day page by page with 10011 (#380).
 * Client 0.31.10 reports these pages as historyPages, an older client nothing.
 */
const pagedDay = (query: RecordingQuery, observation: RecordingObservation): boolean => {
  const pages: unknown = observation.historyPages;
  return query === 'list' && typeof pages === 'number' && pages > 0;
};
/**
 * The answer the bridge sends for a failed operation. The HTTP code and body
 * are the same as before #152. The client's original error is kept as the cause
 * for the playback diagnostics only.
 */
function bridgeError(error: unknown): RecordingError {
  if (error instanceof RecordingError) return error;
  let mapped: RecordingError;
  if (error instanceof EufyError && error.code === 'recording_expired')
    mapped = new RecordingError('recording_expired', 410);
  else if (['ENOSPC', 'EDQUOT', 'EROFS', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? ''))
    mapped = new RecordingError('recording_storage_unavailable', 503);
  else if (
    error instanceof EufyError &&
    [
      'history_changed',
      'history_completeness_unconfirmed',
      'invalid_history_page',
      'invalid_recording',
    ].includes(error.code)
  )
    mapped = new RecordingError('history_incomplete', 503);
  else mapped = new RecordingError('recording_unavailable', 503);
  mapped.cause = error;
  return mapped;
}

/** Keeps bridge handles, conversion and limits stable across both backends. */
type RecordingScope = 'full' | 'preview' | 'playback';
interface ListedRecording {
  record: MegaRecording;
  scope: RecordingScope | 'deletion';
}

export class MegaRecordings implements BackendRecordings {
  readonly diagnostics = new RecordingDiagnostics();
  private operation?: AbortController;
  private activePlayback?: AbortController;
  private activeDeletion?: AbortController;
  /** A late day query must not mint handles after its session was revoked. */
  private previewGeneration = 0;
  private references = new Map<string, ListedRecording & { expires: number }>();
  private contexts = new Map<string, { station: string; token: string }>();
  readonly metrics = {
    queries: 0,
    downloads: 0,
    completed: 0,
    remuxed: 0,
    transcoded: 0,
    cancelled: 0,
  };
  constructor(
    private client: () => EufyMegaClient | undefined,
    private devices: () => Device[],
    private liveBusy: () => boolean | 'live_busy' | 'live_stopping',
    private checkCapability: (serial: string) => Promise<RecordingScope> = async () => 'full',
    private readonly media = new RecordingTranscoder(),
    private readonly recorder?: RecordingQueryRecorder,
    private readonly allowDeletion = false,
  ) {}
  get busy(): boolean {
    return !!this.operation;
  }
  close(): void {
    this.operation?.abort();
    this.references.clear();
    this.revokePreviews();
  }
  /** A failed sign-in or inventory check must not preserve old preview rights. */
  revokePreviews(): void {
    this.previewGeneration++;
    this.activePlayback?.abort();
    this.activeDeletion?.abort();
    this.contexts.clear();
    for (const [id, ref] of this.references)
      if (ref.scope !== 'full') this.references.delete(id);
  }
  private checkPreviewSession(generation: number): void {
    if (generation !== this.previewGeneration) throw new RecordingError('recording_expired', 410);
  }
  /** A removed camera must not regain its old references if it returns later. */
  forgetCamera(serial: string): void {
    this.previewGeneration++;
    this.activeDeletion?.abort();
    this.contexts.delete(serial);
    for (const [id, ref] of this.references)
      if (ref.record.deviceId === serial) this.references.delete(id);
  }
  /** An opaque, per-camera owner reference. Never expose a station ID to the player. */
  context(serial: string, station: string): string {
    const current = this.contexts.get(serial);
    if (current?.station === station) return current.token;
    const token = randomBytes(16).toString('hex');
    this.contexts.set(serial, { station, token });
    return token;
  }
  private record(owner: string, report: RecordingQueryReport): void {
    try {
      this.recorder?.(owner, report);
    } catch {
      /* Diagnostics never alter a recording request. */
    }
  }
  /**
   * Runs one bridge request. `options(owner)` gives each client recording call
   * its signal, connection callbacks and observation callback. `camera` is the
   * recording's camera of a download, for its records (#403).
   */
  private async run<T>(
    signal: AbortSignal,
    query: RecordingQuery,
    owners: string[],
    action: (
      client: EufyMegaClient,
      abort: AbortSignal,
      options: (owner: string) => RecordingOperationOptions,
    ) => Promise<T>,
    camera?: string,
  ): Promise<T> {
    if (this.busy) throw new RecordingError('recording_busy', 409);
    const live = this.liveBusy();
    if (live)
      throw new RecordingError(live === 'live_stopping' ? 'live_stopping' : 'live_busy', 409);
    const started = performance.now();
    const client = this.client();
    if (!client?.connected) {
      // Refused before any client operation, so the client reports nothing (#152).
      for (const owner of owners)
        this.record(owner, { query, reason: 'client_disconnected', elapsedMs: elapsed(started), returned: 503, camera });
      throw new RecordingError('recording_unavailable', 503);
    }
    signal.throwIfAborted();
    const operation = (this.operation = new AbortController());
    const abort = () => operation.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 60000);
    const calls: RecordingCall[] = [];
    const options = (owner: string): RecordingOperationOptions => {
      const stages = connectionAttempt();
      const call: RecordingCall = { owner, connection: stages.detail };
      calls.push(call);
      return {
        signal: operation.signal,
        onProgress: stages.onProgress,
        onLookup: stages.onLookup,
        onObservation: (observation) => {
          call.observation = observation;
        },
      };
    };
    let failure: { error: unknown; answer: RecordingError } | undefined;
    try {
      return await action(client, operation.signal, options);
    } catch (error) {
      failure = { error, answer: bridgeError(error) };
      throw failure.answer;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (this.operation === operation) this.operation = undefined;
      if (this.activeDeletion === operation) this.activeDeletion = undefined;
      if (this.activePlayback === operation) this.activePlayback = undefined;
      this.report(query, owners, calls, failure, started, camera);
    }
  }
  /**
   * Records the client operations of one request (#152): each operation on an
   * experimental standalone owner except a successful thumbnail, each failed
   * operation on any owner, each list that read a capped HomeBase 3 day page
   * by page (#380), so a successful paged read shows in the log, each
   * HomeBase 2 day list with preview-only recordings (#550), and each
   * HomeBase 3 delete (#499). HomeBase 2 deletes have a separate log line. A generic
   * recording_unavailable that no client report explains is recorded with the
   * bridge's own reason.
   */
  private report(
    query: RecordingQuery,
    owners: string[],
    calls: RecordingCall[],
    failure: { error: unknown; answer: RecordingError } | undefined,
    started: number,
    camera?: string,
  ): void {
    const returned = failure?.answer.status ?? 200;
    for (const { owner, connection, observation } of calls) {
      if (!observation) continue;
      if (
        observation.code !== null ||
        (observation.owner === 'standalone' && query !== 'thumbnail') ||
        pagedDay(query, observation) ||
        (query === 'list' && hasPreviewOnly(observation)) ||
        query === 'delete'
      )
        this.record(owner, { query, observation, connection, returned, camera });
    }
    if (
      failure?.answer.code !== 'recording_unavailable' ||
      failure.error instanceof RecordingError ||
      calls.some((call) => call.observation && call.observation.code !== null)
    )
      return;
    // The latest operation reported success and the bridge failed after it, as
    // in a video conversion. The playback attempt keeps that cause.
    const last = calls.at(-1);
    if (last?.observation) return;
    // Otherwise the error came before the client's recording access, such as
    // client_closed, or from the bridge before any operation.
    const { error } = failure;
    for (const owner of last ? [last.owner] : owners)
      this.record(owner, {
        query,
        reason: error instanceof EufyError ? error.code : 'unclassified_error',
        remoteCode: error instanceof EufyError ? error.remoteCode : undefined,
        elapsedMs: elapsed(started),
        connection: last?.connection,
        returned: failure.answer.status,
        camera,
      });
  }
  private deviceMap(): Map<string, Device> {
    const map = new Map<string, Device>();
    for (const device of this.devices()) map.set(device.id, device);
    return map;
  }
  /** The owners of the given cameras, for a request refused before its operations. */
  private owners(serials: string[]): string[] {
    const byId = this.deviceMap();
    const result = new Set<string>();
    for (const serial of serials) {
      const device = byId.get(serial);
      if (device?.kind === 'camera') result.add(device.stationId);
    }
    return [...result];
  }
  private stations(serials: string[]): string[] {
    if (!serials.length || serials.length > 100)
      throw new RecordingError('recording_unavailable', 400);
    const byId = this.deviceMap();
    const result = new Set<string>();
    for (const serial of serials) {
      const device = byId.get(serial);
      if (!device || device.kind !== 'camera') throw new RecordingError('recording_unavailable', 400);
      result.add(device.stationId);
    }
    return [...result];
  }
  async list(serial: string, date: string, signal: AbortSignal) {
    return this.timeline([serial], date, signal);
  }
  /** Authenticated bridge diagnostic. Never forward rows or handles to HA. */
  async previewPaging(serial: string, date: string, signal: AbortSignal) {
    const owners = this.owners([serial]), owner = owners[0]!;
    return this.run(signal, 'list', owners, async (client, _abort, options) => {
      const generation = this.previewGeneration;
      if (await this.checkCapability(serial) === 'full')
        throw new RecordingError('capability_unavailable', 503);
      this.metrics.queries++;
      // The client counts why rows of its last page are no recording. Without a
      // readable count the report keeps its other fields.
      let classes: Record<string, number> | undefined;
      const settings = options(owner), observe = settings.onObservation;
      settings.onObservation = (observation) => {
        observe?.(observation);
        classes = previewClasses(observation);
      };
      const page = await client.listRecordingPreviews(owner, date, [serial], settings);
      this.checkPreviewSession(generation);
      if (!('paging' in page) || !page.paging || typeof page.paging !== 'object')
        throw new RecordingError('history_incomplete', 503);
      const { rows, advances, end } = page.paging as Record<string, unknown>;
      if (!Array.isArray(rows) || !rows.length || rows.length > 64 ||
          rows.some(n => !Number.isInteger(n) || n < 0 || n > 20) ||
          typeof advances !== 'number' || !Number.isInteger(advances) || advances < 0 || advances >= rows.length ||
          typeof end !== 'string' || !['end_reached','changed','limit','timeout','rejected'].includes(end))
        throw new RecordingError('history_incomplete', 503);
      // The first three counts divide a page. The client also counts a refused
      // reply, which `rows` does not list, so another total is not the last page.
      const counted = classes && classes.own! + classes.other_device! + classes.station_mismatch!;
      return { pages: rows.length, rows, advances, end, ...(counted === rows.at(-1) ? { classes } : {}) };
    });
  }
  async timeline(
    serials: string[],
    date: string,
    signal: AbortSignal,
    summary = false,
    tracking = false,
  ): Promise<RecordingPage> {
    return this.run(signal, 'list', this.owners(serials), async (client, _abort, options) => {
      if (!serials.length || serials.length > 100)
        throw new RecordingError('recording_unavailable', 400);
      const generation = this.previewGeneration;
      const byId = this.deviceMap();
      const scopes = new Map<string, RecordingScope>();
      const byStation = new Map<string, string[]>();
      for (const serial of serials) {
        const device = byId.get(serial);
        if (!device || device.kind !== 'camera') throw new RecordingError('recording_unavailable', 400);
        scopes.set(serial, await this.checkCapability(serial));
        let list = byStation.get(device.stationId);
        if (!list) { list = []; byStation.set(device.stationId, list); }
        list.push(serial);
      }
      const rows: ListedRecording[] = [], previews: string[] = [];
      let returned = 0, truncated = false, previewsEnded = true;
      // Preserve the full-history budget before optional preview continuation.
      const boundedOwner = (ids: string[]) => Number(scopes.get(ids[0]!) !== 'full');
      const ordered = [...byStation].sort((a,b) => boundedOwner(a[1]) - boundedOwner(b[1]));
      const previewDeadline = performance.now() + 50000;
      for (const [id, stationSerials] of ordered) {
        const bounded = scopes.get(stationSerials[0]!) !== 'full';
        if (stationSerials.some(serial => (scopes.get(serial) !== 'full') !== bounded))
          throw new RecordingError('history_incomplete', 503);
        this.metrics.queries++;
        const previewOptions = (): RecordingOperationOptions => {
          const settings = options(id);
          // A detection summary reads just one page. Its provisional playback
          // decisions can change after paging, so keep only the query outcome.
          if (summary) {
            const observe = settings.onObservation;
            settings.onObservation = (observation) => {
              try {
                const { previewOnly, ...query } = observation;
                observe?.(query);
              } catch { /* An unreadable diagnostic must not fail the calendar. */ }
            };
          }
          return { ...settings, previewFirstPageOnly: summary, previewDeadline };
        };
        const result = bounded
          ? await client.listRecordingPreviews(id, date, stationSerials, previewOptions())
          : await client.listRecordings(id, date, stationSerials, {
              ...options(id),
              ...(tracking && !summary && stationSerials.length > 1 ? { tracking: true } : {}),
            });
        if (bounded) {
          // Older clients cannot establish coverage even on a short page.
          const paged = Object.hasOwn(result, 'complete');
          const coverage: unknown = 'complete' in result ? result.complete : undefined;
          if (!('truncated' in result) || !Array.isArray(result.recordings) ||
              !Number.isInteger(result.returned) || result.returned < result.recordings.length ||
              typeof result.truncated !== 'boolean' ||
              (paged ? coverage !== false || !result.truncated || result.returned > (summary ? 20 : 1280)
                : result.returned > 20 || result.truncated !== (result.returned === 20)))
            throw new RecordingError('history_incomplete', 503);
          previews.push(...stationSerials);
          truncated ||= result.truncated;
          // A timeout or changed page also returns the rows it has. Older
          // clients do not say how the read ended.
          const { paging } = result as { paging?: { end?: unknown } };
          previewsEnded &&= paging?.end === 'end_reached';
        } else if (!('complete' in result) || result.complete !== true)
          throw new RecordingError('history_incomplete', 503);
        for (const record of result.recordings) {
          if (record.stationId !== id || !stationSerials.includes(record.deviceId))
            throw new RecordingError('history_incomplete', 503);
          const scope = scopes.get(record.deviceId)!;
          const play = scope === 'playback' && typeof record.playbackId === 'string' &&
            !!record.playbackId && record.playbackId !== record.id;
          rows.push({ record, scope: play || scope === 'full' ? scope : 'preview' });
        }
        // Never leak how many unselected sibling rows the station returned.
        returned += bounded ? result.recordings.length : result.returned;
      }
      if (previews.length) this.checkPreviewSession(generation);
      const now = Date.now();
      for (const [id, ref] of this.references)
        if (ref.expires <= now) this.references.delete(id);
      const expires = now + 15 * 60000;
      // References are scoped to this answer and owner. Never forward a client handle.
      const ids = rows.map(() => randomBytes(16).toString('hex'));
      const byOwner = new Map<string, Map<string, number | null>>();
      if (tracking && !summary) rows.forEach(({ record, scope }, i) => {
        if (scope !== 'full' || (byStation.get(record.stationId)?.length ?? 0) < 2) return;
        let handles = byOwner.get(record.stationId);
        if (!handles) byOwner.set(record.stationId, handles = new Map());
        handles.set(record.id, handles.has(record.id) ? null : i);
      });
      const recordings = rows.map(({ record, scope }, index) => {
        const id = ids[index]!;
        const handles = byOwner.get(record.stationId);
        const target = record.trackNextId && handles?.get(record.id) === index
          ? handles.get(record.trackNextId) : undefined;
        const next = target != null && record.start.startsWith(date+'T') &&
          rows[target]!.record.start.startsWith(date+'T') && rows[target]!.record.start > record.start
          ? ids[target] : undefined;
        // #532: calendar rows have the same wire format but no playback or
        // delete handles. Browsing a busy month must not evict an active list.
        const playbackId = scope === 'playback' && !summary ? randomBytes(16).toString('hex') : undefined;
        if (!summary) this.references.set(id, { record, scope: scope === 'full' ? 'full' : 'preview', expires });
        const deletionId = this.allowDeletion && scope !== 'full' && !summary && record.deletionId &&
          record.deletionId !== record.id && record.deletionId !== record.playbackId ? randomBytes(16).toString('hex') : undefined;
        if (deletionId) this.references.set(deletionId, { record, scope: 'deletion', expires });
        if (playbackId) this.references.set(playbackId, { record, scope: 'playback', expires });
        return {
          id,
          serial: record.deviceId,
          start: record.start,
          end: record.end,
          bytes: record.bytes,
          thumbnail: record.thumbnail,
          ring: record.ring === true,
          ...(scope === 'full' && record.linked === true ? { linked: true as const } : {}),
          ...(next && next !== id ? { track_next_id: next } : {}),
          ...(deletionId ? { deletion_id: deletionId } : {}),
          ...(playbackId ? { playback_id: playbackId } : {}),
        };
      });
      while (this.references.size > 20000)
        this.references.delete(this.references.keys().next().value!);
      return {
        recordings: recordings.sort(
          (a, b) => b.start.localeCompare(a.start) || a.id.localeCompare(b.id),
        ),
        returned,
        ...(previews.length
          ? { complete: false as const, preview_cameras: previews, truncated, previews_ended: previewsEnded }
          : { complete: true as const }),
      };
    });
  }
  async calendar(
    serials: string[],
    month: string,
    signal: AbortSignal,
  ): Promise<{ days: string[] }> {
    return this.run(signal, 'calendar', this.owners(serials), async (client, _abort, options) => {
      const generation = this.previewGeneration;
      let bounded = false;
      for (const serial of serials)
        if (await this.checkCapability(serial) !== 'full') bounded = true;
      const days = new Set<string>();
      for (const station of this.stations(serials)) {
        this.metrics.queries++;
        for (const day of await client.recordingCalendar(station, month, options(station))) days.add(day);
      }
      if (bounded) this.checkPreviewSession(generation);
      return { days: [...days].sort() };
    });
  }
  private reference(serial: string, id: string, scope: RecordingScope): ListedRecording {
    const ref = this.references.get(id);
    const device = this.deviceMap().get(serial);
    if (!ref || ref.record.deviceId !== serial || ref.expires <= Date.now() ||
        device?.kind !== 'camera' || device.stationId !== ref.record.stationId || (ref.scope === 'full') !== (scope === 'full'))
      throw new RecordingError('recording_expired', 410);
    return ref;
  }
  /**
   * #499: deletes 1 to DELETE_LIMIT recordings of bridge lists from their
   * HomeBase storage, with one client delete per HomeBase, one after the other,
   * and never again. Each confirmed HomeBase drops the IDs of its recordings.
   * A failure after a delete command was sent, also on an earlier HomeBase,
   * answers recording_delete_failed, because recordings may be gone.
   */
  async delete(items: RecordingRef[], signal: AbortSignal): Promise<{ deleted: number }> {
    if (
      !Array.isArray(items) ||
      items.length < 1 ||
      items.length > DELETE_LIMIT ||
      items.some((item) => typeof item?.serial !== 'string' || typeof item.id !== 'string' || !RECORDING_ID.test(item.id)) ||
      new Set(items.map((item) => item.id)).size !== items.length
    )
      throw new RecordingError('recording_unavailable', 400);
    const serials = [...new Set(items.map((item) => item.serial))];
    return this.run(signal, 'delete', this.owners(serials), async (client, _abort, options) => {
      for (const serial of serials)
        if (await this.checkCapability(serial) !== 'full') throw new RecordingError('capability_unavailable', 503);
      const byStation = new Map<string, { bridge: string[]; client: string[] }>();
      for (const { serial, id } of items) {
        const { record } = this.reference(serial, id, 'full');
        let group = byStation.get(record.stationId);
        if (!group) byStation.set(record.stationId, (group = { bridge: [], client: [] }));
        group.bridge.push(id);
        group.client.push(record.id);
      }
      let deleted = 0, sent = false;
      for (const [station, group] of byStation) {
        const settings = options(station), observe = settings.onObservation;
        let commands = 0;
        settings.onObservation = (observation) => {
          // The client reads the days again before its delete commands, so the
          // bounded page list always keeps the last delete command sent.
          commands = Array.isArray(observation.pages)
            ? observation.pages.filter((page) => page.command === DELETE_COMMAND).length : 0;
          observe?.(observation);
        };
        try {
          deleted += (await client.deleteRecordings(group.client, settings)).deleted;
        } catch (error) {
          if (sent || commands > 0) {
            const failed = new RecordingError('recording_delete_failed', 503);
            failed.cause = error;
            throw failed;
          }
          if (error instanceof EufyError && error.code === 'recording_expired')
            throw new RecordingError('recording_expired', 410);
          throw error;
        }
        sent = true;
        for (const id of group.bridge) this.references.delete(id);
      }
      return { deleted };
    });
  }
  async deleteSelected({ serial, id }: RecordingRef, signal: AbortSignal): Promise<SelectedDeletion> {
    const reject = (reason: RecordingDeletionResult['reason']): RecordingDeletionResult =>
      ({outcome:'rejected', reason, sends:0, resultCode:null});
    if (!this.allowDeletion || !RECORDING_ID.test(id)) return reject('changed');
    let attempted = false;
    try {
      return await this.run(signal, 'delete', this.owners([serial]), async (client, abort) => {
        const scope = await this.checkCapability(serial);
        if (scope === 'full') return reject('changed');
        const ref = this.reference(serial, id, scope);
        if (ref.scope !== 'deletion' || !ref.record.deletionId) return reject('expired');
        this.references.delete(id);
        this.activeDeletion = this.operation;
        attempted = true;
        return client.deleteHomeBase2Recording(ref.record.deletionId, abort);
      });
    } catch (error) {
      if (attempted) return {outcome:'unknown',reason:'uncertain',sends:null,resultCode:null};
      if (error instanceof RecordingError) {
        if (error.code === 'recording_expired') return reject('expired');
        if (error.code === 'recording_unavailable') return reject('disconnected');
        if (['live_busy','live_stopping','recording_busy'].includes(error.code)) return reject('busy');
      }
      return reject('changed');
    }
  }
  async thumbnail(serial: string, id: string, signal: AbortSignal): Promise<Buffer> {
    return this.run(signal, 'thumbnail', this.owners([serial]), async (client, _abort, options) => {
      const generation = this.previewGeneration;
      const { record, scope } = this.reference(serial, id, await this.checkCapability(serial));
      if (scope === 'playback' || scope === 'deletion') throw new RecordingError('recording_expired', 410);
      const data = await client.recordingThumbnail(record.id, options(record.stationId));
      if (scope === 'preview') this.checkPreviewSession(generation);
      return data;
    });
  }
  async video(serial: string, id: string, signal: AbortSignal,
    consume: (result: RecordingResult, signal: AbortSignal, context?: string) => Promise<void>,
    format: RecordingFormat = 'h264', hevcSupported = false, started?: (attempt: number) => void,
    context?: string): Promise<void> {
    const observation = this.diagnostics.begin(format);
    try { started?.(observation.data.attempt); } catch { /* Diagnostic delivery is optional. */ }
    try {
      await this.run(signal, 'download', this.owners([serial]), async (client, abort, options) => {
        const scope = await this.checkCapability(serial);
        const { record, scope: granted } = this.reference(serial, id, scope);
        const downloadId = granted === 'playback' ? record.playbackId : record.id;
        if (!downloadId || scope === 'preview' || granted !== scope)
          throw new RecordingError('capability_unavailable', 503);
        // An older integration, or stale full-history state, cannot request a
        // memory-only clip. Check before contacting either the station or the key service.
        const expected = granted === 'playback' ? this.context(serial, record.stationId) : undefined;
        if (context !== expected) throw new RecordingError('recording_expired', 410);
        if (expected !== undefined) this.activePlayback = this.operation;
        this.metrics.downloads++;
        observation.stage('download');
        let transfer: RecordingDownload | undefined;
        const directory = await (granted === 'playback' ? memoryRecordingWorkspace() : recordingWorkspace());
        const video = join(directory, 'video'), audio = join(directory, 'audio');
        // Raw AAC-ELD has no framing of its own, so keep each unit's length (#264),
        // and collect video frame timestamps so muxing aligns audio and video.
        const frames = new AudioFrameLog();
        const videoFrames = new VideoFrameLog();
        try {
          transfer = await client.downloadRecording(downloadId, {
            ...options(record.stationId),
            onFrameTiming: frames.add,
            onVideoFrameTiming: videoFrames.add,
          });
          const videoWriter = createWriteStream(video, { mode: 0o600 });
          const audioWriter = createWriteStream(audio, { mode: 0o600 });
          const downloads = [
            pipeline(transfer.video, videoWriter, { signal: abort }),
            pipeline(transfer.audio, audioWriter, { signal: abort }),
            transfer.completed,
          ] as const;
          // On any write/transfer error cancel the source and wait for both writers.
          let result;
          try { [, , result] = await Promise.all(downloads); }
          catch (error) { await transfer.cancel(); await Promise.allSettled(downloads); throw error; }
          if (!result.complete) {
            // The HTTP answer stays recording_unavailable. The attempt keeps why the transfer ended (#152).
            const incomplete = new RecordingError('recording_unavailable', 503);
            incomplete.cause = { code: `transfer_${result.reason}` };
            throw incomplete;
          }
          const metadata = transfer.metadata;
          const codec =
            metadata.videoCodec === 'h264' ? 'h264' : metadata.videoCodec === 'h265' ? 'hevc' : null;
          const audioBytes = audioWriter.bytesWritten;
          observation.data.source_bytes = videoWriter.bytesWritten + audioBytes;
          observation.stage('conversion');
          const output = await this.media.muxResult(
            { videoCodec: codec, fps: metadata.fps, audioCodec: metadata.audioCodec },
            { video, audio: audioBytes ? audio : undefined, output: join(directory, 'output.mp4'), audioFrames: frames, videoFrames },
            abort,
            format,
            hevcSupported,
            { attempt: observation.data.attempt, mark: observation.conversion, progress: observation.progress, limits: observation.data.limits },
          );
          observation.data.output_bytes = output.size;
          observation.data.media = output.media;
          observation.stage('transfer');
          if (output.media.processing !== 'remux') this.metrics.transcoded++;
          else this.metrics.remuxed++;
          this.metrics.completed++;
          if (expected !== undefined && (this.contexts.get(serial)?.token !== expected ||
              this.deviceMap().get(serial)?.stationId !== record.stationId))
            throw new RecordingError('recording_expired', 410);
          await consume(output, abort, expected);
        } finally {
          observation.cleanup();
          if (abort.aborted) { this.metrics.cancelled++; observation.finish("cancelled"); }
          try { await transfer?.cancel(); if (transfer) observation.data.source_cancel_confirmed = true; }
          catch (error) { observation.data.source_cancel_confirmed = false; throw error; }
          finally {
            try { await rm(directory, { recursive: true, force: true }); observation.data.files_removed = true; }
            catch (error) { observation.data.files_removed = false; throw error; }
          }
        }
      }, serial);
      if (observation.data.outcome !== 'cancelled') observation.finish('completed');
    } catch (error) {
      observation.finish(signal.aborted || observation.data.outcome === 'cancelled' ? 'cancelled' : 'failed', error);
      throw error;
    }
  }
}
