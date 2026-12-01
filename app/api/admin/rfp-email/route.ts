import { NextResponse } from "next/server";
import { getSession } from "@/lib/server/session";
import { sendRfpEmail } from "@/lib/server/rfp-email";

export const maxDuration = 60;

/** For Granted only. ?tenant=<id>&mode=preview (to the person asking) or mode=send (the next real edition: review gate or client). */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ ok: false, message: "unauthorized" }, { status: 401 });
  if (s.role !== "admin") return NextResponse.json({ ok: false, message: "admin only" }, { status: 403 });
  const u = new URL(req.url);
  const tenantId = u.searchParams.get("tenant") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return NextResponse.json({ ok: false, message: "That client could not be found." }, { status: 400 });
  const preview = u.searchParams.get("mode") !== "send";
  const email = s.user.email ?? null;
  if (preview && !email) return NextResponse.json({ ok: false, message: "Your login has no email address to preview to." }, { status: 400 });
  return NextResponse.json(await sendRfpEmail(tenantId, { preview: preview ? email : null, userId: s.user.id }));
}
