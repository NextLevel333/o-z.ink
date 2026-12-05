import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockStore } from '../../src/admin/mock-store';

const sql = readFileSync('supabase/migrations/20261205000000_multi_media_main_phrase.sql', 'utf8');
const photo = () => ({ image: { width: 10, height: 10, master: new Blob(['m']), variants: [{ width: 480, blob: new Blob(['p']) }] } as never });

beforeEach(() => {
  vi.stubGlobal(
    'FileReader',
    class {
      result = 'data:,x';
      onload?: () => void;
      readAsDataURL() {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
});

describe('multiple media per artwork (demo store)', () => {
  const setup = async () => {
    const s = createMockStore();
    await s.demoSignIn!();
    const art = (await s.listArtworks()).find((a) => a.status === 'published')!;
    return { s, art };
  };

  it('existing artwork is a single-media collection', async () => {
    const { art } = await setup();
    expect(art.media).toHaveLength(1);
    expect(art.media[0].isCover).toBe(true);
  });

  it('adds, reorders, changes the cover and removes attachments', async () => {
    const { s, art } = await setup();
    await s.addMedia(art.id, photo());
    await s.addMedia(art.id, photo());
    let a = (await s.listArtworks()).find((x) => x.id === art.id)!;
    expect(a.media).toHaveLength(3);
    const [m1, m2, m3] = a.media.map((m) => m.id);
    await s.reorderMedia(art.id, [m3, m1, m2]);
    a = (await s.listArtworks()).find((x) => x.id === art.id)!;
    expect(a.media.map((m) => m.id)).toEqual([m3, m1, m2]);
    await s.setCover(art.id, m2);
    a = (await s.listArtworks()).find((x) => x.id === art.id)!;
    expect(a.media.filter((m) => m.isCover).map((m) => m.id)).toEqual([m2]);
    await s.removeMedia(art.id, m2); // removing the cover promotes another attachment
    a = (await s.listArtworks()).find((x) => x.id === art.id)!;
    expect(a.media).toHaveLength(2);
    expect(a.media.filter((m) => m.isCover)).toHaveLength(1);
  });

  it('replacing keeps position and cover; the last attachment cannot be removed', async () => {
    const { s, art } = await setup();
    const only = art.media[0];
    await s.replaceMedia(art.id, only.id, photo());
    const a = (await s.listArtworks()).find((x) => x.id === art.id)!;
    expect(a.media).toHaveLength(1);
    expect(a.media[0].isCover).toBe(true);
    await expect(s.removeMedia(art.id, a.media[0].id)).rejects.toThrow(/at least one/);
  });

  it('keeps status, title and order when media change', async () => {
    const { s, art } = await setup();
    const before = (await s.listArtworks()).map((a) => [a.id, a.title, a.status, a.position]);
    await s.addMedia(art.id, photo());
    expect((await s.listArtworks()).map((a) => [a.id, a.title, a.status, a.position])).toEqual(before);
  });
});

describe('Main image and phrase (demo store)', () => {
  it('Main image is independent of the gallery order and not an artwork', async () => {
    const s = createMockStore();
    await s.demoSignIn!();
    const before = await s.listArtworks();
    const main = await s.setMain(photo().image);
    expect(main.set).toBe(true);
    const ids = before.map((a) => a.id).reverse();
    await s.reorder(ids);
    expect((await s.getMain()).url).toBe(main.url);
    expect((await s.listArtworks()).length).toBe(before.length);
  });

  it('stores an editable phrase, empty allowed', async () => {
    const s = createMockStore();
    await s.demoSignIn!();
    const cur = await s.getSettings();
    expect(cur.phrase).toMatch(/outlast trends/);
    await s.saveSettings({ ...cur, phrase: '' });
    expect((await s.getSettings()).phrase).toBe('');
  });
});

describe('multi-media migration (static checks)', () => {
  it('enables RLS and gives anon no table access', () => {
    expect(sql).toMatch(/alter table public\.artwork_media enable row level security/i);
    expect(sql).not.toMatch(/^grant[^;]*public\.(artwork_media|site_settings|artworks)\b[^;]*to anon/im);
    expect(sql).toMatch(/grant select on public\.public_artwork_media to anon, authenticated/i);
  });
  it('every admin policy requires is_admin()', () => {
    for (const p of sql.match(/create policy [^;]*;/g) ?? []) expect(p).toMatch(/is_admin\(\)|public\.is_published_media/);
  });
  it('public media view and storage only expose published artwork; masters stay private', () => {
    expect(sql).toMatch(/public_artwork_media[\s\S]*?a\.status = 'published'/);
    const fn = sql.match(/function public\.is_published_media[\s\S]*?\$\$;/)?.[0] ?? '';
    expect(fn).toMatch(/a\.status = 'published'/);
    expect(fn).not.toMatch(/master/);
    expect(fn).toMatch(/site\/main\/\(480\|800\|1200\)/);
  });
  it('public settings view no longer exposes the private email', () => {
    const view = sql.match(/create view public\.public_site_settings[\s\S]*?;/)?.[0] ?? '';
    expect(view).toMatch(/phrase, main_version/);
    expect(view).not.toMatch(/email/);
  });
  it('is additive: no destructive statements on existing data', () => {
    expect(sql).not.toMatch(/drop table|truncate|delete from|drop column/i);
  });
});

describe('public site source', () => {
  const page = readFileSync('src/pages/index.astro', 'utf8');
  const gallery = readFileSync('src/scripts/live-gallery.ts', 'utf8');
  it('uses Instagram, never email', () => {
    expect(page + gallery).not.toMatch(/mailto:|360ozink|@gmail/i);
    expect(page).toContain('https://ig.me/m/o_z.ink');
    expect(page).toContain('https://www.instagram.com/o_z.ink/');
  });
  it('shows no artwork numbers or counts', () => {
    expect(page).not.toMatch(/pieces|lb-count|num\(/);
    expect(gallery).not.toMatch(/pieces <b>|padStart/);
    expect(page).toContain('The <em>Works</em>');
    expect(page).toContain('o.z.ink');
  });
});
