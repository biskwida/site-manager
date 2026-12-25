-- Automatic replies to comments (2026-12-25, src/social/comments-auto.ts): the level the owner chose, venues.comment_auto (off by default), and
-- social_comments.auto_reply (true = answered without the owner, false = left to the owner, null = not looked at). Both server-only:
-- never granted to anon. Safe to re-run. schema.sql and schema-integrations.sql carry the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-25-comment-auto.sql
alter table public.venues add column if not exists comment_auto text not null default 'off';
alter table public.venues drop constraint if exists venues_comment_auto_check;
alter table public.venues add constraint venues_comment_auto_check check (comment_auto in ('off', 'thanks', 'facts', 'most'));
alter table public.social_comments add column if not exists auto_reply boolean;

notify pgrst, 'reload schema';
