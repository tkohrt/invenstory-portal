import "server-only";
// One RFP Engine run for one client (patch 58, 17 Nov 2026). The runMatch
// analog: candidate pull (SQL, no model), the rules (lib/rfp-rubric.ts), fit
// for the survivors that need it (capped, and reused when a notice has not
// changed), then the results cache and the run record. A run is a snapshot:
// earlier results this run did not find are swept, unless a person triaged them.
import { db } from "./db";
import { judgeFit } from "./rfp-fit";
import { withAiUsage } from "./ai-usage";
import { generationConfigured } from "./llm";
import { rfpEngineOn, getGovReadiness } from "./gov-readiness";
import { cleanRfpProfile, profileProblem, judgedKey, type RfpProfile } from "@/lib/rfp-profile";
import { netOf } from "@/lib/rfp-screen-rules";
import { cleanDelivery, type RfpDelivery } from "@/lib/rfp-delivery";
import { openTips } from "./rfp-tips";
import { matchesProfile } from "@/lib/rfp-tips";
import {
  screenRfp, verdict, BUCKET_OF, LIFT, RUBRIC_VERSION,
  type Action, type Bucket, type Fit, type RfpNoticeInput, type Tier,
} from "@/lib/rfp-rubric";

/** Most notices pulled per run. The rules see all of them. Daily clients (patch B) pull more: the wide net. */
export const MAX_CANDIDATES = 80;
export const MAX_CANDIDATES_DAILY = 200;
/** Most model fit calls per run by default: the editorial cap (a screen, not a librarian). Patch B: each client's fit_cap overrides it (5 to 60). */
export const MAX_FIT_CALLS = 15;

interface Candidate {
  id: string; source_kind: string; title: string; agency: string | null;
  notice_type: string; notice_type_raw: string | null; naics: string[]; set_aside: string | null;
  due_at: string | null; description: string | null; evidence_tier: Tier; content_hash: string; naics_match: boolean;
}
interface Prior {
  notice_id: string; first_seen_at: string; notice_hash: string | null; rubric_version: string;
  fit: Fit | null; rationale: string | null; evidence: unknown; deal_breaker: string | null; strategic_note: string | null;
  shapeable: boolean; client_triage: string | null; admin_triage: string | null;
}

export interface RfpRunResult {
  ok: boolean; error?: string; runId?: string;
  candidates: number; screenedOut: number; scored: number; reused: number; deferred: number;
  counts: Partial<Record<Bucket, number>>; newCount: number; swept: number;
}

export async function getRfpProfile(tenantId: string): Promise<{ available: boolean; expanded: boolean; profile: RfpProfile; updatedAt: string | null;
  /** Patch B (0106): how results reach the client; null before the migration. */
  delivery: RfpDelivery | null }> {
  // "*": reads the patch A columns once 0104 is in, and still works before it.
  const { data, error } = await db.from("rfp_profile").select("*").eq("tenant_id", tenantId).maybeSingle();
  if (error) return { available: false, expanded: false, profile: cleanRfpProfile({}), updatedAt: null, delivery: null };
  const r = data as (Record<string, unknown> & { updated_at?: string }) | null;
  // Whether 0104 is applied: the columns are there on a saved row; for an unsaved one, ask.
  let expanded = !!r && "deal_breakers" in r;
  if (!r) expanded = !(await db.from("rfp_profile").select("deal_breakers").limit(1)).error;  // tenant-safe: a column probe, reads no row's content
  let hasDelivery = !!r && "scan_cadence" in r;
  if (!r) hasDelivery = !(await db.from("rfp_profile").select("scan_cadence").limit(1)).error;  // tenant-safe: a column probe, reads no row's content
  return { available: true, expanded, profile: cleanRfpProfile(r ?? {}), updatedAt: r?.updated_at ?? null, delivery: hasDelivery ? cleanDelivery(r ?? {}) : null };
}

