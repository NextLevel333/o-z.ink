-- O-Z.INK admin backend (single administrator).
-- Paste this whole file into the Supabase SQL Editor and run it once. It is safe to re-run.
--
-- Authorization model
--   * Exactly one auth user is registered in public.admin (see step 2 in docs/ADMIN.md).
--   * Every table, storage and RPC permission requires is_admin(): that user AND an aal2 session
--     (two-factor completed). Both checks run inside Postgres, so a stolen password or a modified
--     browser client cannot read or change anything.
--   * The anonymous key can read only two views (published artwork, public site information) and the
--     image derivatives of currently published artwork in a private storage bucket (signed URLs).
--   * Automatic API grants are disabled on this project, so every grant below is explicit and minimal.

begin;

do $$ begin
  create type public.artwork_status as enum ('draft', 'published', 'hidden', 'archived');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- the single administrator
-- One row, enforced by the boolean primary key. Inserted by hand; no grant or policy lets any client
-- read or write it, so nobody can add themselves or anyone else.
create table if not exists public.admin (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admin enable row level security;
revoke all on public.admin from public, anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (select 1 from public.admin a where a.user_id = (select auth.uid()));
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------- artworks
create table if not exists public.artworks (
  id uuid primary key default gen_random_uuid(),
  title text not null default '' check (char_length(title) <= 120),
  description text not null default '' check (char_length(description) <= 2000),
  alt_text text not null default '' check (char_length(alt_text) <= 300),
  status public.artwork_status not null default 'draft',
  featured boolean not null default false,
  position integer not null default 0,
  width integer,
  height integer,
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  archived_at timestamptz,
  constraint published_needs_title check (status <> 'published' or char_length(btrim(title)) > 0),
  constraint featured_only_published check (not featured or status = 'published')
);
create unique index if not exists artworks_single_featured on public.artworks (featured) where featured;
create index if not exists artworks_position_idx on public.artworks (position);
alter table public.artworks enable row level security;

create or replace function public.artworks_touch() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.updated_at := now();
  if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') then new.published_at := now(); end if;
  if new.status = 'archived' and (tg_op = 'INSERT' or old.status <> 'archived') then new.archived_at := now(); end if;
  if new.status <> 'archived' then new.archived_at := null; end if;
  return new;
end $$;
revoke all on function public.artworks_touch() from public, anon, authenticated;
drop trigger if exists artworks_touch on public.artworks;
create trigger artworks_touch before insert or update on public.artworks
  for each row execute function public.artworks_touch();

drop policy if exists artworks_admin_select on public.artworks;
drop policy if exists artworks_admin_insert on public.artworks;
drop policy if exists artworks_admin_update on public.artworks;
drop policy if exists artworks_admin_delete on public.artworks;
create policy artworks_admin_select on public.artworks for select to authenticated using (public.is_admin());
create policy artworks_admin_insert on public.artworks for insert to authenticated with check (public.is_admin());
create policy artworks_admin_update on public.artworks for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- Permanent deletion is only possible for artwork that is already archived.
create policy artworks_admin_delete on public.artworks for delete to authenticated
  using (public.is_admin() and status = 'archived');

-- Minimum necessary API grants (id and the timestamps are never writable by the client).
revoke all on public.artworks from public, anon, authenticated;
grant select, delete on public.artworks to authenticated;
grant insert (title, description, alt_text, status, featured, position, width, height, legacy_id)
  on public.artworks to authenticated;
grant update (title, description, alt_text, status, featured, position)
  on public.artworks to authenticated;

create or replace function public.reorder_artworks(ordered_ids uuid[]) returns void
language sql security invoker set search_path = ''
as $$
  update public.artworks a set position = o.ord::integer
  from unnest(ordered_ids) with ordinality as o(id, ord)
  where a.id = o.id;
$$;
revoke all on function public.reorder_artworks(uuid[]) from public, anon;
grant execute on function public.reorder_artworks(uuid[]) to authenticated;

-- ---------------------------------------------------------------- site settings (single row)
create table if not exists public.site_settings (
  id boolean primary key default true check (id),
  bio text not null default '' check (char_length(bio) <= 4000),
  email text not null default '' check (char_length(email) <= 200),
  location text not null default '' check (char_length(location) <= 120),
  booking_note text not null default '' check (char_length(booking_note) <= 1000),
  instagram text not null default '' check (char_length(instagram) <= 120),
  updated_at timestamptz not null default now()
);
alter table public.site_settings enable row level security;
-- Seeded with the current public details so the live site is complete on day one.
insert into public.site_settings (id, bio, email, location, booking_note)
values (
  true,
  'Boston-born tattoo artist based in Lynn, MA. Over 15 years of experience specializing in *custom work*, cover-ups, black and grey, and color tattoos.',
  '360ozink@gmail.com',
  'Lynn, MA',
  'Looking to get your next tattoo? Reach out to book a consultation or to ask any questions.'
) on conflict (id) do nothing;

create or replace function public.site_settings_touch() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.site_settings_touch() from public, anon, authenticated;
drop trigger if exists site_settings_touch on public.site_settings;
create trigger site_settings_touch before update on public.site_settings
  for each row execute function public.site_settings_touch();

drop policy if exists settings_admin_select on public.site_settings;
drop policy if exists settings_admin_update on public.site_settings;
create policy settings_admin_select on public.site_settings for select to authenticated using (public.is_admin());
create policy settings_admin_update on public.site_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

revoke all on public.site_settings from public, anon, authenticated;
grant select on public.site_settings to authenticated;
grant update (bio, email, location, booking_note, instagram) on public.site_settings to authenticated;

-- ---------------------------------------------------------------- public read models
-- The ONLY objects the anonymous key can read. Draft, hidden and archived rows never appear.
-- (Views run with their owner's rights by design, so anon needs no access to the base tables.)
create or replace view public.public_artworks with (security_invoker = false) as
  select id, title, description, alt_text, featured, position
  from public.artworks where status = 'published';

create or replace view public.public_site_settings with (security_invoker = false) as
  select bio, email, location, booking_note, instagram from public.site_settings;

revoke all on public.public_artworks, public.public_site_settings from public, anon, authenticated;
grant select on public.public_artworks, public.public_site_settings to anon, authenticated;

-- ---------------------------------------------------------------- storage
-- ONE private bucket, 'artwork'. Nothing is ever copied to a public location.
--   * The administrator (is_admin()) has full access, limited to <artwork-uuid>/<master|480|800|1200>.webp.
--   * Visitors (anon) may read ONLY the 480/800/1200 derivatives of artwork whose row is currently
--     'published'. The check runs in the database every time a URL is signed, so draft, hidden and
--     archived artwork cannot receive new URLs, and 'master.webp' is never readable by visitors.
--   * Visitors cannot list, write, update or delete anything.
-- Limits: signed URLs already issued stay valid until they expire (the gallery uses 1 hour); see docs/ADMIN.md.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('artwork', 'artwork', false, 10485760, array['image/webp'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- True only for a derivative of a currently published artwork. Compares as text, so odd names never raise errors.
create or replace function public.is_published_image(object_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(480|800|1200)\.webp$'
     and exists (
       select 1 from public.artworks a
       where a.status = 'published' and a.id::text = split_part(object_name, '/', 1)
     );
$$;
revoke all on function public.is_published_image(text) from public;
grant execute on function public.is_published_image(text) to anon, authenticated;

drop policy if exists artwork_private_admin on storage.objects;
drop policy if exists artwork_public_admin on storage.objects;
drop policy if exists artwork_admin on storage.objects;
drop policy if exists artwork_published_read on storage.objects;

create policy artwork_admin on storage.objects for all to authenticated
  using (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(master|480|800|1200)\.webp$'
  )
  with check (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(master|480|800|1200)\.webp$'
  );

create policy artwork_published_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'artwork' and public.is_published_image(name));

commit;
