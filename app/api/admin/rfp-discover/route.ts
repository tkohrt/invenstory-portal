import { NextResponse } from "next/server";
import { getSession } from "@/lib/server/session";
import { getRotation, runSlot, traceLeads } from "@/lib/server/rfp-discovery";

// One slot: a web search (up to about 45 seconds) and up to three issuer pages read at once.
export const maxDuration = 300;

/**
 * Patch D. For Granted only. POST: it spends and writes.
 *   ?tenant=<id>&slot=<key>  search one rotation angle for one client now
 *   ?trace=1                 trace up to two aggregator leads to their issuers now
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const budget = { calls: 8, stopAt: Date.now() + 240_000 };
  if (q.get("trace") === "1") return NextResponse.json({ ok: true, trace: await traceLeads(budget, 2) });
  const tenantId = q.get("tenant") ?? "";
  const key = q.get("slot") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return NextResponse.json({ ok: false, error: "No client given." }, { status: 400 });
  const slot = (await getRotation(tenantId))?.find(s => s.key === key);
  if (!slot) return NextResponse.json({ ok: false, error: "That angle could not be found." }, { status: 404 });
  return NextResponse.json(await runSlot(tenantId, slot, budget, "admin"));
}