/** Normalised title, for matching a notice against the history seen before the portal. */
const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function toInput(c: Candidate, placeState: string | null = null): RfpNoticeInput {
  return {
    title: c.title, agency: c.agency, notice_type: c.notice_type, notice_type_raw: c.notice_type_raw,
    set_aside: c.set_aside, description: c.description, due_at: c.due_at, evidence_tier: c.evidence_tier,
    jurisdiction: c.source_kind === "federal_extract" || c.source_kind === "grants_gov" ? "federal" : "state_local",
    place_state: placeState,
  };
}

export async function runRfp(tenantId: string, trigger: "cron" | "admin", userId: string | null): Promise<RfpRunResult> {
  const empty = { candidates: 0, screenedOut: 0, scored: 0, reused: 0, deferred: 0, counts: {}, newCount: 0, swept: 0 };
  if (!(await rfpEngineOn(tenantId))) return { ok: false, error: "The RFP Engine is off for this client.", ...empty };
  const prof = await getRfpProfile(tenantId);
  if (!prof.available) return { ok: false, error: "The RFP profile table is missing. Has migration 0096 been applied?", ...empty };
  if (!prof.expanded) return { ok: false, error: "The RFP Engine now reads the v1.2 profile. Apply migration 0104, then run again.", ...empty };
  const problem = profileProblem(prof.profile);
  if (problem) return { ok: false, error: problem, ...empty };
  const gov = await getGovReadiness(tenantId);

  const { data: run, error: runErr } = await db.from("rfp_run").insert({ tenant_id: tenantId, trigger, rubric_version: RUBRIC_VERSION, status: "running" }).select("id").single();
  if (runErr || !run) return { ok: false, error: "Could not start the run record.", ...empty };
  const runId = (run as { id: string }).id;
  const errors: string[] = [];
  const finish = async (status: "ok" | "partial" | "failed", r: Omit<RfpRunResult, "ok" | "runId">, extra: Record<string, unknown> = {}) => {
    await db.from("rfp_run").update({
      finished_at: new Date().toISOString(), status, candidates: r.candidates, screened_out: r.screenedOut, scored: r.scored,
      counts: r.counts, swept: r.swept, errors: errors.slice(0, 30), ...extra,
    }).eq("tenant_id", tenantId).eq("id", runId);
  };

  // 1. Candidate pull: SQL only.
  // tenant-safe: rfp_candidates reads the shared index; nothing tenant-specific in it.
  const daily = prof.delivery?.cadence === "daily";
  const fitCap = prof.delivery?.fitCap ?? MAX_FIT_CALLS;
  const { data: cand, error: candErr } = await db.rpc("rfp_candidates", { p_naics: prof.profile.naics, p_keywords: prof.profile.keywords, p_limit: daily ? MAX_CANDIDATES_DAILY : MAX_CANDIDATES });
  if (candErr) {
    errors.push(`Candidate pull failed: ${candErr.message}`);
    await finish("failed", { ...empty });
    return { ok: false, error: "The candidate pull failed. Has migration 0096 been applied?", runId, ...empty };
  }
  const candidates = (cand ?? []) as Candidate[];
  // Patch C: For Granted's tips (registration alerts and watched RFP pages),
  // pulled on their own and matched on this client's codes and keywords, so a
  // busy federal index never crowds a state or local tip out of the pull.
  const pulled = new Set(candidates.map(c => c.id));
  let tipCount = 0;
  for (const t of await openTips()) {
    if (pulled.has(t.id) || !matchesProfile(t, prof.profile)) continue;
    candidates.push({ ...t, naics_match: false });
    tipCount++;
  }

  const { data: priorRows } = await db.from("rfp_eligible")
    .select("notice_id, first_seen_at, notice_hash, rubric_version, fit, rationale, evidence, deal_breaker, strategic_note, shapeable, client_triage, admin_triage")
    .eq("tenant_id", tenantId);
  const prior = new Map(((priorRows ?? []) as Prior[]).map(p => [p.notice_id, p]));

  // Patch A: where each notice's work is (rfp_candidates does not return it).
  const places = new Map<string, string>();
  for (let i = 0; i < candidates.length; i += 100) {
    // tenant-safe: rfp_notice is the shared public index, not tenant data.
    const { data: pl } = await db.from("rfp_notice").select("id, place_of_performance").in("id", candidates.slice(i, i + 100).map(c => c.id));
    for (const p of (pl ?? []) as { id: string; place_of_performance: { state?: string } | null }[]) {
      const st = p.place_of_performance?.state;
      if (typeof st === "string" && /^[A-Za-z]{2}$/.test(st)) places.set(p.id, st.toUpperCase());
    }
  }
  // Patch A: what the client saw before the portal (the RFP Scout's history), matched by title.
  const seenBefore = new Map<string, { first_seen: string | null; score: number | null; status: string }>();
  const { data: hist } = await db.from("rfp_history").select("title, first_seen, score, status").eq("tenant_id", tenantId);
  for (const h of (hist ?? []) as { title: string; first_seen: string | null; score: number | null; status: string }[]) seenBefore.set(titleKey(h.title), h);

  // 2. The rules, for every candidate, with the client's v1.2 profile.
  const now = new Date();
  const screened = candidates.map(c => {
    const input = toInput(c, places.get(c.id) ?? null);
    return { c, input, s: screenRfp(input, gov.answers, now, prof.profile) };
  });
  const needFit = screened.filter(x => x.s.action === null);
  const screenedOut = screened.filter(x => x.s.action === "skip_team" || x.s.action === "cannot_score").length;

  // 3. Fit: reuse an unchanged notice's earlier fit; otherwise call the model,
  // up to the cap. NAICS matches first, then soonest due (the pull's order).
  // Patch D18: and only when the capabilities text it was judged against is the one on file now.
  // A row stored before D18 carries the bare notice hash, so it is judged again once.
  const keyOf = (contentHash: string) => judgedKey(contentHash, prof.profile.capabilities);
  const reuse = (x: (typeof needFit)[number]) => {
    const p = prior.get(x.c.id);
    return p && p.fit && p.notice_hash === keyOf(x.c.content_hash) && p.rubric_version === RUBRIC_VERSION ? p : null;
  };
  const toCall = needFit.filter(x => !reuse(x));
  const calling = generationConfigured() ? toCall.slice(0, fitCap) : [];
  const deferredIds = new Set(toCall.slice(calling.length).map(x => x.c.id));
  if (!generationConfigured() && toCall.length) errors.push("The AI provider is not configured; notices that need a fit judgment were left for the next run.");

  const fits = new Map<string, Awaited<ReturnType<typeof judgeFit>>>();
  await withAiUsage({ tenantId, userId, actor: "system", feature: "rfp_scan" }, async () => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(5, calling.length) }, async () => {
      for (let i = next++; i < calling.length; i = next++) {
        const x = calling[i]!;
        try { fits.set(x.c.id, await judgeFit(prof.profile.capabilities, x.input, x.s.stage)); }
        catch (e) { errors.push(`Fit failed for ${x.c.id}: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }));
  });

  // 4. Verdicts and the rows to write.
  const counts: Partial<Record<Bucket, number>> = {};
  const rows: Record<string, unknown>[] = [];
  const newIds: string[] = [], newTitles: string[] = [];
  let scored = 0, reused = 0;
  for (const x of screened) {
    if (deferredIds.has(x.c.id)) continue;
    let action: Action | null = x.s.action;
    let fitRow: { fit: Fit | null; rationale: string | null; evidence: unknown; deal_breaker: string | null; strategic_note: string | null; shapeable: boolean } =
      { fit: null, rationale: null, evidence: [], deal_breaker: null, strategic_note: null, shapeable: false };
    const notes = [...x.s.notes];
    const before = seenBefore.get(titleKey(x.c.title));
    if (before) notes.push(`Seen by the RFP Scout${before.first_seen ? ` on ${before.first_seen}` : ""} (score ${before.score ?? "none"}, ${before.status.replace(/_/g, " ")}).`);
    if (action === null) {
      const r = reuse(x);
      if (r) {
        reused++;
        fitRow = { fit: r.fit, rationale: r.rationale, evidence: r.evidence, deal_breaker: r.deal_breaker, strategic_note: r.strategic_note, shapeable: r.shapeable };
        const v = verdict(x.s, { fit: r.fit!, shapeable: r.shapeable, dealBreaker: r.deal_breaker, strategic: r.strategic_note });
        action = v.action;
      } else {
        const j = fits.get(x.c.id);
        if (!j) { errors.push(`No usable fit for notice ${x.c.id}; left for the next run.`); continue; }
        scored++;
        const v = verdict(x.s, j);
        action = v.action; notes.push(...v.notes.slice(x.s.notes.length));
        fitRow = { fit: j.fit, rationale: j.rationale + (j.quotesVerified ? "" : " (quotes not found word for word)"), evidence: j.evidence, deal_breaker: j.dealBreaker, strategic_note: j.strategic, shapeable: j.shapeable };
      }
    }
    const bucket = BUCKET_OF[action];
    counts[bucket] = (counts[bucket] ?? 0) + 1;
    const p = prior.get(x.c.id);
    if (!p) { newIds.push(x.c.id); if (newTitles.length < 20) newTitles.push(x.c.title.slice(0, 200)); }
    const lift = x.s.liftClass;
    rows.push({
      tenant_id: tenantId, notice_id: x.c.id, run_id: runId, rubric_version: RUBRIC_VERSION,
      action, bucket, ...fitRow,
      rationale: fitRow.rationale ?? notes[0] ?? null,
      fit_provisional: false,
      gate_result: x.s.gateResult,
      gate_blockers: x.s.findings.filter(f => f.standing === "blocked").map(f => ({ gate: f.gate, reason: f.reason })),
      gate_checks: [
        ...x.s.findings.filter(f => f.standing === "check").map(f => ({ gate: f.gate, reason: f.reason })),
        ...notes.filter(n => n !== fitRow.rationale).map(n => ({ gate: "note", reason: n })),
      ],
      lift_class: lift, lift_hours: lift ? LIFT[lift].hours : null,
      notice_hash: keyOf(x.c.content_hash),
      client_triage: p?.client_triage ?? null, admin_triage: p?.admin_triage ?? null,
      first_seen_at: p?.first_seen_at ?? now.toISOString(),
      verified_at: now.toISOString(),
      // Patch A (0104): what the client email sorts on.
      region: x.s.region, stated_value: x.s.statedValue,
      net: netOf({ action, fit: fitRow.fit, gate_result: x.s.gateResult, stated_value: x.s.statedValue }, prof.profile),
    });
  }

  if (rows.length) {
    const { error } = await db.from("rfp_eligible").upsert(rows, { onConflict: "tenant_id,notice_id" });  // tenant-safe: every row carries this tenant_id
    if (error) {
      errors.push(`Results not saved: ${error.message}`);
      await finish("failed", { ...empty, candidates: candidates.length, screenedOut, scored });
      return { ok: false, error: "The results could not be saved.", runId, ...empty };
    }
  }

  // 5. Sweep: a run is a snapshot. Keep anything a person triaged, and
  // anything only deferred this time.
  const keep = new Set([...rows.map(r => r.notice_id as string), ...deferredIds]);
  const stale = [...prior.values()].filter(p => !keep.has(p.notice_id) && !p.client_triage && !p.admin_triage).map(p => p.notice_id);
  let swept = 0;
  for (let i = 0; i < stale.length; i += 100) {
    const chunk = stale.slice(i, i + 100);
    const { error } = await db.from("rfp_eligible").delete().eq("tenant_id", tenantId).in("notice_id", chunk);
    if (error) errors.push(`Sweep failed: ${error.message}`); else swept += chunk.length;
  }

  const result = { candidates: candidates.length, screenedOut, scored, reused, deferred: deferredIds.size, counts, newCount: newIds.length, swept };
  await finish(errors.length ? "partial" : "ok", result, {
    new_ids: newIds, new_titles: newTitles,
    query_log: { naics: prof.profile.naics, keywords: prof.profile.keywords, fit_calls: calling.length, fit_cap: fitCap, daily, reused, deferred: deferredIds.size, tips: tipCount },
  });
  return { ok: true, runId, ...result };
}
