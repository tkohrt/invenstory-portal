-- 0104 The RFP Scout comes into the RFP Engine (patch A of the Underdogs
-- sprint, 1 December 2026). Plan: project doc "Underdogs RFP Engine, 30-Day
-- Sprint Plan (1 December 2026)", section 7.
--
-- Additive, and safe to run more than once. No existing row changes meaning.
--   rfp_profile        gains sectors, geography, value floors, words to filter
--                      out, deal-breakers and a provisional-codes flag.
--   rfp_eligible       gains region, stated_value and net (best | wide), the
--                      fields the client email (patch B) sorts on.
--   rfp_history        per client: opportunities seen before the portal (the
--                      Scout's 217 rows), for dedup and the case study.
--   rfp_watch          per client: contracts to watch for re-bids, who holds
--                      which agency's work, and leads with no web address.
--   signal_source      gains origin 'scout' and a note, so the Scout's
--                      discovered sources arrive switched off for approval.
--   rfp_golden_*       a second golden set ('marketing') beside BKL's: its rows
--                      and profile live here, never in the public repository.

-- ------------------------------------------------------------ rfp_profile
alter table public.rfp_profile
  add column if not exists sectors            text[]  not null default '{}',
  add column if not exists geo_primary        text[]  not null default '{}',
  add column if not exists geo_secondary      text[]  not null default '{}',
  add column if not exists geo_national_from  date,
  add column if not exists budget_floor_best  integer,
  add column if not exists budget_floor_wide  integer,
  add column if not exists negative_keywords  text[]  not null default '{}',
  add column if not exists deal_breakers      jsonb   not null default '[]'::jsonb,
  add column if not exists codes_provisional  boolean not null default false;

-- ----------------------------------------------------------- rfp_eligible
alter table public.rfp_eligible
  add column if not exists region       text,
  add column if not exists stated_value numeric,
  add column if not exists net          text;

-- ------------------------------------------------------------ rfp_history
create table if not exists public.rfp_history (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenant(id) on delete cascade,
  origin      text not null default 'scout' check (origin in ('scout')),
  key         text not null,
  url         text,
  title       text not null,
  org         text,
  first_seen  date,
  deadline    date,
  status      text not null,
  score       smallint check (score between 0 and 5),
  notes       text,
  raw         jsonb not null default '{}'::jsonb,
  imported_at timestamptz not null default now(),
  unique (tenant_id, origin, key)
);
create index if not exists rfp_history_tenant_idx on public.rfp_history (tenant_id);
alter table public.rfp_history enable row level security;
drop policy if exists rfp_history_admin on public.rfp_history;
create policy rfp_history_admin on public.rfp_history for all using (is_admin()) with check (is_admin());

-- -------------------------------------------------------------- rfp_watch
create table if not exists public.rfp_watch (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenant(id) on delete cascade,
  origin      text not null default 'scout' check (origin in ('scout','manual')),
  kind        text not null check (kind in ('cycle','agency_of_record','lead')),
  key         text not null,
  org         text not null,
  item        text,
  next_window text,
  monitor_url text,
  notes       text,
  raw         jsonb not null default '{}'::jsonb,
  imported_at timestamptz not null default now(),
  unique (tenant_id, origin, kind, key)
);
create index if not exists rfp_watch_tenant_idx on public.rfp_watch (tenant_id);
alter table public.rfp_watch enable row level security;
drop policy if exists rfp_watch_admin on public.rfp_watch;
create policy rfp_watch_admin on public.rfp_watch for all using (is_admin()) with check (is_admin());

-- ---------------------------------------------------------- signal_source
alter table public.signal_source drop constraint if exists signal_source_origin_check;
alter table public.signal_source add constraint signal_source_origin_check
  check (origin in ('manual','dossier','follows','inbox','scout'));
alter table public.signal_source add column if not exists note text;

-- ------------------------------------------------------------- golden sets
alter table public.rfp_golden_profile drop constraint if exists rfp_golden_profile_id_check;
alter table public.rfp_golden_profile add constraint rfp_golden_profile_id_check check (id in ('golden','marketing'));
-- The gates and screen profile a set is judged with (marketing only; BKL's are in code).
alter table public.rfp_golden_profile
  add column if not exists gates  jsonb not null default '{}'::jsonb,
  add column if not exists screen jsonb not null default '{}'::jsonb;

create table if not exists public.rfp_golden_row (
  id          uuid primary key default gen_random_uuid(),
  set_key     text not null check (set_key in ('marketing')),
  row_key     text not null,
  label       text not null,
  notice      jsonb not null,
  expected    text not null,
  accept      text[] not null default '{}',
  comparable  boolean not null default false,
  source_url  text,
  as_of       date not null,
  note        text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (set_key, row_key)
);
alter table public.rfp_golden_row enable row level security;
drop policy if exists rfp_golden_row_admin on public.rfp_golden_row;
create policy rfp_golden_row_admin on public.rfp_golden_row for all using (is_admin()) with check (is_admin());

alter table public.rfp_golden_run add column if not exists set_key text not null default 'bkl';

notify pgrst, 'reload schema';
