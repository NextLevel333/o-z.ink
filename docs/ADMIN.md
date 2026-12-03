# Admin dashboard (`/admin/`)

Mobile-first dashboard for the artist and owner. Source: `src/admin/`, schema: `supabase/migrations/`.

## Three modes (chosen at build time)

| Build env | `/admin/` shows |
| --- | --- |
| `PUBLIC_SUPABASE_URL` + `PUBLIC_SUPABASE_ANON_KEY` set | Real dashboard (Supabase auth, 2FA, storage). Public gallery loads live from the database. |
| `PUBLIC_ADMIN_DEMO=true` (`npm run build:preview`) | **Demo** with mock data and no real security. Never deploy this build. |
| neither | "Not configured" page. Public site is the static gallery. |

Only the anon key is ever in the browser. The service-role key must never be placed in `.env`, source or CI for the site.

## Connect a real Supabase project

1. Create a Supabase project (free tier is enough to start). *Requires your approval and account.*
2. Apply `supabase/migrations/20261203000000_init_admin.sql` (SQL editor or `supabase db push`).
3. Auth settings (mirror `supabase/config.toml` in the dashboard): disable public sign-ups, enable TOTP MFA, minimum password 12, set Site URL and redirect URLs, configure SMTP and rate limits.
4. Invite the owner and the artist (Auth → Users → Invite). Then add each to `profiles` in the SQL editor with role `owner` or `artist`. Without a `profiles` row a user gets "No access".
5. Set `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` in the build environment and rebuild.
6. Each user opens the invite link, sets a password and enrolls an authenticator app. Admin access requires 2FA (`aal2`) both in the UI and in database policies.
7. Existing artwork is not yet in Supabase. Upload it through the dashboard (or write a one-off seed script run locally with a service key that is never committed).

## Behaviour

- New uploads are drafts. Only `published` work is copied to the public bucket and exposed by the `public_artworks` view.
- Unpublish/hide/archive update the row first, then remove public files. The page lists only what the view returns.
- If the database is unreachable the live gallery shows an "unavailable" message. It never falls back to static or cached work.
- Artist: upload, edit, publish, archive, bio. Owner: also booking details and permanent deletion of archived work.

## Before production

- Create and configure the Supabase project, then test the real flow end to end (invite, 2FA, upload, publish, unpublish, RLS as anon).
- Real HEIC/camera tests on iPhone and Android.
- Consider hosting admin on its own subdomain and adding security headers (GitHub Pages cannot set headers).
- No invite UI or audit log yet.
- Browsers or CDNs may cache a removed public image briefly.
- Original `images/` remain in Git history of the public repo.
- Artist approval of the provisional tagline.
