import type { Role } from './types';

/**
 * Permission matrix. This is the UI/mock copy of the rules; the real enforcement is Postgres row-level
 * security in supabase/migrations (keep both in sync).
 */
export const ACTIONS = [
  'artwork.read',
  'artwork.write',
  'artwork.publish',
  'artwork.archive',
  'artwork.deletePermanently',
  'site.editBio',
  'site.editBooking',
] as const;
export type Action = (typeof ACTIONS)[number];

const ARTIST: ReadonlySet<Action> = new Set([
  'artwork.read',
  'artwork.write',
  'artwork.publish',
  'artwork.archive',
  'site.editBio',
]);
const OWNER: ReadonlySet<Action> = new Set(ACTIONS);

export const can = (role: Role | null | undefined, action: Action): boolean =>
  role === 'owner' ? OWNER.has(action) : role === 'artist' ? ARTIST.has(action) : false;

export class PermissionError extends Error {
  constructor(action: Action) {
    super(`Not allowed: ${action}`);
  }
}
