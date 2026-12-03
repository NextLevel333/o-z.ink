-- O-Z.INK admin backend. Apply with `supabase db push` (see docs/ADMIN.md).
-- Authorization model: every admin must hold a row in public.profiles AND have a session at assurance
-- level aal2 (i.e. completed two-factor authentication). Both checks run inside Postgres, so a stolen
-- password or a modified browser client cannot read or change anything.

create type public.app_role as enum ('owner', 'artist');
create type public.artwork_status as enum ('draft', 'published', 'hidden', 'archived');

-- ---------------------------------------------------------------- profiles
-- Rows are created by the project owner (SQL editor / dashboard) when inviting a user. No client policy
-- can insert, update or delete them, so nobody can grant themselves a role.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role public.app_role not null,
  display_name text,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (select 1 from public.profiles p where p.id = (select auth.uid()));
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'owner');
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_owner() to authenticated;

-- A signed-in user may read only their own profile (needed to learn their role before the MFA step).
create policy profiles_read_own on public.profiles for select to authenticated
  using (id = (select auth.uid()));

-- ---------------------------------------------------------------- artworks
create table public.artworks (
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
  created_by uuid references auth.users (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  archived_at timestamptz,
  constraint published_needs_title check (status <> 'published' or char_length(btrim(title)) > 0),
  constraint featured_only_published check (not featured or status = 'published')
);
create unique index artworks_single_featured on public.artworks (featured) where featured;
create index artworks_position_idx on public.artworks (position);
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
create trigger artworks_touch before insert or update on public.artworks
  for each row execute function public.artworks_touch();

create policy artworks_admin_select on public.artworks for select to authenticated using (public.is_admin());
create policy artworks_admin_insert on public.artworks for insert to authenticated with check (public.is_admin());
create policy artworks_admin_update on public.artworks for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- Only the owner may permanently delete, and only artwork that is already archived.
create policy artworks_owner_delete on public.artworks for delete to authenticated
  using (public.is_owner() and status = 'archived');

revoke all on public.artworks from anon;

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
create table public.site_settings (
  id boolean primary key default true check (id),
  bio text not null default '' check (char_length(bio) <= 4000),
  email text not null default '' check (char_length(email) <= 200),
  location text not null default '' check (char_length(location) <= 120),
  booking_note text not null default '' check (char_length(booking_note) <= 1000),
  instagram text not null default '' check (char_length(instagram) <= 120),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);
alter table public.site_settings enable row level security;
insert into public.site_settings (id) values (true) on conflict do nothing;

create or replace function public.site_settings_guard() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if not public.is_owner() and (
       new.email is distinct from old.email or new.location is distinct from old.location
    or new.booking_note is distinct from old.booking_note or new.instagram is distinct from old.instagram) then
    raise exception 'Only the owner can change contact and booking details' using errcode = '42501';
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger site_settings_guard before update on public.site_settings
  for each row execute function public.site_settings_guard();

create policy settings_admin_select on public.site_settings for select to authenticated using (public.is_admin());
create policy settings_admin_update on public.site_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.site_settings from anon;

-- ---------------------------------------------------------------- public read models
-- The ONLY thing the anonymous public key can read. Draft, hidden and archived rows never appear.
create view public.public_artworks with (security_invoker = false) as
  select id, title, description, alt_text, featured, position
  from public.artworks where status = 'published';

create view public.public_site_settings with (security_invoker = false) as
  select bio, email, location, booking_note, instagram from public.site_settings;

revoke all on public.public_artworks, public.public_site_settings from public;
grant select on public.public_artworks, public.public_site_settings to anon, authenticated;

-- ---------------------------------------------------------------- storage
-- artwork-private: every image, admins only (signed URLs). artwork-public: only published derivatives,
-- which the dashboard copies on publish and removes on unpublish/archive.
-- Buckets accept WebP only and enforce size limits server-side.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('artwork-private', 'artwork-private', false, 10485760, array['image/webp']),
  ('artwork-public', 'artwork-public', true, 5242880, array['image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy artwork_private_admin on storage.objects for all to authenticated
  using (bucket_id = 'artwork-private' and public.is_admin())
  with check (bucket_id = 'artwork-private' and public.is_admin());

create policy artwork_public_admin on storage.objects for all to authenticated
  using (bucket_id = 'artwork-public' and public.is_admin())
  with check (bucket_id = 'artwork-public' and public.is_admin());
