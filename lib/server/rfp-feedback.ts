import "server-only";
// Worth a look / Not for us, recorded (patch B). The link is signed
// (lib/rfp-token.ts); this checks it and writes the click.
import { db } from "./db";
import type { Reason, TokenBody } from "@/lib/rfp-token";

/** The signing key: its own secret when set, else the job-chain secret (never the service key alone). */
export function feedbackSecret(): string {
  const k = process.env.RFP_FEEDBACK_SECRET || process.env.JOB_CHAIN_SECRET;
  if (k) return k;
  const fb = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!fb) throw new Error("No signing secret is configured.");
  console.error("[rfp-feedback] RFP_FEEDBACK_SECRET and JOB_CHAIN_SECRET are unset; signing with a derived fallback. Set one.");
  return `rfp-feedback:${fb}`;
}

/** Record one click. A later click on the same notice replaces the client's current verdict; every click is kept. */
export async function recordFeedback(b: TokenBody, reason: Reason | null): Promise<{ ok: boolean; title: string | null }> {
  // Only a notice this client's scan actually produced.
  const { data: row } = await db.from("rfp_eligible").select("notice_id, rfp_notice(title)").eq("tenant_id", b.tenantId).eq("notice_id", b.noticeId).maybeSingle();
  if (!row) return { ok: false, title: null };
  const title = (row as unknown as { rfp_notice: { title: string } | null }).rfp_notice?.title ?? null;
  const { error } = await db.from("rfp_feedback").insert({ tenant_id: b.tenantId, notice_id: b.noticeId, verdict: b.verdict, reason: b.verdict === "not_for_us" ? reason : null, via: "email", email_id: b.emailId });
  if (error) return { ok: false, title };
  await db.from("rfp_eligible").update({ client_triage: b.verdict }).eq("tenant_id", b.tenantId).eq("notice_id", b.noticeId);
  await db.from("audit_log").insert({ actor_user_id: null, tenant_id: b.tenantId, action: "rfp_feedback", detail: `${b.verdict}${reason ? ` (${reason})` : ""} ${b.noticeId}` });
  return { ok: true, title };
}

/**
 * Patch D15: the notices this client itself marked Worth a look: a vote from
 * an edition sent to the client, or one not made from an email at all. Votes
 * For Granted cast on review copies and previews are not the client's.
 */
export async function clientOwnVotes(tenantId: string): Promise<Set<string>> {
  const [{ data: votes }, { data: editions }] = await Promise.all([
    db.from("rfp_feedback").select("notice_id, via, email_id").eq("tenant_id", tenantId).eq("verdict", "worth_a_look").limit(2000),
    db.from("rfp_email").select("id").eq("tenant_id", tenantId).eq("kind", "client").limit(2000),
  ]);
  const client = new Set(((editions ?? []) as { id: string }[]).map(e => e.id));
  return new Set(((votes ?? []) as { notice_id: string; via: string | null; email_id: string | null }[])
    .filter(v => v.via !== "email" || (v.email_id !== null && client.has(v.email_id))).map(v => v.notice_id));
}

/** Patch D8: the optional reason, added to the Not for us vote just recorded (not a second vote). */
export async function amendReason(b: TokenBody, reason: Reason | null): Promise<{ ok: boolean; title: string | null }> {
  if (b.verdict !== "not_for_us") return { ok: false, title: null };
  if (!reason) return { ok: true, title: null };
  const { data: last } = await db.from("rfp_feedback").select("id").eq("tenant_id", b.tenantId).eq("notice_id", b.noticeId)
    .eq("verdict", "not_for_us").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!last) return { ok: false, title: null };
  const { error } = await db.from("rfp_feedback").update({ reason }).eq("tenant_id", b.tenantId).eq("id", (last as { id: string }).id);
  return { ok: !error, title: null };
}
