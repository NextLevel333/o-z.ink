import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { signInErrorMessage } from './auth-errors';
import { legacyEntries, loadLegacyFiles, runImport } from './legacy-import';
import {
  AdminError,
  type AdminArtwork,
  type AdminMedia,
  type AdminStore,
  type AuthState,
  type MainImage,
  type MediaInput,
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

interface MediaRow {
  id: string;
  artwork_id: string;
  kind: 'image' | 'video';
  video_ext: 'mp4' | 'webm' | null;
  autoplay: boolean;
  duration_seconds: number | null;
  position: number;
  is_cover: boolean;
  prefix: string;
}

const MEDIA_COLUMNS = 'id,artwork_id,kind,video_ext,autoplay,duration_seconds,position,is_cover,prefix';
const MEDIA_HINT = 'Multiple photos and videos are not enabled on the database yet. Run supabase/migrations/20261205000000_multi_media_main_phrase.sql in the Supabase SQL Editor (see docs/ADMIN.md).';
const MAIN_DIR = 'site/main';
const LEGACY = 'legacy-';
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
  let mediaEnabled = false; // true once artwork_media exists
  let mainEnabled = false;
  let settingsExtended = false; // phrase + main_version columns present
  let mainVersion: number | null = null;
  const mediaIndex = new Map<string, MediaRow>(); // every known media (incl. synthetic legacy) by id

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

  const mediaPaths = (m: Pick<MediaRow, 'prefix' | 'kind' | 'video_ext'>) => [
    `${m.prefix}master.webp`,
    ...WIDTHS.map((w) => `${m.prefix}${w}.webp`),
    `${m.prefix}video.mp4`,
    `${m.prefix}video.webm`,
  ];

  /** Artwork without media rows (created before the migration) is a single-media collection on its original files. */
  const syntheticMedia = (r: Row): MediaRow => ({
    id: `${LEGACY}${r.id}`,
    artwork_id: r.id,
    kind: r.kind ?? 'image',
    video_ext: r.video_ext ?? null,
    autoplay: r.autoplay ?? true,
    duration_seconds: r.duration_seconds ?? null,
    position: 1,
    is_cover: true,
    prefix: `${r.id}/`,
  });

  const toArtwork = (r: Row, media: MediaRow[], thumbs: Map<string, string>): AdminArtwork => {
    const list: AdminMedia[] = [...media]
      .sort((a, b) => a.position - b.position)
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        position: m.position,
        isCover: m.is_cover,
        thumbUrl: thumbs.get(`${m.prefix}480.webp`) ?? '',
        autoplay: m.autoplay,
        durationSeconds: m.duration_seconds,
      }));
    const cover = list.find((m) => m.isCover) ?? list[0];
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      alt: r.alt_text,
      status: r.status,
      featured: r.featured,
      position: r.position,
      thumbUrl: cover?.thumbUrl ?? '',
      updatedAt: r.updated_at,
      legacyId: r.legacy_id ?? null,
      kind: cover?.kind ?? r.kind ?? 'image',
      autoplay: cover?.autoplay ?? r.autoplay ?? true,
      durationSeconds: cover?.durationSeconds ?? r.duration_seconds ?? null,
      media: list,
    };
  };

  /** Loads media rows for the given artwork and returns them grouped, synthesizing legacy single media. */
  async function loadMedia(rows: Row[]): Promise<Map<string, MediaRow[]>> {
    const grouped = new Map<string, MediaRow[]>();
    mediaIndex.clear();
    if (rows.length) {
      const { data, error } = await db.from('artwork_media').select(MEDIA_COLUMNS).order('position', { ascending: true });
      mediaEnabled = !error;
      for (const m of (error ? [] : data ?? []) as unknown as MediaRow[]) {
        grouped.set(m.artwork_id, [...(grouped.get(m.artwork_id) ?? []), m]);
      }
    }
    for (const r of rows) {
      if (!grouped.get(r.id)?.length) grouped.set(r.id, [syntheticMedia(r)]);
      for (const m of grouped.get(r.id)!) mediaIndex.set(m.id, m);
    }
    return grouped;
  }

  async function hydrate(rows: Row[]): Promise<AdminArtwork[]> {
    const grouped = await loadMedia(rows);
    const thumbs = await signedMap([...grouped.values()].flat().map((m) => `${m.prefix}480.webp`));
    return rows.map((r) => toArtwork(r, grouped.get(r.id)!, thumbs));
  }

  /** Turns a synthetic legacy media into a real row (same files) so it can be reordered or made the cover. */
  async function materialize(artworkId: string): Promise<void> {
    if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
    const synth = mediaIndex.get(`${LEGACY}${artworkId}`);
    if (!synth) return;
    const { data, error } = await db
      .from('artwork_media')
      .insert({ artwork_id: artworkId, kind: synth.kind, video_ext: synth.video_ext, autoplay: synth.autoplay, duration_seconds: synth.duration_seconds, position: 1, is_cover: true, prefix: synth.prefix })
      .select(MEDIA_COLUMNS)
      .single();
    if (error || !data) return fail(error, 'Could not prepare the artwork for more media.');
    mediaIndex.delete(synth.id);
    mediaIndex.set((data as unknown as MediaRow).id, data as unknown as MediaRow);
  }

  const coverOf = (artworkId: string) => {
    const list = [...mediaIndex.values()].filter((m) => m.artwork_id === artworkId).sort((a, b) => a.position - b.position);
    return list.find((m) => m.is_cover) ?? list[0];
  };
  const mediaOf = (artworkId: string) =>
    [...mediaIndex.values()].filter((m) => m.artwork_id === artworkId).sort((a, b) => a.position - b.position);

  async function uploadInput(prefix: string, input: MediaInput, onProgress?: (f: number) => void) {
    const token = (await db.auth.getSession()).data.session?.access_token;
    if (!token) throw new AdminError('Your session expired. Sign in again.');
    const image = 'image' in input ? input.image : input.video.poster;
    const files: [string, Blob][] = [[`${prefix}master.webp`, image.master], ...image.variants.map((v): [string, Blob] => [`${prefix}${v.width}.webp`, v.blob])];
    const uploaded: string[] = [];
    try {
      for (const [path, blob] of files) {
        await upload(path, blob, 'image/webp', token);
        uploaded.push(path);
      }
      if ('video' in input) {
        const path = `${prefix}video.${input.video.ext}`;
        await upload(path, input.video.video, input.video.mime, token, onProgress);
        uploaded.push(path);
      }
    } catch (e) {
      await db.storage.from(BUCKET).remove(uploaded);
      throw e;
    }
    return uploaded;
  }

  const mediaFields = (input: MediaInput) =>
    'image' in input
      ? { kind: 'image' as const, video_ext: null, duration_seconds: null, width: input.image.width, height: input.image.height }
      : { kind: 'video' as const, video_ext: input.video.ext, duration_seconds: input.video.durationSeconds, width: input.video.width, height: input.video.height };

  async function removeFiles(m: MediaRow) {
    const { error } = await db.storage.from(BUCKET).remove(mediaPaths(m));
    if (error) throw new AdminError('Removed, but some stored files could not be deleted. They are not accessible.');
  }

  async function readSettings(): Promise<{ row: Record<string, unknown> }> {
    const base = 'bio,email,location,booking_note,instagram';
    let { data, error } = await db.from('site_settings').select(`${base},phrase,main_version`).single();
    settingsExtended = !error;
    if (error) ({ data, error } = await db.from('site_settings').select(base).single());
    if (error || !data) return fail(error, 'Could not load site information.');
    mainEnabled = settingsExtended;
    mainVersion = settingsExtended ? ((data as { main_version?: number | null }).main_version ?? null) : null;
    return { row: data as unknown as Record<string, unknown> };
  }

  /** Records the first media of a new artwork (original file layout: <artwork>/<file>) once its files are uploaded. */
  async function finishCreate(row: Row, fields: Pick<MediaRow, 'kind' | 'video_ext' | 'duration_seconds'> & { width: number; height: number }, uploaded: string[]) {
    let media: MediaRow[] = [];
    if (mediaEnabled) {
      const { data, error } = await db
        .from('artwork_media')
        .insert({ artwork_id: row.id, autoplay: true, position: 1, is_cover: true, prefix: `${row.id}/`, ...fields })
        .select(MEDIA_COLUMNS)
        .single();
      if (error || !data) {
        await rollback(row.id, uploaded);
        return fail(error, 'Could not save the media record.');
      }
      media = [data as unknown as MediaRow];
    } else {
      media = [syntheticMedia({ ...row, kind: fields.kind, video_ext: fields.video_ext, autoplay: true, duration_seconds: fields.duration_seconds })];
    }
    for (const m of media) mediaIndex.set(m.id, m);
    return toArtwork(row, media, await signedMap([`${row.id}/480.webp`]));
  }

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
      return hydrate((data ?? []) as unknown as Row[]);
    },
    get videoEnabled() {
      return videoEnabled;
    },
    async imageUrl(id, width) {
      const cover = coverOf(id);
      const path = `${cover?.prefix ?? `${id}/`}${width}.webp`;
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
      return finishCreate(row, { kind: 'image', video_ext: null, duration_seconds: null, width: image.width, height: image.height }, uploads.map(([p]) => p));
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
      return finishCreate(row, { kind: 'video', video_ext: video.ext, duration_seconds: video.durationSeconds, width: video.width, height: video.height }, [...posters.map(([p]) => p), videoPath]);
    },
    async videoUrl(id) {
      const cover = coverOf(id);
      if (!cover || cover.kind !== 'video' || !cover.video_ext) return '';
      const path = `${cover.prefix}video.${cover.video_ext}`;
      return (await signedMap([path])).get(path) ?? '';
    },

    async updateArtwork(id, patch) {
      const values: Record<string, unknown> = {};
      if (patch.title !== undefined) values.title = patch.title.trim();
      if (patch.description !== undefined) values.description = patch.description;
      if (patch.alt !== undefined) values.alt_text = patch.alt;
      if (patch.autoplay !== undefined) values.autoplay = patch.autoplay;
      await patchRow(id, values);
      if (patch.autoplay !== undefined && mediaEnabled && !mediaIndex.has(`${LEGACY}${id}`)) {
        await db.from('artwork_media').update({ autoplay: patch.autoplay }).eq('artwork_id', id).eq('is_cover', true);
      }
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
      const extra = mediaOf(id).flatMap(mediaPaths);
      const { error: rmErr } = await db.storage.from(BUCKET).remove([...allPaths(id), ...extra]);
      if (rmErr) throw new AdminError('Deleted, but some stored files could not be removed. They are not accessible.');
    },

    importLegacy(onProgress) {
      return runImport(db, legacyEntries(), (entry) => loadLegacyFiles(entry), onProgress);
    },

    async getSettings(): Promise<SiteSettings> {
      const { row } = await readSettings();
      return {
        bio: String(row.bio ?? ''),
        email: String(row.email ?? ''),
        location: String(row.location ?? ''),
        bookingNote: String(row.booking_note ?? ''),
        instagram: String(row.instagram ?? ''),
        phrase: settingsExtended ? String(row.phrase ?? '') : '',
      };
    },
    async saveSettings(s) {
      const values: Record<string, unknown> = { bio: s.bio, email: s.email, location: s.location, booking_note: s.bookingNote, instagram: s.instagram };
      if (settingsExtended) values.phrase = s.phrase.trim();
      const { data, error } = await db.from('site_settings').update(values).eq('id', true).select('id');
      if (error) fail(error, 'Could not save.');
      if (!data?.length) throw new AdminError('Could not save. Sign in again.');
    },

    get mediaEnabled() {
      return mediaEnabled;
    },
    async addMedia(artworkId, input, onProgress) {
      if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
      if ('video' in input && !videoEnabled) throw new AdminError(MIGRATION_HINT);
      await materialize(artworkId);
      const list = mediaOf(artworkId);
      const id = crypto.randomUUID();
      const prefix = `${artworkId}/${id}/`;
      const uploaded = await uploadInput(prefix, input, onProgress);
      const position = Math.max(0, ...list.map((m) => m.position)) + 1;
      const { data, error } = await db
        .from('artwork_media')
        .insert({ id, artwork_id: artworkId, autoplay: true, position, is_cover: false, prefix, ...mediaFields(input) })
        .select(MEDIA_COLUMNS)
        .single();
      if (error || !data) {
        await db.storage.from(BUCKET).remove(uploaded);
        return fail(error, 'Could not save the attachment.');
      }
      mediaIndex.set(id, data as unknown as MediaRow);
    },
    async replaceMedia(artworkId, mediaId, input, onProgress) {
      if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
      await materialize(artworkId);
      const old = mediaOf(artworkId).find((m) => m.id === mediaId || `${LEGACY}${artworkId}` === mediaId);
      if (!old) throw new AdminError('Attachment not found.');
      const id = crypto.randomUUID();
      const prefix = `${artworkId}/${id}/`;
      const uploaded = await uploadInput(prefix, input, onProgress);
      const { error } = await db
        .from('artwork_media')
        .insert({ id, artwork_id: artworkId, autoplay: old.autoplay, position: old.position, is_cover: old.is_cover, prefix, ...mediaFields(input) });
      if (error) {
        await db.storage.from(BUCKET).remove(uploaded);
        return fail(error, 'Could not save the replacement.');
      }
      const { error: delErr } = await db.from('artwork_media').delete().eq('id', old.id);
      if (delErr) fail(delErr, 'The replacement was added, but the old file could not be removed.');
      mediaIndex.delete(old.id);
      await removeFiles(old);
    },
    async removeMedia(artworkId, mediaId) {
      if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
      await materialize(artworkId);
      const list = mediaOf(artworkId);
      const target = list.find((m) => m.id === mediaId || `${LEGACY}${artworkId}` === mediaId);
      if (!target) throw new AdminError('Attachment not found.');
      if (list.length < 2) throw new AdminError('An artwork needs at least one photo or video. Add another before removing this one.');
      const { error } = await db.from('artwork_media').delete().eq('id', target.id);
      if (error) fail(error, 'Could not remove the attachment.');
      mediaIndex.delete(target.id);
      if (target.is_cover) {
        const next = mediaOf(artworkId)[0];
        if (next) {
          const { error: coverErr } = await db.rpc('set_artwork_cover', { p_artwork: artworkId, p_media: next.id });
          if (coverErr) fail(coverErr, 'The attachment was removed, but a new cover could not be set. Choose one manually.');
        }
      }
      await removeFiles(target);
    },
    async reorderMedia(artworkId, orderedIds) {
      if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
      await materialize(artworkId);
      const { error } = await db.rpc('reorder_artwork_media', { p_artwork: artworkId, ordered_ids: orderedIds });
      if (error) fail(error, 'Could not save the new order.');
    },
    async setCover(artworkId, mediaId) {
      if (!mediaEnabled) throw new AdminError(MEDIA_HINT);
      await materialize(artworkId);
      const target = mediaOf(artworkId).find((m) => m.id === mediaId);
      if (!target) throw new AdminError('Attachment not found.');
      const { error } = await db.rpc('set_artwork_cover', { p_artwork: artworkId, p_media: target.id });
      if (error) fail(error, 'Could not set the cover.');
    },
    async mediaUrl(artworkId, mediaId, width) {
      const m = mediaIndex.get(mediaId) ?? mediaOf(artworkId).find((x) => x.id === mediaId);
      if (!m) return { image: '', video: '' };
      const imagePath = `${m.prefix}${width}.webp`;
      const videoPath = m.kind === 'video' && m.video_ext ? `${m.prefix}video.${m.video_ext}` : '';
      const urls = await signedMap([imagePath, ...(videoPath ? [videoPath] : [])]);
      return { image: urls.get(imagePath) ?? '', video: videoPath ? urls.get(videoPath) ?? '' : '' };
    },

    get mainEnabled() {
      return mainEnabled;
    },
    async getMain(): Promise<MainImage> {
      if (!mainEnabled || mainVersion === null) return { set: false, url: '' };
      const path = `${MAIN_DIR}/800.webp`;
      const url = (await signedMap([path])).get(path) ?? '';
      return { set: true, url: url ? `${url}${url.includes('?') ? '&' : '?'}v=${mainVersion}` : '' };
    },
    async setMain(image: ProcessedImage): Promise<MainImage> {
      if (!mainEnabled) throw new AdminError(MEDIA_HINT);
      const files: [string, Blob][] = [[`${MAIN_DIR}/master.webp`, image.master], ...image.variants.map((v): [string, Blob] => [`${MAIN_DIR}/${v.width}.webp`, v.blob])];
      for (const [path, blob] of files) {
        const { error } = await db.storage.from(BUCKET).upload(path, blob, { contentType: 'image/webp', upsert: true, cacheControl: '60' });
        if (error) fail(error, 'Upload failed.');
      }
      // Variants are never upscaled: delete stale larger sizes from an earlier, bigger image.
      const stale = WIDTHS.filter((w) => !image.variants.some((v) => v.width === w)).map((w) => `${MAIN_DIR}/${w}.webp`);
      if (stale.length) await db.storage.from(BUCKET).remove(stale);
      const next = (mainVersion ?? 0) + 1;
      const { data, error } = await db.from('site_settings').update({ main_version: next }).eq('id', true).select('id');
      if (error) fail(error, 'Could not save the Main image.');
      if (!data?.length) throw new AdminError('Could not save. Sign in again.');
      mainVersion = next;
      return this.getMain();
    },
    async initMain() {
      if (!mainEnabled || mainVersion !== null) return null;
      const { data: first } = await db.from('artworks').select('id').eq('status', 'published').order('position', { ascending: true }).limit(1);
      const id = (first?.[0] as { id?: string } | undefined)?.id;
      if (!id) return null;
      const prefix = (coverOf(id) ?? { prefix: `${id}/` }).prefix;
      let copied = 0;
      for (const name of ['master', ...WIDTHS.map(String)]) {
        const to = `${MAIN_DIR}/${name}.webp`;
        await db.storage.from(BUCKET).remove([to]);
        const { error } = await db.storage.from(BUCKET).copy(`${prefix}${name}.webp`, to);
        if (!error && name !== 'master') copied++;
      }
      if (!copied) return null;
      const { error } = await db.from('site_settings').update({ main_version: 1 }).eq('id', true).is('main_version', null);
      if (error) return null;
      mainVersion = 1;
      return this.getMain();
    },
  };
}
