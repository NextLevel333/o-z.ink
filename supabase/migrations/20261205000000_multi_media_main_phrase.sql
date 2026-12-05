-- O-Z.INK: multiple photos/videos per artwork, independent Main image, editable Main Page Phrase.
-- ADDITIVE and safe to re-run. Run in the Supabase SQL Editor AFTER the two earlier migrations.
-- Run it once; the website and dashboard keep working before AND after (they detect the new objects).
--
--   * artwork_media: one row per photo/video of an artwork. Existing artwork is backfilled as a
--     single-media collection that points at its existing files, so nothing is re-uploaded.
--     Storage layout: legacy/first media  <artwork-uuid>/{480|800|1200|master}.webp, video.(mp4|webm)
--                     additional media    <artwork-uuid>/<media-uuid>/ the same file names
--   * Main image: site/main/{master|480|800|1200}.webp in the same private bucket. Not an artwork,
--     so reordering the gallery never changes it. site_settings.main_version is NULL until set.
--   * Main Page Phrase: site_settings.phrase (empty hides it on the website).
--   * Visitors can sign URLs ONLY for media of currently published artwork (plus the Main image).
--     Draft, hidden and archived artwork and their attachments never receive URLs.
--   * The public settings view no longer exposes the private booking email.

begin;

-- ---------------------------------------------------------------- site settings
alter table public.site_settings add column if not exists phrase text not null default 'Custom tattoos built to outlast trends.';
alter table public.site_settings add column if not exists main_version integer;
do $$ begin
  alter table public.site_settings add constraint site_settings_phrase_len check (char_length(phrase) <= 200);
exception when duplicate_object then null; end $$;
grant update (phrase, main_version) on public.site_settings to authenticated;

-- Dropped and recreated (a view cannot lose a column in place). The website never read the email.
drop view if exists public.public_site_settings;
create view public.public_site_settings with (security_invoker = false) as
  select bio, location, booking_note, instagram, phrase, main_version from public.site_settings;
revoke all on public.public_site_settings from public, anon, authenticated;
grant select on public.public_site_settings to anon, authenticated;

-- ---------------------------------------------------------------- artwork media
create table if not exists public.artwork_media (
  id uuid primary key default gen_random_uuid(),
  artwork_id uuid not null references public.artworks (id) on delete cascade,
  kind text not null default 'image' check (kind in ('image', 'video')),
  video_ext text check (video_ext is null or video_ext in ('mp4', 'webm')),
  autoplay boolean not null default true,
  duration_seconds numeric(6, 2) check (duration_seconds is null or duration_seconds between 0 and 61),
  width integer,
  height integer,
  position integer not null default 0,
  is_cover boolean not null default false,
  prefix text not null,
  created_at timestamptz not null default now(),
  constraint artwork_media_video_needs_ext check (kind = 'image' or video_ext is not null),
  constraint artwork_media_prefix_valid check (prefix in (artwork_id::text || '/', artwork_id::text || '/' || id::text || '/'))
);
create index if not exists artwork_media_artwork_idx on public.artwork_media (artwork_id, position);
-- One media row per storage prefix: two rows can never share (or hijack) the same files.
create unique index if not exists artwork_media_prefix_key on public.artwork_media (prefix);
alter table public.artwork_media enable row level security;

drop policy if exists artwork_media_admin_select on public.artwork_media;
drop policy if exists artwork_media_admin_insert on public.artwork_media;
drop policy if exists artwork_media_admin_update on public.artwork_media;
drop policy if exists artwork_media_admin_delete on public.artwork_media;
create policy artwork_media_admin_select on public.artwork_media for select to authenticated using (public.is_admin());
create policy artwork_media_admin_insert on public.artwork_media for insert to authenticated with check (public.is_admin());
create policy artwork_media_admin_update on public.artwork_media for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy artwork_media_admin_delete on public.artwork_media for delete to authenticated using (public.is_admin());

revoke all on public.artwork_media from public, anon, authenticated;
grant select, delete on public.artwork_media to authenticated;
grant insert (id, artwork_id, kind, video_ext, autoplay, duration_seconds, width, height, position, is_cover, prefix)
  on public.artwork_media to authenticated;
