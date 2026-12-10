import "server-only";
// RFP web discovery and the trace to the issuer (patch D of the Underdogs
// sprint, 9 December 2026). The rules are pure, in lib/rfp-discovery.ts.
//
// Each weekday (/api/cron/rfp-discover, before the RFP signals run and the
// daily scan) every client with discovery switched on has its next rotation
// slots searched. What a slot finds goes where patch C's tips go: the shared
// RFP index under For Granted's own source, so every client's scan meets it.
//   - An issuer's page the search returned is read, and the tip reader files
//     what the page itself says (T1).
//   - A solicitation found only on an aggregator is filed as a T2 lead: never
//     scored, never shown.
//   - An agency bid board the search returned is proposed as a watched page,
//     switched off (origin "discovery"), on the Sources tab.
// Then the trace pass takes open T2 leads (from discovery, from registration
// alerts, from watched aggregator pages) and searches for the issuing
// agency's own page. Found, the page is read and filed as a T1 tip, and the
// lead is archived with a record of where it led.
import { db } from "./db";
import { webSearchComplete, webSearchAvailable, generationConfigured } from "./llm";
import { withAiUsage } from "./ai-usage";
import { readPage, upsertSource } from "./signals";
import { fileTips, fileTipRows, tipsSourceId } from "./rfp-tips";
import { getRfpProfile } from "./rfp-run";
import { rfpEngineOn } from "./gov-readiness";
import { tipRows, hostOf, type TipRow } from "@/lib/rfp-tips";
import {
  DISCOVER_RFP_SYSTEM, TRACE_SYSTEM, SEARCHES_PER_SLOT, MAX_PAGES_PER_SLOT, MAX_TRACES_PER_RUN,
  defaultRotation, nextSlots, discoveryFacts, discoverRfpUser, parseRfpLeads, groundRfpLeads, leadAsTip,
  traceUser, groundTrace, sameSolicitation, traceDue, type RotationSlot, type RfpLead,
} from "@/lib/rfp-discovery";

/** Model calls and time one run may spend. A slot is one search call plus a read per issuer page; a trace is two. */
export interface DiscoveryBudget { calls: number; stopAt: number }

export interface SlotResult {
  key: string; ok: boolean; note: string | null; searches: number; pagesRead: number;
  kept: number; filed: number; leads: number; sourcesProposed: number;
}
export interface TraceResult { tried: number; found: number; notFound: number; filed: number; sourcesProposed: number; searchDown?: boolean }

const SLOT_COLS = "key, position, kind, label, question, active, origin, last_run_at, runs, kept, filed, last_note";

/** A client's rotation, in order. Null before migration 0109. */
export async function getRotation(tenantId: string): Promise<RotationSlot[] | null> {
  const { data, error } = await db.from("rfp_rotation").select(SLOT_COLS).eq("tenant_id", tenantId).order("position", { ascending: true });
  if (error) return null;
  return (data ?? []) as unknown as RotationSlot[];
}

/** How many slots a weekday run searches for this client (0 = off). Null before 0109. */
export async function discoverySlotsFor(tenantId: string): Promise<number | null> {
  const { data, error } = await db.from("rfp_profile").select("discovery_slots").eq("tenant_id", tenantId).maybeSingle();
  if (error) return null;
  return (data as { discovery_slots: number } | null)?.discovery_slots ?? 0;
}

/** Fill an empty rotation from the client's RFP profile. Leaves an existing rotation exactly as it is. */
export async function seedRotation(tenantId: string): Promise<{ ok: boolean; added: number; error?: string }> {
  const existing = await getRotation(tenantId);
  if (existing === null) return { ok: false, added: 0, error: "Apply migration 0109 first." };
  if (existing.length) return { ok: true, added: 0 };
  const prof = await getRfpProfile(tenantId);
  if (!prof.expanded) return { ok: false, added: 0, error: "Save the client's RFP profile first." };
  const slots = defaultRotation(prof.profile, new Date().toISOString().slice(0, 10));
  if (!slots.length) return { ok: false, added: 0, error: "The RFP profile has no keywords, sectors or states to search with." };
  const { error } = await db.from("rfp_rotation").insert(slots.map(s => ({ tenant_id: tenantId, ...s })));
  if (error) return { ok: false, added: 0, error: "The rotation could not be saved." };
  return { ok: true, added: slots.length };
}

