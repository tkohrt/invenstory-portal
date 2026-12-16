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
  /** Patch D19: the fit this RFP carried in the client's last email that showed it; null or absent when it never appeared. */
  shownFit?: string | null;
}
export interface EmailWatch { org: string; item: string | null; nextWindow: string | null; monitorUrl: string | null }
export interface EmailInput {
  client: string; today: Date; lastSentAt: string | null;
  rows: EmailRow[]; watches: EmailWatch[];
  link: (noticeId: string, verdict: "worth_a_look" | "not_for_us") => string;
  /** Patch D3: the private RFP page for one notice (no sign-in). Absent in older callers: the title then links to the agency. */
  view?: (noticeId: string) => string;
  portalUrl: string;
  /** Patch D11: open notices set aside by the rules before any fit was judged (outside the area, wrong kind of work). */
  alsoReviewed?: number;
  /** Patch D19: true when earlier editions to this audience are on record, so `shownFit` can be trusted to mean "seen before". */
  hasShown?: boolean;
}
// Patch D11 (Shane, 11 December): every email carries everything open that
// was judged, by fit: Best fits (High, top picks first in gold), Medium fits,
// Low fits (compact). No Top actions and no "Due within 14 days" section; a
// yellow tag marks due within 14 days, light blue within 30, green "New"
// what arrived since this audience's last edition.
export interface EmailPlan {
  best: EmailRow[]; medium: EmailRow[]; low: EmailRow[]; lowMore: number;
  topIds: string[]; newIds: string[]; alsoReviewed: number;
  /** Patch D19: rated higher now than in the client's last email that showed it. */
  movedIds: string[];
  early: (EmailWatch & { opens: string })[];
  monday: boolean;
}
export interface RenderedEmail { subject: string; html: string; text: string; noticeIds: string[]; counts: Record<string, number>;
  /** Patch D19: the fit each shown notice carried in this edition, kept with it so the next one can tell what moved. */
  fits: Record<string, string> }

export const EARLY_DAYS = 60, MAX_PER_SECTION = 60, MAX_LOW = 15, MAX_TOP = 3, TOP_MIN_DAYS = 5;
export const TAG_YELLOW_DAYS = 14, TAG_BLUE_DAYS = 30;
const DAY = 86_400_000;

const dueMs = (r: EmailRow) => r.dueAt ? Date.parse(r.dueAt) : Number.POSITIVE_INFINITY;
const bySoonest = (a: EmailRow, b: EmailRow) => dueMs(a) - dueMs(b) || a.title.localeCompare(b.title);
const dayOf = (v: string | null) => { const m = v ? /(\d{4})-(\d{2})-(\d{2})/.exec(v) : null; return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

/**
 * A top pick: High fit, nothing left to check (no unconfirmed registration,
 * set-aside or possible deal-breaker), and at least five days to respond.
 * At most three, soonest first, so gold stays rare enough to mean something.
 */
export function isTopCandidate(r: EmailRow, today: Date): boolean {
  const d = daysUntil(r, today);
  return r.fit === "High" && r.checks.length === 0 && d !== null && d >= TOP_MIN_DAYS;
}

// Patch D19 (15 Dec 2026): when Underdogs' capabilities were corrected, an RFP the client had seen as
// a low fit became a best fit, and nothing in the email said so: it was not "New", it just sat higher.
const FIT_RANK: Record<string, number> = { Low: 0, Medium: 1, High: 2 };
/** Rated higher now than when the client last saw it. */
export const movedUp = (shown: string | null | undefined, now: string | null | undefined): boolean =>
  !!shown && !!now && shown in FIT_RANK && now in FIT_RANK && FIT_RANK[now]! > FIT_RANK[shown]!;

/**
 * What each notice was rated in the latest edition that showed it. Editions
 * are given oldest first. One sent before D19 has no `fits` on record; its
 * ids were stored best first, then medium, then low, so the counts say which
 * is which.
 */
export function shownFits(editions: { notice_ids: string[] | null; counts: Record<string, unknown> | null }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of editions) {
    const ids = e.notice_ids ?? [], c = e.counts ?? {};
    const fits = c.fits && typeof c.fits === "object" ? c.fits as Record<string, unknown> : null;
    if (fits) { for (const [id, f] of Object.entries(fits)) if (typeof f === "string" && f in FIT_RANK) out.set(id, f); continue; }
    if (typeof c.best !== "number" || typeof c.medium !== "number") continue;   // an older layout: no fit to read back
    ids.forEach((id, k) => out.set(id, k < (c.best as number) ? "High" : k < (c.best as number) + (c.medium as number) ? "Medium" : "Low"));
  }
  return out;
}

