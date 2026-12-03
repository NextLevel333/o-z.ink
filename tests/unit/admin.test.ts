import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { can } from '../../src/admin/permissions';
import { fitSize, validateFile, variantWidthsFor } from '../../src/admin/image';
import { createMockStore } from '../../src/admin/mock-store';

const sql = readFileSync('supabase/migrations/20261203000000_init_admin.sql', 'utf8');

describe('permissions', () => {
  it('owner-only actions are denied to artists', () => {
    expect(can('artist', 'artwork.deletePermanently')).toBe(false);
    expect(can('artist', 'site.editBooking')).toBe(false);
    expect(can('owner', 'artwork.deletePermanently')).toBe(true);
    expect(can('artist', 'artwork.publish')).toBe(true);
    expect(can(null, 'artwork.read')).toBe(false);
  });
});

describe('mock store rules', () => {
  const signedIn = async (role: 'owner' | 'artist') => {
    const s = createMockStore();
    await s.demoSignIn!(role);
    return s;
  };

  it('rejects everything when signed out', async () => {
    await expect(createMockStore().listArtworks()).rejects.toThrow();
  });

  it('artist cannot delete permanently or edit booking details', async () => {
    const s = await signedIn('artist');
    const art = (await s.listArtworks())[0];
    await s.archive(art.id);
    await expect(s.deletePermanently(art.id)).rejects.toThrow();
    const cfg = await s.getSettings();
    await expect(s.saveSettings({ ...cfg, email: 'x@example.com' })).rejects.toThrow();
  });

  it('owner can delete only archived work', async () => {
    const s = await signedIn('owner');
    const art = (await s.listArtworks()).find((a) => a.status === 'published')!;
    await expect(s.deletePermanently(art.id)).rejects.toThrow();
    await s.archive(art.id);
    await s.deletePermanently(art.id);
    expect((await s.listArtworks()).some((a) => a.id === art.id)).toBe(false);
  });

  it('restoring archived work returns it as a draft, never published', async () => {
    const s = await signedIn('artist');
    const art = (await s.listArtworks()).find((a) => a.status === 'published')!;
    await s.archive(art.id);
    await s.restore(art.id);
    expect((await s.listArtworks()).find((a) => a.id === art.id)!.status).toBe('draft');
  });

  it('allows a single featured piece', async () => {
    const s = await signedIn('artist');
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
    for (const t of ['profiles', 'artworks', 'site_settings']) {
      expect(sql).toMatch(new RegExp(`alter table public\\.${t} enable row level security`, 'i'));
    }
  });
  it('admin checks require a second factor', () => {
    expect(sql).toMatch(/aal.*aal2/is);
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
