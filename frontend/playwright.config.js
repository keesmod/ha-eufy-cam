import { defineConfig } from '@playwright/test';
// webrtc.spec.js starts go2rtc and coturn on fixed ports, so at most one of its
// tests runs per machine. Its tests are fully parallel so that --shard spreads
// them over the CI shards, which each run on their own runner.
export default defineConfig({
  testDir: '.',
  use: { headless: true },
  reporter: 'list',
  projects: [
    { name: 'card', testMatch: '*.spec.js', testIgnore: 'webrtc.spec.js' },
    { name: 'webrtc', testMatch: 'webrtc.spec.js', fullyParallel: true, workers: 1 },
  ],
});
