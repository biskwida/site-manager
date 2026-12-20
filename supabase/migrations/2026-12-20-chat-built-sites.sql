-- Sites built in the chat (2026-12-20, src/builder): an owner with no venue opens t.me/<bot>?start=NEW, answers a few questions and
-- Claudia creates the site. Such a venue is recorded as created_via 'chat', and its site is a PREVIEW until the owner pays:
-- preview_since holds the moment the preview began (null = a normal site; src/billing/preview.ts has the rules), and
-- preview_reminder_sent which of its two reminders went out.
-- Apply BEFORE turning CHAT_BUILDER_ENABLED on: until then the publish at the end of the questions is rejected by the old check
-- constraint or the missing column (the owner is told to try again, and nothing goes live).
-- Safe to re-run. schema.sql carries the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-20-chat-built-sites.sql
alter table public.venues drop constraint if exists venues_created_via_check;
alter table public.venues add constraint venues_created_via_check check (created_via in ('operator', 'wizard', 'start', 'chat'));
-- Owner-only, never granted to anon. Existing venues stay null: none of them becomes a preview.
alter table public.venues add column if not exists preview_since timestamptz;
-- Which of the two preview reminders went out ('soon' = it ends in a few days, 'ended'); null = none yet.
alter table public.venues add column if not exists preview_reminder_sent text;
alter table public.venues drop constraint if exists venues_preview_reminder_sent_check;
alter table public.venues add constraint venues_preview_reminder_sent_check check (preview_reminder_sent is null or preview_reminder_sent in ('soon', 'ended'));

notify pgrst, 'reload schema';
