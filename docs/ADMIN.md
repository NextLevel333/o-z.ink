# Admin dashboard (`/admin/`)

A private, mobile-first dashboard for **one administrator: the site developer**. The client has no access.
Source: `src/admin/`. Schema: `supabase/migrations/`.

## Modes (chosen at build time)

| Build env | `/admin/` shows |
| --- | --- |
| `PUBLIC_SUPABASE_URL` + `PUBLIC_SUPABASE_ANON_KEY` set | Real dashboard (Supabase auth + 2FA + storage). Public gallery loads live from the database. |
| `PUBLIC_ADMIN_DEMO=true` (`npm run build:preview`) | **Demo** with mock data and no real security. Never deploy this build. |
| neither (the default `npm run build`) | "Not configured" page. Demo code is not reachable. Public site is the static gallery. |

If the Supabase variables are set, they always win over the demo flag, so production can never fall into demo mode.
Only the anon key is ever in the browser. The service-role key must never be placed in `.env`, source or CI for the site.

## Security model

- **One administrator.** `public.admin` is a single-row table (boolean primary key) holding one auth user id. It is inserted by hand; no policy exposes it to any client, so nobody can add themselves or anyone else.
- **Every table and storage policy** requires `is_admin()`: the caller is that user **and** the session is `aal2` (two-factor completed). A stolen password alone reads nothing.
- No registration or invitations: sign-ups are disabled and the dashboard has no user-management UI.
- Drafts, hidden and archived artwork live only in the private bucket and are never in `public_artworks` (the only thing the anon key can read).
- Permanent deletion works only on archived artwork.

## Connect a real Supabase project

*Creating the project is an external account step that needs your approval.*

1. Create a Supabase project and note the project URL and the **anon/publishable** key (Settings → API). Do not use the service-role key anywhere.
2. Authentication → Providers → Email: **disable "Allow new users to sign up"**, minimum password length 12. Authentication → MFA: enable TOTP. Set Site URL and redirect URLs to your admin address. Review rate limits (see `supabase/config.toml`).
3. Authentication → Users → **Add user** (with password, auto-confirm). This is the only account.
4. Run `supabase/migrations/20261203000000_init_admin.sql` in the SQL editor (or `supabase db push`).
5. Register yourself as the administrator (SQL editor, replace the email):
   ```sql
   insert into public.admin (user_id) select id from auth.users where email = 'you@example.com';
   ```
6. Set `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` in the build environment and rebuild. (Static hosting needs one rebuild to bake these in; after that, gallery changes need no rebuild or commit.)
7. Open `/admin/`, sign in, scan the QR code with an authenticator app, and enter the code. Until you enroll 2FA the database returns nothing.
8. Upload the existing 15 pieces through the dashboard, set titles, and publish. Do this before switching the public site to live mode: in live mode an empty database shows an empty gallery by design.

## Behaviour

- New uploads are drafts. All images live in one private bucket, `artwork`. Publishing, hiding, archiving and unpublishing only change the database row; no files are copied or deleted, so there is nothing to half-finish or retry.
- If the database is unreachable the live gallery shows an "unavailable" message. It never falls back to static or cached work.
- Uploads are resized, orientation-corrected, re-encoded as WebP and stripped of metadata in the browser. HEIC works where the browser can decode it; otherwise the dashboard explains how to convert.

## Before production

- Create and configure the project, then test the real flow end to end (sign-in, 2FA, upload, publish, unpublish, and confirm anonymous requests see only published work).
- Test camera and HEIC on your own iPhone/Android.
- GitHub Pages cannot set security headers; consider a separate admin host (e.g. `admin.o-z.ink`) if headers matter.
- Back up the database and bucket periodically (Supabase dashboard).
- Visitors get images through short-lived signed URLs, created only for published artwork (`is_published_image()` storage policy). Hiding or archiving artwork stops new URLs immediately, but URLs already issued keep working until they expire (up to 1 hour, `SIGN_SECONDS` in `live-gallery.ts`), and a browser or CDN that already downloaded an image may keep showing it. A visitor who saved a URL can reuse it for that hour; to cut it short, reduce `SIGN_SECONDS`.
- Because every page load signs fresh URLs, browsers cannot reuse cached images between visits (a performance trade-off for privacy).
- Failure recovery: a failed import or upload leaves a private draft; re-running the import resumes it. A failed permanent delete leaves only private, inaccessible orphan files that can be removed in the Supabase Storage UI.
- Original `images/` remain in the public repo history.
- The tagline is provisional until the artist approves it.

