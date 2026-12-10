// RFP web discovery (patch D of the Underdogs sprint, 9 December 2026).
// Weekdays at 10:15 UTC, before the RFP signals run (11:00) and the daily
// scan (11:45), so what it files is in the index when every client is
// scanned. Each client with discovery switched on (rfp_profile.discovery_slots)
// has its next rotation angles searched; then aggregator leads are traced to
// their issuers. Its own budget of model calls and time, apart from the
// signals runs. Vercel calls this with "Authorization: Bearer <CRON_SECRET>".
import { NextResponse } from "next/server";
import { runDiscovery } from "@/lib/server/rfp-discovery";
import { checkWebSearch } from "@/lib/server/service-health";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Model calls one run may spend: a slot is one search plus up to three page reads; a trace is two. */
const MAX_CALLS = 30;
const STOP_AFTER_MS = 260_000;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  }
  const budget = { calls: MAX_CALLS, stopAt: Date.now() + STOP_AFTER_MS };
  try {
    // Patch D2: a canary search first, so an outage is reported within a day even when nothing is due.
    const canary = await checkWebSearch("the weekday canary").catch(() => null);
    if (canary && canary.configured && !canary.ok) {
      return NextResponse.json({ ok: false, searchDown: true, why: canary.why, note: "Web search is failing; nothing was searched. For Granted has been alerted." });
    }
    const r = await runDiscovery(budget);
    return NextResponse.json({
      ok: true, clients: r.clients, callsLeft: budget.calls,
      slots: r.slots.map(s => ({ key: s.key, ok: s.ok, kept: s.kept, filed: s.filed, leads: s.leads, sources: s.sourcesProposed })),
      trace: r.trace,
    });
  } catch (e) {
    console.error("[rfp-discover] run failed", e);
    return NextResponse.json({ error: "RFP discovery run failed" }, { status: 500 });
  }
}
