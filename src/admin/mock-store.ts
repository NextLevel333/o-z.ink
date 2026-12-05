import data from '../data/artworks.json';
import { restored, withFeatured, withOrder, withStatus } from './rules';
import {
  AdminError,
  type AdminArtwork,
  type AdminMedia,
  type AdminStore,
  type MainImage,
  type MediaInput,
  type ArtworkPatch,
  type AuthState,
  type ProcessedImage,
  type ProcessedVideo,
  type SiteSettings,
  type Status,
} from './types';

/**
 * DEMO STORE: in-memory/localStorage mock with no real authentication, storage or security.
 * It exists only to demonstrate the dashboard; the production store is supabase-store.ts.
 */

type Record_ = AdminArtwork & { img: string };
interface Persisted {
  signedIn: boolean;
  artworks: Record_[];
  settings: SiteSettings;
  main: MainImage;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY = 'ozink-admin-demo-v1';
const memory = (): KeyValueStorage => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

const now = () => new Date().toISOString();

const single = (id: string, thumbUrl: string): AdminMedia[] => [
  { id: `m-${id}`, kind: 'image', position: 1, isCover: true, thumbUrl, autoplay: true, durationSeconds: null },
];

/** Keeps the artwork-level cover fields in step with its media list. */
function withCover(a: Record_): Record_ {
  const media = [...a.media].sort((x, y) => x.position - y.position).map((m, i) => ({ ...m, position: i + 1 }));
  const cover = media.find((m) => m.isCover) ?? media[0];
  return { ...a, media: media.map((m) => ({ ...m, isCover: m === cover })), thumbUrl: cover.thumbUrl, kind: cover.kind, autoplay: cover.autoplay, durationSeconds: cover.durationSeconds };
}

function seed(): Persisted {
  const published = (data.artworks as { id: string; slug: string; title: string; status: string; position: number }[])
    .filter((a) => a.status === 'published')
    .sort((a, b) => a.position - b.position)
    .map<Record_>((a, i) => ({
      id: a.id,
      title: a.title,
      description: '',
      alt: '',
      status: 'published',
      featured: i === 0,
      position: i + 1,
      thumbUrl: `/art/${a.slug}-480.webp`,
      img: `/art/${a.slug}`,
      updatedAt: '2026-01-01T00:00:00.000Z',
      media: single(a.id, `/art/${a.slug}-480.webp`),
    }));
  const extra = (n: number, slug: string, title: string, status: Status): Record_ => ({
    id: `demo-${n}`,
    title,
    description: 'Demo record. Reuses a published image.',
    alt: '',
    status,
    featured: false,
    position: published.length + n,
    thumbUrl: `/art/${slug}-480.webp`,
    img: `/art/${slug}`,
    updatedAt: '2026-01-01T00:00:00.000Z',
    media: single(`demo-${n}`, `/art/${slug}-480.webp`),
  });
  return {
    signedIn: false,
    artworks: [
      ...published,
      extra(1, 'swim', 'Sketch in progress (demo draft)', 'draft'),
      extra(2, 'saint', 'Private commission (demo hidden)', 'hidden'),
      extra(3, 'patterns', 'Old flash sheet (demo archived)', 'archived'),
    ],
    settings: {
      bio: 'Boston-born tattoo artist based in Lynn, MA. Over 15 years of experience specializing in *custom work*, cover-ups, black and grey, and color tattoos.',
      email: '360ozink@gmail.com',
      location: 'Lynn, MA',
      bookingNote: 'Looking to get your next tattoo? Reach out to book a consultation or to ask any questions.',
      instagram: '',
      phrase: 'Custom tattoos built to outlast trends.',
    },
    main: { set: true, url: published[0] ? `${published[0].img}-800.webp` : '' },
  };
}

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export function createMockStore(storage: KeyValueStorage = typeof localStorage === 'undefined' ? memory() : localStorage): AdminStore {
  const load = (): Persisted => {
    try {
      const raw = storage.getItem(KEY);
      if (raw) return JSON.parse(raw) as Persisted;
    } catch {
      /* fall through to a fresh seed */
    }
    return seed();
  };
  let state = load();
  // Demo data saved before multi-media support has no media lists or Main image.
  state.artworks = state.artworks.map((a) => (a.media?.length ? a : withCover({ ...a, media: single(a.id, a.thumbUrl) })));
  state.main ??= { set: false, url: '' };
  state.settings.phrase ??= 'Custom tattoos built to outlast trends.';
  const videos = new Map<string, string>(); // demo only: object URLs live for this page session
  const save = () => {
    try {
      storage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* quota exceeded: keep working in memory */
    }
  };
  const need = () => {
    if (!state.signedIn) throw new AdminError('Not signed in.');
  };
  const strip = ({ img: _img, ...a }: Record_): AdminArtwork => a;
  const find = (id: string) => {
    const a = state.artworks.find((x) => x.id === id);
    if (!a) throw new AdminError('Artwork not found.');
    return a;
  };
  const replaceRecord = (next: Record_) => {
    state.artworks = state.artworks.map((a) => (a.id === next.id ? { ...next, updatedAt: now() } : a));
    save();
  };
  const replace = (id: string, next: AdminArtwork) => {
    state.artworks = state.artworks.map((a) => (a.id === id ? { ...next, img: a.img, updatedAt: now() } : a));
  };
  // Re-applies helpers that only know about public fields while keeping the private `img` pointer.
  const apply = (fn: (all: AdminArtwork[]) => AdminArtwork[]) => {
    const imgs = new Map(state.artworks.map((a) => [a.id, a.img]));
    state.artworks = fn(state.artworks.map(strip)).map((a) => ({ ...a, img: imgs.get(a.id)!, updatedAt: now() }));
  };

  return {
    mode: 'demo',

    async authState(): Promise<AuthState> {
      return state.signedIn
        ? { state: 'ready', session: { userId: 'demo', email: 'demo@demo.invalid' } }
        : { state: 'signed-out' };
    },
    async signIn() {
      throw new AdminError('Demo mode has no real sign-in. Use the demo button instead.');
    },
    async signOut() {
      state.signedIn = false;
      save();
    },
    async mfaEnroll() {
      throw new AdminError('Two-factor authentication is only available with Supabase.');
    },
    async mfaVerify() {
      throw new AdminError('Two-factor authentication is only available with Supabase.');
    },
    async demoSignIn() {
      state.signedIn = true;
      save();
    },
    async demoReset() {
      state = seed();
      save();
    },

    async listArtworks() {
      need();
      return [...state.artworks].sort((a, b) => a.position - b.position).map(strip);
    },
    async imageUrl(id, width) {
      need();
      const a = find(id);
      return a.img.startsWith('data:') ? a.img : `${a.img}-${width}.webp`;
    },
    async createArtwork(title, image: ProcessedImage) {
      need();
      const variant = image.variants.find((v) => v.width >= 480) ?? image.variants[0];
      const dataUrl = await blobToDataUrl(variant.blob);
      const art: Record_ = {
        id: `demo-${crypto.randomUUID()}`,
        title,
        description: '',
        alt: '',
        status: 'draft',
        featured: false,
        position: Math.max(0, ...state.artworks.map((a) => a.position)) + 1,
        thumbUrl: dataUrl,
        img: dataUrl,
        updatedAt: now(),
        media: [],
      };
      art.media = single(art.id, dataUrl);
      state.artworks.push(art);
      save();
      return strip(art);
    },
    videoEnabled: true,
    async createVideoArtwork(title, video: ProcessedVideo, onProgress) {
      need();
      const poster = video.poster.variants.find((v) => v.width >= 480) ?? video.poster.variants[0];
      const dataUrl = await blobToDataUrl(poster.blob);
      onProgress(1);
      const art: Record_ = {
        id: `demo-${crypto.randomUUID()}`,
        title,
        description: '',
        alt: '',
        status: 'draft',
        featured: false,
        position: Math.max(0, ...state.artworks.map((a) => a.position)) + 1,
        thumbUrl: dataUrl,
        img: dataUrl,
        updatedAt: now(),
        kind: 'video',
        autoplay: true,
        durationSeconds: video.durationSeconds,
        media: [],
      };
      art.media = [{ id: `m-${art.id}`, kind: 'video', position: 1, isCover: true, thumbUrl: dataUrl, autoplay: true, durationSeconds: video.durationSeconds }];
      videos.set(art.media[0].id, URL.createObjectURL(video.video));
      state.artworks.push(art);
      save();
      return strip(art);
    },
    async videoUrl(id) {
      need();
      return videos.get(withCover(find(id)).media.find((m) => m.isCover)!.id) ?? '';
    },
    async updateArtwork(id: string, patch: ArtworkPatch) {
      need();
      const a = find(id);
      if (patch.title !== undefined && !patch.title.trim() && a.status === 'published') {
        throw new AdminError('A published piece needs a title.');
      }
      replace(id, { ...strip(a), ...patch });
      if (patch.autoplay !== undefined) {
        state.artworks = state.artworks.map((x) => (x.id === id ? withCover({ ...x, media: x.media.map((m) => (m.isCover ? { ...m, autoplay: patch.autoplay! } : m)) }) : x));
      }
      save();
    },
    async setStatus(id, status) {
      need();
      replace(id, withStatus(strip(find(id)), status));
      save();
    },
    async setFeatured(id, featured) {
      need();
      apply((all) => withFeatured(all, id, featured));
      save();
    },
    async reorder(orderedIds) {
      need();
      apply((all) => withOrder(all, orderedIds));
      save();
    },
    async archive(id) {
      need();
      replace(id, withStatus(strip(find(id)), 'archived'));
      save();
    },
    async restore(id) {
      need();
      const a = find(id);
      if (a.status !== 'archived') throw new AdminError('Only archived artwork can be restored.');
      replace(id, restored(strip(a)));
      save();
    },
    async deletePermanently(id) {
      need();
      if (find(id).status !== 'archived') throw new AdminError('Archive the artwork before deleting it permanently.');
      state.artworks = state.artworks.filter((a) => a.id !== id);
      save();
    },

    mediaEnabled: true,
    async addMedia(artworkId, input: MediaInput, onProgress) {
      need();
      const a = find(artworkId);
      const poster = 'image' in input ? input.image : input.video.poster;
      const variant = poster.variants.find((v) => v.width >= 480) ?? poster.variants[0];
      const thumbUrl = await blobToDataUrl(variant.blob);
      const id = `m-${crypto.randomUUID()}`;
      const kind = 'image' in input ? 'image' : 'video';
      if ('video' in input) videos.set(id, URL.createObjectURL(input.video.video));
      onProgress?.(1);
      const next = Math.max(0, ...a.media.map((m) => m.position)) + 1;
      replaceRecord(withCover({ ...a, media: [...a.media, { id, kind, position: next, isCover: false, thumbUrl, autoplay: true, durationSeconds: 'video' in input ? input.video.durationSeconds : null }] }));
    },
    async replaceMedia(artworkId, mediaId, input, onProgress) {
      need();
      const a = find(artworkId);
      const old = a.media.find((m) => m.id === mediaId);
      if (!old) throw new AdminError('Attachment not found.');
      const poster = 'image' in input ? input.image : input.video.poster;
      const thumbUrl = await blobToDataUrl((poster.variants.find((v) => v.width >= 480) ?? poster.variants[0]).blob);
      const id = `m-${crypto.randomUUID()}`;
      if ('video' in input) videos.set(id, URL.createObjectURL(input.video.video));
      onProgress?.(1);
      const fresh: AdminMedia = { ...old, id, kind: 'image' in input ? 'image' : 'video', thumbUrl, durationSeconds: 'video' in input ? input.video.durationSeconds : null };
      replaceRecord(withCover({ ...a, media: a.media.map((m) => (m.id === mediaId ? fresh : m)) }));
    },
    async removeMedia(artworkId, mediaId) {
      need();
      const a = find(artworkId);
      if (a.media.length < 2) throw new AdminError('An artwork needs at least one photo or video. Add another before removing this one.');
      const media = a.media.filter((m) => m.id !== mediaId);
      replaceRecord(withCover({ ...a, media }));
    },
    async reorderMedia(artworkId, orderedIds) {
      need();
      const a = find(artworkId);
      const byId = new Map(a.media.map((m) => [m.id, m]));
      if (orderedIds.length !== a.media.length || orderedIds.some((i) => !byId.has(i))) throw new AdminError('Invalid order.');
      replaceRecord(withCover({ ...a, media: orderedIds.map((i, n) => ({ ...byId.get(i)!, position: n + 1 })) }));
    },
    async setCover(artworkId, mediaId) {
      need();
      const a = find(artworkId);
      replaceRecord(withCover({ ...a, media: a.media.map((m) => ({ ...m, isCover: m.id === mediaId })) }));
    },
    async mediaUrl(artworkId, mediaId, width) {
      need();
      const m = find(artworkId).media.find((x) => x.id === mediaId);
      if (!m) return { image: '', video: '' };
      return { image: m.thumbUrl.replace(/-480\.webp$/, `-${width}.webp`), video: videos.get(m.id) ?? '' };
    },

    mainEnabled: true,
    async getMain() {
      need();
      return { ...state.main };
    },
    async setMain(image: ProcessedImage) {
      need();
      const variant = image.variants.find((v) => v.width >= 800) ?? image.variants[image.variants.length - 1];
      state.main = { set: true, url: await blobToDataUrl(variant.blob) };
      save();
      return { ...state.main };
    },

    async getSettings() {
      need();
      return { ...state.settings };
    },
    async saveSettings(next) {
      need();
      state.settings = { ...next };
      save();
    },
  };
}
