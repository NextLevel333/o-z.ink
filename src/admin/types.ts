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
  /** Absent on legacy records: treat as 'image'. A video's thumbnail/poster is its normal image set. */
  kind?: MediaKind;
  /** Videos only: play silently on the public gallery when visible. Defaults to true. */
  autoplay?: boolean;
  durationSeconds?: number | null;
  /** Photos and videos of this artwork in viewer order. Always at least one (legacy artwork is a single-media collection). */
  media: AdminMedia[];
}

export interface AdminMedia {
  id: string;
  kind: MediaKind;
  position: number;
  isCover: boolean;
  /** Small signed (or demo) image: a photo, or a video's poster. */
  thumbUrl: string;
  autoplay: boolean;
  durationSeconds: number | null;
}

export type MediaKind = 'image' | 'video';

export interface ArtworkPatch {
  title?: string;
  description?: string;
  alt?: string;
  autoplay?: boolean;
}

export interface SiteSettings {
  bio: string;
  email: string;
  location: string;
  bookingNote: string;
  instagram: string;
  /** Main Page Phrase shown on the landing page. Empty hides it. */
  phrase: string;
}

export interface MainImage {
  /** False until the Main slot has been created (the website then falls back to the first gallery artwork). */
  set: boolean;
  url: string;
}

export type MediaInput = { image: ProcessedImage } | { video: ProcessedVideo };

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

export interface ProcessedVideo {
  video: Blob;
  ext: 'mp4' | 'webm';
  mime: 'video/mp4' | 'video/webm';
  width: number;
  height: number;
  durationSeconds: number;
  /** Automatically captured poster, processed exactly like a photo. */
  poster: ProcessedImage;
  /** True when the file was re-encoded (smaller / 1080p / browser-compatible). */
  compressed: boolean;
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
  /** False until the video migration has been applied to the database (always true in demo mode). */
  readonly videoEnabled: boolean;
  createVideoArtwork(title: string, video: ProcessedVideo, onProgress: (fraction: number) => void): Promise<AdminArtwork>;
  videoUrl(id: string): Promise<string>;
  updateArtwork(id: string, patch: ArtworkPatch): Promise<void>;
  setStatus(id: string, status: Exclude<Status, 'archived'>): Promise<void>;
  setFeatured(id: string, featured: boolean): Promise<void>;
  reorder(orderedIds: string[]): Promise<void>;
  archive(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  deletePermanently(id: string): Promise<void>;

  /** False until the multi-media migration has been applied (always true in demo mode). */
  readonly mediaEnabled: boolean;
  addMedia(artworkId: string, input: MediaInput, onProgress?: (fraction: number) => void): Promise<void>;
  /** Swaps the file but keeps the attachment's place and cover status. */
  replaceMedia(artworkId: string, mediaId: string, input: MediaInput, onProgress?: (fraction: number) => void): Promise<void>;
  removeMedia(artworkId: string, mediaId: string): Promise<void>;
  reorderMedia(artworkId: string, orderedIds: string[]): Promise<void>;
  setCover(artworkId: string, mediaId: string): Promise<void>;
  mediaUrl(artworkId: string, mediaId: string, width: 800 | 1200): Promise<{ image: string; video: string }>;

  /** The landing-page image, independent of the gallery. */
  readonly mainEnabled: boolean;
  getMain(): Promise<MainImage>;
  setMain(image: ProcessedImage): Promise<MainImage>;
  /** One-time: copies the image the website currently shows as the landing image into the Main slot. */
  initMain?(): Promise<MainImage | null>;

  /** Supabase only: one-time, repeatable import of the artwork from the original website. */
  importLegacy?(onProgress: (done: number, total: number, title: string) => void): Promise<{ imported: number; skipped: number }>;

  getSettings(): Promise<SiteSettings>;
  saveSettings(settings: SiteSettings): Promise<void>;
}

export class AdminError extends Error {}