/** What goes in. Empty sections are left out; an edition with nothing in it is not sent. */
export function planEmail(i: EmailInput): EmailPlan {
  const now = i.today.getTime();
  const since = i.lastSentAt ? Date.parse(i.lastSentAt) : Number.NEGATIVE_INFINITY;
  const live = i.rows.filter(r => r.fit && r.url && r.clientTriage !== "not_for_us" && dueMs(r) > now);
  const top = live.filter(r => isTopCandidate(r, i.today)).sort(bySoonest).slice(0, MAX_TOP).map(r => r.noticeId);
  const topSet = new Set(top);
  const best = live.filter(r => r.fit === "High").sort((a, b) => Number(topSet.has(b.noticeId)) - Number(topSet.has(a.noticeId)) || bySoonest(a, b)).slice(0, MAX_PER_SECTION);
  const medium = live.filter(r => r.fit === "Medium").sort(bySoonest).slice(0, MAX_PER_SECTION);
  const lowAll = live.filter(r => r.fit === "Low").sort(bySoonest);
  const early = i.watches
    .map(w => ({ ...w, opens: dayOf(w.nextWindow) ?? "" }))
    .filter(w => w.opens && Date.parse(`${w.opens}T12:00:00Z`) >= now - DAY && Date.parse(`${w.opens}T12:00:00Z`) <= now + EARLY_DAYS * DAY)
    .sort((a, b) => a.opens.localeCompare(b.opens)).slice(0, 10);
  return {
    best, medium, low: lowAll.slice(0, MAX_LOW), lowMore: Math.max(0, lowAll.length - MAX_LOW),
    topIds: top,
    // Patch D19: new to the reader is what arrived since their last email, and also a best or medium
    // fit that was on file before it but never shown to them (it was unjudged then, or below the list).
    // An RFP they have been shown is never New again, even when a newer posting of it arrives: it is Moved up, or untagged.
    newIds: live.filter(r => !r.shownFit && (Date.parse(r.firstSeenAt) > since || (!!i.hasShown && r.fit !== "Low"))).map(r => r.noticeId),
    movedIds: live.filter(r => movedUp(r.shownFit, r.fit)).map(r => r.noticeId),
    alsoReviewed: i.alsoReviewed ?? 0, early, monday: i.today.getUTCDay() === 1,
  };
}

export const isEmpty = (p: EmailPlan) => !p.best.length && !p.medium.length && !p.low.length && !p.early.length;

// ------------------------------------------------------------- rendering

