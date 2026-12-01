import "server-only";
// Running the golden set against the live model (patch 54). The rules half is
// tested offline (tests/portal/rfp-golden.test.ts); this is the half that
// checks the model's fit judgments still land the settled verdicts.
import { db } from "./db";
import { judgeFit } from "./rfp-fit";
import { withAiUsage } from "./ai-usage";
import { CHAT_MODEL_ID } from "./bedrock";
import { generationConfigured } from "./llm";
import { GOLDEN_ROWS, GOLDEN_GATES, GOLDEN_AS_OF } from "@/lib/rfp-golden";
import { screenRfp, verdict, RUBRIC_VERSION, GOLDEN_BAR, type Action, type RfpNoticeInput, type ScreenProfile } from "@/lib/rfp-rubric";
import { cleanRfpProfile } from "@/lib/rfp-profile";
import type { GovAnswers } from "@/lib/gov-readiness";

/**
 * Two golden sets (patch A, 1 Dec 2026). "bkl": the 20 Big Kitty Labs rows in
 * code (lib/rfp-golden.ts). "marketing": the RFP Scout's scored rows plus the
 * OhioMHAS FY25 RFP, held in rfp_golden_row with their profile, gates and
 * screen in rfp_golden_profile id 'marketing'; never in the repository. Same
 * bar for both.
 */
export type GoldenSet = "bkl" | "marketing";
export const GOLDEN_SETS: GoldenSet[] = ["bkl", "marketing"];
const PROFILE_ID: Record<GoldenSet, string> = { bkl: "golden", marketing: "marketing" };

interface RunRow {
  id: string; label: string; notice: RfpNoticeInput; expected: Action; accept: Action[];
  comparable: boolean; frozenFit: string | null; asOf: Date;
}

export interface GoldenRowResult {
  id: string; label: string; expected: Action; accept: Action[]; got: Action | null;
  agreed: boolean; comparable: boolean; fit: string | null; frozenFit: string | null;
  rationale: string | null; quotesVerified: boolean | null; byRules: boolean;
  evidence: { from: "client" | "notice"; text: string }[];
}
export interface GoldenRunResult {
  ok: boolean; error?: string;
  agreement: number; agreed: number; total: number;
  comparableAgreement: number; comparableAgreed: number; comparable: number;
  passed: boolean; rows: GoldenRowResult[]; recorded: boolean;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!);
  }));
  return out;
}

export async function runGolden(userId: string, set: GoldenSet = "bkl"): Promise<GoldenRunResult> {
  const empty = { agreement: 0, agreed: 0, total: 0, comparableAgreement: 0, comparableAgreed: 0, comparable: 0, passed: false, rows: [], recorded: false };
  if (!generationConfigured()) return { ok: false, error: "The AI provider is not configured, so fit cannot be judged.", ...empty };
  // tenant-safe: rfp_golden_profile is For Granted's own regression record, not tenant data.
  const { data: prof, error: profErr } = await db.from("rfp_golden_profile").select("*").eq("id", PROFILE_ID[set]).maybeSingle();
  if (profErr) return { ok: false, error: "The golden profile table is missing. Has migration 0095 been applied?", ...empty };
  const p = prof as { profile: string; gates?: GovAnswers; screen?: Record<string, unknown> } | null;
  const profile = p?.profile?.trim();
  if (!profile) return { ok: false, error: `The ${set === "bkl" ? "BKL" : "marketing"} golden set's client profile has not been loaded yet (rfp_golden_profile, id '${PROFILE_ID[set]}').`, ...empty };

  let source: RunRow[];
  let gates: GovAnswers = GOLDEN_GATES;
  let screenProfile: ScreenProfile | null = null;
  if (set === "bkl") {
    source = GOLDEN_ROWS.map(r => ({ id: r.id, label: r.label, notice: r.notice, expected: r.expected, accept: r.accept ?? [], comparable: r.comparable, frozenFit: r.frozen?.fit ?? null, asOf: GOLDEN_AS_OF }));
  } else {
    // tenant-safe: rfp_golden_row is For Granted's regression set, not tenant data.
    const { data, error } = await db.from("rfp_golden_row").select("row_key, label, notice, expected, accept, comparable, as_of").eq("set_key", set).eq("active", true).order("row_key");
    if (error) return { ok: false, error: "The golden rows table is missing. Has migration 0104 been applied?", ...empty };
    source = ((data ?? []) as { row_key: string; label: string; notice: RfpNoticeInput; expected: Action; accept: Action[]; comparable: boolean; as_of: string }[])
      .map(r => ({ id: r.row_key, label: r.label, notice: r.notice, expected: r.expected, accept: r.accept ?? [], comparable: r.comparable, frozenFit: null, asOf: new Date(`${r.as_of}T12:00:00Z`) }));
    if (!source.length) return { ok: false, error: "The marketing golden set has no rows yet. Import the RFP Scout's history on the client's admin page first.", ...empty };
    gates = (p?.gates ?? {}) as GovAnswers;
    screenProfile = cleanRfpProfile(p?.screen ?? {});
  }

  const rows = await withAiUsage({ tenantId: null, userId, actor: "system", feature: "rfp_golden" }, () =>
    mapLimit(source, 8, async (r): Promise<GoldenRowResult> => {
      const accept = [r.expected, ...r.accept];
      const s = screenRfp(r.notice, gates, r.asOf, screenProfile);
      const base = { id: r.id, label: r.label, expected: r.expected, accept, comparable: r.comparable, frozenFit: r.frozenFit };
      if (s.action) {
        return { ...base, got: s.action, agreed: accept.includes(s.action), fit: null, rationale: s.notes[0] ?? null, quotesVerified: null, byRules: true, evidence: [] };
      }
      const j = await judgeFit(profile, r.notice, s.stage);
      if (!j) return { ...base, got: null, agreed: false, fit: null, rationale: "No usable reply from the model.", quotesVerified: null, byRules: false, evidence: [] };
      const v = verdict(s, j);
      return { ...base, got: v.action, agreed: accept.includes(v.action), fit: j.fit, rationale: j.rationale, quotesVerified: j.quotesVerified, byRules: false, evidence: j.evidence };
    }));

  const agreed = rows.filter(r => r.agreed).length;
  const comp = rows.filter(r => r.comparable);
  const comparableAgreed = comp.filter(r => r.agreed).length;
  const agreement = agreed / rows.length;
  // Held to the bar on all 20 rows (stricter than the original 8-row metric,
  // which is reported alongside).
  const passed = agreement >= GOLDEN_BAR;
  const record = {
    run_by: userId, rubric_version: RUBRIC_VERSION, model: CHAT_MODEL_ID || "unknown",
    comparable: rows.length, agreed, agreement: Number(agreement.toFixed(4)), bar: GOLDEN_BAR, passed,
    rows: rows.map(r => ({ id: r.id, expected: r.expected, got: r.got, fit: r.fit, frozen_fit: r.frozenFit, agreed: r.agreed, by_rules: r.byRules, quotes_verified: r.quotesVerified, rationale: r.rationale, evidence: r.evidence })),
  };
  // tenant-safe: rfp_golden_run is For Granted's regression record, not tenant data.
  let { error } = await db.from("rfp_golden_run").insert({ ...record, set_key: set });
  // Before 0104 there is no set_key: BKL runs still record.
  if (error && set === "bkl" && /set_key/.test(error.message)) ({ error } = await db.from("rfp_golden_run").insert(record));
  if (error) console.error("[rfp-golden] run not recorded", error.message);
  return {
    ok: true, agreement, agreed, total: rows.length,
    comparableAgreement: comp.length ? comparableAgreed / comp.length : 0, comparableAgreed, comparable: comp.length,
    passed, rows, recorded: !error,
  };
}

