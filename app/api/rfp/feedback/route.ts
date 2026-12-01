// Worth a look / Not for us, from the client email (patch B). No sign-in:
// the link is signed for one client, one notice and one verdict.
//
// GET never records. Mail scanners (Outlook Safe Links and the like) open
// every link in an email, so opening a link must not count as a click. GET
// shows a small page; the click is a POST from that page. For Worth a look
// the page submits itself (scanners rarely run script); for Not for us the
// person picks a reason.
import { verifyFeedback, REASONS, REASON_LABEL, type Reason } from "@/lib/rfp-token";
import { feedbackSecret, recordFeedback } from "@/lib/server/rfp-feedback";
import { esc } from "@/lib/rfp-email";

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
  if (b.verdict === "worth_a_look") {
    return page("Worth a look", `<h1>Mark this as worth a look?</h1>
<form method="post" id="f"><input type="hidden" name="t" value="${t}"><button class="primary" type="submit">Yes, worth a look</button></form>
<script>document.getElementById("f").submit()</script>`);
  }
  return page("Not for us", `<h1>Not for us. What was the reason?</h1><p>One tap. It tunes what we send you.</p>
<form method="post"><input type="hidden" name="t" value="${t}">
${REASONS.map(r => `<button type="submit" name="reason" value="${r}">${esc(REASON_LABEL[r])}</button>`).join("")}
<button type="submit" name="reason" value="">Skip the reason</button></form>`);
}

export async function POST(req: Request) {
  let form: FormData;
  try { form = await req.formData(); } catch { return expired(); }
  const b = verifyFeedback(feedbackSecret(), form.get("t"));
  if (!b) return expired();
  const raw = String(form.get("reason") ?? "");
  const reason = (REASONS as readonly string[]).includes(raw) ? (raw as Reason) : null;
  const r = await recordFeedback(b, reason);
  if (!r.ok) return page("Not recorded", `<h1>That could not be recorded</h1><p>Reply to the email instead and we&rsquo;ll record it by hand.</p>`, 400);
  return page("Thank you", `<h1>${b.verdict === "worth_a_look" ? "Marked worth a look" : "Marked not for us"}</h1>
<p>${r.title ? `&ldquo;${esc(r.title)}&rdquo;. ` : ""}Thanks. Every tap tunes what the next email brings. You can close this page.</p>`);
}
