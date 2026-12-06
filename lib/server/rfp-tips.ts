import "server-only";
// RFP tips (patch C of the Underdogs sprint, 5 December 2026). A signal from
// an RFP-lane source (an alert email from one of For Granted's procurement
// registrations, or a watched agency bid page) is read into solicitations and
// filed in the shared RFP index under For Granted's own source row
// (`fg_signals`, 0108). From there every client with the RFP Engine on meets
// it in its next scan: matched on its own profile, screened by the rubric,
// judged for fit within its cap (lib/server/rfp-run.ts).
//
// This is the one place the portal writes rfp_notice, and only rows of its
// own source: the nightly fg-rfp-ingest worker owns every other source.
// Everything read is untrusted text. The model only extracts; every field is
// checked in lib/rfp-tip-prompt.ts and lib/rfp-tips.ts, and a link must be in
// the text read. Aggregator tips are filed as T2 leads, which the rubric never
// scores and the email never shows.
import { db } from "./db";
import { chatComplete } from "./llm";
import { withAiUsage } from "./ai-usage";
import type { Budget } from "./signals";
import { TIP_SYSTEM, tipUserPrompt, parseTips } from "@/lib/rfp-tip-prompt";
import { tipRows, isAccountMail, looksLikeSolicitation, hostOf, TIPS_SOURCE_KEY } from "@/lib/rfp-tips";
import type { SignalStatus } from "@/lib/signals";

const CLAIM_STALE_MS = 15 * 60_000;

let sourceIdCache: string | null = null;
/** The index row tips are filed under. Null before migration 0108. */
export async function tipsSourceId(): Promise<string | null> {
  if (sourceIdCache) return sourceIdCache;
  // tenant-safe: rfp_source is the shared index's source list, not tenant data.
  const { data } = await db.from("rfp_source").select("id").eq("key", TIPS_SOURCE_KEY).maybeSingle();
  sourceIdCache = (data as { id: string } | null)?.id ?? null;
  return sourceIdCache;
}

export interface RfpFrom { id: string; label?: string | null; kind: string; address?: string | null }

/** Where a source's words come from, for the evidence tier: a page's host, or a sender's mail domain. */
export function sourceHostOf(from: RfpFrom, sourceUrl: string | null): string | null {
  if (sourceUrl) return hostOf(sourceUrl);
  const a = from.address ?? "";
  return a.includes("@") ? a.split("@")[1]!.toLowerCase() : hostOf(a);
}

/**
 * Read one recorded RFP-lane signal into tips and settle its status. The same
 * claim as readSignal (lib/server/signals.ts): one reader at a time, a claim
 * older than fifteen minutes may be taken over. Mail about the account
 * (codes, welcome notes) and text with no solicitation in it are recorded as
 * skipped and never reach the model. `subject` is the email's subject line.
 */
