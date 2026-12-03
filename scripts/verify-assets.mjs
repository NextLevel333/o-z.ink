#!/usr/bin/env node
// Verifies that original files and their public/ (and optionally dist/) copies are
// byte-identical to the legacy-v1 production snapshot. Read-only; exits 1 on any mismatch.
//   node scripts/verify-assets.mjs          -> originals + public/
//   node scripts/verify-assets.mjs --dist   -> also dist/ (run after `npm run build`)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REF = 'legacy-v1';
const EXPECTED_COMMIT = '97384202ada9bf921037c3164cb7f39417a97574';
// Files the live site serves that must be reproduced in the public build.
const SITE_ASSETS = ['CNAME'];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const git = (args, opts = {}) => execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024, ...opts });

const failures = [];
let checked = 0;

function compare(label, path, expectedHash) {
  checked++;
  if (!existsSync(path)) return failures.push(`${label}: missing ${path}`);
  const actual = sha256(readFileSync(path));
  if (actual !== expectedHash) failures.push(`${label}: hash mismatch ${path}`);
}

const commit = git(['rev-parse', `${REF}^{commit}`], { encoding: 'utf8' }).trim();
if (commit !== EXPECTED_COMMIT) {
  console.error(`${REF} resolves to ${commit}, expected ${EXPECTED_COMMIT}`);
  process.exit(1);
}

const legacyFiles = git(['ls-tree', '-r', '-z', '--name-only', REF], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
const legacyHash = new Map(legacyFiles.map((f) => [f, sha256(git(['cat-file', 'blob', `${REF}:${f}`]))]));

// 1. Every original tracked file is unchanged in the working tree.
for (const [file, hash] of legacyHash) compare('original', file, hash);

// 2. Public build inputs (and optionally build output): CNAME must match; no raw originals may ship.
const roots = ['public', ...(process.argv.includes('--dist') ? ['dist'] : [])];
for (const root of roots) {
  for (const file of SITE_ASSETS) compare(root, join(root, file), legacyHash.get(file));
  for (const leaked of ['images', 'styles.css', 'script.js', 'cursor.svg']) {
    checked++;
    if (existsSync(join(root, leaked))) failures.push(`${root}/${leaked}: raw legacy asset must not ship`);
  }
}

if (failures.length) {
  console.error(`Asset verification FAILED (${failures.length} problem(s)):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(
  `Asset verification passed: ${checked} file checks against ${REF} (${commit.slice(0, 7)}); ` +
    `${legacyFiles.length} originals, roots: ${roots.join(', ')}.`,
);
