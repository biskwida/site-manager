-- Sites built in the chat (2026-12-20, src/builder): an owner with no venue opens t.me/<bot>?start=NEW, answers a few questions and
-- Claudia creates the site. Such a venue is recorded as created_via 'chat'.
-- Apply BEFORE turning CHAT_BUILDER_ENABLED on: until then the publish at the end of the questions is rejected by the old check
-- constraint (the owner is told to try again, and nothing goes live).
-- Safe to re-run. schema.sql carries the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-20-chat-built-sites.sql
alter table public.venues drop constraint if exists venues_created_via_check;
alter table public.venues add constraint venues_created_via_check check (created_via in ('operator', 'wizard', 'start', 'chat'));

notify pgrst, 'reload schema';
