import { NextResponse } from "next/server";
import { getSession } from "@/lib/server/session";
import { importScoutState } from "@/lib/server/scout-import";
import { db } from "@/lib/server/db";

// Patch A: the RFP Scout's state.json, uploaded once by For Granted and read
// here. The file is parsed in memory and never stored.
export const maxDuration = 60;
const MAX_BYTES = 3_000_000;

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ ok: false, error: "admin only" }, { status: 403 });
  const tenantId = new URL(req.url).searchParams.get("tenant") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return NextResponse.json({ ok: false, error: "That client could not be found." }, { status: 400 });
  // tenant-safe: one tenant row by id, admin route.
  const { data: t } = await db.from("tenant").select("id").eq("id", tenantId).maybeSingle();
  if (!t) return NextResponse.json({ ok: false, error: "That client could not be found." }, { status: 404 });
  let file: File | null = null;
  try { const f = (await req.formData()).get("state"); file = f instanceof File ? f : null; } catch { /* not a form */ }
  if (!file) return NextResponse.json({ ok: false, error: "Choose the Scout's state.json file." }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, error: "That file is larger than the Scout's state file should be (3 MB)." }, { status: 400 });
  return NextResponse.json(await importScoutState(tenantId, session.user.id, await file.text()));
}
