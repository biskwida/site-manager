-- Crema design (2026-12-20): venues.template accepts 'crema' (src/templates/crema). Apply BEFORE deploying the code that offers
-- the design: until then a venue saved with template 'crema' is rejected by the old check constraint.
-- Safe to re-run. schema.sql carries the same statements.
--   npm run db:apply -- supabase/migrations/2026-12-20-template-crema.sql
alter table public.venues drop constraint if exists venues_template_check;
alter table public.venues add constraint venues_template_check check (template in ('classic', 'nocturne', 'lumen', 'furna', 'mehana', 'kvartal', 'crema'));

notify pgrst, 'reload schema';
