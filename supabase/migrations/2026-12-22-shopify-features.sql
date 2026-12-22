-- Shopify orders, promotions and season packages (docs/SHOPIFY.md). Change rows may point at an order or a discount in the store,
-- and a change set may come from Claudia's season packages (source 'season'; the list also has the
-- sources of 2026-12-22-campaigns.sql, so the two can run in any order). Includes everything of 2026-11-20-shopify.sql.
-- Only widens checks, so the running version keeps working. Safe to re-run. Apply before deploying the code:
--   npm run db:apply -- supabase/migrations/2026-12-22-shopify-features.sql
alter table public.venue_destinations drop constraint if exists venue_destinations_kind_check;
alter table public.venue_destinations add constraint venue_destinations_kind_check
  check (kind in ('wordpress', 'google', 'github', 'facebook', 'instagram', 'shopify'));

alter table public.changes drop constraint if exists changes_entity_check;
alter table public.changes add constraint changes_entity_check
  check (entity in ('venue', 'category', 'item', 'holiday', 'announcement', 'media', 'site_text', 'wp_page', 'wp_media', 'wp_option', 'wp_menu', 'wp_product', 'shopify_product', 'shopify_page', 'shopify_order', 'shopify_discount', 'social_post', 'social_reply', 'social_moderate', 'boost_plan'));

alter table public.change_sets drop constraint if exists change_sets_source_check;
alter table public.change_sets add constraint change_sets_source_check
  check (source in ('text', 'voice', 'photo', 'dashboard', 'auto', 'undo', 'comment', 'restore', 'season', 'idea', 'video', 'campaign'));

notify pgrst, 'reload schema';
