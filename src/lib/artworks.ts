import data from '../data/artworks.json';

export const ARTWORK_STATUSES = ['draft', 'published', 'hidden', 'archived'] as const;
export type ArtworkStatus = (typeof ARTWORK_STATUSES)[number];

export interface Artwork {
  id: string;
  slug: string;
  title: string | null;
  file: string;
  status: ArtworkStatus;
  position: number;
  featured: boolean;
  alt: string | null;
  description: string | null;
  category: string | null;
}

export interface PublishedArtwork extends Artwork {
  status: 'published';
  title: string;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validates raw artwork records; throws on the first structural problem so builds fail loudly. */
export function validateArtworks(input: unknown): Artwork[] {
  if (!Array.isArray(input)) throw new Error('artworks must be an array');
  const ids = new Set<string>();
  const slugs = new Set<string>();
  const files = new Set<string>();
  const positions = new Set<number>();

  return input.map((raw, index) => {
    const a = raw as Artwork;
    const where = `artworks[${index}]`;
    if (typeof a.id !== 'string' || !a.id) throw new Error(`${where}: missing id`);
    if (typeof a.slug !== 'string' || !SLUG_PATTERN.test(a.slug)) throw new Error(`${where}: invalid slug`);
    if (typeof a.file !== 'string' || !a.file.startsWith('images/') || a.file.includes('..')) {
      throw new Error(`${where}: invalid file path`);
    }
    if (!ARTWORK_STATUSES.includes(a.status)) throw new Error(`${where}: invalid status`);
    if (!Number.isInteger(a.position) || a.position < 1) throw new Error(`${where}: invalid position`);
    if (typeof a.featured !== 'boolean') throw new Error(`${where}: featured must be boolean`);
    if (a.status === 'published' && (typeof a.title !== 'string' || !a.title.trim())) {
      throw new Error(`${where}: published artwork requires a title`);
    }
    for (const [set, value, label] of [
      [ids, a.id, 'id'],
      [slugs, a.slug, 'slug'],
      [files, a.file, 'file'],
      [positions, a.position, 'position'],
    ] as const) {
      if ((set as Set<unknown>).has(value)) throw new Error(`${where}: duplicate ${label} ${String(value)}`);
      (set as Set<unknown>).add(value);
    }
    return a;
  });
}

export function selectPublished(artworks: Artwork[]): PublishedArtwork[] {
  return artworks
    .filter((a): a is PublishedArtwork => a.status === 'published')
    .sort((a, b) => a.position - b.position);
}

export function getAllArtworks(): Artwork[] {
  return validateArtworks(data.artworks);
}

export function getPublishedArtworks(): PublishedArtwork[] {
  return selectPublished(getAllArtworks());
}
