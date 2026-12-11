// The client's RFP email, assembled and rendered (patch B of the Underdogs
// sprint, 1 Dec 2026). Pure, tested in tests/portal/rfp-email.test.ts. The
// server gathers the rows (lib/server/rfp-email.ts); this decides what goes
// in, in what order, and how it reads.
//
// Sections, in the plan's order (section 7, "The daily email"):
//   Top 3 actions      only when the edition has more than five opportunities (D4)
//   Best fits          net = best, new since the last edition
//   Wide net           net = wide, new since the last edition, labelled stretches
//   Due within 14 days already sent, not turned down, closing soon
//   Early warning      re-bid windows opening in the next 60 days
// Every opportunity row carries Worth a look and Not for us.
//
// Everything from a notice is text the portal did not write: escaped here.
import { portalOf } from "./rfp-buyer";
import { displayAgency, displayTitle } from "./display-name";

export interface EmailRow {
  noticeId: string; title: string; agency: string | null;
  dueAt: string | null; dueDateOnly: boolean;
  url: string | null; solicitation: string | null;
  contactName: string | null; contactEmail: string | null;
  region: string | null; net: "best" | "wide" | null; action: string; fit: string | null;
  rationale: string | null; clientQuote: string | null;
  checks: string[]; scoutNote: string | null;
  firstSeenAt: string; statedValue: number | null; clientTriage: string | null;
}
export interface EmailWatch { org: string; item: string | null; nextWindow: string | null; monitorUrl: string | null }
export interface EmailInput {
  client: string; today: Date; lastSentAt: string | null;
  rows: EmailRow[]; watches: EmailWatch[];
  link: (noticeId: string, verdict: "worth_a_look" | "not_for_us") => string;
  /** Patch D3: the private RFP page for one notice (no sign-in). Absent in older callers: the title then links to the agency. */
  view?: (noticeId: string) => string;
  portalUrl: string;
}
export interface EmailPlan {
  top: EmailRow[]; best: EmailRow[]; wide: EmailRow[]; due: EmailRow[]; early: (EmailWatch & { opens: string })[];
  monday: boolean;
}
export interface RenderedEmail { subject: string; html: string; text: string; noticeIds: string[]; counts: Record<string, number> }

export const DUE_DAYS = 14, EARLY_DAYS = 60, MAX_PER_SECTION = 25, TOP_ACTIONS_MIN = 5;
const DAY = 86_400_000;

