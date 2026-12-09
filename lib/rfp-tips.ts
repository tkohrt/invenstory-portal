// RFP tips (patch C of the Underdogs sprint, 5 December 2026): what For
// Granted's registrations and watched RFP pages produce, turned into rows of
// the shared RFP index that every client's scan reads.
//
// Pure (tests/portal/rfp-tips.test.ts). The model call that reads an email or
// a page into tips is lib/server/rfp-tips.ts; the prompt and the strict
// reading of its reply are lib/rfp-tip-prompt.ts.
//
// The principle, from the sprint plan (section 7.1): an aggregator is a tip
// traced to the issuer, never a scored fact; an agency's own posting, or the
// procurement platform it posts on, is the record. So a tip's evidence tier is
// set by where it came from as well as where its link points: alert mail
// wraps links in tracking redirects, so the link's host alone cannot say.
import { createHash } from "node:crypto";
import type { Tier } from "./rfp-rubric";

/** The rfp_source row every tip is filed under (0108). */
export const TIPS_SOURCE_KEY = "fg_signals";

/**
 * Sites that repost other people's notices. A tip from or pointing at one is
 * a lead to trace (T2): never scored, never shown. The RFP Scout's list, less
 * BidNet Direct, where Ohio's purchasing group members post their own bids
 * (For Granted's BidNet registration is the Ohio group's).
 */
const AGGREGATORS = /(^|\.)(rfpmart|rfpalooza|findrfp|rfpdb|instantmarkets|highergov|samsearch|govtribe|govspend|demandstar|govdirections|govcb|cleat|bidbanana|thebidlab|odwyerpr|everything-pr|govly|govsignals|starbridge|rfpschoolwatch|publicbidsearch|stateandfederalbids|bidprime|deltek|onvia|periscopeholdings|mygovwatch|bidsync|ohiobids)\.(com|ai|co|net|org|io)$/i;

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}
export const aggregatorHost = (host: string | null) => !!host && AGGREGATORS.test(host);

/**
 * T1 unless the source or the tip's link is an aggregator. `sourceHost` is the
 * watched page's host or the sender's mail domain.
 */
export function tipTier(sourceHost: string | null, tipUrl: string | null): Tier {
  return aggregatorHost(sourceHost) || aggregatorHost(hostOf(tipUrl)) ? "T2" : "T1";
}

/**
 * Mail about the account, not about a solicitation: verification codes,
 * password resets, welcome and confirmation messages. Recorded, never read by
 * the model. Read from the subject line, which is where these say what they are.
 */
const ACCOUNT_SUBJECT = /\b(verif(y|ication)|one[- ]time (code|pass)|security code|access code|passcode|password|confirm (your )?(e-?mail|account|subscription|registration)|activate|activation|welcome|registration (received|submitted|complete|confirmation)|account (created|activated|approved|update)|sign[- ]?in|log[- ]?in|reset|multi[- ]factor|mfa|unsubscribe(d)?|subscription (changes|confirmed))\b/i;
export function isAccountMail(subject: string | null | undefined): boolean {
  return ACCOUNT_SUBJECT.test(subject ?? "");
}

const SOLICITATION = /\b(rfps?|rfqs?|rfis?|itbs?|ifbs?|rfqual|request for (proposals?|quotes?|quotations?|qualifications?|information|bids?)|invitation (to|for) bids?|solicitations?|bids?\b|bid opportunit|proposals? (due|deadline)|sealed (bids?|proposals?)|procurement opportunit|sources sought|opportunit(y|ies) (posted|published|available))/i;
/** The cheap gate before the model: does this read like solicitations at all? */
export function looksLikeSolicitation(text: string | null | undefined): boolean {
  return SOLICITATION.test(text ?? "");
}

/** No em or en dash survives into anything a client may read (a For Granted house rule). */
export function noDashes(s: string): string {
  return s.replace(/\s*[—―]\s*/g, ", ").replace(/\s+–\s+/g, ", ").replace(/–/g, "-").replace(/,\s*,/g, ",").trim();
}

/** What the reader returns for one solicitation. */
export interface Tip {
  title: string;
  agency: string | null;
  number: string | null;
  kind: "rfp" | "rfq" | "itb" | "rfi" | "rfqual" | "other";
  due: string | null;       // "YYYY-MM-DD" or an ISO date-time
  posted: string | null;    // "YYYY-MM-DD"
  url: string | null;
  summary: string | null;
  state: string | null;     // two-letter
}

/** The index's normalized notice type for a tip's kind (0093's list). */
export function noticeTypeOf(kind: Tip["kind"]): string {
  return kind === "rfi" ? "sources_sought" : kind === "other" ? "other" : "solicitation";
}
const KIND_WORD: Record<Tip["kind"], string> = {
  rfp: "Request for Proposals", rfq: "Request for Quotes", itb: "Invitation to Bid", rfi: "Request for Information",
  rfqual: "Request for Qualifications", other: "Solicitation",
};

/**
 * A due date in the index's form. A bare date is that day with no time
 * (stored as midnight UTC, `due_date_only`). A date-time without a zone is
 * read as US Eastern, where every portal For Granted watches posts. Anything
 * unreadable, or more than two years out, is no date.
 */
