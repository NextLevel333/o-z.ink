import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { signInErrorMessage } from './auth-errors';
import { legacyEntries, loadLegacyFiles, runImport } from './legacy-import';
import {
  AdminError,
  type AdminArtwork,
  type AdminStore,
  type AuthState,
  type ProcessedImage,
  type ProcessedVideo,
  type SiteSettings,
  type Status,
} from './types';

/**
 * Production store. Uses ONLY the public anon key; all access control is enforced by Postgres RLS and
 * storage policies (supabase/migrations). Never put a service-role key anywhere in this codebase.
 */

const BUCKET = 'artwork';
const WIDTHS = [480, 800, 1200] as const;
const SIGNED_SECONDS = 3600;

interface Row {
  id: string;
  title: string;
  description: string;
  alt_text: string;
  status: Status;
  featured: boolean;
  position: number;
  updated_at: string;
  legacy_id?: string | null;
  kind?: 'image' | 'video';
  video_ext?: 'mp4' | 'webm' | null;
  autoplay?: boolean;
  duration_seconds?: number | null;
}

const BASE_COLUMNS = 'id,title,description,alt_text,status,featured,position,updated_at,legacy_id';
const VIDEO_COLUMNS = 'kind,video_ext,autoplay,duration_seconds';
const MIGRATION_HINT = 'Video support is not enabled on the database yet. Run supabase/migrations/20261204000000_video_support.sql in the Supabase SQL Editor (see docs/ADMIN.md).';
const isMissingColumn = (e: { code?: string; message?: string } | null) =>
  !!e && (['42703', 'PGRST204'].includes(e.code ?? '') || /kind|video_ext|autoplay|duration_seconds/.test(e.message ?? ''));

const fail = (error: { message: string } | null, fallback: string): never => {
  throw new AdminError(error?.message || fallback);
};