export async function readRfpSignal(signalId: string, text: string, budget: Budget, sourceUrl: string | null, from: RfpFrom, subject: string | null = null): Promise<{ status: SignalStatus; entries: number }> {
  const settle = async (status: SignalStatus, entries = 0, note: string | null = null) => {
    await db.from("signal").update({ status, entries, ...(note ? { note } : {}) }).eq("id", signalId);
    return { status, entries };
  };
  if (isAccountMail(subject)) return settle("skipped", 0, "Account mail (a code, a welcome or a confirmation): not read for solicitations.");
  if (!looksLikeSolicitation(text)) return settle("skipped");
  const sourceId = await tipsSourceId();
  if (!sourceId) return settle("failed", 0, "The RFP index has no For Granted source yet. Apply migration 0108.");
  if (budget.parses <= 0 || Date.now() > budget.stopAt) return { status: "new", entries: 0 };
  const stale = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const { data: claimed } = await db.from("signal").update({ status: "reading", claimed_at: new Date().toISOString() })
    .eq("id", signalId).or(`status.in.(new,failed),and(status.eq.reading,claimed_at.lt."${stale}")`).select("id");
  if (!claimed?.length) return { status: "reading", entries: 0 };
  budget.parses -= 1;

  const now = new Date();
  const body = text.slice(0, 20_000);
  const res = await withAiUsage({ tenantId: null, userId: null, actor: "system", feature: "rfp_tips" }, () => chatComplete({
    system: TIP_SYSTEM, user: tipUserPrompt(body, sourceUrl, now.toISOString().slice(0, 10)), maxTokens: 4000, temperature: 0,
  }));
  if (!res?.text) return settle("failed");
  const tips = parseTips(res.text);
  if (!tips) return settle("failed", 0, "The reader's reply could not be read; it will be tried again.");
  const rows = tipRows(tips, {
    signalId, sourceLabel: from.label ?? from.address ?? "", sourceUrl, sourceHost: sourceHostOf(from, sourceUrl), text: body, now,
  }).map(r => ({ ...r, source_id: sourceId }));
  if (!rows.length) return settle("nothing");

  // Which are new to the index, so "filed" counts only those (a repeat alert is not news).
  // tenant-safe: rfp_notice is the shared public index, not tenant data.
  const { data: known } = await db.from("rfp_notice").select("notice_id").eq("source_id", sourceId).in("notice_id", rows.map(r => r.notice_id));
  const seen = new Set(((known ?? []) as { notice_id: string }[]).map(k => k.notice_id));
  // Upsert on the index's own key. first_seen is not in the payload, so a re-read keeps it.
  // tenant-safe: rfp_notice is the shared public index; these rows are For Granted's own source.
  const { error } = await db.from("rfp_notice").upsert(rows, { onConflict: "source_id,notice_id" });
  if (error) { console.error("[rfp-tips] not filed", error.message); return settle("failed"); }
  const fresh = rows.filter(r => !seen.has(r.notice_id)).length;
  return fresh ? settle("filed", fresh) : settle("nothing");
}

/** Tips whose due date has passed are closed, so the index says what is open (the candidate pull also checks the date). */
export async function closePastTips(now = new Date()): Promise<number> {
  const sourceId = await tipsSourceId();
  if (!sourceId) return 0;
  // tenant-safe: rfp_notice is the shared public index; only For Granted's own source is touched.
  const { data, error } = await db.from("rfp_notice").update({ status: "closed", closed_at: now.toISOString() })
    .eq("source_id", sourceId).eq("status", "active").lt("due_at", new Date(now.getTime() - 86_400_000).toISOString()).select("id");
  if (error) { console.error("[rfp-tips] closing failed", error.message); return 0; }
  return (data ?? []).length;
}

/**
 * Open tips for one client's scan: every open tip For Granted's sources
 * produced, newest first. The run matches them on the client's own profile
 * (lib/rfp-tips.ts matchesProfile) apart from the main pull, so a busy
 * federal index can never crowd a state or local tip out of the 80 or 200.
 */
export async function openTips(limit = 400): Promise<{
  id: string; source_kind: string; title: string; agency: string | null; notice_type: string; notice_type_raw: string | null;
  naics: string[]; set_aside: string | null; due_at: string | null; description: string | null; evidence_tier: "T1" | "T2" | "T3";
  content_hash: string; place_of_performance: { state?: string } | null;
}[]> {
  const sourceId = await tipsSourceId();
  if (!sourceId) return [];
  const nowIso = new Date().toISOString();
  // An undated tip counts as open for 60 days after it was first seen (the main pull allows 120 from posting).
  const undatedFrom = new Date(Date.now() - 60 * 86_400_000).toISOString();
  // tenant-safe: rfp_notice is the shared public index, not tenant data.
  const { data, error } = await db.from("rfp_notice")
    .select("id, title, agency, notice_type, notice_type_raw, naics, set_aside, due_at, description, evidence_tier, content_hash, place_of_performance, rfp_source!inner(kind)")
    .eq("source_id", sourceId).eq("status", "active").or(`due_at.gt.${nowIso},and(due_at.is.null,first_seen.gt.${undatedFrom})`)
    .order("first_seen", { ascending: false }).limit(limit);
  if (error) { console.error("[rfp-tips] open tips not read", error.message); return []; }
  type Row = Omit<Awaited<ReturnType<typeof openTips>>[number], "source_kind"> & { rfp_source: { kind: string } | null };
  return ((data ?? []) as unknown as Row[]).map(({ rfp_source, ...r }) => ({
    ...r, source_kind: rfp_source?.kind ?? "watchlist", naics: r.naics ?? [],
  }));
}
