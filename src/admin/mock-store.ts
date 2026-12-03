import data from '../data/artworks.json';
import { can, PermissionError, type Action } from './permissions';
import { restored, withFeatured, withOrder, withStatus } from './rules';
import {
  AdminError,
  type AdminArtwork,
  type AdminStore,
  type ArtworkPatch,
  type AuthState,
  type ProcessedImage,
  type Role,
  type SiteSettings,
  type Status,
} from './types';

/**
 * DEMO STORE: in-memory/localStorage mock with no real authentication, storage or security.
 * It exists only to demonstrate the dashboard; the production store is supabase-store.ts.
 */

type Record_ = AdminArtwork & { img: string };
interface Persisted {
  role: Role | null;
  artworks: Record_[];
  settings: SiteSettings;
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
  });
  return {
    role: null,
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
    },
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
  const save = () => {
    try {
      storage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* quota exceeded: keep working in memory */
    }
  };
  const need = (action: Action) => {
    if (!can(state.role, action)) throw new PermissionError(action);
  };
  const strip = ({ img: _img, ...a }: Record_): AdminArtwork => a;
  const find = (id: string) => {
    const a = state.artworks.find((x) => x.id === id);
    if (!a) throw new AdminError('Artwork not found.');
    return a;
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
      return state.role
        ? { state: 'ready', session: { userId: `demo-${state.role}`, email: `${state.role}@demo.invalid`, role: state.role } }
        : { state: 'signed-out' };
    },
    async signIn() {
      throw new AdminError('Demo mode has no real sign-in. Choose a demo role instead.');
    },
    async setPassword() {
      throw new AdminError('Not available in demo mode.');
    },
    async signOut() {
      state.role = null;
      save();
    },
    async mfaEnroll() {
      throw new AdminError('Two-factor authentication is only available with Supabase.');
    },
    async mfaVerify() {
      throw new AdminError('Two-factor authentication is only available with Supabase.');
    },
    async demoSignIn(role) {
      state.role = role;
      save();
    },
    async demoReset() {
      state = seed();
      save();
    },

    async listArtworks() {
      need('artwork.read');
      return [...state.artworks].sort((a, b) => a.position - b.position).map(strip);
    },
    async imageUrl(id, width) {
      need('artwork.read');
      const a = find(id);
      return a.img.startsWith('data:') ? a.img : `${a.img}-${width}.webp`;
    },
    async createArtwork(title, image: ProcessedImage) {
      need('artwork.write');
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
      };
      state.artworks.push(art);
      save();
      return strip(art);
    },
    async updateArtwork(id: string, patch: ArtworkPatch) {
      need('artwork.write');
      const a = find(id);
      if (patch.title !== undefined && !patch.title.trim() && a.status === 'published') {
        throw new AdminError('A published piece needs a title.');
      }
      replace(id, { ...strip(a), ...patch });
      save();
    },
    async setStatus(id, status) {
      need('artwork.publish');
      replace(id, withStatus(strip(find(id)), status));
      save();
    },
    async setFeatured(id, featured) {
      need('artwork.publish');
      apply((all) => withFeatured(all, id, featured));
      save();
    },
    async reorder(orderedIds) {
      need('artwork.write');
      apply((all) => withOrder(all, orderedIds));
      save();
    },
    async archive(id) {
      need('artwork.archive');
      replace(id, withStatus(strip(find(id)), 'archived'));
      save();
    },
    async restore(id) {
      need('artwork.archive');
      const a = find(id);
      if (a.status !== 'archived') throw new AdminError('Only archived artwork can be restored.');
      replace(id, restored(strip(a)));
      save();
    },
    async deletePermanently(id) {
      need('artwork.deletePermanently');
      if (find(id).status !== 'archived') throw new AdminError('Archive the artwork before deleting it permanently.');
      state.artworks = state.artworks.filter((a) => a.id !== id);
      save();
    },

    async getSettings() {
      need('artwork.read');
      return { ...state.settings };
    },
    async saveSettings(next) {
      need('site.editBio');
      const bookingChanged =
        next.email !== state.settings.email ||
        next.location !== state.settings.location ||
        next.bookingNote !== state.settings.bookingNote ||
        next.instagram !== state.settings.instagram;
      if (bookingChanged) need('site.editBooking');
      state.settings = { ...next };
      save();
    },
  };
}
