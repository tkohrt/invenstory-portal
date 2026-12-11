// The RFP page and the Buyer Profile page a client opens from the email's
// private link (patch D3). Pure: data in, HTML out, every value from a
// notice or a note escaped. Tested in tests/portal/rfp-page.test.ts; the
// routes are app/api/rfp/view and app/api/rfp/buyer.
import { esc } from "./rfp-email";
import { displayAgency, displayTitle } from "./display-name";
import { REASONS, REASON_LABEL } from "./rfp-token";
import { BUYER_FIELD_LABEL, creditLine, type BuyerField, type FactOrigin } from "./rfp-buyer";

export interface PageFact { field: BuyerField; value: string; origin: FactOrigin; source_url: string | null; as_of: string | null }
export interface PageNote { kind: string; text: string; window: string | null }
export interface PageNotice { title: string; due_at: string | null; status: string; url: string | null; number: string | null }

export interface RfpView {
  client: string;
  notice: {
    title: string; agency: string | null; office: string | null; number: string | null; kind: string | null;
    posted_at: string | null; due_at: string | null; due_date_only: boolean; description: string | null; url: string | null;
    attachments: { name: string; url: string | null }[]; contactName: string | null; contactEmail: string | null; contactPhone: string | null;
    setAside: string | null; place: string | null;
  };
  result: { fit: string | null; net: string | null; rationale: string | null; checks: string[]; clientQuote: string | null; triage: string | null };
  buyerName: string | null; facts: PageFact[]; notes: PageNote[];
  portal: { site: string | null; platform: string | null; loginNote: string | null };
}
export interface PageLinks {
  worth: string; notForUs: string; buyer: string; portal: string;
  /** Patch D8: the vote just made, a reason just given, and where the optional reason goes. */
  vote?: { justVoted: "worth_a_look" | "not_for_us" | null; reason: "saved" | "skipped" | null; reasonForm: { action: string; token: string } };
}

const safeUrl = (u: string | null | undefined) => { try { const x = new URL(u ?? ""); return x.protocol === "https:" || x.protocol === "http:" ? x.href : null; } catch { return null; } };
const noDash = (s: string) => s.replace(/[—–]/g, ",");
const t = (s: string | null | undefined) => esc(noDash(s ?? ""));

const ET = "America/New_York";
export function whenLine(iso: string | null, dateOnly: boolean): string {
  if (!iso) return "No due date stated";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No due date stated";
  const day = d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: dateOnly ? "UTC" : ET });
  return dateOnly ? day : `${day}, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: ET })} Eastern`;
}
const shortDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";

const KIND: Record<string, string> = { rfp: "Request for proposals", rfq: "Request for quotes", itb: "Invitation to bid", rfi: "Request for information", rfqual: "Request for qualifications", sources_sought: "Sources sought", presolicitation: "Presolicitation", solicitation: "Solicitation", combined: "Combined synopsis and solicitation" };

/** The description, trimmed to what reads well on a phone, paragraphs kept. */
export function summaryOf(text: string | null, max = 1400): string | null {
  if (!text) return null;
  const s = noDash(text).replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
  return `${cut.slice(0, stop > max * 0.6 ? stop + 1 : max).trim()} …`;
}

