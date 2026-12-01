import { NextResponse } from "next/server";
import { getSession } from "@/lib/server/session";
import { runGolden, GOLDEN_SETS, type GoldenSet } from "@/lib/server/rfp-golden-run";

// BKL: twenty rows, well inside a minute. Marketing (patch A): about 130 rows,
// eight model calls at a time, a few minutes.
export const maxDuration = 300;

/** Run one golden set against the live model (?set=bkl|marketing). For Granted only. POST: it spends and records. */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const want = new URL(req.url).searchParams.get("set") ?? "bkl";
  const set = GOLDEN_SETS.find(s => s === want) as GoldenSet | undefined;
  if (!set) return NextResponse.json({ ok: false, error: "Unknown golden set." }, { status: 400 });
  return NextResponse.json(await runGolden(session.user.id, set));
}
