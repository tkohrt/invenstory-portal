// The RFP signals run (patch C of the Underdogs sprint, 5 December 2026).
// Weekdays at 11:00 UTC, 45 minutes before the daily RFP scan
// (/api/cron/rfp-daily), so what For Granted's registrations and watched RFP
// pages produced is in the index when every client is scanned. Its own
// budget of model calls and time, apart from the grants signals run, so a
// busy week of funding newsletters can never starve the RFP lane, or the
// other way round. Each run: finish approved RFP mail left unread (an alert's
// webhook read it already when the sender is approved; this catches mail
// held until approval, or left by a spent budget), re-read every RFP page
// that is due (every weekday), then close tips whose due date has passed.
// Vercel calls this with "Authorization: Bearer <CRON_SECRET>".
import { NextResponse } from "next/server";
import { runPageWatch, pendingEmail, readHeldEmail, type Budget } from "@/lib/server/signals";
import { closePastTips } from "@/lib/server/rfp-tips";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Model calls one run may spend reading RFP mail and pages: about 40 a weekday, a few dollars a month. */
const MAX_PARSES = 40;
const STOP_AFTER_MS = 250_000;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  }
  const started = Date.now();
  const budget: Budget = { parses: MAX_PARSES, stopAt: started + STOP_AFTER_MS };
  const out: Record<string, unknown> = {};
  try {
    let mail = 0;
    for (const id of await pendingEmail(40, "rfp")) {
      if (Date.now() > budget.stopAt || budget.parses <= 0) break;
      await readHeldEmail(id, budget).catch(e => console.error("[rfp-signals] pending mail failed", e));
      mail += 1;
    }
    out.mail = mail;
    out.pages = await runPageWatch(budget, "rfp");
  } catch (e) {
    console.error("[rfp-signals] run failed", e);
    out.closed = await closePastTips().catch(() => null);
    return NextResponse.json({ error: "RFP signals run failed", ...out }, { status: 500 });
  }
  if (budget.parses <= 0) console.error("[rfp-signals] the run used its whole budget; anything unread waits for the next run");
  out.closed = await closePastTips().catch(e => { console.error("[rfp-signals] closing failed", e); return null; });
  return NextResponse.json({ ok: true, parsesLeft: budget.parses, ...out });
}
