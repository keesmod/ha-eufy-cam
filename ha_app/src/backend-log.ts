import { diagnosticModel } from './discovery-diagnostics.js';

/** Code and optional bounded discovery detail, never a raw error or inventory. */
export function logBackendFault(code: string, detail?: string): void {
  console.error('Eufy backend:', code, ...(detail ? [detail] : []));
}

export function logDiscoveryDiagnostic(line: string): void {
  console.info('Eufy discovery:', line);
}

/** A standalone camera the library did not admit while the option is on. Model code only. */
export function logStandaloneNotAdmitted(model: unknown): void {
  // Revalidate at this logging boundary. Never log an ID, name or raw value.
  console.info(
    'Eufy experimental standalone:',
    `model=${diagnosticModel(model)} is not admitted to the experimental route. The option is on, but the bundled library allows that route only for specific standalone models, so this camera stays standalone_transport_unverified without a connection attempt.`,
  );
}

/** A model code the library admitted by its camera type, without a listed profile. Model code only. */
export function logModelVariant(model: unknown): void {
  // Revalidate at this logging boundary. Never log an ID, name or raw value.
  console.info(
    'Eufy model variant:',
    `model=${diagnosticModel(model)} is not a listed model. It is treated like the listed model of its camera type, only for snapshots, live view, recordings and events, and is not yet confirmed on hardware, see docs/COMPATIBILITY.md`,
  );
}

/** Listed cameras of live_max_seconds_cameras that match no camera of the inventory (#381). Counts only. */
export function logLiveLimitUnmatched(unmatched: unknown, listed: unknown): void {
  // Revalidate at this logging boundary. Never log a serial or a raw value.
  const count = (value: unknown) => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 100 ? (value as number) : undefined);
  const missing = count(unmatched);
  const total = count(listed);
  if (missing === undefined || total === undefined || missing > total) return;
  console.info(
    'Eufy live bound:',
    `${missing} of the ${total} cameras in live_max_seconds_cameras ${missing === 1 ? 'is' : 'are'} not a camera of this account and ${missing === 1 ? 'keeps' : 'keep'} no own limit. Check their serials, see docs/USAGE.md`,
  );
}
