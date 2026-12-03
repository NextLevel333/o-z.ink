import { readFileSync } from 'node:fs';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { legacyEntries, loadLegacyFiles, runImport, type LegacyEntry, type LegacyItem } from '../../src/admin/legacy-import';

interface Row {
  id: string;
  status: string;
  legacy_id: string;
  title: string;
  position: number;
}

/** Minimal in-memory stand-in for the Supabase client calls used by the importer. */
function fakeDb(initial: Row[] = []) {
  const rows = [...initial];
  const uploads: string[] = [];
  const db = {
    from: () => ({
      select: () => ({
        eq: (_c: string, v: string) => ({ maybeSingle: async () => ({ data: rows.find((r) => r.legacy_id === v) ?? null, error: null }) }),
      }),
      insert: (v: Omit<Row, 'id'> & { status: string }) => ({
        select: () => ({
          single: async () => {
            if (rows.some((r) => r.legacy_id === v.legacy_id)) return { data: null, error: { message: 'duplicate key' } };
            const row = { ...v, id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}` } as Row;
            rows.push(row);
            return { data: { id: row.id }, error: null };
          },
        }),
      }),
      update: (v: Partial<Row>) => ({
        eq: (_c: string, id: string) => ({
          select: async () => {
            const r = rows.find((x) => x.id === id);
            if (r) Object.assign(r, v);
            return { data: r ? [{ id }] : [], error: null };
          },
        }),
      }),
    }),
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => {
          uploads.push(`${bucket}/${path}`);
          return { data: {}, error: null };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient, rows, uploads };
}

const fakeLoad = async (e: LegacyEntry): Promise<LegacyItem> => {
  const blob = new Blob(['x'], { type: 'image/webp' });
  return { ...e, width: 1200, height: 1500, files: { 480: blob, 800: blob, 1200: blob } };
};

describe('legacy artwork import', () => {
  it('selects exactly the 15 published pieces in original order, none archived', () => {
    const entries = legacyEntries();
    expect(entries).toHaveLength(15);
    expect(entries.map((e) => e.position)).toEqual([...Array(15).keys()].map((i) => i + 1));
    expect(entries.every((e) => e.title && e.alt)).toBe(true);
    expect(new Set(entries.map((e) => e.id)).size).toBe(15);
  });

  it('ships a valid WebP set for every piece', async () => {
    const files = (path: string) => new Uint8Array(readFileSync(path));
    const fetcher = (async (url: string) => {
      const bytes = files(`public${String(url).replace(/^\/?/, '/')}`);
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    }) as unknown as typeof fetch;
    const g = globalThis as unknown as { createImageBitmap?: unknown };
    g.createImageBitmap = async () => ({ width: 1200, height: 1500, close() {} });
    for (const e of legacyEntries()) expect((await loadLegacyFiles(e, fetcher)).files[1200].size).toBeGreaterThan(1000);
  });

  it('imports all 15 as published, in order, into the private bucket only', async () => {
    const { db, rows, uploads } = fakeDb();
    const r = await runImport(db, legacyEntries(), fakeLoad);
    expect(r).toEqual({ imported: 15, skipped: 0 });
    expect(rows.every((x) => x.status === 'published')).toBe(true);
    expect(rows.map((x) => x.position)).toEqual([...Array(15).keys()].map((i) => i + 1));
    expect(uploads).toHaveLength(15 * 4);
    expect(uploads.every((u) => u.startsWith('artwork/'))).toBe(true);
  });

  it('prevents duplicates when run twice', async () => {
    const { db, rows } = fakeDb();
    await runImport(db, legacyEntries(), fakeLoad);
    const again = await runImport(db, legacyEntries(), fakeLoad);
    expect(again).toEqual({ imported: 0, skipped: 15 });
    expect(rows).toHaveLength(15);
  });

  it('resumes a draft but never republishes hidden or archived work', async () => {
    const [a, b, c] = legacyEntries();
    const { db, rows } = fakeDb([
      { id: 'd', status: 'draft', legacy_id: a.id, title: a.title, position: a.position },
      { id: 'h', status: 'hidden', legacy_id: b.id, title: b.title, position: b.position },
      { id: 'x', status: 'archived', legacy_id: c.id, title: c.title, position: c.position },
    ]);
    const r = await runImport(db, legacyEntries(), fakeLoad);
    expect(r).toEqual({ imported: 13, skipped: 2 });
    expect(rows.find((x) => x.id === 'd')?.status).toBe('published');
    expect(rows.find((x) => x.id === 'h')?.status).toBe('hidden');
    expect(rows.find((x) => x.id === 'x')?.status).toBe('archived');
    expect(rows).toHaveLength(15);
  });

  it('stops without publishing when an upload fails', async () => {
    const { db, rows } = fakeDb();
    (db as unknown as { storage: { from: () => unknown } }).storage.from = () => ({ upload: async () => ({ error: { message: 'denied' } }) });
    await expect(runImport(db, legacyEntries(), fakeLoad)).rejects.toThrow(/Uploading/);
    expect(rows.every((x) => x.status === 'draft')).toBe(true);
  });
});