/** Run up to `n` tasks at once, in order. */
async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) await fn(items[i]!);
  }));
}

/** Propose a bid board the search returned as a watched RFP page, switched off. Known pages are left alone. */
async function proposeBoard(url: string, label: string, note: string): Promise<boolean> {
  const r = await upsertSource({ kind: "page", address: url, label, category: "rfp", origin: "discovery", active: false, trust: "review" });
  if (!r.ok || !r.created) return false;
  // tenant-safe: signal_source is For Granted's shared, admin-only list with no tenant_id.
  await db.from("signal_source").update({ note: note.slice(0, 500) }).eq("id", r.source.id);
  return true;
}

const spend = (b: DiscoveryBudget, n = 1) => { if (b.calls < n || Date.now() > b.stopAt) return false; b.calls -= n; return true; };

/** Search one rotation slot for one client and file what holds up. */
export async function runSlot(tenantId: string, slot: RotationSlot, budget: DiscoveryBudget, trigger: "cron" | "admin"): Promise<SlotResult> {
  const out: SlotResult = { key: slot.key, ok: false, note: null, searches: 0, pagesRead: 0, kept: 0, filed: 0, leads: 0, sourcesProposed: 0 };
  const finishSlot = async (runId: string | null, detail: unknown[], advance = true) => {
    const now = new Date().toISOString();
    if (runId) await db.from("rfp_discovery_run").update({
      finished_at: now, searches: out.searches, pages_read: out.pagesRead, kept: out.kept, filed: out.filed,
      leads: out.leads, sources_proposed: out.sourcesProposed, note: out.note, detail: detail.slice(0, 30),
    }).eq("tenant_id", tenantId).eq("id", runId);
    // Patch D2: a search that never ran does not count as the angle's turn; it comes round again.
    if (!advance) { await db.from("rfp_rotation").update({ last_note: out.note, updated_at: now }).eq("tenant_id", tenantId).eq("key", slot.key); return out; }
    await db.from("rfp_rotation").update({
      last_run_at: now, runs: slot.runs + 1, kept: slot.kept + out.kept, filed: slot.filed + out.filed + out.leads,
      last_note: out.note, updated_at: now,
    }).eq("tenant_id", tenantId).eq("key", slot.key);
    return out;
  };
  if (!webSearchAvailable() || !generationConfigured()) { out.note = "Web search is not available here (it needs Bedrock and the AgentCore web search gateway)."; return out; }
  if (!(await tipsSourceId())) { out.note = "The RFP index has no For Granted source yet. Apply migration 0108."; return out; }
  if (!spend(budget)) { out.note = "The run's budget was spent before this slot."; return out; }

  const prof = await getRfpProfile(tenantId);
  const today = new Date().toISOString().slice(0, 10);
  const { data: run } = await db.from("rfp_discovery_run").insert({ tenant_id: tenantId, rotation_key: slot.key, question: slot.question, trigger }).select("id").maybeSingle();
  const runId = (run as { id: string } | null)?.id ?? null;
  const detail: { title: string; url: string; whose: "issuer" | "aggregator"; result: string }[] = [];

  const res = await withAiUsage({ tenantId, userId: null, actor: "system", feature: "rfp_discovery" }, () => webSearchComplete({
    system: DISCOVER_RFP_SYSTEM, user: discoverRfpUser(slot.question, discoveryFacts(prof.profile, today), today),
    maxTokens: 3000, temperature: 0, maxUses: SEARCHES_PER_SLOT, budgetMs: 45_000, where: "RFP web discovery",
  }));
  if (!res) { out.note = "The model call failed, so nothing was searched. The angle comes round again."; return finishSlot(runId, detail, false); }
  out.searches = res.searches;
  if (res.searchDown) {
    out.note = `Web search failed (${res.why ?? "no reason given"}), so nothing was searched. The angle comes round again; For Granted has been alerted.`;
    return finishSlot(runId, detail, false);
  }
  const raw = parseRfpLeads(res.text);
  if (!raw) { out.note = "The search's answer could not be read."; return finishSlot(runId, detail); }
  const sourceUrls = res.sources.map(s => s.url);
  const g = groundRfpLeads(raw, sourceUrls, today);
  out.kept = g.issuer.length + g.aggregator.length;
  const label = `Web discovery: ${slot.label}`;
  const extra = { rotation: slot.key };

  // 1. Issuers' own pages: read each, and file what the page itself says.
  const pages = g.issuer.slice(0, MAX_PAGES_PER_SLOT);
  await pool(pages, 3, async (l: RfpLead) => {
    if (!spend(budget)) { detail.push({ title: l.title, url: l.url, whose: "issuer", result: "Not read: the run's budget was spent." }); return; }
    let text: string, pageUrl: string;
    try { const p = await readPage(l.url, ""); text = p.text; pageUrl = p.url; }
    catch { budget.calls += 1; detail.push({ title: l.title, url: l.url, whose: "issuer", result: "The page could not be read (it may need JavaScript or a sign-in)." }); return; }
    out.pagesRead++;
    const r = await fileTips(text, { signalId: null, sourceLabel: label, sourceUrl: pageUrl, sourceHost: hostOf(pageUrl), via: "discovery", extra });
    out.filed += r.fresh;
    detail.push({ title: l.title, url: l.url, whose: "issuer", result: !r.ok ? "Read, but the reader's reply could not be used." : r.rows.length ? `${r.rows.length} open solicitation(s) on the page, ${r.fresh} new to the index.` : "Read: no open solicitation on the page." });
  });
  for (const l of g.issuer.slice(MAX_PAGES_PER_SLOT)) detail.push({ title: l.title, url: l.url, whose: "issuer", result: "Not read this time (three pages a slot)." });

  // 2. Aggregator finds: filed as T2 leads for the trace pass, never shown.
  if (g.aggregator.length) {
    const rows: TipRow[] = g.aggregator.flatMap(l => tipRows([leadAsTip(l)], {
      signalId: null, sourceLabel: label, sourceUrl: null, sourceHost: l.host, text: sourceUrls.join("\n"), via: "discovery", extra,
    }));
    const r = await fileTipRows(rows);
    out.leads = r.fresh;
    for (const l of g.aggregator) detail.push({ title: l.title, url: l.url, whose: "aggregator", result: "Filed as a lead to trace to the issuer." });
  }

  // 3. Agency bid boards: proposed as watched pages, switched off.
  for (const b of g.boards) {
    if (await proposeBoard(b.url, b.label, `Found by RFP web discovery (${slot.label}), ${today}.`)) out.sourcesProposed++;
  }
  out.ok = true;
  out.note = `${out.kept} found, ${out.pagesRead} issuer page(s) read, ${out.filed} new tip(s), ${out.leads} lead(s) to trace${out.sourcesProposed ? `, ${out.sourcesProposed} bid board(s) proposed` : ""}.`;
  return finishSlot(runId, detail);
}