grant update (autoplay, position, is_cover) on public.artwork_media to authenticated;

-- Every existing artwork becomes a single-media collection that keeps its current files.
insert into public.artwork_media (artwork_id, kind, video_ext, autoplay, duration_seconds, width, height, position, is_cover, prefix)
select a.id, a.kind, a.video_ext, a.autoplay, a.duration_seconds, a.width, a.height, 1, true, a.id::text || '/'
from public.artworks a
where not exists (select 1 from public.artwork_media m where m.artwork_id = a.id);

-- Atomic helpers (security invoker: row level security still applies).
create or replace function public.set_artwork_cover(p_artwork uuid, p_media uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  -- An unknown media id must never clear the existing cover.
  if not exists (select 1 from public.artwork_media where id = p_media and artwork_id = p_artwork) then
    raise exception 'media % does not belong to artwork %', p_media, p_artwork using errcode = 'P0002';
  end if;
  update public.artwork_media set is_cover = (id = p_media) where artwork_id = p_artwork;
end;
$$;
create or replace function public.reorder_artwork_media(p_artwork uuid, ordered_ids uuid[]) returns void
language sql security invoker set search_path = ''
as $$
  update public.artwork_media m set position = o.ord::integer
  from unnest(ordered_ids) with ordinality as o(id, ord)
  where m.id = o.id and m.artwork_id = p_artwork;
$$;
revoke all on function public.set_artwork_cover(uuid, uuid) from public, anon;
revoke all on function public.reorder_artwork_media(uuid, uuid[]) from public, anon;
grant execute on function public.set_artwork_cover(uuid, uuid) to authenticated;
grant execute on function public.reorder_artwork_media(uuid, uuid[]) to authenticated;

-- Public read model: media of PUBLISHED artwork only.
create or replace view public.public_artwork_media with (security_invoker = false) as
  select m.id, m.artwork_id, m.kind, m.video_ext, m.autoplay, m.duration_seconds, m.width, m.height,
         m.position, m.is_cover, m.prefix
  from public.artwork_media m
  join public.artworks a on a.id = m.artwork_id
  where a.status = 'published';
revoke all on public.public_artwork_media from public, anon, authenticated;
grant select on public.public_artwork_media to anon, authenticated;

-- ---------------------------------------------------------------- storage
-- Visitors: only the web derivatives / video of a published artwork's own media rows (or the legacy
-- single-media layout), and the Main image once it has been set. Never master.webp.
create or replace function public.is_published_media(object_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select
    (
      -- Legacy layout <artwork>/<file> or additional layout <artwork>/<media>/<file>: either way the
      -- folder must be the prefix of an existing media row of a published artwork, so removed
      -- attachments stop being eligible, and video.<ext> must match that row's own extension.
      object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?((480|800|1200)\.webp|video\.(mp4|webm))$'
      and exists (
        select 1
        from public.artwork_media m
        join public.artworks a on a.id = m.artwork_id
        where a.status = 'published'
          and m.prefix = substring(object_name from '^(.*/)[^/]+$')
          and (
            substring(object_name from '[^/]+$') ~ '^(480|800|1200)\.webp$'
            or (m.kind = 'video' and substring(object_name from '[^/]+$') = 'video.' || m.video_ext)
          )
      )
    )
    or (
      object_name ~ '^site/main/(480|800|1200)\.webp$'
      and exists (select 1 from public.site_settings s where s.main_version is not null)
    );
$$;
revoke all on function public.is_published_media(text) from public;
grant execute on function public.is_published_media(text) to anon, authenticated;

drop policy if exists artwork_admin on storage.objects;
drop policy if exists artwork_published_read on storage.objects;

create policy artwork_admin on storage.objects for all to authenticated
  using (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?((master|480|800|1200)\.webp|video\.(mp4|webm))|site/main/(master|480|800|1200)\.webp)$'
  )
  with check (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?((master|480|800|1200)\.webp|video\.(mp4|webm))|site/main/(master|480|800|1200)\.webp)$'
  );

create policy artwork_published_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'artwork' and public.is_published_media(name));

commit;
