// Runs with --network none: no Eufy/HA/physical network is reachable.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const child = spawn(process.execPath, ['dist/main.js'], { stdio: 'inherit' });
// Registered at once, so an exit while the test waits keeps its code for the finally block.
const exited = once(child, 'exit');
try {
  let response;
  for (let attempt = 0; attempt < 30; attempt++) {
    try { response = await fetch('http://127.0.0.1:8080/v1/state', { headers: { Authorization: `Bearer ${process.env.EUFY_BRIDGE_TOKEN}` } }); break; }
    catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.equal(response?.status, 200);
  let state = await response.json();
  // The bridge listens before it restores, so an early read can see 'connecting' while it finds no saved login. Wait for that to settle.
  for (let attempt = 0; attempt < 50 && state.auth === 'connecting'; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    state = await (await fetch('http://127.0.0.1:8080/v1/state', { headers: { Authorization: `Bearer ${process.env.EUFY_BRIDGE_TOKEN}` } })).json();
  }
  assert.equal(state.protocol, 1);
  assert.equal(state.auth, 'unconfigured');
  assert.deepEqual(state.cameras, []);
  assert.equal((await fetch('http://127.0.0.1:8080/v1/state')).status, 401);
  console.log('Container startup, authentication and empty-account state passed');
} finally {
  child.kill('SIGTERM');
  const [code] = await exited;
  assert.equal(code, 0);
  console.log('Graceful container shutdown passed');
}