export interface RfpAdminStatus {
  available: boolean;
  sources: { key: string; name: string; enabled: boolean; lastRun: { started_at: string; status: string; seen: number; new_count: number; updated_count: number; closed_count: number; duration_ms: number | null } | null }[];
  openNotices: number | null;
  goldenRuns: { run_at: string; model: string; agreement: number; passed: boolean; agreed: number; comparable: number; set_key?: string; rubric_version?: string }[];
  goldenProfileLoaded: boolean;
  /** Patch A: the marketing set's profile and row count (0 before the Scout import). */
  marketingProfileLoaded: boolean;
  marketingRows: number;
}

export async function rfpAdminStatus(): Promise<RfpAdminStatus> {
  // tenant-safe: rfp_source, rfp_ingest_run, rfp_notice and rfp_golden_* are shared, not tenant data.
  const { data: src, error } = await db.from("rfp_source").select("id, key, name, enabled").order("key");
  if (error) return { available: false, sources: [], openNotices: null, goldenRuns: [], goldenProfileLoaded: false, marketingProfileLoaded: false, marketingRows: 0 };
  const sources = await Promise.all(((src ?? []) as { id: string; key: string; name: string; enabled: boolean }[]).map(async s => {
    // tenant-safe: shared ingestion record.
    const { data } = await db.from("rfp_ingest_run").select("started_at, status, seen, new_count, updated_count, closed_count, duration_ms")
      .eq("source_id", s.id).order("started_at", { ascending: false }).limit(1).maybeSingle();
    return { key: s.key, name: s.name, enabled: s.enabled, lastRun: (data as RfpAdminStatus["sources"][number]["lastRun"]) ?? null };
  }));
  // tenant-safe: shared index.
  const { count } = await db.from("rfp_notice").select("id", { count: "exact", head: true }).eq("status", "active").gt("due_at", new Date().toISOString());
  // tenant-safe: shared regression record.
  const { data: runs } = await db.from("rfp_golden_run").select("*").order("run_at", { ascending: false }).limit(12);
  // tenant-safe: For Granted's own regression profiles.
  const { data: profs } = await db.from("rfp_golden_profile").select("id");
  const ids = new Set(((profs ?? []) as { id: string }[]).map(p => p.id));
  // tenant-safe: For Granted's own regression rows.
  const { count: marketingRows } = await db.from("rfp_golden_row").select("id", { count: "exact", head: true }).eq("set_key", "marketing").eq("active", true);
  return {
    available: true, sources, openNotices: count ?? null,
    goldenRuns: ((runs ?? []) as RfpAdminStatus["goldenRuns"]).map(r => ({ ...r, agreement: Number(r.agreement) })),
    goldenProfileLoaded: ids.has("golden"),
    marketingProfileLoaded: ids.has("marketing"),
    marketingRows: marketingRows ?? 0,
  };
}
