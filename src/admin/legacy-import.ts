import type { SupabaseClient } from '@supabase/supabase-js';
import legacyData from '../data/artworks.json';

/**
 * One-time import of the artwork that was on the original website. Runs in the signed-in dashboard, so every
 * database and storage call goes through the same RLS and MFA (aal2) rules as any other admin action.
 * It uses the already-optimized WebP files shipped with the site; the original images are never touched.
 */

interface LegacyRecord {
  id: string;
  slug: string;
  title: string | null;
  status: string;
  position: number;
  alt: string | null;
  description: string | null;
}
const legacy = legacyData as unknown as { artworks: LegacyRecord[] };

const BUCKET = 'artwork';
const WIDTHS = [480, 800, 1200] as const;
const MAX_BYTES = 5 * 1024 * 1024;

export interface LegacyEntry {
  id: string;
  slug: string;
  title: string;
  description: string;
  alt: string;
  position: number;
}

export interface LegacyItem extends LegacyEntry {
  width: number;
  height: number;
  files: Record<(typeof WIDTHS)[number], Blob>;
}

export const legacyAlt = (title: string) => `${title}, custom tattoo artwork by O-Z.INK`;

/** The artwork that was published on the old site, in its original order (archived leftovers are not imported). */
export function legacyEntries(): LegacyEntry[] {
  return legacy.artworks
    .filter((a): a is LegacyRecord & { title: string } => a.status === 'published' && Boolean(a.title))
    .sort((a, b) => a.position - b.position)
    .map((a) => ({
      id: a.id,
      slug: a.slug,
      title: a.title,
      description: a.description ?? '',
      alt: a.alt ?? legacyAlt(a.title),
      position: a.position,
    }));
}

export const LEGACY_COUNT = legacyEntries().length;

const isWebp = (b: Uint8Array) =>
  b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP';

/** Downloads and checks the three optimized files for one piece. */
export async function loadLegacyFiles(entry: LegacyEntry, fetcher: typeof fetch = fetch): Promise<LegacyItem> {
  const files = {} as LegacyItem['files'];
  for (const w of WIDTHS) {
    const res = await fetcher(`${import.meta.env.BASE_URL}art/${entry.slug}-${w}.webp`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Could not read the ${w}px image for "${entry.title}".`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!isWebp(bytes) || bytes.length > MAX_BYTES) throw new Error(`The ${w}px image for "${entry.title}" is not a valid WebP file.`);
    files[w] = new Blob([bytes], { type: 'image/webp' });
  }
  const bitmap = await createImageBitmap(files[1200]);
  const { width, height } = bitmap;
  bitmap.close();
  return { ...entry, width, height, files };
}

export interface ImportResult {
  imported: number;
  skipped: number;
}

const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
};

/**
 * Safe to run more than once. Each piece is matched on its permanent legacy id (a unique column), so nothing
 * is ever duplicated. A piece you have since hidden or archived is left alone; an interrupted draft resumes.
 * Files go to the private bucket first and the row is published last, so a failure never exposes anything.
 */
export async function runImport(
  db: SupabaseClient,
  entries: LegacyEntry[],
  load: (entry: LegacyEntry) => Promise<LegacyItem>,
  onProgress: (done: number, total: number, title: string) => void = () => undefined,
): Promise<ImportResult> {
  let imported = 0;
  let skipped = 0;
  for (const [i, entry] of entries.entries()) {
    onProgress(i, entries.length, entry.title);
    const existing = must(await db.from('artworks').select('id,status').eq('legacy_id', entry.id).maybeSingle(), `Looking up "${entry.title}"`);
    if (existing && existing.status !== 'draft') {
      skipped++;
      continue;
    }
    const item = await load(entry);
    let id: string | undefined = existing?.id;
    if (!id) {
      const row = must(
        await db
          .from('artworks')
          .insert({
            title: entry.title,
            description: entry.description,
            alt_text: entry.alt,
            status: 'draft',
            position: entry.position,
            width: item.width,
            height: item.height,
            legacy_id: entry.id,
          })
          .select('id')
          .single(),
        `Creating "${entry.title}"`,
      );
      id = (row as { id: string }).id;
    }
    const opts = { contentType: 'image/webp', upsert: true };
    must(await db.storage.from(BUCKET).upload(`${id}/master.webp`, item.files[1200], opts), `Uploading "${entry.title}"`);
    for (const w of WIDTHS) must(await db.storage.from(BUCKET).upload(`${id}/${w}.webp`, item.files[w], opts), `Uploading "${entry.title}"`);
    const published = must(
      await db.from('artworks').update({ status: 'published', position: entry.position }).eq('id', id).select('id'),
      `Publishing "${entry.title}"`,
    );
    if (!published?.length) throw new Error(`Publishing "${entry.title}": not permitted.`);
    imported++;
  }
  onProgress(entries.length, entries.length, '');
  return { imported, skipped };
}
