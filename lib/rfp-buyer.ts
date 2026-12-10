// Buyer Profiles (patch D3, 10 December 2026): the RFP side's twin of the
// shared funder profile. One shared record per issuing agency, with each fact
// carrying where it came from and when, reviewed before it shows. Pure,
// tested in tests/portal/rfp-buyer.test.ts; the calls are lib/server/rfp-buyer.ts.
//
// The RFP Scout's notes (rfp_watch, kept per client) mix two things:
//   - public facts about a buyer: who holds its creative work and since when,
//     when its contract ends, when it next comes up for bid, where it posts;
//   - the Scout's judgments for one client: "locked", "uphill", "eliminated",
//     relevance scores.
// factsFromWatch takes only the facts, as PROPOSED facts on the shared
// Buyer Profile; the judgments stay where they are, as that client's notes.
// A fact whose window has passed, or that the Scout marked unverified, is
// flagged for the reviewer to recheck.

export type BuyerField = "incumbent" | "incumbent_since" | "next_window" | "contract_end" | "procurement_url";
export const BUYER_FIELDS: BuyerField[] = ["incumbent", "incumbent_since", "next_window", "contract_end", "procurement_url"];
export const BUYER_FIELD_LABEL: Record<BuyerField, string> = {
  incumbent: "Holds the work now", incumbent_since: "Since", next_window: "Next expected bid window",
  contract_end: "Current contract ends", procurement_url: "Where it posts RFPs",
};
export type FactOrigin = "scout" | "engine" | "manual";
export const ORIGIN_LABEL: Record<FactOrigin, string> = { scout: "From the RFP Scout", engine: "From the RFP Engine", manual: "Confirmed by For Granted" };

export interface ProposedFact {
  field: BuyerField; value: string; sourceUrl: string | null; sourceLabel: string | null;
  asOf: string | null; needsCheck: string | null;
}

const STOP = new Set(["the", "of", "and", "inc", "llc", "a"]);

/** A buyer's key: lowercase words, punctuation and filler dropped. "The City of Cleveland, Dept." and "city of cleveland dept" agree. */
export function buyerKey(name: string | null | undefined): string {
  return (name ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").split(" ").filter(w => w && !STOP.has(w)).join(" ").slice(0, 200);
}

/**
 * Does a notice's agency belong to this buyer? The same key, or the agency
 * naming one of the buyer's aliases as whole words ("City of Cleveland,
 * Department of Port Control" names the alias "Department of Port Control").
 * Aliases shorter than two words are not used for containment: "Cleveland"
 * alone would claim every Cleveland agency.
 */
export function matchesBuyer(agency: string | null | undefined, b: { key: string; aliases: string[] }): boolean {
  const k = buyerKey(agency);
  if (!k) return false;
  if (k === b.key) return true;
  return aliasMatch(agency, b) > 0;
}

/**
 * How specifically a notice's agency names one of the buyer's aliases: the
 * alias's word count, or 0. Only aliases a reviewer set count, never the
 * buyer's own name by containment: "City of Cleveland" must not claim the
 * Department of Port Control's notices for itself.
 */
export function aliasMatch(agency: string | null | undefined, b: { aliases: string[] }): number {
  const padded = ` ${buyerKey(agency)} `;
  let best = 0;
  for (const a of b.aliases.map(buyerKey)) {
    const n = a ? a.split(" ").length : 0;
    if (n >= 2 && padded.includes(` ${a} `) && n > best) best = n;
  }
  return best;
}

/** The procurement platform a link lives on, and what a reader needs to know before clicking. */
export function portalOf(url: string | null): { site: string | null; platform: string | null; loginNote: string | null } {
  let host: string | null = null;
  try { host = url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null; } catch { host = null; }
  if (!host) return { site: null, platform: null, loginNote: null };
  const login = (platform: string) => ({ site: host, platform, loginNote: `${platform} needs a free vendor account to see the documents. Register on the solicitation itself, so changes (addenda) reach you.` });
  if (/opengov\.com$/.test(host)) return login("OpenGov");
  if (/bonfirehub\.com$/.test(host)) return login("Bonfire");
  if (/bidnetdirect\.com$/.test(host)) return login("BidNet Direct");
  if (/publicpurchase\.com$/.test(host)) return login("Public Purchase");
  if (/(gob2g|diversitysoftware|dbesystem)\.com$/.test(host)) return login("B2Gnow");
  if (/ionwave\.net$/.test(host)) return login("IonWave");
  if (/bidexpress\.com$/.test(host)) return login("Bid Express");
  if (/workdayspend\.com$/.test(host)) return login("Workday Strategic Sourcing");
  if (/ohiobuys\.ohio\.gov$/.test(host)) return login("OhioBuys");
  if (/(^|\.)sam\.gov$/.test(host)) return { site: host, platform: "SAM.gov", loginNote: "Readable without an account. Bidding needs a SAM.gov registration." };
  return { site: host, platform: null, loginNote: null };
}

/** The first date a window names, as YYYY-MM-DD (a bare year or month counts from its end, so "2028-2029" is not called past too early). */
export function windowDate(text: string | null | undefined): string | null {
  if (!text) return null;
  const full = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (full) return `${full[1]}-${full[2]}-${full[3]}`;
  const ym = /(\d{4})-(\d{2})(?!\d)/.exec(text);
  if (ym) { const end = new Date(Date.UTC(Number(ym[1]), Number(ym[2]), 0)); return end.toISOString().slice(0, 10); }
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const my = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:\d{1,2}\s*[-–]\s*\d{1,2},?\s+)?(\d{4})/i.exec(text);
  if (my) { const m = months.indexOf(my[1]!.toLowerCase()); const end = new Date(Date.UTC(Number(my[2]), m + 1, 0)); return end.toISOString().slice(0, 10); }
  const years = [...text.matchAll(/\b(20\d{2})\b/g)].map(x => Number(x[1]));
  if (years.length) return `${Math.max(...years)}-12-31`;
  return null;
}

