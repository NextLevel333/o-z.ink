import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';

// Opt-in probe, only collected when OZINK_TIMEOUT_PROBE is set (see playwright.config.ts).
//   internal: Playwright's own test timeout fires; the runner tears the servers down.
//   external: the test hangs until an outer `timeout` kills the runner; scripts/supervise.mjs
//             must then stop the orphaned servers.
// The probe prints the listening server PIDs so the caller can verify they no longer exist.
const mode = process.env.OZINK_TIMEOUT_PROBE;

test(`temporary servers terminate on ${mode} timeout`, async ({ request }) => {
  expect(['internal', 'external']).toContain(mode);
  expect((await request.get('http://127.0.0.1:4321/')).ok()).toBe(true);
  expect((await request.get('http://127.0.0.1:4322/index.html')).ok()).toBe(true);

  const listeners = execFileSync('ss', ['-ltnpH', '( sport = :4321 or sport = :4322 )'], { encoding: 'utf8' });
  const pids = [...new Set([...listeners.matchAll(/pid=(\d+)/g)].map((m) => m[1]))];
  const tree = execFileSync('ps', ['-o', 'pid=,ppid=,pgid=,args=', '-p', pids.join(',')], { encoding: 'utf8' });
  console.log(`OZINK_PROBE_PIDS=${pids.join(',')}`);
  console.log(tree.trimEnd());

  test.setTimeout(mode === 'internal' ? 15_000 : 0);
  await new Promise(() => {});
});