// Patch C: imported text (the Scout's organization names, a notice's own
// wording) can carry em dashes; none reaches the email (a For Granted house rule).
const dashless = (s: string) => s.replace(/\s*[\u2014\u2015]\s*/g, ", ").replace(/\s+\u2013\s+/g, ", ").replace(/\u2013/g, "-");
export const esc = (s: string) => dashless(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (u: string | null) => { try { const x = new URL(u ?? ""); return x.protocol === "https:" || x.protocol === "http:" ? x.href : null; } catch { return null; } };
const longDate = (d: Date) => d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/New_York" });
/** Calendar days until the due date, in Eastern time (a date-only due date read in UTC); null when none is stated. */
export function daysUntil(r: Pick<EmailRow, "dueAt" | "dueDateOnly">, today: Date): number | null {
  if (!r.dueAt) return null;
  const d = new Date(r.dueAt);
  const tz = r.dueDateOnly ? "UTC" : "America/New_York";
  const etDay = (x: Date, zone: string) => Date.parse(`${x.toLocaleDateString("en-CA", { timeZone: zone })}T00:00:00Z`);
  return Math.round((etDay(d, tz) - etDay(today, "America/New_York")) / DAY);
}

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
const PILL = "display:inline-block;border-radius:10px;padding:1px 8px;font-size:12px;font-weight:600;margin-left:6px";
/** Patch D11: yellow within 14 days, light blue within 30; the words carry it too, for color-blind readers and dark mode. */
export function dueTag(r: EmailRow, today: Date): string {
  const d = daysUntil(r, today);
  if (d === null || d >= TAG_BLUE_DAYS) return "";
  const when = d <= 0 ? "Due today" : d === 1 ? "Due tomorrow" : `Due in ${d} days`;
  return d < TAG_YELLOW_DAYS
    ? `<span style="${PILL};background:#fff1b8;color:#6b4e00;border:1px solid #f0d36b">${when}</span>`
    : `<span style="${PILL};background:#e3f0fb;color:#1d4f7a;border:1px solid #b9d6ee">${when}</span>`;
}
const NEW_TAG = `<span style="${PILL};background:#eef4ef;color:#1f4d2e;border:1px solid #cfe1d4">New</span>`;
// Patch D19: violet, apart from the due-date yellow and blue and the green New.
const MOVED_TAG = `<span style="${PILL};background:#f1ecfa;color:#4a2d7a;border:1px solid #d6c8ef">Moved up</span>`;
/** The fit reader writes about "the client"; the client reads "you", with the verb agreeing ("the client sells" becomes "you sell"). */
const IRREGULAR: Record<string, string> = { has: "have", is: "are", was: "were", does: "do", focuses: "focus" };
const plural = (v: string) => IRREGULAR[v] ?? (/(ss|sh|ch|x|z)es$/.test(v) ? v.slice(0, -2) : /[^s]s$/.test(v) && !/(ous|ss|us|is)$/.test(v) ? v.slice(0, -1) : v);
/** Patch D15: a pronoun for the client, later in a sentence that already says "you" ("your offerings, which they have shipped"). */
const THEY: Record<string, string> = { "they have": "you have", "they are": "you are", "they do": "you do", they: "you", their: "your", theirs: "yours", them: "you", themselves: "yourselves" };
const theyToYou = (s: string) => s.replace(/[^.!?]+[.!?]?/g, sentence => {
  const at = sentence.search(/\b[Yy]our?\b/);
  if (at < 0) return sentence;
  return sentence.slice(0, at) + sentence.slice(at).replace(/\b(they have|they are|they do|themselves|theirs|their|them|they)\b/g, m => THEY[m]);
});
const reEsc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Patch D15: the fit reader sometimes names the client ("work Underdogs builds"); the client reads "you". */
const nameToClient = (s: string, name: string) => {
  const n = reEsc(name.trim());
  if (n.length < 3) return s;
  return s
    .replace(new RegExp(`(^|[.!?]\\s+)${n}(?:'s|\u2019s|'|\u2019)(?=\\s)`, "g"), "$1The client's")
    .replace(new RegExp(`\\b${n}(?:'s|\u2019s|'|\u2019)(?=\\s)`, "g"), "the client's")
    .replace(new RegExp(`(^|[.!?]\\s+)${n}\\b`, "g"), "$1The client")
    .replace(new RegExp(`\\b${n}\\b`, "g"), "the client");
};
const toYouCore = (s: string) => s
  .replace(/\b([Tt])he client's\b/g, (_m, t: string) => (t === "T" ? "Your" : "your"))
  .replace(/\b([Tt])he client(\s+(?:\w+ly\s+)?)(\w+)\b/g, (_m, t: string, gap: string, verb: string) => `${t === "T" ? "You" : "you"}${gap}${plural(verb)}`)
  .replace(/\b([Tt])he client\b/g, (_m, t: string) => (t === "T" ? "You" : "you"))
  // A second verb for the same subject: "you sell design and has shipped" reads "and have shipped".
  .replace(/(\b[Yy]ou\b[^.;]{0,160}?\band\s+(?:\w+ly\s+)?)(has|is|was|does)\b/g, (_m, head: string, verb: string) => `${head}${IRREGULAR[verb]}`)
  // Patch D15: "you sell and ships" reads "you sell and ship".
  .replace(/(\b[Yy]ou\s+(?:\w+ly\s+)?\w+\s+and\s+)(\w+s)\b/g, (_m, head: string, verb: string) => `${head}${plural(verb)}`);
/** What the client reads: "the client" and (given its name) the client's own name become "you", and so do the pronouns that follow. */
export const toYou = (s: string, clientName?: string | null) => theyToYou(toYouCore(clientName ? nameToClient(s, clientName) : s));

/**
 * Patch D15: whose vote is it? For Granted votes on its review copies to tune
 * the scan; in what the client receives, "You marked this worth a look" is
 * true only for a vote the client cast. A For Granted "Not for us" still keeps
 * a notice out. `own` is the notices the client itself marked Worth a look.
 */
export function onlyClientVotes<R extends { noticeId: string; clientTriage: string | null }>(rows: R[], own: ReadonlySet<string>): R[] {
  return rows.map(r => r.clientTriage === "worth_a_look" && !own.has(r.noticeId) ? { ...r, clientTriage: null } : r);
}

/** Patch D15: a deadline this far off is more often a filing slip or an open-ended notice than a real response date. */
export const FAR_DUE_DAYS = 180;
/** Patch D15: SAM cuts some titles at 50 characters, mid-word ("...Energy Dominance Fina"); say so with an ellipsis. */
export function cutTitle(raw: string, shown: string): string {
  const bare = raw.replace(/^\s*[A-Z0-9]{1,4}\s*--\s*/, "").trim();
  return bare.length === 50 && /[A-Za-z]$/.test(bare) && !shown.endsWith("\u2026") ? `${shown}\u2026` : shown;
}
const shortDue = (r: EmailRow, today: Date) => {
  if (!r.dueAt) return "No due date stated";
  const tz = r.dueDateOnly ? "UTC" : "America/New_York";
  const d = new Date(r.dueAt);
  // The year only when it is not this year (a far-off date reads "Nov 25, 2027").
  const otherYear = d.toLocaleDateString("en-US", { year: "numeric", timeZone: tz }) !== today.toLocaleDateString("en-US", { year: "numeric", timeZone: "America/New_York" });
  const day = d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(otherYear ? { year: "numeric" } : {}), timeZone: tz });
  // Patch D15: a far-off date is shown as listed, with a nudge to confirm it.
  if ((daysUntil(r, today) ?? 0) > FAR_DUE_DAYS) return `Listed as due ${day} (confirm on the source)`;
  return `Due ${day}${r.dueDateOnly ? "" : `, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })} ET`}`;
};
function votes(r: EmailRow, i: EmailInput, small = false): string {
  const B = small ? `${BTN};padding:5px 10px` : BTN;
  return r.clientTriage === "worth_a_look"
    ? `<a href="${esc(i.link(r.noticeId, "worth_a_look"))}" style="${B};background:${VOTE_GREEN};color:#fff">&#10003; &#128077;${small ? "" : " You marked this worth a look"}</a><a href="${esc(i.link(r.noticeId, "not_for_us"))}" style="${B};background:#fff;border:1px solid #ccc;color:#555">&#128078;${small ? "" : " Change to Not for us"}</a>`
    : `<a href="${esc(i.link(r.noticeId, "worth_a_look"))}" style="${B};background:${VOTE_GREEN};color:#fff">&#128077;${small ? "" : " Worth a look"}</a><a href="${esc(i.link(r.noticeId, "not_for_us"))}" style="${B};background:${VOTE_RED};color:#fff">&#128078;${small ? "" : " Not for us"}</a>`;
}
/** A full card: High and Medium fits. A top pick has a gold border and a "TOP PICK" label. */
function cardHtml(r: EmailRow, i: EmailInput, p: EmailPlan): string {
  const url = safeUrl(r.url);
  const top = p.topIds.includes(r.noticeId);
  const buyer = [r.agency, r.contactName ? `Contact: ${r.contactName}${r.contactEmail ? ` (${r.contactEmail})` : ""}` : null].filter(Boolean).join(". ");
  const why = r.rationale ? esc(toYou(r.rationale.replace(/\s*\(quotes not found word for word\)$/, ""), i.client)) : "";
  const quote = r.clientQuote ? `<div style="margin-top:8px;padding-left:10px;border-left:3px solid #d9e4dc;color:#555;font-style:italic">From your profile: &ldquo;${esc(r.clientQuote)}&rdquo;</div>` : "";
  const flags = [
    ...r.checks.slice(0, 3).map(c => `Check: ${esc(toYou(c, i.client).replace(/ for this client\./, " for you."))}`),
    r.statedValue ? `Stated value about ${money(r.statedValue)}` : null,
    r.scoutNote ? esc(r.scoutNote) : null,
  ].filter(Boolean).map(f => `<div style="color:#7a5b00;font-size:12px;margin-top:3px">${f}</div>`).join("");
  const view = i.view ? i.view(r.noticeId) : null;
  const portal = portalOf(url);
  const titleHref = url ?? view;
  const sourceNote = url ? [portal.site ? `Source: ${esc(portal.site)}` : null,
    portal.loginNote && portal.platform !== "SAM.gov" ? `${esc(portal.platform ?? "The site")} needs a free vendor account for the documents` : null].filter(Boolean).join(". ") : "";
  const box = top ? "border:2px solid #d4a72c;background:#fffaf0" : "border:1px solid #e3e3de;background:#ffffff";
  return `<tr><td style="padding:6px 0"><div style="${box};border-radius:8px;padding:12px 14px">
    ${top ? `<div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:#9a6d00;margin-bottom:3px">&#9733; TOP PICK</div>` : ""}
    <div style="font-size:15px;font-weight:600">${titleHref ? `<a href="${esc(titleHref)}" style="color:#1f4d2e">${esc(r.title)}</a>` : esc(r.title)}</div>
    <div style="font-size:13px;color:#333;margin-top:2px">${esc(buyer)}</div>
    <div style="font-size:13px;margin-top:4px"><b>${esc(shortDue(r, i.today))}</b>${dueTag(r, i.today)}${p.newIds.includes(r.noticeId) ? NEW_TAG : p.movedIds.includes(r.noticeId) ? MOVED_TAG : ""}${r.solicitation ? `<span style="color:#666"> · ${esc(r.solicitation)}</span>` : ""}</div>
    ${why ? `<div style="font-size:13px;margin-top:6px">${why}${quote}</div>` : ""}
    ${flags}
    <div style="margin-top:9px">
      ${url ? `<a href="${esc(url)}" style="${BTN};background:#1f4d2e;color:#fff">Open the RFP source</a>` : ""}
      ${view ? `<a href="${esc(view)}" style="${BTN};background:#e3ece5;color:#1f4d2e">For Granted overview</a>` : ""}
      ${votes(r, i)}
    </div>
    ${sourceNote ? `<div style="font-size:12px;color:#666;margin-top:4px">${sourceNote}.</div>` : ""}
  </div></td></tr>`;
}
/** A compact row: Low fits, with only the two votes. */
function lowHtml(r: EmailRow, i: EmailInput, p: EmailPlan): string {
  const href = safeUrl(r.url) ?? (i.view ? i.view(r.noticeId) : null);
  const why = r.rationale ? esc(toYou(r.rationale.replace(/\s*\(quotes not found word for word\)$/, ""), i.client)) : "";
  return `<tr><td style="padding:9px 0;border-top:1px solid #e6e6e6;font-size:13px;vertical-align:top">
    ${href ? `<a href="${esc(href)}" style="color:#1f4d2e;font-weight:600">${esc(r.title)}</a>` : `<b>${esc(r.title)}</b>`}${dueTag(r, i.today)}${p.newIds.includes(r.noticeId) ? NEW_TAG : p.movedIds.includes(r.noticeId) ? MOVED_TAG : ""}
    <div style="color:#555;margin-top:2px">${esc([r.agency, shortDue(r, i.today)].filter(Boolean).join(" · "))}</div>
    ${why ? `<div style="color:#444;margin-top:2px">${why}</div>` : ""}
  </td><td style="padding:9px 0 9px 8px;border-top:1px solid #e6e6e6;white-space:nowrap;vertical-align:top;text-align:right">${votes(r, i, true)}</td></tr>`;
}
const section = (title: string, sub: string, body: string) => body ? `
  <h2 style="font-size:17px;margin:26px 0 2px">${title}</h2><p style="margin:0 0 4px;color:#666;font-size:13px">${sub}</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${body}</table>` : "";
const legendPill = (bg: string, fg: string, bd: string, t: string) => `<span style="display:inline-block;border-radius:10px;padding:0 7px;font-size:12px;background:${bg};color:${fg};border:1px solid ${bd}">${t}</span>`;

export function renderEmail(i: EmailInput, plan: EmailPlan): RenderedEmail {
  // Patch D4: SAM's capitals and back-to-front agency names read normally.
  const readable = (r: EmailRow): EmailRow => ({ ...r, title: cutTitle(r.title, displayTitle(r.title)), agency: displayAgency(r.agency) });
  const p: EmailPlan = { ...plan, best: plan.best.map(readable), medium: plan.medium.map(readable), low: plan.low.map(readable) };
  const date = longDate(i.today);
  const counts = { best: p.best.length, medium: p.medium.length, low: p.low.length + p.lowMore, top: p.topIds.length, new: p.newIds.length, moved: p.movedIds.length, early: p.early.length };
  const subject = `RFPs for ${i.client}, ${date}: ${counts.best} best fit${counts.best === 1 ? "" : "s"}, ${counts.medium} medium, ${counts.low} low`;
  const early = p.early.map(w => `<tr><td style="padding:8px 0;border-top:1px solid #e6e6e6;font-size:13px"><b>${esc(w.org)}</b>${w.item ? `: ${esc(w.item)}` : ""}<br/>Window expected around ${esc(w.opens)}${safeUrl(w.monitorUrl) ? ` · <a href="${esc(safeUrl(w.monitorUrl)!)}" style="color:#1f4d2e">where it will post</a>` : ""}</td></tr>`).join("");
  const more = p.lowMore ? `<tr><td colspan="2" style="padding:9px 0;border-top:1px solid #e6e6e6;font-size:13px;color:#555">And ${p.lowMore} more low fit${p.lowMore === 1 ? "" : "s"}. <a href="${esc(i.portalUrl)}" style="color:#1f4d2e">See them all in the portal</a>.</td></tr>` : "";
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#fafaf7">
<div style="max-width:640px;margin:0 auto;padding:24px 20px;font-family:Helvetica,Arial,sans-serif;color:#1d1d1d">
  ${logoHtml(i.portalUrl)}
  <p style="font-size:12px;color:#777;margin:0">For Granted RFP Engine${p.monday ? " · Monday edition, including the weekend" : ""}</p>
  <h1 style="font-size:21px;margin:6px 0 4px">RFPs for ${esc(i.client)}</h1>
  <p style="margin:0;color:#555;font-size:14px">${esc(date)}. Everything open that we have reviewed for you, best first. Each title opens the RFP itself; <b>For Granted overview</b> gives the details, the documents and the buyer in one place. Tap <b>Worth a look</b> or <b>Not for us</b> on any row: we see every vote and use it to tune your search.</p>
  <p style="margin:8px 0 0;color:#555;font-size:13px">${legendPill("#fff1b8", "#6b4e00", "#f0d36b", "Yellow")} due within 14 days · ${legendPill("#e3f0fb", "#1d4f7a", "#b9d6ee", "Blue")} due within 30 days · ${legendPill("#eef4ef", "#1f4d2e", "#cfe1d4", "New")} since your last email${p.movedIds.length ? ` · ${legendPill("#f1ecfa", "#4a2d7a", "#d6c8ef", "Moved up")} rated higher than in your last email` : ""}</p>
  ${section("Best fits", "High fit with what you sell. Top picks, outlined in gold, have nothing left to check and time to respond.", p.best.map(r => cardHtml(r, i, p)).join(""))}
  ${section("Medium fits", "Work you sell, in a setting you have not shipped yet, or with a gate to check.", p.medium.map(r => cardHtml(r, i, p)).join(""))}
  ${section("Low fits", "Reviewed and set aside, so you can see the breadth of what we looked at.", p.low.map(r => lowHtml(r, i, p)).join("") + more)}
  ${p.alsoReviewed ? `<div style="font-size:13px;color:#555;background:#f1f1ec;border-radius:8px;padding:10px 12px;margin-top:22px">We also checked <b>${p.alsoReviewed}</b> more open notice${p.alsoReviewed === 1 ? "" : "s"} that did not fit before judging them (outside your area, the wrong kind of work, or below your budget floor). <a href="${esc(i.portalUrl)}" style="color:#1f4d2e">See them in the portal</a>.</div>` : ""}
  ${section("Early warning", "Contracts likely to come up for bid in the next 60 days, from seven months of watching.", early)}
  <p style="margin-top:28px;font-size:13px;color:#444"><a href="${esc(i.portalUrl)}" style="color:#1f4d2e;font-weight:600">Log into the For Granted Portal</a> to see more detail, every result and your RFP settings.</p>
  <p style="margin-top:8px;font-size:12px;color:#777">Sent by For Granted. Reply to this email with anything we should know, or to change who receives it.</p>
</div></body></html>`;
  const d = (r: EmailRow) => { const n = daysUntil(r, i.today); return n !== null && n < TAG_BLUE_DAYS ? ` [${n <= 0 ? "due today" : n === 1 ? "due tomorrow" : `due in ${n} days`}]` : ""; };
  const textCard = (r: EmailRow) => `- ${p.topIds.includes(r.noticeId) ? "TOP PICK: " : ""}${r.title}${r.agency ? ` (${r.agency})` : ""}${p.newIds.includes(r.noticeId) ? " [new]" : p.movedIds.includes(r.noticeId) ? " [moved up]" : ""}\n  ${shortDue(r, i.today)}${d(r)}${r.url ? `\n  Open the RFP source: ${r.url}` : ""}${i.view ? `\n  For Granted overview: ${i.view(r.noticeId)}` : ""}${r.rationale ? `\n  ${toYou(r.rationale, i.client)}` : ""}\n  👍 Worth a look: ${i.link(r.noticeId, "worth_a_look")}\n  👎 Not for us: ${i.link(r.noticeId, "not_for_us")}`;
  const textLow = (r: EmailRow) => `- ${r.title}${r.agency ? ` (${r.agency})` : ""}, ${shortDue(r, i.today)}${d(r)}${r.url ? `\n  ${r.url}` : ""}\n  👍 ${i.link(r.noticeId, "worth_a_look")}\n  👎 ${i.link(r.noticeId, "not_for_us")}`;
  const text = [
    `RFPs for ${i.client}, ${date}`,
    `Everything open that we have reviewed for you, best first.`,
    p.best.length ? `BEST FITS\n${p.best.map(textCard).join("\n")}` : "",
    p.medium.length ? `MEDIUM FITS\n${p.medium.map(textCard).join("\n")}` : "",
    p.low.length ? `LOW FITS\n${p.low.map(textLow).join("\n")}${p.lowMore ? `\nAnd ${p.lowMore} more in the portal.` : ""}` : "",
    p.alsoReviewed ? `We also checked ${p.alsoReviewed} more open notices that did not fit before judging them.` : "",
    p.early.length ? `EARLY WARNING\n${p.early.map(w => `- ${w.org}${w.item ? `: ${w.item}` : ""}, around ${w.opens}`).join("\n")}` : "",
    `Log into the For Granted Portal to see more detail: ${i.portalUrl}`,
  ].filter(Boolean).join("\n\n");
  const noticeIds = [...new Set([...p.best, ...p.medium, ...p.low].map(r => r.noticeId))];
  const fits: Record<string, string> = {};
  for (const r of [...p.best, ...p.medium, ...p.low]) if (r.fit) fits[r.noticeId] = r.fit;
  return { subject, html, text, noticeIds, counts, fits };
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