/** A contract end date the note states ("contract expiration of 6/30/2029", "ending 30 June 2027"). */
export function contractEnd(text: string): string | null {
  const us = /(?:expir\w*|ends?|ending|through)\D{0,20}(\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(text);
  if (us) return `${us[3]}-${us[1]!.padStart(2, "0")}-${us[2]!.padStart(2, "0")}`;
  return null;
}

/** Strip the Scout's working marks from a note, so what a client reads is plain. */
export function cleanNote(text: string | null | undefined): string | null {
  if (!text) return null;
  const s = text
    .replace(/ADDED \d{4}-\d{2}-\d{2}\s*\([^)]*\)\.?\s*/gi, "")
    .replace(/\s*\|\s*(web search|scan|surfaced|\d{4}-\d{2}-\d{2})[^|]*$/i, "")
    .replace(/\s*\[scan \d+\]/gi, "")
    .replace(/[—–]/g, ",")
    .replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 600) : null;
}

const urlIn = (text: string) => { const m = /(https?:\/\/[^\s|)]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s|)]*)/i.exec(text); if (!m) return null; const u = m[1]!; return u.startsWith("http") ? u : `https://${u}`; };
const searchedOn = (text: string) => /web search (\d{4}-\d{2}-\d{2})/i.exec(text)?.[1] ?? null;

/**
 * A Scout note's org often carries the contract too ("Ohio Lottery
 * Commission — Statewide Marketing Services"). The buyer is the part before
 * the dash; the rest names the work, kept with the fact.
 */
export function splitOrg(org: string): { buyer: string; work: string | null } {
  const s = org.replace(/\s+/g, " ").trim();
  const m = /^(.+?)\s+(?:[—–]|-|,)\s+(.+)$/.exec(s);
  if (m && m[1]!.trim().length >= 4) return { buyer: m[1]!.trim(), work: m[2]!.trim() };
  return { buyer: s, work: null };
}

/**
 * A window worth showing as a fact: it names a date or a year, and is not the
 * Scout's advice ("N/A, pursue as a direct approach", "quarterly check
 * recommended"). Its working marks are removed.
 */
export function windowFact(text: string | null | undefined): string | null {
  if (!text || !windowDate(text)) return null;
  if (/^\s*(n\/a|unknown|irregular|plausibly)/i.test(text)) return null;
  const v = (cleanNote(text) ?? "").replace(/\s*\((?:revised[^)]*|[^)]*scan \d+[^)]*)\)/gi, "").replace(/\b(NEAR-TERM|OVERDUE|NOW)\b/g, w => w.toLowerCase()).trim();
  return v ? v.slice(0, 160) : null;
}

export interface WatchIn { kind: string; org: string; item: string | null; next_window: string | null; monitor_url: string | null; notes: string | null; raw: Record<string, unknown> | null; imported_at?: string | null }

/**
 * The facts a Scout note holds, as proposed Buyer Profile facts. Judgments are
 * never carried: only who holds the work, since when, when the contract ends,
 * when it next comes up, and where the buyer posts. Each fact is flagged for
 * a recheck when its window has passed or the note says it is unverified.
 */
export function factsFromWatch(w: WatchIn, today: string): { buyer: string; facts: ProposedFact[] } {
  const rawText = [w.notes, ...Object.values(w.raw ?? {}).filter(v => typeof v === "string")].filter(Boolean).join(" | ") as string;
  const sourceUrl = (w.monitor_url && /^https?:\/\//.test(w.monitor_url) ? w.monitor_url : null) ?? urlIn(rawText);
  const asOf = searchedOn(rawText) ?? (typeof w.raw?.added === "string" ? (w.raw.added as string).slice(0, 10) : null);
  const unverified = /unverified|unconfirmed|verify at|recency/i.test(rawText) ? "The Scout marked this unverified; check it on the buyer's own site." : null;
  const facts: ProposedFact[] = [];
  const add = (field: BuyerField, value: string | null, extra?: string | null) => {
    const v = (value ?? "").replace(/[—–]/g, ",").replace(/\s+/g, " ").trim();
    if (!v) return;
    facts.push({ field, value: v.slice(0, 300), sourceUrl, sourceLabel: "RFP Scout notes", asOf, needsCheck: extra ?? unverified });
  };
  if (w.kind === "agency_of_record") {
    add("incumbent", w.item);
    const since = /since\s+(.+)/i.exec(w.next_window ?? "")?.[1] ?? null;
    add("incumbent_since", since);
  } else if (w.kind === "cycle") {
    const d = windowDate(w.next_window);
    const win = windowFact(w.next_window);
    const work = splitOrg(w.org).work;
    if (win) add("next_window", work ? `${win} (${work})` : win, d && d < today ? "This window has passed; check whether it was re-bid, renewed or moved." : null);
    const end = contractEnd(`${w.next_window ?? ""} ${rawText}`);
    if (end) add("contract_end", end, end < today ? "This end date has passed; check the current contract." : null);
  }
  if (w.monitor_url && /^https?:\/\//.test(w.monitor_url)) add("procurement_url", w.monitor_url);
  return { buyer: splitOrg(w.org).buyer.replace(/[—–]/g, ",").slice(0, 200), facts };
}

/** How one approved fact is credited on a page: "From the RFP Scout, May 2026". */
export function creditLine(origin: FactOrigin, asOf: string | null): string {
  const when = asOf && /^\d{4}-\d{2}/.test(asOf) ? new Date(`${asOf.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : null;
  return `${ORIGIN_LABEL[origin]}${when ? `, ${when}` : ""}`;
}
