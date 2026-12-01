// The daily RFP scan and email (patch B of the Underdogs sprint). Weekdays at
// 11:45 UTC (6:45 am Eastern in winter, 7:45 in summer): for every client
// with the RFP Engine on and its cadence set to daily, run the scan, then
// send the edition (paused clients and empty editions send nothing; the
// review gate keeps the first editions internal). Vercel calls this with
// "Authorization: Bearer <CRON_SECRET>".
import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { runRfp } from "@/lib/server/rfp-run";
import { sendRfpEmail } from "@/lib/server/rfp-email";
import { RFP_ENGINE_KEY } from "@/lib/gov-readiness";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const STOP_AFTER_MS = 250_000;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const started = Date.now();
  const { data: on } = await db.from("feature_visibility")  // tenant-safe: cron sweep across tenants; each run below is scoped to one tenant
    .select("tenant_id").eq("feature_key", RFP_ENGINE_KEY).eq("visible", true);
  const engineOn = ((on ?? []) as { tenant_id: string }[]).map(r => r.tenant_id);
  if (!engineOn.length) return NextResponse.json({ ran: 0 });
  const { data: daily, error } = await db.from("rfp_profile").select("tenant_id")  // tenant-safe: cron sweep, filtered to the tenants with the engine on
    .in("tenant_id", engineOn).eq("scan_cadence", "daily");
  if (error) return NextResponse.json({ error: "Could not read cadences. Has migration 0106 been applied?" }, { status: 500 });

  const results: { tenantId: string; scan: string; email: string }[] = [];
  for (const { tenant_id: t } of (daily ?? []) as { tenant_id: string }[]) {
    if (Date.now() - started > STOP_AFTER_MS) { console.error("[rfp-daily] stopped early to stay inside the time limit"); break; }
    let scan = "", email = "";
    try { const r = await runRfp(t, "cron", null); scan = r.ok ? `ok: ${r.candidates} candidates, ${r.scored} judged, ${r.newCount} new` : `failed: ${r.error}`; }
    catch (e) { console.error("[rfp-daily] scan threw", t, e); scan = "threw"; }
    try { const r = await sendRfpEmail(t, {}); email = `${r.status}: ${r.message}`; }
    catch (e) { console.error("[rfp-daily] email threw", t, e); email = "threw"; }
    results.push({ tenantId: t, scan, email });
  }
  return NextResponse.json({ ran: results.length, results });
}