interface T2Row { id: string; notice_id: string; title: string; agency: string | null; solicitation_number: string | null; due_at: string | null; description: string | null; description_url: string | null; raw: Record<string, unknown> | null }

/** Aggregator leads still to trace, newest first. */
export async function untracedLeads(limit: number, now = new Date()): Promise<T2Row[]> {
  const sid = await tipsSourceId();
  if (!sid) return [];
  // tenant-safe: rfp_notice is the shared public index; only For Granted's own source is read.
  const { data } = await db.from("rfp_notice")
    .select("id, notice_id, title, agency, solicitation_number, due_at, description, description_url, raw")
    .eq("source_id", sid).eq("evidence_tier", "T2").eq("status", "active")
    .or(`due_at.is.null,due_at.gt.${now.toISOString()}`)
    .order("first_seen", { ascending: false }).limit(60);
  return ((data ?? []) as T2Row[]).filter(r => traceDue(r.raw as never, now)).slice(0, limit);
}

/** How the leads lane stands, for the admin page. */
export async function leadLaneCounts(): Promise<{ open: number; toTrace: number; traced: number; notFound: number } | null> {
  const sid = await tipsSourceId();
  if (!sid) return null;
  // tenant-safe: rfp_notice is the shared public index; only For Granted's own source is read.
  const { data, error } = await db.from("rfp_notice").select("status, raw").eq("source_id", sid).eq("evidence_tier", "T2").limit(2000);
  if (error) return null;
  const out = { open: 0, toTrace: 0, traced: 0, notFound: 0 };
  for (const r of (data ?? []) as { status: string; raw: { trace?: { status?: string } } | null }[]) {
    const t = r.raw?.trace?.status;
    if (t === "found") out.traced++;
    else if (r.status === "active") { out.open++; if (t === "not_found") out.notFound++; if (traceDue(r.raw as never)) out.toTrace++; }
  }
  return out;
}

