// Fails (exit 1) if a directory contains privileged credentials. Prints file names and counts only, never values.
// Allowed: Supabase publishable keys (sb_publishable_*), anon JWTs, and library strings that merely mention "service_role".
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SECRET_KEY = /sb_secret_[A-Za-z0-9_-]{20,}/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const JWT = /eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g;

export function scanText(text) {
  const found = { secretKeys: 0, privateKeys: 0, serviceRoleJwts: 0 };
  found.secretKeys = (text.match(SECRET_KEY) ?? []).length;
  found.privateKeys = (text.match(PRIVATE_KEY) ?? []).length;
  for (const m of text.matchAll(JWT)) {
    try {
      const payload = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') found.serviceRoleJwts++;
    } catch {
      // not a decodable JWT payload
    }
  }
  return found;
}

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else yield p;
  }
}

if (process.argv[1]?.endsWith('check-credentials.mjs')) {
  const roots = process.argv.slice(2);
  if (!roots.length) {
    console.error('usage: node scripts/check-credentials.mjs <dir>...');
    process.exit(2);
  }
  let bad = 0;
  let scanned = 0;
  for (const root of roots) {
    for (const f of files(root)) {
      scanned++;
      const r = scanText(readFileSync(f).toString('latin1'));
      const n = r.secretKeys + r.privateKeys + r.serviceRoleJwts;
      if (n) {
        bad += n;
        console.error(`PRIVILEGED CREDENTIAL: ${f} (secret keys ${r.secretKeys}, private keys ${r.privateKeys}, service_role JWTs ${r.serviceRoleJwts})`);
      }
    }
  }
  console.log(`credential scan: ${scanned} files, ${bad} privileged matches`);
  process.exit(bad ? 1 : 0);
}