export const shell = (title: string, body: string, portalUrl: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
body{font-family:Helvetica,Arial,sans-serif;background:#fafaf7;color:#1d1d1b;margin:0;line-height:1.5}
main{max-width:680px;margin:0 auto;padding:24px 18px 40px}
.brand{font-size:12px;color:#777;margin:0 0 6px}
h1{font-size:22px;margin:0 0 4px;line-height:1.25}
h2{font-size:15px;text-transform:uppercase;letter-spacing:.5px;color:#1f4d2e;border-bottom:1.5px solid #1f4d2e;padding-bottom:3px;margin:26px 0 10px}
.sub{color:#444;margin:0 0 12px}
.due{font-size:17px;font-weight:700;margin:12px 0 2px}
.facts{width:100%;border-collapse:collapse;font-size:14px}
.facts td{padding:6px 0;border-top:1px solid #e5e5e0;vertical-align:top}
.facts td:first-child{color:#666;width:38%;padding-right:10px}
.btn{display:inline-block;padding:11px 16px;border-radius:7px;text-decoration:none;font-size:15px;font-weight:600;margin:4px 6px 4px 0}
.btn.up{background:#1e7b3c;color:#fff}.btn.down{background:#b42318;color:#fff}.btn.faded{background:#fff;border:1px solid #ccc;color:#555;font-weight:400}
.voted{border-radius:7px;padding:10px 12px;font-size:14px;margin:10px 0}.voted.up{background:#e7f4ec;border:1px solid #b5dcc2}.voted.down{background:#fbeae8;border:1px solid #efc2bd}
.reasons button{margin:6px 6px 0 0;padding:7px 11px;border-radius:6px;border:1px solid #ccc;background:#fff;font-size:13px;cursor:pointer}
.go{background:#1f4d2e;color:#fff}.quiet{background:#eceee9;color:#222}
.note{background:#fff6dd;border:1px solid #f0dc9e;border-radius:7px;padding:9px 12px;font-size:14px;margin:10px 0}
.fit{background:#eef4ef;border-radius:7px;padding:10px 12px;font-size:14px}
.desc{white-space:pre-wrap;font-size:14px;color:#2a2a28}
.cred{font-size:12px;color:#777}
ul{padding-left:18px;margin:6px 0}li{margin:4px 0;font-size:14px}
a{color:#1f4d2e}
footer{margin-top:34px;padding-top:12px;border-top:1px solid #ddd;font-size:13px;color:#666}
</style></head><body><main>${body}
<footer>Prepared for you by For Granted. <a href="${esc(portalUrl)}">Log into the For Granted Portal</a> to see more detail, every result and your RFP settings. Reply to your email with anything we should know.</footer>
</main></body></html>`;

function factRows(facts: PageFact[]): string {
  return facts.map(f => {
    const val = f.field === "procurement_url" && safeUrl(f.value) ? `<a href="${esc(safeUrl(f.value)!)}" rel="noopener noreferrer">${t(new URL(f.value).hostname.replace(/^www\./, ""))}</a>` : t(f.value);
    const src = safeUrl(f.source_url) ? ` · <a href="${esc(safeUrl(f.source_url)!)}" rel="noopener noreferrer">source</a>` : "";
    return `<tr><td>${t(BUYER_FIELD_LABEL[f.field])}</td><td>${val}<div class="cred">${t(creditLine(f.origin, f.as_of))}${src}</div></td></tr>`;
  }).join("");
}

function notesHtml(notes: PageNote[]): string {
  if (!notes.length) return "";
  return `<p class="cred" style="margin:12px 0 2px">Our notes for you</p><ul>${notes.map(n => `<li>${t(n.text)}${n.window ? ` <span class="cred">(window: ${t(n.window)})</span>` : ""}</li>`).join("")}</ul>`;
}

/** The fit reason is written about "the client"; on the client's own page it speaks to them. */
export const toYou = (s: string) => s.replace(/\bThe client's\b/g, "Your").replace(/\bthe client's\b/g, "your").replace(/\bThe client\b/g, "You").replace(/\bthe client\b/g, "you");

export function renderRfpPage(view: RfpView, links: PageLinks): string {
  // Patch D4: SAM's capitals and back-to-front names read normally.
  const v: RfpView = { ...view, buyerName: displayAgency(view.buyerName), notice: { ...view.notice, title: displayTitle(view.notice.title), agency: displayAgency(view.notice.agency), office: displayAgency(view.notice.office) } };
  const n = v.notice, r = v.result;
  const agencyUrl = safeUrl(n.url);
  const site = v.portal.site;
  const kind = n.kind ? (KIND[n.kind] ?? n.kind) : null;
  const meta: [string, string | null][] = [
    ["Buyer", [n.agency, n.office].filter(Boolean).join(", ") || null],
    ["Number", n.number], ["Type", kind], ["Posted", n.posted_at ? shortDate(n.posted_at) : null],
    ["Place", n.place], ["Set-aside", n.setAside],
    ["Contact", [n.contactName, n.contactEmail, n.contactPhone].filter(Boolean).join(" · ") || null],
  ];
  const summary = summaryOf(n.description);
  const docs = n.attachments.length
    ? `<ul>${n.attachments.map(a => safeUrl(a.url) ? `<li><a href="${esc(safeUrl(a.url)!)}" rel="noopener noreferrer">${t(a.name)}</a></li>` : `<li>${t(a.name)}</li>`).join("")}</ul>`
    : `<p style="font-size:14px">${agencyUrl ? `The documents are on the agency&rsquo;s notice${site ? ` at ${t(site)}` : ""}.` : "No documents were listed with this notice."}</p>`;
  const fitLine = r.fit ? `<b>Fit: ${t(r.fit)}</b>${r.net === "wide" ? " (a stretch you asked to see)" : ""}. ` : "";
  const body = `
<p class="brand">For Granted RFP Engine · for ${t(v.client)}</p>
<h1>${t(n.title)}</h1>
<p class="sub">${t(n.agency ?? "")}</p>
<p class="due">Due ${t(whenLine(n.due_at, n.due_date_only))}</p>
<div style="margin:14px 0 4px">
  ${agencyUrl ? `<a class="btn go" href="${esc(agencyUrl)}" rel="noopener noreferrer">Open the agency&rsquo;s notice${site ? ` on ${t(site)}` : ""}</a>` : ""}
  ${voteButtons(r.triage, links)}
</div>
${voteNote(r.triage, links)}
${v.portal.loginNote ? `<div class="note">${t(v.portal.loginNote)}</div>` : ""}
<h2>Why it may fit</h2>
<div class="fit">${fitLine}${t(toYou(r.rationale ?? "No reason was recorded."))}${r.clientQuote ? `<div class="cred" style="margin-top:6px">From your profile: &ldquo;${t(r.clientQuote)}&rdquo;</div>` : ""}</div>
${r.checks.length ? `<p style="font-size:14px;margin:10px 0 2px"><b>Check before you bid</b></p><ul>${r.checks.map(c => `<li>${t(c)}</li>`).join("")}</ul>` : ""}
<h2>The details</h2>
<table class="facts">${meta.filter(([, val]) => val).map(([k, val]) => `<tr><td>${t(k)}</td><td>${t(val)}</td></tr>`).join("")}</table>
${summary ? `<h2>What they are asking for</h2><div class="desc">${t(summary)}</div>${agencyUrl ? `<p class="cred">${summary.endsWith("…") ? "Shortened from the agency&rsquo;s notice. " : "From the agency&rsquo;s notice. "}The notice itself is the source of truth.</p>` : ""}` : ""}
<h2>Documents</h2>${docs}
<h2>The buyer</h2>
${v.facts.length ? `<table class="facts">${factRows(v.facts)}</table>` : `<p style="font-size:14px">We have no confirmed facts on ${t(v.buyerName ?? n.agency ?? "this buyer")} yet.</p>`}
${notesHtml(v.notes)}
<p><a class="btn quiet" href="${esc(links.buyer)}">Open the Buyer Profile</a></p>`;
  return shell(`${noDash(n.title)} | For Granted`, body, links.portal);
}

export interface BuyerView { client: string; name: string; website: string | null; procurementUrl: string | null; facts: PageFact[]; notes: PageNote[]; open: PageNotice[]; past: PageNotice[] }

export function renderBuyerPage(view: BuyerView, links: { back: string; portal: string }): string {
  const readable = (x: PageNotice): PageNotice => ({ ...x, title: displayTitle(x.title) });
  const v: BuyerView = { ...view, name: displayAgency(view.name) ?? view.name, open: view.open.map(readable), past: view.past.map(readable) };
  const list = (rows: PageNotice[], empty: string) => rows.length
    ? `<ul>${rows.map(r => {
      const u = safeUrl(r.url ? r.url.replace(/^https:\/\/sam\.gov\/workspace\/contract\/opp\//, "https://sam.gov/opp/") : null);
      return `<li>${u ? `<a href="${esc(u)}" rel="noopener noreferrer">${t(r.title)}</a>` : t(r.title)}${r.number ? ` <span class="cred">${t(r.number)}</span>` : ""}${r.due_at ? ` <span class="cred">· due ${t(shortDate(r.due_at))}</span>` : ""}</li>`;
    }).join("")}</ul>`
    : `<p style="font-size:14px">${empty}</p>`;
  const proc = safeUrl(v.procurementUrl);
  const body = `
<p class="brand">For Granted RFP Engine · Buyer Profile · for ${t(v.client)}</p>
<h1>${t(v.name)}</h1>
${proc ? `<p><a class="btn go" href="${esc(proc)}" rel="noopener noreferrer">Where they post RFPs</a></p>` : ""}
<h2>What we know</h2>
${v.facts.length ? `<table class="facts">${factRows(v.facts)}</table>` : `<p style="font-size:14px">No confirmed facts yet. We add them as we confirm them.</p>`}
${notesHtml(v.notes)}
<h2>Open RFPs from this buyer</h2>
${list(v.open, "None open that we have seen.")}
<h2>Past RFPs we have seen</h2>
${list(v.past, "None yet. The engine has been watching since December 2026.")}
<p><a class="btn quiet" href="${esc(links.back)}">Back to the RFP</a></p>`;
  return shell(`${noDash(v.name)} | Buyer Profile`, body, links.portal);
}

export const PAGE_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
export const gonePage = (portalUrl: string) => shell("Link expired", `<h1>This link has expired or is not valid</h1><p>Reply to your email and we&rsquo;ll send the details.</p>`, portalUrl);

// Patch D8: the client's vote, shown where they look. The picked button is
// solid with a tick; the other is faded and offers to change it.
export function voteButtons(triage: string | null, links: PageLinks): string {
  if (triage === "worth_a_look") return `<a class="btn up" href="${esc(links.worth)}">&#10003; &#128077; Worth a look</a>
  <a class="btn faded" href="${esc(links.notForUs)}">&#128078; Change to Not for us</a>`;
  if (triage === "not_for_us") return `<a class="btn faded" href="${esc(links.worth)}">&#128077; Change to Worth a look</a>
  <a class="btn down" href="${esc(links.notForUs)}">&#10003; &#128078; Not for us</a>`;
  return `<a class="btn up" href="${esc(links.worth)}">&#128077; Worth a look</a>
  <a class="btn down" href="${esc(links.notForUs)}">&#128078; Not for us</a>`;
}

export function voteNote(triage: string | null, links: PageLinks): string {
  const v = links.vote;
  if (triage === "worth_a_look") {
    return `<div class="voted up"><b>&#128077; You marked this worth a look.</b>${v?.justVoted ? " Thanks, it&rsquo;s recorded and For Granted can see it." : ""}</div>`;
  }
  if (triage !== "not_for_us") return "";
  const head = `<div class="voted down"><b>&#128078; You marked this not for us.</b> It won&rsquo;t appear in your emails again.`;
  if (v?.reason === "saved") return `${head} Thanks for the reason; it helps us tune what we send.</div>`;
  if (!v?.justVoted || !v.reasonForm) return `${head}</div>`;
  return `${head}<form class="reasons" method="post" action="${esc(v.reasonForm.action)}"><div style="margin-top:8px">Why? (optional, one tap)</div>
<input type="hidden" name="t" value="${esc(v.reasonForm.token)}"><input type="hidden" name="amend" value="1">
${REASONS.map(x => `<button type="submit" name="reason" value="${x}">${esc(REASON_LABEL[x])}</button>`).join("")}</form></div>`;
}
