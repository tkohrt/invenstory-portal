import "server-only";
// The one-time import of the RFP Scout's history (patch A, 1 Dec 2026). The
// parsing is pure (lib/scout-import.ts); this writes what it found. Every
// write is an upsert on a stable key, so importing the same file twice changes
// nothing, and a newer file updates what was there.
//
// Reads the file For Granted uploads; keeps nothing of it on disk.
import { db } from "./db";
import { parseScoutState } from "@/lib/scout-import";
import { normalizeAddress } from "@/lib/signals";

export interface ScoutImportResult {
  ok: boolean; error?: string;
  history: number; watches: number; sourcesAdded: number; sourcesKnown: number; golden: number;
  skipped: { history: number; watches: number; sources: number };
  scanCount: number | null; lastScan: string | null;
}

const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export async function importScoutState(tenantId: string, userId: string, fileText: string): Promise<ScoutImportResult> {
  const zero = { history: 0, watches: 0, sourcesAdded: 0, sourcesKnown: 0, golden: 0, skipped: { history: 0, watches: 0, sources: 0 }, scanCount: null, lastScan: null };
  let json: unknown;
  try { json = JSON.parse(fileText); } catch { return { ok: false, error: "That file is not valid JSON.", ...zero }; }
  const parsed = parseScoutState(json);
  if ("error" in parsed) return { ok: false, error: parsed.error, ...zero };
  const now = new Date().toISOString();

  // 1. History: dedup and the case-study benchmark.
  for (const c of chunks(parsed.history, 100)) {
    const { error } = await db.from("rfp_history").upsert(
      c.map(h => ({ tenant_id: tenantId, origin: "scout", ...h, imported_at: now })),
      { onConflict: "tenant_id,origin,key" });
    if (error) return { ok: false, error: `The history could not be saved (${error.message}). Has migration 0104 been applied?`, ...zero };
  }

  // 2. Watches: re-bids, agency-of-record notes, and leads with no address.
  for (const c of chunks(parsed.watches, 100)) {
    const { error } = await db.from("rfp_watch").upsert(
      c.map(w => ({ tenant_id: tenantId, origin: "scout", ...w, raw: w.raw ?? {}, imported_at: now })),
      { onConflict: "tenant_id,origin,kind,key" });
    if (error) return { ok: false, error: `The watches could not be saved (${error.message}).`, ...zero };
  }

  // 3. Discovered sources: switched off, for approval on the Sources tab. A
  // source already on file (any origin) is left exactly as it is.
  // tenant-safe: signal_source is For Granted's shared, admin-only list with no tenant_id.
  const { data: existing, error: exErr } = await db.from("signal_source").select("address").eq("kind", "page");
  if (exErr) return { ok: false, error: "The sources list could not be read.", ...zero };
  const known = new Set(((existing ?? []) as { address: string }[]).map(r => r.address));
  const fresh: Record<string, unknown>[] = [];
  let sourcesKnown = 0;
  for (const s of parsed.sources) {
    const address = normalizeAddress("page", s.address);
    if (!address) continue;
    if (known.has(address)) { sourcesKnown++; continue; }
    known.add(address);
    fresh.push({ kind: "page", address, label: s.label.slice(0, 200), category: s.category, origin: "scout", active: false, trust: "review", note: s.note, created_by: userId });
  }
  for (const c of chunks(fresh, 100)) {
    // tenant-safe: signal_source is For Granted's shared, admin-only list with no tenant_id.
    const { error } = await db.from("signal_source").insert(c);
    if (error) return { ok: false, error: `The discovered sources could not be saved (${error.message}). Has migration 0104 been applied?`, ...zero };
  }

  // 4. The marketing golden set. A re-import is the set: rows it no longer
  // derives are switched off (patch A1). Scout rows carry a "#" in their key;
  // rows added by hand (the OhioMHAS RFP) do not, and are left alone.
  for (const c of chunks(parsed.golden, 100)) {
    // tenant-safe: rfp_golden_row is For Granted's regression set, not tenant data.
    const { error } = await db.from("rfp_golden_row").upsert(
      c.map(g => ({ set_key: "marketing", ...g, active: true })), { onConflict: "set_key,row_key" });
    if (error) return { ok: false, error: `The golden rows could not be saved (${error.message}).`, ...zero };
  }
  const keep = new Set(parsed.golden.map(g => g.row_key));
  // tenant-safe: rfp_golden_row is For Granted's regression set, not tenant data.
  const { data: prior } = await db.from("rfp_golden_row").select("row_key").eq("set_key", "marketing").eq("active", true).like("row_key", "%#%");
  const stale = ((prior ?? []) as { row_key: string }[]).map(r => r.row_key).filter(k => !keep.has(k));
  for (const c of chunks(stale, 100)) {
    // tenant-safe: rfp_golden_row is For Granted's regression set, not tenant data.
    await db.from("rfp_golden_row").update({ active: false }).eq("set_key", "marketing").in("row_key", c);
  }

  await db.from("audit_log").insert({
    actor_user_id: userId, tenant_id: tenantId, action: "rfp_scout_import",
    detail: `${parsed.history.length} history, ${parsed.watches.length} watches, ${fresh.length} new sources (${sourcesKnown} known), ${parsed.golden.length} golden rows; scan ${parsed.meta.scanCount ?? "?"}`,
  });
  return {
    ok: true, history: parsed.history.length, watches: parsed.watches.length, sourcesAdded: fresh.length, sourcesKnown,
    golden: parsed.golden.length, skipped: parsed.skipped, scanCount: parsed.meta.scanCount, lastScan: parsed.meta.lastScan,
  };
}

/** What has been imported for a client, for its admin page. Null before 0104. */
export async function scoutImportStatus(tenantId: string): Promise<{ history: number; watches: number; lastImport: string | null } | null> {
  const { count: history, error } = await db.from("rfp_history").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
  if (error) return null;
  const { count: watches } = await db.from("rfp_watch").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
  const { data: last } = await db.from("rfp_history").select("imported_at").eq("tenant_id", tenantId).order("imported_at", { ascending: false }).limit(1).maybeSingle();
  return { history: history ?? 0, watches: watches ?? 0, lastImport: (last as { imported_at: string } | null)?.imported_at ?? null };
}