/**
 * Trace aggregator leads to their issuers. Each trace is a web search for the
 * agency's own page, then a read of that page; the lead is archived only when
 * the page holds the same solicitation (sameSolicitation).
 */
export async function traceLeads(budget: DiscoveryBudget, limit = MAX_TRACES_PER_RUN): Promise<TraceResult> {
  const out: TraceResult = { tried: 0, found: 0, notFound: 0, filed: 0, sourcesProposed: 0 };
  if (!webSearchAvailable() || !generationConfigured()) return out;
  const leads = await untracedLeads(limit);
  const today = new Date().toISOString().slice(0, 10);
  let halted = false;
  await pool(leads, 4, async (t) => {
    if (halted || !spend(budget, 2)) return;
    out.tried++;
    const prior = (t.raw?.trace ?? {}) as { attempts?: number };
    const attempts = (prior.attempts ?? 0) + 1;
    const mark = async (trace: Record<string, unknown>, archive = false) => {
      // tenant-safe: rfp_notice is the shared public index; this row is For Granted's own source.
      await db.from("rfp_notice").update({
        raw: { ...(t.raw ?? {}), trace: { ...trace, attempts, at: new Date().toISOString() } },
        ...(archive ? { status: "archived", closed_at: new Date().toISOString() } : {}),
      }).eq("id", t.id);
    };
    const res = await withAiUsage({ tenantId: null, userId: null, actor: "system", feature: "rfp_trace" }, () => webSearchComplete({
      system: TRACE_SYSTEM,
      user: traceUser({ title: t.title, agency: t.agency, number: t.solicitation_number, due_at: t.due_at, description: t.description, url: t.description_url }, today),
      maxTokens: 800, temperature: 0, maxUses: SEARCHES_PER_SLOT, budgetMs: 45_000, where: "tracing aggregator leads",
    }));
    // Patch D2: when search itself is down, the lead is left untouched (no attempt spent) and the pass stops.
    if (!res || res.searchDown) { budget.calls += 1; out.searchDown = out.searchDown || !!res?.searchDown; if (res?.searchDown) halted = true; out.tried--; return; }
    const g = groundTrace(res.text, res.sources.map(s => s.url));
    if (g.board && await proposeBoard(g.board, `${t.agency ?? hostOf(g.board) ?? "Agency"} bids`, `Found tracing an aggregator lead, ${today}.`)) out.sourcesProposed++;
    if (!g.url) { budget.calls += 1; await mark({ status: "not_found" }); out.notFound++; return; }
    let text: string, pageUrl: string;
    try { const p = await readPage(g.url, ""); text = p.text; pageUrl = p.url; }
    catch { budget.calls += 1; await mark({ status: "not_found", url: g.url, why: "The issuer's page could not be read." }); out.notFound++; return; }
    const r = await fileTips(text, {
      signalId: null, sourceLabel: `Traced from an aggregator lead`, sourceUrl: pageUrl, sourceHost: hostOf(pageUrl),
      via: "trace", extra: { traced_from: t.notice_id },
    });
    out.filed += r.fresh;
    const lead = { title: t.title, number: t.solicitation_number, due_at: t.due_at };
    const match = r.rows.find(row => row.evidence_tier === "T1" && sameSolicitation(lead, {
      title: String(row.title ?? ""), number: (row.solicitation_number as string | null) ?? null, due_at: (row.due_at as string | null) ?? null,
    }));
    if (match) { await mark({ status: "found", to: match.notice_id, url: pageUrl }, true); out.found++; }
    else { await mark({ status: "not_found", url: pageUrl, why: "The page did not hold the same solicitation." }); out.notFound++; }
  });
  return out;
}

