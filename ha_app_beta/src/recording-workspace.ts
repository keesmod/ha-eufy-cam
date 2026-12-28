import { mkdir, mkdtemp, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { RecordingError } from './errors.js';

/** #550. The app container has a private tmpfs. Never spill selected media to /data. */
export async function memoryRecordingWorkspace(): Promise<string> {
  const parent = '/dev/shm';
  const info = await statfs(parent).catch(() => undefined);
  if (info?.type !== 0x01021994) throw new RecordingError('recording_storage_unavailable', 503);
  return mkdtemp(join(parent, 'eufy-clip-'));
}

let root: Promise<string> | undefined;
/** Private per-process workspace, including recovery after a bridge crash. */
export function recordingWorkspace(): Promise<string> {
  root ??= (async () => {
    const parent = process.env.EUFY_DATA_DIR ?? '/data', own = `eufy-recording-${process.pid}`;
    for (const name of await readdir(parent)) {
      const match = /^eufy-recording-([1-9][0-9]*)$/.exec(name);
      if (!match) continue;
      if (name !== own) {
        try { process.kill(Number(match[1]), 0); continue; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
      }
      await rm(join(parent, name), { recursive: true, force: true });
    }
    const path = join(parent, own);
    await mkdir(path, { mode: 0o700 });
    return path;
  })().catch((error) => {
    root = undefined;
    throw error;
  });
  return root.then(path => mkdtemp(join(path, 'clip-')));
}
