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

- New uploads are drafts. Publishing copies the optimized derivatives to the public bucket; hide/archive/draft update the row first and then remove the public files.
- If the database is unreachable the live gallery shows an "unavailable" message. It never falls back to static or cached work.
- Uploads are resized, orientation-corrected, re-encoded as WebP and stripped of metadata in the browser. HEIC works where the browser can decode it; otherwise the dashboard explains how to convert.

## Before production

- Create and configure the project, then test the real flow end to end (sign-in, 2FA, upload, publish, unpublish, and confirm anonymous requests see only published work).
- Test camera and HEIC on your own iPhone/Android.
- GitHub Pages cannot set security headers; consider a separate admin host (e.g. `admin.o-z.ink`) if headers matter.
- Back up the database and bucket periodically (Supabase dashboard).
- A CDN may serve a removed public image briefly.
- Original `images/` remain in the public repo history.
- The tagline is provisional until the artist approves it.
