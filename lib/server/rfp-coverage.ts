import "server-only";
// The coverage check against the RFP Scout's history (patch D). The rules are
// pure (lib/rfp-coverage.ts); this gathers what the portal knows and reaches,
// and records each check so the case study can show the gap closing.
import { db } from "./db";
import { listSources } from "./signals";
import { tipsSourceId } from "./rfp-tips";
import { rfpLane } from "@/lib/signals";
import { coverageOf, summarize, type CoverageSummary, type HistoryIn, type KnownNotice } from "@/lib/rfp-coverage";

const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };

export interface CoverageCheck { checkedAt: string; summary: CoverageSummary }

/** Work out coverage now. `save` records it (Check coverage); the admin page shows the last saved check. */
export async function checkCoverage(tenantId: string, userId: string | null, save: boolean): Promise<{ ok: true; check: CoverageCheck } | { ok: false; error: string }> {
  const { data: hist, error: hErr } = await db.from("rfp_history").select("key, url, title, org, deadline, score, status").eq("tenant_id", tenantId).limit(5000);
  if (hErr) return { ok: false, error: "The Scout's history could not be read. Has migration 0104 been applied?" };
  const history = (hist ?? []) as HistoryIn[];

  // What the portal has seen: this client's scan results, and every tip For Granted's sources filed.
  const known: KnownNotice[] = [];
  const { data: elig } = await db.from("rfp_eligible").select("notice_id").eq("tenant_id", tenantId).limit(5000);
  const ids = ((elig ?? []) as { notice_id: string }[]).map(e => e.notice_id);
  for (let i = 0; i < ids.length; i += 200) {
    // tenant-safe: rfp_notice is the shared public index, read by the ids this client's results point at.
    const { data } = await db.from("rfp_notice").select("title, description_url, solicitation_number, due_at").in("id", ids.slice(i, i + 200));
    for (const n of (data ?? []) as { title: string; description_url: string | null; solicitation_number: string | null; due_at: string | null }[]) {
      known.push({ title: n.title, url: n.description_url, number: n.solicitation_number, due_at: n.due_at });
    }
  }
  const sid = await tipsSourceId();
  if (sid) {
    // tenant-safe: rfp_notice is the shared public index; For Granted's own source, every status.
    const { data } = await db.from("rfp_notice").select("title, description_url, solicitation_number, due_at").eq("source_id", sid).limit(5000);
    for (const n of (data ?? []) as { title: string; description_url: string | null; solicitation_number: string | null; due_at: string | null }[]) {
      known.push({ title: n.title, url: n.description_url, number: n.solicitation_number, due_at: n.due_at });
    }
  }

  // What the portal reaches: watched RFP pages, approved registration senders, and sources waiting.
  const sources = await listSources().catch(() => []);
  const watchedHosts: string[] = [], waitingHosts: string[] = [], senderDomains: string[] = [];
  for (const s of sources) {
    if (s.kind === "page") {
      const h = hostOf(s.address);
      if (!h) continue;
      if (s.active && rfpLane(s)) watchedHosts.push(h);
      else if (!s.active && (s.origin === "scout" || s.origin === "discovery")) waitingHosts.push(h);
    } else if (s.kind === "email" && s.active && rfpLane(s)) senderDomains.push(s.address);
  }

  const today = new Date().toISOString().slice(0, 10);
  const summary = summarize(coverageOf(history, { known, watchedHosts, waitingHosts, senderDomains, today }));
  const checkedAt = new Date().toISOString();
  if (save) {
    const { error } = await db.from("rfp_coverage_check").insert({
      tenant_id: tenantId, checked_at: checkedAt, checked_by: userId,
      totals: { total: summary.total, reached: summary.reached, worthIt: summary.worthIt, reachedWorthIt: summary.reachedWorthIt, byClass: summary.byClass, byBand: summary.byBand, openNow: summary.openNow },
      gaps: { gaps: summary.gaps, waiting: summary.waiting },
    });
    if (error) return { ok: false, error: "The check ran but could not be recorded. Has migration 0109 been applied?" };
  }
  return { ok: true, check: { checkedAt, summary } };
}

/** The recorded checks, newest first: the trend the case study reports. Null before 0109. */
export async function coverageHistory(tenantId: string, limit = 10): Promise<{ checked_at: string; totals: { total: number; reached: number; worthIt: number; reachedWorthIt: number } }[] | null> {
  const { data, error } = await db.from("rfp_coverage_check").select("checked_at, totals").eq("tenant_id", tenantId).order("checked_at", { ascending: false }).limit(limit);
  if (error) return null;
  return (data ?? []) as { checked_at: string; totals: { total: number; reached: number; worthIt: number; reachedWorthIt: number } }[];
}
