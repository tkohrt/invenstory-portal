-- 0109 RFP web discovery, the rotation, traced leads and the coverage check
-- (Underdogs sprint, patch D, 9 December 2026). Plan: project doc "Underdogs
-- RFP Engine, 30-Day Sprint Plan (1 December 2026)", section 7.1 and the
-- patch table. Build notes: "RFP Engine, Patch D Build Notes (9 December 2026)".
--
-- Additive and safe to run again. No existing row changes meaning.
--   rfp_profile          gains discovery_slots: how many rotation slots the
--                        weekday discovery run searches for this client
--                        (0 = off, the default; at most 4).
--   rfp_rotation         per client: the search angles the RFP Scout rotated
--                        through (sector, geography, platform, organization
--                        type, index sweep), kept in the database, each with
--                        its own record of what it found.
--   rfp_discovery_run    per client: one row per slot searched: what the
--                        search kept, read and filed.
--   rfp_coverage_check   per client: each coverage check against the Scout's
--                        history, so the case study can show the gap closing.
--   signal_source        gains origin 'discovery': bid boards the web search
--                        found arrive switched off, for approval.
--   rfp_notice           a partial index for the aggregator leads still to trace.

-- ------------------------------------------------------------ rfp_profile
alter table public.rfp_profile
  add column if not exists discovery_slots smallint not null default 0;
alter table public.rfp_profile drop constraint if exists rfp_profile_discovery_slots_check;
alter table public.rfp_profile add constraint rfp_profile_discovery_slots_check check (discovery_slots between 0 and 4);

-- ----------------------------------------------------------- rfp_rotation
create table if not exists public.rfp_rotation (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenant(id) on delete cascade,
  key          text not null,
  position     smallint not null default 0,
  kind         text not null check (kind in ('sector','geography','platform','org_type','index_sweep')),
  label        text not null,
  question     text not null,
  active       boolean not null default true,
  origin       text not null default 'profile' check (origin in ('profile','scout','manual')),
  last_run_at  timestamptz,
  runs         integer not null default 0,
  kept         integer not null default 0,
  filed        integer not null default 0,
  last_note    text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, key)
);
create index if not exists rfp_rotation_tenant_idx on public.rfp_rotation (tenant_id, position);
alter table public.rfp_rotation enable row level security;
drop policy if exists rfp_rotation_admin on public.rfp_rotation;
create policy rfp_rotation_admin on public.rfp_rotation for all using (is_admin()) with check (is_admin());

-- ------------------------------------------------------ rfp_discovery_run
create table if not exists public.rfp_discovery_run (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenant(id) on delete cascade,
  rotation_key     text,
  question         text,
  trigger          text not null default 'cron' check (trigger in ('cron','admin')),
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  searches         integer not null default 0,
  pages_read       integer not null default 0,
  kept             integer not null default 0,
  filed            integer not null default 0,
  leads            integer not null default 0,
  sources_proposed integer not null default 0,
  note             text,
  detail           jsonb not null default '[]'::jsonb
);
create index if not exists rfp_discovery_run_tenant_idx on public.rfp_discovery_run (tenant_id, started_at desc);
alter table public.rfp_discovery_run enable row level security;
drop policy if exists rfp_discovery_run_admin on public.rfp_discovery_run;
create policy rfp_discovery_run_admin on public.rfp_discovery_run for all using (is_admin()) with check (is_admin());

-- ----------------------------------------------------- rfp_coverage_check
create table if not exists public.rfp_coverage_check (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenant(id) on delete cascade,
  checked_at  timestamptz not null default now(),
  checked_by  uuid,
  totals      jsonb not null default '{}'::jsonb,
  gaps        jsonb not null default '[]'::jsonb
);
create index if not exists rfp_coverage_check_tenant_idx on public.rfp_coverage_check (tenant_id, checked_at desc);
alter table public.rfp_coverage_check enable row level security;
drop policy if exists rfp_coverage_check_admin on public.rfp_coverage_check;
create policy rfp_coverage_check_admin on public.rfp_coverage_check for all using (is_admin()) with check (is_admin());

-- ---------------------------------------------------------- signal_source
alter table public.signal_source drop constraint if exists signal_source_origin_check;
alter table public.signal_source add constraint signal_source_origin_check
  check (origin in ('manual','dossier','follows','inbox','scout','discovery'));

-- ------------------------------------------------------------- rfp_notice
-- The aggregator leads the trace pass works through (For Granted's own source only writes T2 rows).
create index if not exists rfp_notice_t2_open_idx on public.rfp_notice (first_seen desc)
  where evidence_tier = 'T2' and status = 'active';

notify pgrst, 'reload schema';
