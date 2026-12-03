#!/usr/bin/env node
// Runs a temporary test server and guarantees it stops when its launcher disappears.
//
// Playwright starts each webServer in its own process group and stops it only from its own
// exit/SIGINT/teardown paths. If the runner is killed by SIGTERM or SIGKILL (for example by an
// outer `timeout`), those paths never run and the servers would be orphaned. This wrapper polls
// its parent PID and terminates the server as soon as the launcher is gone.
//
// Usage (from a shell, use `exec` so the launcher is the direct parent):
//   exec node scripts/supervise.mjs <command> [args...]
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('supervise: missing command');
  process.exit(2);
}

const launcher = process.ppid;
const child = spawn(command, args, { stdio: 'inherit' });
let stopping = false;

// When the launcher has died, our stderr pipe is closed; a failed log write must not crash us.
process.stderr.on('error', () => {});

function stop(reason, signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  child.kill(signal);
  setTimeout(() => child.kill('SIGKILL'), 4_000).unref();
  console.error(`supervise: stopping ${command} (pid ${child.pid}): ${reason}`);
}

const watch = setInterval(() => {
  if (process.ppid !== launcher) stop(`launcher pid ${launcher} exited`);
}, 500);

child.on('error', (error) => {
  console.error(`supervise: failed to start ${command}: ${error.message}`);
  process.exit(127);
});
child.on('exit', (code, signal) => {
  clearInterval(watch);
  process.exit(code ?? 128 + (signal ? constants.signals[signal] ?? 0 : 0));
});
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => stop(`received ${signal}`, signal));
}