export function createSupabaseStore(url: string, anonKey: string): AdminStore {
  const db: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
  });
  let factorId: string | null = null;
  let videoEnabled = true; // becomes false if the video migration has not been applied

  function upload(path: string, blob: Blob, contentType: string, token: string, onProgress?: (fraction: number) => void) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${url.replace(/\/$/, '')}/storage/v1/object/${BUCKET}/${path}`);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('apikey', anonKey);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        let detail = '';
        try {
          detail = (JSON.parse(xhr.responseText) as { message?: string }).message ?? '';
        } catch {
          /* ignore */
        }
        reject(new AdminError(xhr.status === 413 ? 'The video is larger than the 25 MB storage limit.' : `Upload failed${detail ? `: ${detail}` : '.'}`));
      };
      xhr.onerror = () => reject(new AdminError('Upload failed. Check your connection and try again.'));
      xhr.send(blob);
    });
  }

  // Drafts cannot be deleted directly (policy), so archive first, then delete the record and its files.
  async function rollback(id: string, paths: string[]) {
    await db.storage.from(BUCKET).remove(paths);
    await db.from('artworks').update({ status: 'archived' }).eq('id', id);
    await db.from('artworks').delete().eq('id', id);
  }

  const allPaths = (id: string) => [`${id}/master.webp`, ...WIDTHS.map((w) => `${id}/${w}.webp`), `${id}/video.mp4`, `${id}/video.webm`];

  async function signedMap(paths: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!paths.length) return map;
    const { data, error } = await db.storage.from(BUCKET).createSignedUrls(paths, SIGNED_SECONDS);
    if (error) fail(error, 'Could not load images.');
    for (const item of data ?? []) if (item.path && item.signedUrl) map.set(item.path, item.signedUrl);
    return map;
  }

  const toArtwork = (r: Row, thumbs: Map<string, string>): AdminArtwork => ({
    id: r.id,
    title: r.title,
    description: r.description,
    alt: r.alt_text,
    status: r.status,
    featured: r.featured,
    position: r.position,
    thumbUrl: thumbs.get(`${r.id}/480.webp`) ?? '',
    updatedAt: r.updated_at,
    legacyId: r.legacy_id ?? null,
    kind: r.kind ?? 'image',
    autoplay: r.autoplay ?? true,
    durationSeconds: r.duration_seconds ?? null,
  });

  async function patchRow(id: string, values: Record<string, unknown>) {
    const { data, error } = await db.from('artworks').update(values).eq('id', id).select('id');
    if (error) fail(error, 'Could not save changes.');
    if (!data?.length) throw new AdminError('You do not have permission to change this artwork.');
  }

  return {
    mode: 'supabase',

    async authState(): Promise<AuthState> {
      const { data: s } = await db.auth.getSession();
      if (!s.session) return { state: 'signed-out' };

      const { data: aal, error } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error) fail(error, 'Could not check two-factor status.');
      if (aal?.currentLevel !== 'aal2') {
        if (aal?.nextLevel === 'aal2') {
          const { data: factors } = await db.auth.mfa.listFactors();
          factorId = factors?.totp.find((f) => f.status === 'verified')?.id ?? null;
          return { state: 'needs-mfa-verify' };
        }
        return { state: 'needs-mfa-enroll' };
      }

      const user = s.session.user;
      // The database is the authority: only the registered administrator can read anything.
      const { error: probe } = await db.from('site_settings').select('id').single();
      if (probe) return { state: 'no-access' };
      return { state: 'ready', session: { userId: user.id, email: user.email ?? '' } };
    },

    async signIn(email, password) {
      const { error } = await db.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw new AdminError(signInErrorMessage(error));
    },
    async signOut() {
      await db.auth.signOut();
    },

    async mfaEnroll() {
      const { data: factors } = await db.auth.mfa.listFactors();
      for (const f of factors?.all ?? []) if (f.status === 'unverified') await db.auth.mfa.unenroll({ factorId: f.id });
      const { data, error } = await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Authenticator app' });
      if (error || !data) return fail(error, 'Could not start two-factor setup.');
      factorId = data.id;
      return { qrSvg: data.totp.qr_code, secret: data.totp.secret };
    },
    async mfaVerify(code) {
      if (!factorId) throw new AdminError('Two-factor setup was not started.');
      const { error } = await db.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
      if (error) throw new AdminError('That code was not accepted. Wait for a new code and try again.');
    },

    async listArtworks() {
      const query = (columns: string) =>
        db.from('artworks').select(columns).order('position', { ascending: true }).order('created_at', { ascending: true });
      let { data, error } = await query(`${BASE_COLUMNS},${VIDEO_COLUMNS}`);
      videoEnabled = !error;
      // Before the video migration the new columns do not exist: keep the dashboard working on photos.
      if (error && isMissingColumn(error)) ({ data, error } = await query(BASE_COLUMNS));
      if (error) return fail(error, 'Could not load artwork.');
      const rows = (data ?? []) as unknown as Row[];
      const thumbs = await signedMap(rows.map((r) => `${r.id}/480.webp`));
      return rows.map((r) => toArtwork(r, thumbs));
    },
    get videoEnabled() {
      return videoEnabled;
    },
    async imageUrl(id, width) {
      const path = `${id}/${width}.webp`;
      return (await signedMap([path])).get(path) ?? '';
    },

    async createArtwork(title, image: ProcessedImage) {
      const { data: last } = await db.from('artworks').select('position').order('position', { ascending: false }).limit(1);
      const position = ((last?.[0]?.position as number | undefined) ?? 0) + 1;
      const { data, error } = await db
        .from('artworks')
        .insert({ title, status: 'draft', position, width: image.width, height: image.height })
        .select('id,title,description,alt_text,status,featured,position,updated_at')
        .single();
      if (error || !data) return fail(error, 'Could not create the artwork record.');
      const row = data as Row;

      const uploads: [string, Blob][] = [[`${row.id}/master.webp`, image.master], ...image.variants.map((v): [string, Blob] => [`${row.id}/${v.width}.webp`, v.blob])];
      for (const [path, blob] of uploads) {
        const { error: upErr } = await db.storage.from(BUCKET).upload(path, blob, { contentType: 'image/webp', upsert: false });
        if (upErr) {
          // Roll back so no half-created record is left behind.
          await rollback(row.id, uploads.map(([p]) => p));
          return fail(upErr, 'Upload failed.');
        }
      }
      return toArtwork(row, await signedMap([`${row.id}/480.webp`]));
    },

    async createVideoArtwork(title, video: ProcessedVideo, onProgress) {
      if (!videoEnabled) throw new AdminError(MIGRATION_HINT);
      const token = (await db.auth.getSession()).data.session?.access_token;
      if (!token) throw new AdminError('Your session expired. Sign in again.');
      const { data: last } = await db.from('artworks').select('position').order('position', { ascending: false }).limit(1);
      const position = ((last?.[0]?.position as number | undefined) ?? 0) + 1;
      const { data, error } = await db
        .from('artworks')
        .insert({ title, status: 'draft', position, width: video.width, height: video.height, kind: 'video', video_ext: video.ext, autoplay: true, duration_seconds: video.durationSeconds })
        .select(`${BASE_COLUMNS},${VIDEO_COLUMNS}`)
        .single();
      if (error || !data) {
        if (isMissingColumn(error)) throw new AdminError(MIGRATION_HINT);
        return fail(error, 'Could not create the video record.');
      }
      const row = data as unknown as Row;
      const posters: [string, Blob][] = [[`${row.id}/master.webp`, video.poster.master], ...video.poster.variants.map((v): [string, Blob] => [`${row.id}/${v.width}.webp`, v.blob])];
      const videoPath = `${row.id}/video.${video.ext}`;
      try {
        for (const [path, blob] of posters) await upload(path, blob, 'image/webp', token);
        await upload(videoPath, video.video, video.mime, token, onProgress);
      } catch (e) {
        await rollback(row.id, [...posters.map(([p]) => p), videoPath]);
        throw e;
      }
      return toArtwork(row, await signedMap([`${row.id}/480.webp`]));
    },
    async videoUrl(id) {
      const { data } = await db.from('artworks').select('video_ext').eq('id', id).single();
      const ext = (data as { video_ext?: string } | null)?.video_ext;
      if (!ext) return '';
      const path = `${id}/video.${ext}`;
      return (await signedMap([path])).get(path) ?? '';
    },

    async updateArtwork(id, patch) {
      const values: Record<string, unknown> = {};
      if (patch.title !== undefined) values.title = patch.title.trim();
      if (patch.description !== undefined) values.description = patch.description;
      if (patch.alt !== undefined) values.alt_text = patch.alt;
      if (patch.autoplay !== undefined) values.autoplay = patch.autoplay;
      await patchRow(id, values);
    },

    // Visibility is decided by the database row alone: storage policies only let visitors sign URLs for
    // published artwork, so no file copying or deleting is involved and there is nothing to half-finish.
    async setStatus(id, status) {
      await patchRow(id, status === 'published' ? { status } : { status, featured: false });
    },
    async setFeatured(id, featured) {
      if (featured) await db.from('artworks').update({ featured: false }).eq('featured', true);
      await patchRow(id, { featured });
    },
    async reorder(orderedIds) {
      const { error } = await db.rpc('reorder_artworks', { ordered_ids: orderedIds });
      if (error) fail(error, 'Could not save the new order.');
    },

    async archive(id) {
      await patchRow(id, { status: 'archived', featured: false });
    },
    async restore(id) {
      await patchRow(id, { status: 'draft' }); // never republishes automatically
    },
    async deletePermanently(id) {
      const { data, error } = await db.from('artworks').delete().eq('id', id).select('id');
      if (error) fail(error, 'Could not delete.');
      if (!data?.length) throw new AdminError('Only archived artwork can be deleted.');
      // Files are private once the row is gone, so a failed cleanup leaves only inaccessible orphans.
      const { error: rmErr } = await db.storage.from(BUCKET).remove(allPaths(id));
      if (rmErr) throw new AdminError('Deleted, but some stored files could not be removed. They are not accessible.');
    },

    importLegacy(onProgress) {
      return runImport(db, legacyEntries(), (entry) => loadLegacyFiles(entry), onProgress);
    },

    async getSettings(): Promise<SiteSettings> {
      const { data, error } = await db.from('site_settings').select('bio,email,location,booking_note,instagram').single();
      if (error || !data) return fail(error, 'Could not load site information.');
      return { bio: data.bio, email: data.email, location: data.location, bookingNote: data.booking_note, instagram: data.instagram };
    },
    async saveSettings(s) {
      const { data, error } = await db
        .from('site_settings')
        .update({ bio: s.bio, email: s.email, location: s.location, booking_note: s.bookingNote, instagram: s.instagram })
        .eq('id', true)
        .select('id');
      if (error) fail(error, 'Could not save.');
      if (!data?.length) throw new AdminError('Could not save. Sign in again.');
    },
  };
}
