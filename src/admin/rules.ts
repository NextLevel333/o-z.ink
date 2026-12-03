import { AdminError, type AdminArtwork, type Status } from './types';

/** Pure state-transition rules shared by the demo store (mirrors the DB constraints). */
export function withStatus(art: AdminArtwork, status: Status): AdminArtwork {
  if (status === 'published' && !art.title.trim()) {
    throw new AdminError('Add a title before publishing.');
  }
  return { ...art, status, featured: status === 'published' ? art.featured : false };
}

/** Restoring never republishes automatically: archived work returns as a draft. */
export const restored = (art: AdminArtwork): AdminArtwork => withStatus(art, 'draft');

export function withFeatured(all: AdminArtwork[], id: string, featured: boolean): AdminArtwork[] {
  const target = all.find((a) => a.id === id);
  if (!target) throw new AdminError('Artwork not found.');
  if (featured && target.status !== 'published') throw new AdminError('Only published artwork can be featured.');
  return all.map((a) => (a.id === id ? { ...a, featured } : featured ? { ...a, featured: false } : a));
}

/** Applies a new order to the given ids; anything not listed keeps its relative order afterwards. */
export function withOrder(all: AdminArtwork[], orderedIds: string[]): AdminArtwork[] {
  const known = new Set(all.map((a) => a.id));
  if (orderedIds.some((id) => !known.has(id)) || new Set(orderedIds).size !== orderedIds.length) {
    throw new AdminError('Invalid order.');
  }
  const listed = new Set(orderedIds);
  const rest = [...all].sort((a, b) => a.position - b.position).filter((a) => !listed.has(a.id));
  const byId = new Map(all.map((a) => [a.id, a]));
  return [...orderedIds.map((id) => byId.get(id)!), ...rest].map((a, i) => ({ ...a, position: i + 1 }));
}
