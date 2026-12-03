import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fitSize, validateFile, variantWidthsFor } from '../../src/admin/image';
import { createMockStore } from '../../src/admin/mock-store';

const sql = readFileSync('supabase/migrations/20261203000000_init_admin.sql', 'utf8');

describe('mock store rules', () => {
  const signedIn = async () => {
    const s = createMockStore();
    await s.demoSignIn!();
    return s;
  };

  it('rejects everything when signed out', async () => {
    await expect(createMockStore().listArtworks()).rejects.toThrow();
  });

  it('can delete only archived work', async () => {
    const s = await signedIn();
    const art = (await s.listArtworks()).find((a) => a.status === 'published')!;
    await expect(s.deletePermanently(art.id)).rejects.toThrow();
    await s.archive(art.id);
    await s.deletePermanently(art.id);
    expect((await s.listArtworks()).some((a) => a.id === art.id)).toBe(false);
  });

  it('restoring archived work returns it as a draft, never published', async () => {
    const s = await signedIn();
    const art = (await s.listArtworks()).find((a) => a.status === 'published')!;
    await s.archive(art.id);
    await s.restore(art.id);
    expect((await s.listArtworks()).find((a) => a.id === art.id)!.status).toBe('draft');
  });

  it('allows a single featured piece', async () => {
    const s = await signedIn();
    const [a, b] = (await s.listArtworks()).filter((x) => x.status === 'published');
    await s.setFeatured(a.id, true);
    await s.setFeatured(b.id, true);
    expect((await s.listArtworks()).filter((x) => x.featured)).toHaveLength(1);
  });
});

describe('image helpers', () => {
  it('validates type and size', () => {
    expect(validateFile({ name: 'a.jpg', type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(validateFile({ name: 'a.exe', type: 'application/x-msdownload', size: 1000 })).not.toBeNull();
    expect(validateFile({ name: 'a.jpg', type: 'image/jpeg', size: 31 * 1024 * 1024 })).not.toBeNull();
  });
  it('never upscales', () => {
    expect(fitSize(1000, 500, 2400)).toEqual({ width: 1000, height: 500 });
    expect(fitSize(4800, 2400, 2400).width).toBe(2400);
    expect(Math.max(...variantWidthsFor(600))).toBeLessThanOrEqual(600);
  });
});

describe('database policy (static checks)', () => {
  it('enables RLS on every table', () => {
    for (const t of ['admin', 'artworks', 'site_settings']) {
      expect(sql).toMatch(new RegExp(`alter table public\\.${t} enable row level security`, 'i'));
    }
  });
  it('admin checks require a second factor', () => {
    expect(sql).toMatch(/aal.*aal2/is);
  });
  it('allows exactly one administrator and no client access to that table', () => {
    expect(sql).toMatch(/singleton boolean primary key default true check \(singleton\)/i);
    expect(sql).toMatch(/revoke all on public\.admin from public, anon, authenticated/i);
    expect(sql).not.toMatch(/create policy[^;]*on public\.admin/i);
    expect(sql).not.toMatch(/app_role|profiles|is_owner/i);
  });
  it('grants authenticated only explicit minimum privileges and anon only the two views', () => {
    expect(sql).toMatch(/grant select, delete on public\.artworks to authenticated/i);
    expect(sql).toMatch(/grant update \(bio, email, location, booking_note, instagram\) on public\.site_settings to authenticated/i);
    expect(sql).toMatch(/grant select on public\.public_artworks, public\.public_site_settings to anon, authenticated/i);
    expect(sql).not.toMatch(/^grant[^;]*public\.(artworks|site_settings|admin)\b[^;]*to anon/im);
    expect(sql).not.toMatch(/grant (all|insert|update)[^(;]* on public\.(artworks|site_settings)/i);
  });
  it('uses one private bucket; visitors can only read derivatives of published artwork', () => {
    expect(sql).not.toMatch(/artwork-public|'artwork-private'/);
    expect(sql).toMatch(/\('artwork', 'artwork', false,/);
    expect(sql).toMatch(/\(master\|480\|800\|1200\)\\\.webp/);
    expect(sql).toMatch(/create policy artwork_admin on storage\.objects for all to authenticated[\s\S]*?public\.is_admin\(\)/);
    const read = sql.match(/create policy artwork_published_read[^;]*;/)?.[0] ?? '';
    expect(read).toMatch(/for select to anon, authenticated/);
    expect(read).toMatch(/is_published_image\(name\)/);
    const fn = sql.match(/function public\.is_published_image[\s\S]*?\$\$;/)?.[0] ?? '';
    expect(fn).toMatch(/\(480\|800\|1200\)/);
    expect(fn).not.toMatch(/master/);
    expect(fn).toMatch(/status = 'published'/);
  });
  it('stores no public copies: no public bucket access in app code', () => {
    const store = readFileSync('src/admin/supabase-store.ts', 'utf8');
    const gallery = readFileSync('src/scripts/live-gallery.ts', 'utf8');
    expect(store + gallery).not.toMatch(/artwork-public|object\/public|destinationBucket/);
    expect(gallery).toMatch(/object\/sign\/artwork/);
  });
  it('public view exposes only published work', () => {
    expect(sql).toMatch(/public_artworks[\s\S]*?status\s*=\s*'published'/i);
  });
  it('grants nothing on artworks to anon', () => {
    expect(sql).not.toMatch(/grant[^;]*on\s+(table\s+)?public\.artworks[^;]*to\s+anon/i);
  });
});

describe('credential hygiene', () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  it('browser source never references a service-role key', () => {
    for (const f of walk('src').filter((x) => /\.(ts|astro|js)$/.test(x))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/service_role|SERVICE_ROLE/);
    }
  });
});
