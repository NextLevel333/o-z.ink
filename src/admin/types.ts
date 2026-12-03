export type Status = 'draft' | 'published' | 'hidden' | 'archived';

export const STATUS_LABEL: Record<Status, string> = {
  draft: 'Draft',
  published: 'Published',
  hidden: 'Hidden',
  archived: 'Archived',
};

export interface AdminArtwork {
  id: string;
  title: string;
  description: string;
  alt: string;
  status: Status;
  featured: boolean;
  position: number;
  /** Small image for lists. Signed (expiring) URL for private storage. */
  thumbUrl: string;
  updatedAt: string;
  /** Set for artwork imported from the original website. */
  legacyId?: string | null;
}

export interface ArtworkPatch {
  title?: string;
  description?: string;
  alt?: string;
}

export interface SiteSettings {
  bio: string;
  email: string;
  location: string;
  bookingNote: string;
  instagram: string;
}

export interface SessionInfo {
  userId: string;
  email: string;
}

export type AuthState =
  | { state: 'signed-out' }
  | { state: 'needs-mfa-enroll' }
  | { state: 'needs-mfa-verify' }
  | { state: 'no-access' }
  | { state: 'ready'; session: SessionInfo };

export interface ProcessedImage {
  width: number;
  height: number;
  /** Largest optimized image (kept privately). */
  master: Blob;
  /** Public-site derivatives, widest last. */
  variants: { width: number; blob: Blob }[];
}

export interface AdminStore {
  readonly mode: 'demo' | 'supabase';

  authState(): Promise<AuthState>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  mfaEnroll(): Promise<{ qrSvg: string; secret: string }>;
  mfaVerify(code: string): Promise<void>;
  /** Demo only. Not available in the Supabase store. */
  demoSignIn?(): Promise<void>;
  demoReset?(): Promise<void>;

  listArtworks(): Promise<AdminArtwork[]>;
  imageUrl(id: string, width: 480 | 800 | 1200): Promise<string>;
  createArtwork(title: string, image: ProcessedImage): Promise<AdminArtwork>;
  updateArtwork(id: string, patch: ArtworkPatch): Promise<void>;
  setStatus(id: string, status: Exclude<Status, 'archived'>): Promise<void>;
  setFeatured(id: string, featured: boolean): Promise<void>;
  reorder(orderedIds: string[]): Promise<void>;
  archive(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  deletePermanently(id: string): Promise<void>;

  /** Supabase only: one-time, repeatable import of the artwork from the original website. */
  importLegacy?(onProgress: (done: number, total: number, title: string) => void): Promise<{ imported: number; skipped: number }>;

  getSettings(): Promise<SiteSettings>;
  saveSettings(settings: SiteSettings): Promise<void>;
}

export class AdminError extends Error {}
