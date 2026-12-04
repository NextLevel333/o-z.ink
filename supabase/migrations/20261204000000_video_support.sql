-- O-Z.INK: mixed-media gallery (photo + video). ADDITIVE and safe to re-run.
-- Run AFTER 20261203000000_init_admin.sql, in the Supabase SQL Editor. NOT applied automatically.
-- Existing artwork keeps working unchanged (kind defaults to 'image').
--
--   * Videos live in the same private 'artwork' bucket as <artwork-uuid>/video.mp4 or video.webm.
--     The poster/thumbnail of a video is the normal <uuid>/480|800|1200|master.webp set.
--   * Same rules as images: the administrator (aal2 + registered user) has full access; visitors may
--     sign a URL for a video ONLY while its artwork row is 'published'. Draft, hidden and archived
--     videos can never receive a URL. Visitors cannot list, write, update or delete.
--   * Bucket limit rises from 10 MB to 25 MB (enforced by Storage on every upload) and video/mp4 and
--     video/webm are allowed. Duration (60 s) and resolution (1080p) are enforced by the admin app
--     before upload; the database only sanity-checks the recorded duration.

begin;

alter table public.artworks add column if not exists kind text not null default 'image';
alter table public.artworks add column if not exists video_ext text;
alter table public.artworks add column if not exists autoplay boolean not null default true;
alter table public.artworks add column if not exists duration_seconds numeric(6, 2);

do $$ begin
  alter table public.artworks add constraint artworks_kind_valid check (kind in ('image', 'video'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.artworks add constraint artworks_video_ext_valid check (video_ext is null or video_ext in ('mp4', 'webm'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.artworks add constraint artworks_video_needs_ext check (kind = 'image' or video_ext is not null);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.artworks add constraint artworks_duration_sane check (duration_seconds is null or duration_seconds between 0 and 61);
exception when duplicate_object then null; end $$;

-- Column grants are additive; existing grants are untouched. Clients still cannot write id or timestamps.
grant insert (kind, video_ext, autoplay, duration_seconds) on public.artworks to authenticated;
grant update (autoplay) on public.artworks to authenticated;

-- Public read model: the new columns are appended (CREATE OR REPLACE VIEW only allows adding at the end).
create or replace view public.public_artworks with (security_invoker = false) as
  select id, title, description, alt_text, featured, position,
         kind, video_ext, autoplay, duration_seconds, width, height
  from public.artworks where status = 'published';
revoke all on public.public_artworks from public, anon, authenticated;
grant select on public.public_artworks to anon, authenticated;

-- ---------------------------------------------------------------- storage
update storage.buckets
   set file_size_limit = 26214400,
       allowed_mime_types = array['image/webp', 'video/mp4', 'video/webm']
 where id = 'artwork';

-- True only for a poster/derivative OR the video file of a currently published artwork.
create or replace function public.is_published_media(object_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/((480|800|1200)\.webp|video\.(mp4|webm))$'
     and exists (
       select 1 from public.artworks a
       where a.status = 'published' and a.id::text = split_part(object_name, '/', 1)
     );
$$;
revoke all on function public.is_published_media(text) from public;
grant execute on function public.is_published_media(text) to anon, authenticated;

drop policy if exists artwork_admin on storage.objects;
drop policy if exists artwork_published_read on storage.objects;

create policy artwork_admin on storage.objects for all to authenticated
  using (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/((master|480|800|1200)\.webp|video\.(mp4|webm))$'
  )
  with check (
    bucket_id = 'artwork' and public.is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/((master|480|800|1200)\.webp|video\.(mp4|webm))$'
  );

create policy artwork_published_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'artwork' and public.is_published_media(name));

commit;
