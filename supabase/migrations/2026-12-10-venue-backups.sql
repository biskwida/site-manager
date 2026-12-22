-- Daily backups (2026-12-10, src/backup/): the index of each venue's daily snapshot (the file itself is in the backup bucket,
-- BACKUP_S3_*), and change sets with source 'restore'. Safe to re-run. schema.sql and policies.sql carry the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-10-venue-backups.sql
alter table public.change_sets drop constraint if exists change_sets_source_check;
alter table public.change_sets add constraint change_sets_source_check
  check (source in ('text', 'voice', 'photo', 'dashboard', 'auto', 'undo', 'comment', 'restore'));

create table if not exists public.venue_backups (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  day date not null,
  taken_at timestamptz not null,
  object_key text not null,
  size_bytes bigint not null default 0,
  counts jsonb not null default '{}'::jsonb,
  unique (venue_id, day)
);
create index if not exists venue_backups_day_idx on public.venue_backups (day desc, venue_id);

alter table public.venue_backups enable row level security;
revoke all on public.venue_backups from anon, authenticated;

notify pgrst, 'reload schema';
