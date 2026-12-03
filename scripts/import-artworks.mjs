// Imports the 15 published legacy artworks into Supabase, through the same RLS rules as the dashboard.
// Uses only the PUBLIC anon key plus an interactive administrator login (password + TOTP code).
// No service-role key is needed, and nothing is written to disk. Safe to re-run (matches on legacy_id).
//
//   npm run import:artworks -- --dry-run     validate local files only, no network
//   npm run import:artworks                  real import (needs PUBLIC_SUPABASE_URL / PUBLIC_SUPABASE_ANON_KEY)
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import sharp from 'sharp';

const WIDTHS = [480, 800, 1200];
const dryRun = process.argv.includes('--dry-run');

const data = JSON.parse(await readFile(new URL('../src/data/artworks.json', import.meta.url), 'utf8'));
const items = data.artworks.filter((a) => a.status === 'published').sort((a, b) => a.position - b.position);

async function load(item) {
  const files = {};
  for (const w of WIDTHS) {
    const buf = await readFile(new URL(`../public/art/${item.slug}-${w}.webp`, import.meta.url));
    const meta = await sharp(buf).metadata();
    if (meta.format !== 'webp') throw new Error(`${item.slug}-${w}.webp is not WebP`);
    if (buf.length > 5 * 1024 * 1024) throw new Error(`${item.slug}-${w}.webp exceeds 5 MB`);
    files[w] = { buf, width: meta.width, height: meta.height };
  }
  return files;
}

const prepared = [];
for (const item of items) prepared.push({ item, files: await load(item) });
console.log(`Validated ${prepared.length} published artworks (${WIDTHS.join('/')} px WebP variants).`);
if (dryRun) {
  console.log('Dry run: no network access, nothing imported.');
  process.exit(0);
}

const url = process.env.PUBLIC_SUPABASE_URL;
const anon = process.env.PUBLIC_SUPABASE_ANON_KEY;
if (!url || !anon) throw new Error('Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY (public values only).');
const { createClient } = await import('@supabase/supabase-js');
const db = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });

function ask(question, hidden = false) {
  let muted = false;
  const out = new Writable({
    write(chunk, enc, cb) {
      if (!muted) process.stdout.write(chunk, enc);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
    muted = hidden;
  });
}

const email = await ask('Administrator email: ');
const password = await ask('Password (hidden): ', true);
const signIn = await db.auth.signInWithPassword({ email, password });
if (signIn.error) throw new Error(`Sign-in failed: ${signIn.error.message}`);
const factors = await db.auth.mfa.listFactors();
const totp = factors.data?.totp?.find((f) => f.status === 'verified');
if (!totp) throw new Error('No verified TOTP factor. Sign in to /admin/ once and enrol two-factor first.');
const code = await ask('Authenticator code: ');
const mfa = await db.auth.mfa.challengeAndVerify({ factorId: totp.id, code });
if (mfa.error) throw new Error(`Two-factor verification failed: ${mfa.error.message}`);
console.log('Signed in with two-factor (aal2).');

const BUCKET = 'artwork';
const must = (res, what) => {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
};

let created = 0;
let skipped = 0;
for (const { item, files } of prepared) {
  const existing = must(await db.from('artworks').select('id,status').eq('legacy_id', item.id).maybeSingle(), `lookup ${item.id}`);
  if (existing?.status === 'published') {
    skipped++;
    console.log(`= ${item.title}: already imported`);
    continue;
  }
  const largest = files[1200];
  let id = existing?.id;
  if (!id) {
    const row = must(
      await db
        .from('artworks')
        .insert({
          title: item.title,
          description: item.description ?? '',
          alt_text: item.alt ?? `${item.title} tattoo by O-Z.INK`,
          status: 'draft',
          position: item.position,
          width: largest.width,
          height: largest.height,
          legacy_id: item.id,
        })
        .select('id')
        .single(),
      `insert ${item.id}`,
    );
    id = row.id;
  }
  // Files are private until the final publish step, so a failure here leaves only a draft that a re-run resumes.
  const opts = { contentType: 'image/webp', upsert: true };
  must(await db.storage.from(BUCKET).upload(`${id}/master.webp`, largest.buf, opts), `master ${item.id}`);
  for (const w of WIDTHS) {
    must(await db.storage.from(BUCKET).upload(`${id}/${w}.webp`, files[w].buf, opts), `${w}px ${item.id}`);
  }
  must(await db.from('artworks').update({ status: 'published', position: item.position }).eq('id', id), `publish ${item.id}`);
  created++;
  console.log(`+ ${item.title}`);
}

const featured = items.find((a) => a.featured);
if (featured) {
  const row = must(await db.from('artworks').select('id').eq('legacy_id', featured.id).single(), 'featured lookup');
  must(await db.from('artworks').update({ featured: false }).eq('featured', true), 'clear featured');
  must(await db.from('artworks').update({ featured: true }).eq('id', row.id), 'set featured');
}

await db.auth.signOut();
console.log(`Done. Imported ${created}, already present ${skipped}. Original artwork was not modified.`);