export function dueOf(raw: string | null, now = new Date()): { at: string; dateOnly: boolean } | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let at: Date;
  let dateOnly = false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { at = new Date(`${s}T00:00:00Z`); dateOnly = true; }
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) at = new Date(`${s}${easternOffset(s)}`);
  else at = new Date(s);
  if (Number.isNaN(at.getTime())) return null;
  const days = (at.getTime() - now.getTime()) / 86_400_000;
  if (days > 730 || days < -400) return null;
  return { at: at.toISOString(), dateOnly };
}
/** US Eastern's offset on a given local date: daylight time from the second Sunday of March to the first Sunday of November. */
function easternOffset(local: string): string {
  const [y, m, d] = local.slice(0, 10).split("-").map(Number);
  const nthSunday = (month: number, n: number) => { const first = new Date(Date.UTC(y, month - 1, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + 7 * (n - 1); };
  const after = (mm: number, dd: number) => m > mm || (m === mm && d >= dd);
  const dst = after(3, nthSunday(3, 2)) && !after(11, nthSunday(11, 1));
  return dst ? "-04:00" : "-05:00";
}

/** Same address, give or take tracking fragments and trailing punctuation: is it really in the text read? */
export function linkInText(url: string, text: string): boolean {
  // A site's home page (a footer link) is not a solicitation's own address.
  try { const u = new URL(url); if ((u.pathname === "/" || u.pathname === "") && !u.search) return false; } catch { return false; }
  const clean = (u: string) => u.replace(/&amp;/g, "&").replace(/[.,;:!?)\]]+$/, "").replace(/\/$/, "");
  const want = clean(url);
  if (want.length < 12) return false;
  return clean(text.replace(/&amp;/g, "&")).includes(want) || text.includes(url);
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface TipContext {
  /** The signal the tip was read from; null for a page web discovery found (patch D). */
  signalId: string | null;
  /** Patch D: how the text reached the portal, when not through a signal ("discovery", "trace"). */
  via?: "discovery" | "trace";
  /** Patch D: For Granted-only provenance kept in raw (the rotation slot, the lead traced). */
  extra?: Record<string, unknown>;
  /** The watched page or sender it came from: shown to For Granted, never to a client. */
  sourceLabel: string;
  /** The watched page's address, or null for mail. A tip with no link of its own points here. */
  sourceUrl: string | null;
  /** The watched page's host or the sender's mail domain. */
  sourceHost: string | null;
  /** The text read: a tip's link must be in it. */
  text: string;
  now?: Date;
}

/**
 * The rows to write into rfp_notice for what one read found. A tip is kept
 * only with a title and a link that is really in the text read (or, from a
 * watched page, the page itself), so nothing a reply invents can reach a
 * client. Its id is stable across reads: the issuer's host with the
 * solicitation number, or the title and due date when there is no number, so
 * the same solicitation seen in tomorrow's alert and on the agency's page is
 * one row.
 */
export type TipRow = Record<string, unknown> & { notice_id: string };
export function tipRows(tips: Tip[], c: TipContext): TipRow[] {
  const now = c.now ?? new Date();
  const out = new Map<string, TipRow>();
  for (const t of tips) {
    const title = noDashes(t.title).slice(0, 400);
    if (title.length < 4) continue;
    const url = t.url && /^https?:\/\//i.test(t.url) && linkInText(t.url, c.text) ? t.url.slice(0, 1000) : c.sourceUrl;
    if (!url) continue;
    const due = dueOf(t.due, now);
    if (due && Date.parse(due.at) < now.getTime() - 86_400_000) continue; // already closed
    const agency = t.agency ? noDashes(t.agency).slice(0, 300) : null;
    const issuer = hostOf(url) ?? c.sourceHost ?? "unknown";
    const number = t.number ? t.number.replace(/\s+/g, " ").trim().slice(0, 120) : null;
    const id = number ? `${issuer}|${key(number)}` : `${issuer}|${key(title)}|${due?.at.slice(0, 10) ?? ""}`;
    const summary = t.summary ? noDashes(t.summary).slice(0, 1500) : null;
    const description = [KIND_WORD[t.kind], agency ? `Issued by ${agency}.` : "", summary ?? ""].filter(Boolean).join("\n");
    const state = t.state && /^[A-Za-z]{2}$/.test(t.state) ? t.state.toUpperCase() : null;
    const posted = t.posted && /^\d{4}-\d{2}-\d{2}$/.test(t.posted) ? `${t.posted}T00:00:00Z` : null;
    out.set(id, {
      notice_id: `tip:${sha(id).slice(0, 32)}`,
      solicitation_number: number,
      title, agency,
      notice_type: noticeTypeOf(t.kind),
      notice_type_raw: KIND_WORD[t.kind],
      naics: [],
      posted_at: posted,
      due_at: due?.at ?? null,
      due_date_only: due?.dateOnly ?? false,
      place_of_performance: state ? { state } : null,
      description,
      description_url: url,
      evidence_tier: tipTier(c.sourceHost, url),
      raw: { signal_id: c.signalId, from: c.sourceLabel.slice(0, 200), source_url: c.sourceUrl, issuer, ...(c.via ? { via: c.via } : {}), ...(c.extra ?? {}) },
      content_hash: sha([title, agency ?? "", number ?? "", due?.at ?? "", url, summary ?? "", t.kind].join("\n")),
      last_seen: now.toISOString(),
      status: "active",
      closed_at: null,
    });
  }
  return [...out.values()];
}

/** Keywords and codes as the candidate pull reads them (0105), for the tips' own pull. */
export function matchesProfile(n: { title: string; description: string | null; naics: string[] | null }, p: { naics: string[]; keywords: string[] }): boolean {
  if ((n.naics ?? []).some(c => p.naics.includes(c))) return true;
  const hay = `${n.title}\n${n.description ?? ""}`.toLowerCase();
  return p.keywords.some(k => { const w = k.trim().toLowerCase(); return w.length >= 3 && hay.includes(w); });
}
