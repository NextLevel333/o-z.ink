import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import data from '../../src/data/artworks.json';
import { getAllArtworks, getPublishedArtworks, selectPublished, validateArtworks } from '../../src/lib/artworks';

// Source of truth for parity: the production index.html at the legacy-v1 tag.
const legacyHtml = execFileSync('git', ['show', 'legacy-v1:index.html'], { encoding: 'utf8' });
const legacyGallery = [
  ...legacyHtml.matchAll(/<img src="([^"]+)" class="placeholder-image">[\s\S]*?<h3>([^<]*)<\/h3>/g),
].map(([, file, title]) => ({ file, title }));

describe('artwork data parity with legacy-v1', () => {
  it('reproduces the 15 published gallery entries in exact order with exact titles', () => {
    expect(legacyGallery).toHaveLength(15);
    expect(getPublishedArtworks().map(({ file, title }) => ({ file, title }))).toEqual(legacyGallery);
  });

  it('accounts for every legacy image exactly once', () => {
    const legacyImages = execFileSync('git', ['ls-tree', '--name-only', 'legacy-v1', 'images/'], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .sort();
    expect(getAllArtworks().map((a) => a.file).sort()).toEqual(legacyImages);
  });

  it('keeps the three unreferenced images archived and out of the gallery', () => {
    const archived = getAllArtworks().filter((a) => a.status === 'archived').map((a) => a.file).sort();
    expect(archived).toEqual(['images/1.2.png', 'images/2.6.png', 'images/8.jpg']);
    const published = getPublishedArtworks().map((a) => a.file);
    for (const file of archived) expect(published).not.toContain(file);
  });

  it('keeps every original artwork file and ships only optimized published derivatives', () => {
    for (const a of getAllArtworks()) expect(existsSync(a.file), a.file).toBe(true);
    expect(existsSync('public/images')).toBe(false);
    const derivatives = readdirSync('public/art');
    for (const a of getPublishedArtworks()) {
      for (const w of [480, 800, 1200]) expect(derivatives).toContain(`${a.slug}-${w}.webp`);
    }
    expect(derivatives).toHaveLength(getPublishedArtworks().length * 3);
  });
});

describe('validateArtworks', () => {
  const base = data.artworks[0];

  it.each([
    ['duplicate slug', [base, { ...base, id: 'x', file: 'images/x.png', position: 99 }], /duplicate slug/],
    ['path traversal', [{ ...base, file: 'images/../../etc/passwd' }], /invalid file path/],
    ['file outside images/', [{ ...base, file: 'secret.txt' }], /invalid file path/],
    ['unknown status', [{ ...base, status: 'public' }], /invalid status/],
    ['published without title', [{ ...base, title: '  ' }], /requires a title/],
    ['duplicate position', [base, { ...base, id: 'x', slug: 'x', file: 'images/x.png' }], /duplicate position/],
  ])('rejects %s', (_label, input, error) => {
    expect(() => validateArtworks(input)).toThrow(error);
  });

  it.each(['draft', 'hidden', 'archived'] as const)('excludes %s artwork from the published selection', (status) => {
    const items = validateArtworks([base, { ...base, id: 'x', slug: 'x', file: 'images/x.png', position: 2, status }]);
    expect(selectPublished(items).map((a) => a.id)).toEqual([base.id]);
  });

  it('orders published artwork by position, not array order', () => {
    const items = validateArtworks([
      { ...base, position: 2 },
      { ...base, id: 'x', slug: 'x', file: 'images/x.png', position: 1 },
    ]);
    expect(selectPublished(items).map((a) => a.id)).toEqual(['x', base.id]);
  });
});
