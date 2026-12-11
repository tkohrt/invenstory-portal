import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/server/session";
import { db } from "@/lib/server/db";
import { finishIndexBacklog } from "@/lib/server/index-backlog";

// One round of at most about 50 seconds; the card calls again while anything is left.
export const maxDuration = 60;

/** Finish the search index for every waiting document (patch D14). For Granted only. POST: it writes. */
export async function POST() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const r = await finishIndexBacklog(Date.now() + 50_000);
  // tenant-safe: a portal-wide maintenance record, not a client's row; tenant_id is null
  await db.from("audit_log").insert({ actor_user_id: session.user.id, tenant_id: null, action: "index_backlog",
    detail: `${r.indexed} passages indexed, ${r.finished} documents finished, ${r.left} left` });
  revalidatePath("/invenstory"); revalidatePath("/search"); revalidatePath("/admin/clients");
  return NextResponse.json({ ok: true, ...r });
}
