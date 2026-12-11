// The RFP page a client opens from the email (patch D3). No sign-in: the
// link is signed for one client and one notice (lib/rfp-token.ts, a view
// token, which cannot record a verdict). Only what that client may see is
// shown: a notice its own scan produced, first-party, from a source whose
// terms allow it, not ruled out by For Granted, and the Buyer Profile's
// APPROVED facts. Opening it records nothing, so mail scanners are harmless.
import { verifyView, signFeedback } from "@/lib/rfp-token";
import { feedbackSecret } from "@/lib/server/rfp-feedback";
import { rfpPageData } from "@/lib/server/rfp-buyer";
import { renderRfpPage, gonePage, PAGE_HEADERS as HEADERS } from "@/lib/rfp-page";
import { APP_URL } from "@/lib/server/digest";

export const dynamic = "force-dynamic";


const gone = () => new Response(gonePage(APP_URL), { status: 404, headers: HEADERS });

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const token = q.get("t");
  const secret = feedbackSecret();
  const b = verifyView(secret, token);
  if (!b) return gone();
  const data = await rfpPageData(b.tenantId, b.noticeId, { viewerEmailId: b.emailId }).catch(() => null);
  if (!data) return gone();
  const sign = (verdict: "worth_a_look" | "not_for_us") => signFeedback(secret, { tenantId: b.tenantId, noticeId: b.noticeId, verdict, emailId: b.emailId });
  const fb = (verdict: "worth_a_look" | "not_for_us") => `${APP_URL}/api/rfp/feedback?t=${encodeURIComponent(sign(verdict))}`;
  // Patch D8: the vote just made (from the one-tap redirect), and the optional reason form.
  const voted = q.get("voted");
  const vote = {
    justVoted: (voted === "worth_a_look" || voted === "not_for_us" ? voted : null) as "worth_a_look" | "not_for_us" | null,
    reason: (q.get("reason") === "saved" ? "saved" : q.get("reason") === "skipped" ? "skipped" : null) as "saved" | "skipped" | null,
    reasonForm: { action: `${APP_URL}/api/rfp/feedback`, token: sign("not_for_us") },
  };
  const html = renderRfpPage({
    client: data.client, notice: data.notice, result: data.result, portal: data.portal,
    buyerName: data.buyer?.name ?? null, facts: data.facts, notes: data.notes,
  }, { worth: fb("worth_a_look"), notForUs: fb("not_for_us"), buyer: `${APP_URL}/api/rfp/buyer?t=${encodeURIComponent(token!)}`, portal: APP_URL, vote });
  return new Response(html, { headers: HEADERS });
}
