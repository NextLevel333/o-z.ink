import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Extracted copy of the production snapshot, created with:
//   mkdir /tmp/ozink-legacy-v1 && git archive legacy-v1 | tar -x -C /tmp/ozink-legacy-v1
const LEGACY_DIR = process.env.LEGACY_DIR ?? '/tmp/ozink-legacy-v1';
// Legacy parity is opt-in (PARITY=1): it only passes against the faithful page kept in
// docs/legacy-reference/index.faithful.astro.txt, not the redesign. Default run = redesign smoke tests.
const PARITY = process.env.PARITY === '1';
if (PARITY && !existsSync(`${LEGACY_DIR}/index.html`)) {
  throw new Error(`Legacy snapshot not found at ${LEGACY_DIR}. See playwright.config.ts for the extraction command.`);
}

// Opt-in timeout-cleanup probe (tests/e2e/timeout-cleanup.probe.ts): OZINK_TIMEOUT_PROBE=internal|external.
const PROBE = Boolean(process.env.OZINK_TIMEOUT_PROBE);
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: PROBE ? '**/*.probe.ts' : PARITY ? '**/parity.spec.ts' : '**/smoke.spec.ts',
  outputDir: PROBE ? 'test-results/timeout-probe' : 'test-results',
  // Generated per run from the legacy server; never committed.
  snapshotPathTemplate: '{testDir}/../../test-results/parity-baseline/{arg}{ext}',
  updateSnapshots: 'none',
  globalTimeout: 170_000,
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  reporter: PROBE ? [['list']] : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: { ...devices['Desktop Chrome'], trace: 'off' },
  // Servers run under scripts/supervise.mjs so they stop even if the runner itself is killed.
  webServer: [
    {
      name: 'astro',
      command: 'exec node scripts/supervise.mjs ./node_modules/.bin/astro preview --host 127.0.0.1 --port 4321',
      url: 'http://127.0.0.1:4321/',
      env: { ASTRO_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: false,
      timeout: 30_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
    ...(PARITY || PROBE ? [{
      name: 'legacy',
      command: `exec node scripts/supervise.mjs python3 scripts/legacy-server.py --bind 127.0.0.1 --port 4322 --directory ${shellQuote(LEGACY_DIR)}`,
      url: 'http://127.0.0.1:4322/index.html',
      reuseExistingServer: false,
      timeout: 30_000,
      gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5_000 },
    }] : []),
  ],
});
