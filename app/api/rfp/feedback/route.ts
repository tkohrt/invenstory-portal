// Worth a look / Not for us, from the client email (patch B). No sign-in:
// the link is signed for one client, one notice and one verdict.
//
// GET never records. Mail scanners (Outlook Safe Links and the like) open
// every link in an email, so opening a link must not count as a click. GET
// shows a small page; the click is a POST from that page. For Worth a look
// the page submits itself (scanners rarely run script); for Not for us the
// person picks a reason.
//
// Patch D8: one tap. Both verdicts submit themselves (scanners rarely run
// script; a button is there when script is off), record, and land on the
// RFP's overview page showing the vote. A reason for Not for us is optional
// and given there afterwards (amend=1 adds it to the vote just made).
import { verifyFeedback, signView, REASONS, type Reason } from "@/lib/rfp-token";
import { feedbackSecret, recordFeedback, amendReason } from "@/lib/server/rfp-feedback";
import { esc } from "@/lib/rfp-email";
import { APP_URL } from "@/lib/server/digest";

export const dynamic = "force-dynamic";

const page = (title: string, body: string, status = 200) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:Helvetica,Arial,sans-serif;background:#fafaf7;color:#1d1d1d;margin:0}main{max-width:520px;margin:48px auto;padding:0 20px}h1{font-size:20px}button{display:block;width:100%;margin:8px 0;padding:12px;border-radius:8px;border:1px solid #ccc;background:#fff;font-size:15px;cursor:pointer;text-align:left}button.primary{background:#1f4d2e;color:#fff;border-color:#1f4d2e;text-align:center}p{color:#444;line-height:1.5}</style></head>
<body><main>${body}<p style="font-size:12px;color:#888;margin-top:32px">For Granted RFP Engine</p></main></body></html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" } });

const expired = () => page("Link expired", `<h1>This link has expired or is not valid</h1><p>Reply to the email instead and we&rsquo;ll record it by hand.</p>`, 400);

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("t");
  const b = verifyFeedback(feedbackSecret(), token);
  if (!b) return expired();
  const t = esc(token!);
  const label = b.verdict === "worth_a_look" ? "&#128077; Worth a look" : "&#128078; Not for us";
  return page("Recording your vote", `<h1>Recording ${label}&hellip;</h1>
<form method="post" id="f"><input type="hidden" name="t" value="${t}"><noscript><button class="primary" type="submit">Record ${label}</button></noscript></form>
<script>document.getElementById("f").submit()</script>`);
}

export async function POST(req: Request) {
  let form: FormData;
  try { form = await req.formData(); } catch { return expired(); }
  const secret = feedbackSecret();
  const b = verifyFeedback(secret, form.get("t"));
  if (!b) return expired();
  const raw = String(form.get("reason") ?? "");
  const reason = (REASONS as readonly string[]).includes(raw) ? (raw as Reason) : null;
  const amend = form.get("amend") === "1";
  const r = amend ? await amendReason(b, reason) : await recordFeedback(b, reason);
  if (!r.ok) return page("Not recorded", `<h1>That could not be recorded</h1><p>Reply to the email instead and we&rsquo;ll record it by hand.</p>`, 400);
  // Straight to the overview page, which shows the vote (and, for Not for us, an optional reason).
  const view = signView(secret, { tenantId: b.tenantId, noticeId: b.noticeId, emailId: b.emailId });
  const after = amend ? `reason=${reason ? "saved" : "skipped"}` : `voted=${b.verdict}`;
  return new Response(null, { status: 303, headers: { Location: `${APP_URL}/api/rfp/view?t=${encodeURIComponent(view)}&${after}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