## Running the migration manually

1. Supabase dashboard → **SQL Editor** → **New query**.
2. Paste the whole of `supabase/migrations/20261203000000_init_admin.sql` and click **Run**. It is one transaction and safe to re-run.
3. Register the single administrator (Authentication → Users → copy the user's UUID), in a new query:
   `insert into public.admin (user_id) values ('PASTE-USER-UUID-HERE');`
4. Verify: Table Editor shows `admin`, `artworks`, `site_settings` with RLS enabled; Storage shows one **private** bucket, `artwork`.

The project has automatic API grants disabled, so the migration grants explicitly: `authenticated` gets only select/delete on `artworks` plus column-limited insert/update, and select plus column-limited update on `site_settings`. `anon` can only select the `public_artworks` and `public_site_settings` views. Every policy requires `is_admin()` (the one registered user **and** an `aal2` session).

## Importing the 15 existing artworks (after the migration)

Sign in to `/admin/` (password + authenticator code). On **Overview**, the **Import existing artwork** panel appears while the library is empty (or an import was interrupted). Click **Import 15 artworks** and confirm.

- It runs in your signed-in browser, so every write passes the same RLS and MFA rules as any other admin action. No password, code or privileged key is given to anyone else.
- It uses the optimized WebP files already shipped with the site (`/art/*.webp`) and the titles and order in `src/data/artworks.json`. The 15 pieces published on the old site are imported and published in their original order; the 3 unreferenced archived images are not imported. The original files in `images/` are not touched.
- Duplicates are prevented: each piece is matched on its permanent `legacy_id` (a unique column). Re-running skips anything already imported, resumes an interrupted draft, and never republishes a piece you have since hidden or archived.
- Files are uploaded to the private bucket first and the row is published last, so a failure never exposes anything. Click the button again to resume.
- The old site had no descriptions, so descriptions are empty and alt text is "<title>, custom tattoo artwork by O-Z.INK". Edit any piece in the dashboard.

## Videos (mixed-media gallery)

Videos are uploaded in the same dashboard as photos (Upload → "Choose files" or "Record a video").

**One-time database step (not yet applied):** run `supabase/migrations/20261204000000_video_support.sql` in the
Supabase SQL Editor. It is additive and idempotent: new `artworks` columns (`kind`, `video_ext`, `autoplay`,
`duration_seconds`), the extended `public_artworks` view, a 25 MB / webp+mp4+webm bucket rule, and storage policies that let
visitors read `video.mp4|webm` only for **published** artwork. Until it is applied, the public site keeps showing photos only
and the dashboard explains that video upload needs the migration.

**Limits:** 60 seconds, 1080p (1920×1080 or 1080×1920), 25 MB stored. MP4, MOV and WebM are accepted. Compatible MP4/WebM files
under the limits are stored as-is; anything else (MOV, HEVC/iPhone "High Efficiency", >1080p, >25 MB) is re-encoded in the browser
in real time (needs the tab to stay open and visible; MP4 in Chrome 126+/Safari, WebM elsewhere). If a file fails, export it as
H.264 MP4 at 1080p (or lower) and under 60 s from Photos/an editor, then upload again.

**Playback:** muted, looping, inline autoplay at ≥60% visible; max two at once; paused when off-screen, tab hidden or lightbox open;
off for reduced-motion and Data Saver. Each video has an "Autoplay in gallery" checkbox in the editor (default on). Videos load
nothing until first played.

**Free plan:** about 1 GB storage and 5 GB monthly egress (50 MB max per file, so the 25 MB cap fits). Roughly 40 maximum-size
videos fit; typical clips are 5–15 MB. Autoplay downloads each video when it scrolls into view, so bandwidth is the real limit:
keep clips short and turn autoplay off for large files. Re-check current limits in the Supabase dashboard.

**Silent by design:** videos always play muted and have no volume or unmute control (fullscreen and play/pause remain). Videos
compressed by the dashboard are recorded without audio. Already-compatible MP4/WebM files are stored as uploaded, so they may still
contain an unused audio track; existing videos are never modified and are simply played muted.
