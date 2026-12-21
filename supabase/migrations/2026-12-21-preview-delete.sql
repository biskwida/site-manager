-- 2026-12-21: an unpaid preview does not stay forever. 90 days after the preview ended the venue is deleted for good (rows, photo
-- files, backups), and the owner is warned in the chat 7 days before (src/billing/preview-delete.ts). preview_delete_warned_at is
-- the moment that warning reached an owner's chat: the venue is deleted no sooner than 7 days after it. null = no warning stands.
-- Owner-only like the other preview columns: it is not granted to anon. Safe to re-run. schema.sql carries the same statement.
-- Until it is applied nothing is warned or deleted: the warning cannot be recorded, and no venue is deleted without one.
--   npm run db:apply -- supabase/migrations/2026-12-21-preview-delete.sql
alter table public.venues add column if not exists preview_delete_warned_at timestamptz;

notify pgrst, 'reload schema';