/**
 * The weekday run: each client with discovery on gets its next slots, two
 * clients' slots at a time, then the trace pass with what is left.
 */
export async function runDiscovery(budget: DiscoveryBudget): Promise<{ clients: number; slots: SlotResult[]; trace: TraceResult }> {
  // tenant-safe: the cron's cross-client pass reads only which clients have discovery switched on.
  const { data, error } = await db.from("rfp_profile").select("tenant_id, discovery_slots").gt("discovery_slots", 0);
  const jobs: { tenantId: string; slot: RotationSlot }[] = [];
  let clients = 0;
  if (!error) {
    for (const p of (data ?? []) as { tenant_id: string; discovery_slots: number }[]) {
      if (!(await rfpEngineOn(p.tenant_id))) continue;
      const rotation = await getRotation(p.tenant_id);
      const due = nextSlots(rotation ?? [], p.discovery_slots);
      if (due.length) clients++;
      due.forEach((slot) => jobs.push({ tenantId: p.tenant_id, slot }));
    }
  }
  // Round-robin: every client's first slot before anyone's second.
  const order = new Map<string, number>();
  const ranked = jobs.map(j => { const n = order.get(j.tenantId) ?? 0; order.set(j.tenantId, n + 1); return { ...j, n }; }).sort((a, b) => a.n - b.n);
  const slots: SlotResult[] = [];
  await pool(ranked, 2, async (j) => {
    if (Date.now() > budget.stopAt - 60_000) return;
    slots.push(await runSlot(j.tenantId, j.slot, budget, "cron").catch(e => {
      console.error("[rfp-discover] slot failed", j.slot.key, e);
      return { key: j.slot.key, ok: false, note: "The slot failed.", searches: 0, pagesRead: 0, kept: 0, filed: 0, leads: 0, sourcesProposed: 0 };
    }));
  });
  const trace = Date.now() < budget.stopAt - 60_000 ? await traceLeads(budget) : { tried: 0, found: 0, notFound: 0, filed: 0, sourcesProposed: 0 };
  return { clients, slots, trace };
}

/** A client's last few discovery runs, for its admin page. */
export async function recentDiscoveryRuns(tenantId: string, limit = 8) {
  const { data } = await db.from("rfp_discovery_run")
    .select("id, rotation_key, question, trigger, started_at, finished_at, searches, pages_read, kept, filed, leads, sources_proposed, note, detail")
    .eq("tenant_id", tenantId).order("started_at", { ascending: false }).limit(limit);
  return (data ?? []) as {
    id: string; rotation_key: string | null; question: string | null; trigger: string; started_at: string; finished_at: string | null;
    searches: number; pages_read: number; kept: number; filed: number; leads: number; sources_proposed: number; note: string | null;
    detail: { title: string; url: string; whose: string; result: string }[];
  }[];
}
