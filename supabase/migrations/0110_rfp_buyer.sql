-- 0110 Buyer Profiles (patch D3, 10 December 2026). The RFP side's twin of
-- funder_profile (0088): one SHARED record per issuing agency, not tenant
-- data, admin-only. Clients read it only through the signed RFP page, which
-- shows approved facts alone.
--
-- Additive and safe to run again.
--   rfp_buyer       one row per buyer: name, a key, aliases (other names its
--                   notices use), its website and procurement page.
--   rfp_buyer_fact  each fact with its own provenance (origin, source, as-of
--                   date) and review status. Only approved facts are shown.
--                   needs_check says why a reviewer should look again (a
--                   window that has passed, a note marked unverified).
--                   Facts never carry which client's work found them.

create table if not exists public.rfp_buyer (
  id               uuid primary key default gen_random_uuid(),
  key              text not null unique,
  name             text not null,
  aliases          text[] not null default '{}',
  website          text,
  procurement_url  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
alter table public.rfp_buyer enable row level security;
drop policy if exists rfp_buyer_admin on public.rfp_buyer;
create policy rfp_buyer_admin on public.rfp_buyer for all using (is_admin()) with check (is_admin());

create table if not exists public.rfp_buyer_fact (
  id            uuid primary key default gen_random_uuid(),
  buyer_id      uuid not null references public.rfp_buyer(id) on delete cascade,
  field         text not null check (field in ('incumbent','incumbent_since','next_window','contract_end','procurement_url')),
  value         text not null,
  origin        text not null default 'manual' check (origin in ('scout','engine','manual')),
  source_url    text,
  source_label  text,
  as_of         date,
  status        text not null default 'proposed' check (status in ('proposed','approved','rejected')),
  needs_check   text,
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now(),
  unique (buyer_id, field, value)
);
create index if not exists rfp_buyer_fact_status_idx on public.rfp_buyer_fact (status, created_at desc);
alter table public.rfp_buyer_fact enable row level security;
drop policy if exists rfp_buyer_fact_admin on public.rfp_buyer_fact;
create policy rfp_buyer_fact_admin on public.rfp_buyer_fact for all using (is_admin()) with check (is_admin());

notify pgrst, 'reload schema';
