-- Weekly post ideas and video posts (2026-12-17, src/social/post-ideas/): change sets with source 'idea' (a weekly post idea) or
-- 'video' (a turn started by a video the owner sent), and two server-only venue columns:
-- post_ideas (false = the owner turned the ideas off; null = on) and last_post_ideas_at (one batch per local week).
-- Never granted to anon (policies.sql). Safe to re-run. schema.sql carries the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-17-post-ideas.sql
alter table public.change_sets drop constraint if exists change_sets_source_check;
alter table public.change_sets add constraint change_sets_source_check
  check (source in ('text', 'voice', 'photo', 'dashboard', 'auto', 'undo', 'comment', 'restore', 'idea', 'video'));
alter table public.venues add column if not exists post_ideas boolean;
alter table public.venues add column if not exists last_post_ideas_at timestamptz;
-- Video posts: the media bucket also takes MP4 and MOV videos (Reels, video stories), up to 50 MB. policies.sql carries the same values.
update storage.buckets set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime'], file_size_limit = 52428800 where id = 'media';

notify pgrst, 'reload schema';
