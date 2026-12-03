-- O-Z.INK admin backend (single administrator). Apply with `supabase db push` or the SQL editor (docs/ADMIN.md).
-- Authorization model: exactly one auth user is registered in public.admin, and every request must also be
-- at assurance level aal2 (completed two-factor). Both checks run inside Postgres, so a stolen password or a
-- modified browser client cannot read or change anything.

create type public.artwork_status as enum ('draft', 'published', 'hidden', 'archived');

-- ---------------------------------------------------------------- the single administrator
-- One row, enforced by the boolean primary key. It is inserted by hand in the SQL editor; no policy lets a
-- client read or write it, so nobody can add themselves or anyone else.
create table public.admin (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admin enable row level security;
revoke all on public.admin from anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (select 1 from public.admin a where a.user_id = (select auth.uid()));
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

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
-- Permanent deletion is only possible for artwork that is already archived.
create policy artworks_admin_delete on public.artworks for delete to authenticated
  using (public.is_admin() and status = 'archived');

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
  updated_at timestamptz not null default now()
);
alter table public.site_settings enable row level security;
insert into public.site_settings (id) values (true) on conflict do nothing;

create or replace function public.site_settings_touch() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger site_settings_touch before update on public.site_settings
  for each row execute function public.site_settings_touch();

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
-- artwork-private: every image, admin only (signed URLs). artwork-public: only published derivatives,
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
