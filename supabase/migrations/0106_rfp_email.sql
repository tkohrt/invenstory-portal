-- 0106 The client email (patch B of the Underdogs sprint, 1 December 2026).
-- Plan: "Underdogs RFP Engine, 30-Day Sprint Plan (1 December 2026)",
-- section 7, "The daily email".
--
-- Additive, and safe to run more than once. Nothing sends until a person
-- un-pauses a client's email on its admin page.
--   rfp_profile    gains how often the client is scanned, how many fit
--                  judgments a run may make, who gets the email, and the
--                  review gate (the first N editions go to For Granted only).
--   rfp_email      one row per edition sent (or previewed).
--   rfp_feedback   every Worth a look / Not for us click, with its reason.

alter table public.rfp_profile
  add column if not exists scan_cadence        text    not null default 'weekly',
  add column if not exists fit_cap             integer not null default 15,
  add column if not exists email_to            text[]  not null default '{}',
  add column if not exists email_internal_to   text[]  not null default '{}',
  add column if not exists email_internal_left integer not null default 3,
  add column if not exists email_paused        boolean not null default true;

alter table public.rfp_profile drop constraint if exists rfp_profile_scan_cadence_check;
alter table public.rfp_profile add constraint rfp_profile_scan_cadence_check check (scan_cadence in ('weekly','daily'));
alter table public.rfp_profile drop constraint if exists rfp_profile_fit_cap_check;
alter table public.rfp_profile add constraint rfp_profile_fit_cap_check check (fit_cap between 5 and 60);
alter table public.rfp_profile drop constraint if exists rfp_profile_email_internal_left_check;
alter table public.rfp_profile add constraint rfp_profile_email_internal_left_check check (email_internal_left between 0 and 20);

create table if not exists public.rfp_email (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenant(id) on delete cascade,
  sent_at     timestamptz not null default now(),
  edition     date not null,
  kind        text not null check (kind in ('client','internal','preview')),
  recipients  text[] not null default '{}',
  subject     text not null,
  counts      jsonb not null default '{}'::jsonb,
  notice_ids  uuid[] not null default '{}',
  status      text not null check (status in ('sent','failed','empty')),
  error       text,
  sent_by     uuid references public.app_user(id) on delete set null
);
create index if not exists rfp_email_tenant_idx on public.rfp_email (tenant_id, sent_at desc);
alter table public.rfp_email enable row level security;
drop policy if exists rfp_email_admin on public.rfp_email;
create policy rfp_email_admin on public.rfp_email for all using (is_admin()) with check (is_admin());

create table if not exists public.rfp_feedback (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenant(id) on delete cascade,
  notice_id   uuid not null references public.rfp_notice(id) on delete cascade,
  verdict     text not null check (verdict in ('worth_a_look','not_for_us')),
  reason      text check (reason in ('wrong_service','too_small','deal_breaker','wrong_place','no_capacity')),
  via         text not null default 'email' check (via in ('email','portal')),
  email_id    uuid references public.rfp_email(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists rfp_feedback_tenant_idx on public.rfp_feedback (tenant_id, created_at desc);
alter table public.rfp_feedback enable row level security;
drop policy if exists rfp_feedback_admin on public.rfp_feedback;
create policy rfp_feedback_admin on public.rfp_feedback for all using (is_admin()) with check (is_admin());

notify pgrst, 'reload schema';
