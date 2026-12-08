import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordingWorkspace } from '../src/recording-workspace.js';

test('recordingWorkspace resets its memoized promise after an initialization failure', async () => {
  const previous = process.env.EUFY_DATA_DIR;
  const missing = join(tmpdir(), `missing-eufy-dir-${process.pid}-${Date.now()}`);
  const valid = mkdtempSync(join(tmpdir(), 'eufy-workspace-ok-'));
  try {
    process.env.EUFY_DATA_DIR = missing;
    await assert.rejects(recordingWorkspace(), { code: 'ENOENT' });
    process.env.EUFY_DATA_DIR = valid;
    const clipDir = await recordingWorkspace();
    assert.ok(existsSync(clipDir));
    rmSync(clipDir, { recursive: true, force: true });
  } finally {
    if (previous === undefined) delete process.env.EUFY_DATA_DIR;
    else process.env.EUFY_DATA_DIR = previous;
    rmSync(valid, { recursive: true, force: true });
  }
});