const dueMs = (r: EmailRow) => r.dueAt ? Date.parse(r.dueAt) : Number.POSITIVE_INFINITY;
const bySoonest = (a: EmailRow, b: EmailRow) => dueMs(a) - dueMs(b) || a.title.localeCompare(b.title);
const dayOf = (v: string | null) => { const m = v ? /(\d{4})-(\d{2})-(\d{2})/.exec(v) : null; return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

/** What goes in. Empty sections are left out; an edition with nothing in it is not sent. */
export function planEmail(i: EmailInput): EmailPlan {
  const now = i.today.getTime();
  const since = i.lastSentAt ? Date.parse(i.lastSentAt) : Number.NEGATIVE_INFINITY;
  const live = i.rows.filter(r => r.net && r.url && r.clientTriage !== "not_for_us" && dueMs(r) > now);
  const fresh = live.filter(r => Date.parse(r.firstSeenAt) > since);
  const best = fresh.filter(r => r.net === "best").sort(bySoonest).slice(0, MAX_PER_SECTION);
  const wide = fresh.filter(r => r.net === "wide").sort(bySoonest).slice(0, MAX_PER_SECTION);
  const freshIds = new Set(fresh.map(r => r.noticeId));
  const due = live.filter(r => !freshIds.has(r.noticeId) && dueMs(r) - now <= DUE_DAYS * DAY).sort(bySoonest).slice(0, MAX_PER_SECTION);
  // Patch D4: Top actions only earns its place on a busy edition. With five
  // or fewer opportunities it repeated Best fits word for word, so it is left out.
  const busy = best.length + wide.length + due.length > TOP_ACTIONS_MIN;
  const top = !busy ? [] : [...best, ...wide.filter(r => r.fit === "High" || r.fit === "Medium"), ...due]
    .filter((r, k, a) => r.dueAt && a.findIndex(x => x.noticeId === r.noticeId) === k).sort(bySoonest).slice(0, 3);
  const early = i.watches
    .map(w => ({ ...w, opens: dayOf(w.nextWindow) ?? "" }))
    .filter(w => w.opens && Date.parse(`${w.opens}T12:00:00Z`) >= now - DAY && Date.parse(`${w.opens}T12:00:00Z`) <= now + EARLY_DAYS * DAY)
    .sort((a, b) => a.opens.localeCompare(b.opens)).slice(0, 10);
  return { top, best, wide, due, early, monday: i.today.getUTCDay() === 1 };
}

export const isEmpty = (p: EmailPlan) => !p.best.length && !p.wide.length && !p.due.length && !p.early.length;

// ------------------------------------------------------------- rendering

// Patch C: imported text (the Scout's organization names, a notice's own
// wording) can carry em dashes; none reaches the email (a For Granted house rule).
const dashless = (s: string) => s.replace(/\s*[\u2014\u2015]\s*/g, ", ").replace(/\s+\u2013\s+/g, ", ").replace(/\u2013/g, "-");
export const esc = (s: string) => dashless(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (u: string | null) => { try { const x = new URL(u ?? ""); return x.protocol === "https:" || x.protocol === "http:" ? x.href : null; } catch { return null; } };
const longDate = (d: Date) => d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/New_York" });
export function dueLine(r: Pick<EmailRow, "dueAt" | "dueDateOnly">, today: Date): string {
  if (!r.dueAt) return "No due date stated";
  const d = new Date(r.dueAt);
  // Calendar days in Eastern time: due tomorrow at noon is "tomorrow", not "in 2 days".
  // A date with no time is stored as midnight UTC of that day: read it in UTC.
  const tz = r.dueDateOnly ? "UTC" : "America/New_York";
  const etDay = (x: Date, zone: string) => Date.parse(`${x.toLocaleDateString("en-CA", { timeZone: zone })}T00:00:00Z`);
  const days = Math.round((etDay(d, tz) - etDay(today, "America/New_York")) / DAY);
  const when = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz })
    + (r.dueDateOnly ? "" : `, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })} ET`);
  return `Due ${when} (${days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`})`;
}
const ACTION_LINE: Record<string, string> = {
  bid: "Decide whether to bid", lean_bid: "Read the scope, then bid or pass at the Q&A stage", answer: "Answer the RFI",
  watch: "Watch for the solicitation", watch_gate_plan: "Watch, and open the gate before it lands",
};
export const actionLine = (a: string) => ACTION_LINE[a] ?? "Take a look";
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

// Patch D9: the For Granted monogram, centered at the top. Hosted on the
// portal (public/forgranted-logo.png, 255x275), sized for retina; the alt
// text stands in when a mail app holds images back.
export function logoHtml(portalUrl: string): string {
  const base = safeUrl(portalUrl);
  if (!base) return "";
  return `<div style="text-align:center;margin:0 0 14px"><img src="${esc(base.replace(/\/$/, ""))}/forgranted-logo.png" width="52" height="56" alt="For Granted" style="display:inline-block;width:52px;height:56px;border:0"/></div>`;
}

// Patch D8: the two votes read at a glance, green up and red down.
export const VOTE_GREEN = "#1e7b3c", VOTE_RED = "#b42318";
const BTN = "display:inline-block;padding:7px 14px;border-radius:6px;font-size:13px;text-decoration:none;margin:0 8px 6px 0";
function rowHtml(r: EmailRow, i: EmailInput, stretch: boolean): string {
  const url = safeUrl(r.url);
  const buyer = [r.agency, r.contactName ? `Contact: ${r.contactName}${r.contactEmail ? ` (${r.contactEmail})` : ""}` : null].filter(Boolean).join(". ");
  const why = r.rationale ? esc(r.rationale.replace(/\s*\(quotes not found word for word\)$/, "")) : "";
  const quote = r.clientQuote ? `<br/><span style="color:#555">From your profile: &ldquo;${esc(r.clientQuote)}&rdquo;</span>` : "";
  const flags = [
    ...r.checks.slice(0, 3).map(c => `Check: ${esc(c)}`),
    r.statedValue ? `Stated value about ${money(r.statedValue)}` : null,
    r.scoutNote ? esc(r.scoutNote) : null,
  ].filter(Boolean).map(f => `<div style="color:#7a5b00;font-size:12px;margin-top:3px">${f}</div>`).join("");
  const view = i.view ? i.view(r.noticeId) : null;
  const portal = portalOf(url);
  // Patch D5: the title goes to the RFP itself (the agency's own notice);
  // our overview page is its own button. Four buttons under the reason.
  const titleHref = url ?? view;
  const sourceNote = url ? [portal.site ? `Source: ${esc(portal.site)}` : null,
    portal.loginNote && portal.platform !== "SAM.gov" ? `${esc(portal.platform ?? "The site")} needs a free vendor account for the documents` : null].filter(Boolean).join(". ") : "";
  return `<tr><td style="padding:12px 0;border-top:1px solid #e6e6e6">
    <div style="font-size:15px;font-weight:600">${titleHref ? `<a href="${esc(titleHref)}" style="color:#1f4d2e">${esc(r.title)}</a>` : esc(r.title)}${stretch ? ` <span style="font-size:11px;color:#777;font-weight:400">(stretch)</span>` : ""}</div>
    <div style="font-size:13px;color:#333;margin-top:2px">${esc(buyer)}</div>
    <div style="font-size:13px;margin-top:2px"><b>${esc(dueLine(r, i.today))}</b>${r.solicitation ? ` · ${esc(r.solicitation)}` : ""}${r.fit ? ` · Fit ${esc(r.fit)}` : ""}</div>
    ${why ? `<div style="font-size:13px;margin-top:6px">${why}${quote}</div>` : ""}
    ${flags}
    <div style="margin-top:9px">
      ${url ? `<a href="${esc(url)}" style="${BTN};background:#1f4d2e;color:#fff">Open the RFP source</a>` : ""}
      ${view ? `<a href="${esc(view)}" style="${BTN};background:#e3ece5;color:#1f4d2e">For Granted overview</a>` : ""}
      ${r.clientTriage === "worth_a_look"
        ? `<a href="${esc(i.link(r.noticeId, "worth_a_look"))}" style="${BTN};background:${VOTE_GREEN};color:#fff">&#10003; &#128077; You marked this worth a look</a>
      <a href="${esc(i.link(r.noticeId, "not_for_us"))}" style="${BTN};background:#fff;border:1px solid #ccc;color:#555">&#128078; Change to Not for us</a>`
        : `<a href="${esc(i.link(r.noticeId, "worth_a_look"))}" style="${BTN};background:${VOTE_GREEN};color:#fff">&#128077; Worth a look</a>
      <a href="${esc(i.link(r.noticeId, "not_for_us"))}" style="${BTN};background:${VOTE_RED};color:#fff">&#128078; Not for us</a>`}
    </div>
    ${sourceNote ? `<div style="font-size:12px;color:#666;margin-top:4px">${sourceNote}.</div>` : ""}
  </td></tr>`;
}
const section = (title: string, sub: string, body: string) => body ? `
  <h2 style="font-size:17px;margin:26px 0 2px">${title}</h2><p style="margin:0 0 4px;color:#666;font-size:13px">${sub}</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${body}</table>` : "";

export function renderEmail(i: EmailInput, plan: EmailPlan): RenderedEmail {
  // Patch D4: SAM's capitals and back-to-front agency names read normally.
  const readable = (r: EmailRow): EmailRow => ({ ...r, title: displayTitle(r.title), agency: displayAgency(r.agency) });
  const p: EmailPlan = { ...plan, top: plan.top.map(readable), best: plan.best.map(readable), wide: plan.wide.map(readable), due: plan.due.map(readable) };
  const date = longDate(i.today);
  const counts = { best: p.best.length, wide: p.wide.length, due: p.due.length, early: p.early.length };
  const subject = `RFPs for ${i.client}, ${date}: ${counts.best} best fit${counts.best === 1 ? "" : "s"}, ${counts.wide} on the wide net`;
  const top = p.top.map(r => `<li style="margin-bottom:6px"><b>${esc(r.agency ?? r.title)}</b>: ${esc(actionLine(r.action))}. ${esc(dueLine(r, i.today))}.<br/><span style="color:#555;font-size:13px">${esc(r.title)}</span></li>`).join("");
  const early = p.early.map(w => `<tr><td style="padding:8px 0;border-top:1px solid #e6e6e6;font-size:13px"><b>${esc(w.org)}</b>${w.item ? `: ${esc(w.item)}` : ""}<br/>Window expected around ${esc(w.opens)}${safeUrl(w.monitorUrl) ? ` · <a href="${esc(safeUrl(w.monitorUrl)!)}" style="color:#1f4d2e">where it will post</a>` : ""}</td></tr>`).join("");
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#fafaf7">
<div style="max-width:640px;margin:0 auto;padding:24px 20px;font-family:Helvetica,Arial,sans-serif;color:#1d1d1d">
  ${logoHtml(i.portalUrl)}
  <p style="font-size:12px;color:#777;margin:0">For Granted RFP Engine${p.monday ? " · Monday edition, including the weekend" : ""}</p>
  <h1 style="font-size:21px;margin:6px 0 4px">Government RFPs for ${esc(i.client)}</h1>
  <p style="margin:0;color:#555;font-size:14px">${esc(date)}. Each title opens the RFP itself. <b>For Granted overview</b> gives the details, the documents and the buyer in one place. Tap <b>Worth a look</b> or <b>Not for us</b> on any row: we see every vote and use it to tune your search.</p>
  ${top ? `<h2 style="font-size:17px;margin:22px 0 6px">Top actions</h2><ol style="padding-left:20px;margin:0;font-size:14px">${top}</ol>` : ""}
  ${section("Best fits", "Pass every rule we can check and fit what you sell.", p.best.map(r => rowHtml(r, i, false)).join(""))}
  ${section("Wide net", "Stretches you asked to see: partial fits, smaller or unstated budgets, or a gate to check.", p.wide.map(r => rowHtml(r, i, true)).join(""))}
  ${section("Due within 14 days", "Already sent to you, still open.", p.due.map(r => rowHtml(r, i, false)).join(""))}
  ${section("Early warning", "Contracts likely to come up for bid in the next 60 days, from seven months of watching.", early)}
  <p style="margin-top:28px;font-size:13px;color:#444"><a href="${esc(i.portalUrl)}" style="color:#1f4d2e;font-weight:600">Log into the For Granted Portal</a> to see more detail, every result and your RFP settings.</p>
  <p style="margin-top:8px;font-size:12px;color:#777">Sent by For Granted. Reply to this email with anything we should know, or to change who receives it.</p>
</div></body></html>`;
  const textRow = (r: EmailRow) => `- ${r.title}${r.agency ? ` (${r.agency})` : ""}\n  ${dueLine(r, i.today)}${r.url ? `\n  Open the RFP source: ${r.url}` : ""}${i.view ? `\n  For Granted overview: ${i.view(r.noticeId)}` : ""}${r.rationale ? `\n  ${r.rationale}` : ""}\n  👍 Worth a look: ${i.link(r.noticeId, "worth_a_look")}\n  👎 Not for us: ${i.link(r.noticeId, "not_for_us")}`;
  const text = [
    `Government RFPs for ${i.client}, ${date}`,
    p.top.length ? `TOP ACTIONS\n${p.top.map((r, k) => `${k + 1}. ${r.agency ?? r.title}: ${actionLine(r.action)}. ${dueLine(r, i.today)}.`).join("\n")}` : "",
    p.best.length ? `BEST FITS\n${p.best.map(textRow).join("\n")}` : "",
    p.wide.length ? `WIDE NET (stretches)\n${p.wide.map(textRow).join("\n")}` : "",
    p.due.length ? `DUE WITHIN 14 DAYS\n${p.due.map(textRow).join("\n")}` : "",
    p.early.length ? `EARLY WARNING\n${p.early.map(w => `- ${w.org}${w.item ? `: ${w.item}` : ""}, around ${w.opens}`).join("\n")}` : "",
    `Log into the For Granted Portal to see more detail: ${i.portalUrl}`,
  ].filter(Boolean).join("\n\n");
  const noticeIds = [...new Set([...p.best, ...p.wide, ...p.due].map(r => r.noticeId))];
  return { subject, html, text, noticeIds, counts };
}

/**
 * The link a client can open without signing in. SAM's extract gives the
 * workspace address (/workspace/contract/opp/<id>/view), which asks for a
 * login; the public page is /opp/<id>/view.
 */
export function publicNoticeUrl(u: string | null): string | null {
  const s = safeUrl(u);
  if (!s) return null;
  return s.replace(/^https:\/\/sam\.gov\/workspace\/contract\/opp\//, "https://sam.gov/opp/");
}
