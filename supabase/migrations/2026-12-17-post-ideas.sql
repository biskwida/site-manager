-- Weekly post ideas (2026-12-17, src/social/post-ideas/): change sets with source 'idea', and two server-only venue columns:
-- post_ideas (false = the owner turned the ideas off; null = on) and last_post_ideas_at (one batch per local week).
-- Never granted to anon (policies.sql). Safe to re-run. schema.sql carries the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-17-post-ideas.sql
alter table public.change_sets drop constraint if exists change_sets_source_check;
alter table public.change_sets add constraint change_sets_source_check
  check (source in ('text', 'voice', 'photo', 'dashboard', 'auto', 'undo', 'comment', 'restore', 'idea'));
alter table public.venues add column if not exists post_ideas boolean;
alter table public.venues add column if not exists last_post_ideas_at timestamptz;

notify pgrst, 'reload schema';
