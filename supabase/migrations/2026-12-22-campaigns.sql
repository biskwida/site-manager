-- Campaigns (2026-12-22, src/campaigns/): the campaigns table, change sets with source 'campaign', and the owner's on/off switch
-- venues.campaigns (null = on). Server-only: never granted to anon. Apply 2026-12-17-post-ideas.sql first (it adds the 'idea' and
-- 'video' sources; the list below contains them). Safe to re-run. schema.sql and policies.sql carry the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-22-campaigns.sql
alter table public.change_sets drop constraint if exists change_sets_source_check;
alter table public.change_sets add constraint change_sets_source_check
  check (source in ('text', 'voice', 'photo', 'dashboard', 'auto', 'undo', 'comment', 'restore', 'season', 'idea', 'video', 'campaign'));
alter table public.venues add column if not exists campaigns boolean;

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  occasion text not null,
  year integer not null,
  status text not null check (status in ('drafting', 'failed', 'proposed', 'approved', 'declined', 'expired', 'cancelled', 'reported')),
  title_bg text not null default '',
  title_en text not null default '',
  starts_on date not null,
  ends_on date not null,
  main_set_id uuid references public.change_sets(id) on delete set null,
  plan jsonb,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (venue_id, occasion, year)
);
create index if not exists campaigns_status_idx on public.campaigns (status, created_at desc);
create index if not exists campaigns_main_set_idx on public.campaigns (main_set_id);
alter table public.campaigns enable row level security;
revoke all on public.campaigns from anon, authenticated;

notify pgrst, 'reload schema';
