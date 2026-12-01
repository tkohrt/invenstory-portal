-- 0105 A faster candidate pull (patch A1, 1 December 2026).
--
-- Underdogs' first scan timed out: 0096 tested each keyword with its own
-- ILIKE against every open notice's title and description, and 30 keywords
-- meant 30 passes over about 11,000 descriptions (18 seconds, past the
-- statement timeout). The keywords now become one case-insensitive pattern,
-- read once per notice (about 3 seconds, the same 31 matches). Same
-- signature, same columns, same order; regex characters in a keyword are
-- escaped, so a keyword still matches as plain text.
--
-- Replaces the function only; no table or row changes. Safe to run again.

create or replace function public.rfp_candidates(p_naics text[], p_keywords text[], p_limit integer)
returns table (
  id uuid, source_id uuid, source_kind text, notice_id text, title text, agency text,
  notice_type text, notice_type_raw text, naics text[], set_aside text,
  posted_at timestamptz, due_at timestamptz, due_date_only boolean,
  description text, description_url text, evidence_tier text, content_hash text,
  naics_match boolean
)
language sql stable
set search_path = public
as $$
  with kw as (
    select '(' || string_agg(regexp_replace(trim(k), '([.*+?^${}()|\[\]\\])', '\\\1', 'g'), '|') || ')' as pat
    from unnest(coalesce(p_keywords, '{}')) as k
    where length(trim(k)) >= 3
  )
  select n.id, n.source_id, s.kind, n.notice_id, n.title, n.agency,
         n.notice_type, n.notice_type_raw, n.naics, n.set_aside,
         n.posted_at, n.due_at, n.due_date_only,
         n.description, n.description_url, n.evidence_tier, n.content_hash,
         (n.naics && coalesce(p_naics, '{}')) as naics_match
  from rfp_notice n
  join rfp_source s on s.id = n.source_id and s.enabled
  cross join kw
  where n.status = 'active'
    and s.kind <> 'grants_gov'
    and n.notice_type not in ('award', 'justification', 'amendment', 'surplus_sale', 'bundle', 'grant')
    and (n.due_at > now() or (n.due_at is null and n.posted_at > now() - interval '120 days'))
    and (
      n.naics && coalesce(p_naics, '{}')
      or (kw.pat is not null and (n.title ~* kw.pat or n.description ~* kw.pat))
    )
  order by (n.naics && coalesce(p_naics, '{}')) desc, n.due_at asc nulls last, n.posted_at desc nulls last
  limit least(greatest(coalesce(p_limit, 80), 1), 200);
$$;

revoke all on function public.rfp_candidates(text[], text[], integer) from public, anon, authenticated;
grant execute on function public.rfp_candidates(text[], text[], integer) to service_role;

notify pgrst, 'reload schema';
