import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  AdminError,
  type AdminArtwork,
  type AdminStore,
  type AuthState,
  type ProcessedImage,
  type Role,
  type SiteSettings,
  type Status,
} from './types';

/**
 * Production store. Uses ONLY the public anon key; all access control is enforced by Postgres RLS and
 * storage policies (supabase/migrations). Never put a service-role key anywhere in this codebase.
 */

const PRIVATE = 'artwork-private';
const PUBLIC = 'artwork-public';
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
}

const fail = (error: { message: string } | null, fallback: string): never => {
  throw new AdminError(error?.message || fallback);
};

export function createSupabaseStore(url: string, anonKey: string): AdminStore {
  const db: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
  });
  // Invite and recovery links arrive with the token in the URL hash; remember that before it is consumed.
  const arrivedViaLink = typeof location !== 'undefined' && /type=(invite|recovery)/.test(location.hash);
  let mustSetPassword = arrivedViaLink;
  let factorId: string | null = null;

  const publicPaths = (id: string) => WIDTHS.map((w) => `${id}/${w}.webp`);

  async function removePublic(id: string) {
    const { error } = await db.storage.from(PUBLIC).remove(publicPaths(id));
    if (error) fail(error, 'Could not remove the public copy.');
  }

  async function copyToPublic(id: string) {
    await db.storage.from(PUBLIC).remove(publicPaths(id)); // replace any stale copy
    const done: string[] = [];
    for (const w of WIDTHS) {
      const path = `${id}/${w}.webp`;
      const { error } = await db.storage.from(PRIVATE).copy(path, path, { destinationBucket: PUBLIC });
      if (error) {
        if (done.length) await db.storage.from(PUBLIC).remove(done);
        fail(error, 'Could not publish the image files.');
      }
      done.push(path);
    }
  }

  async function signedMap(paths: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!paths.length) return map;
    const { data, error } = await db.storage.from(PRIVATE).createSignedUrls(paths, SIGNED_SECONDS);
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
      if (mustSetPassword) return { state: 'set-password' };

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
      const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!profile) return { state: 'no-access' };
      return { state: 'ready', session: { userId: user.id, email: user.email ?? '', role: profile.role as Role } };
    },

    async signIn(email, password) {
      const { error } = await db.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw new AdminError('Sign-in failed. Check your email and password.');
    },
    async setPassword(password) {
      const { error } = await db.auth.updateUser({ password });
      if (error) fail(error, 'Could not set the password.');
      mustSetPassword = false;
      history.replaceState(null, '', location.pathname);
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
      const { data, error } = await db
        .from('artworks')
        .select('id,title,description,alt_text,status,featured,position,updated_at')
        .order('position', { ascending: true })
        .order('created_at', { ascending: true });
      if (error) return fail(error, 'Could not load artwork.');
      const rows = (data ?? []) as Row[];
      const thumbs = await signedMap(rows.map((r) => `${r.id}/480.webp`));
      return rows.map((r) => toArtwork(r, thumbs));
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
        const { error: upErr } = await db.storage.from(PRIVATE).upload(path, blob, { contentType: 'image/webp', upsert: false });
        if (upErr) {
          // Roll back so no half-created record is left behind.
          await db.storage.from(PRIVATE).remove(uploads.map(([p]) => p));
          await db.from('artworks').delete().eq('id', row.id);
          return fail(upErr, 'Upload failed.');
        }
      }
      return toArtwork(row, await signedMap([`${row.id}/480.webp`]));
    },

    async updateArtwork(id, patch) {
      const values: Record<string, unknown> = {};
      if (patch.title !== undefined) values.title = patch.title.trim();
      if (patch.description !== undefined) values.description = patch.description;
      if (patch.alt !== undefined) values.alt_text = patch.alt;
      await patchRow(id, values);
    },

    async setStatus(id, status) {
      if (status === 'published') {
        await copyToPublic(id);
        try {
          await patchRow(id, { status });
        } catch (e) {
          await removePublic(id).catch(() => undefined);
          throw e;
        }
        return;
      }
      // Unpublishing: make the row non-public first, then remove the files.
      await patchRow(id, { status, featured: false });
      await removePublic(id);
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
      await removePublic(id);
    },
    async restore(id) {
      await patchRow(id, { status: 'draft' }); // never republishes automatically
    },
    async deletePermanently(id) {
      const { data, error } = await db.from('artworks').delete().eq('id', id).select('id');
      if (error) fail(error, 'Could not delete.');
      if (!data?.length) throw new AdminError('Only the owner can delete, and only archived artwork.');
      await db.storage.from(PRIVATE).remove([`${id}/master.webp`, ...publicPaths(id)]);
      await removePublic(id).catch(() => undefined);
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
      if (!data?.length) throw new AdminError('You do not have permission to save these details.');
    },
  };
}
