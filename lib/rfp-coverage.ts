// The coverage check against the RFP Scout's history (patch D of the Underdogs
// sprint, 9 December 2026). Pure, tested in tests/portal/rfp-coverage.test.ts;
// lib/server/rfp-coverage.ts gathers the inputs and records each check.
//
// The question it answers: of everything the Scout found for this client in
// seven months (rfp_history), would the portal find it today, and if not,
// what is missing? No model call. Each Scout row is put in exactly one class,
// first match wins:
//
//   found       the portal's own index already holds it (a tip, or a notice
//               this client's scans produced): same page, or same solicitation
//   federal     on SAM.gov or Grants.gov, which the nightly loader reads whole
//   watched     its site is an RFP page For Granted watches (switched on)
//   registered  its site is a platform For Granted gets alerts from (an
//               approved RFP sender)
//   lead        it was on an aggregator: reachable through the leads lane
//               (index sweeps and the trace to the issuer), never directly
//   waiting     its site is a source waiting for approval on the Sources tab
//   gap         nothing in the portal reaches its site
//
// The gaps, grouped by site and ranked by how good the Scout thought the
// work was, are the list of sources and registrations still to add.
import { sameSolicitation } from "./rfp-discovery";
import { aggregatorHost } from "./rfp-tips";

export type CoverClass = "found" | "federal" | "watched" | "registered" | "lead" | "waiting" | "gap";
export const COVER_CLASSES: CoverClass[] = ["found", "federal", "watched", "registered", "lead", "waiting", "gap"];
export const COVER_LABEL: Record<CoverClass, string> = {
  found: "Already in the portal", federal: "Federal index", watched: "Watched page", registered: "Registration alerts",
  lead: "Aggregator lead (traced)", waiting: "Source waiting for approval", gap: "Not reached",
};
/** Classes the portal reaches today on its own, without a person turning anything on. */
export const REACHED: CoverClass[] = ["found", "federal", "watched", "registered", "lead"];

export interface HistoryIn { key: string; url: string | null; title: string; org: string | null; deadline: string | null; score: number | null; status: string }
export interface KnownNotice { title: string; url: string | null; number: string | null; due_at: string | null }
export interface CoverageCtx {
  /** Tips and this client's scan results: what the portal has actually seen. */
  known: KnownNotice[];
  /** Hosts of RFP pages For Granted watches, switched on. */
  watchedHosts: string[];
  /** Hosts of sources switched off and waiting (the Scout's, discovery's). */
  waitingHosts: string[];
  /** Mail domains of approved RFP senders (For Granted's registrations). */
  senderDomains: string[];
  today: string;
}
export interface CoverRow { key: string; title: string; org: string | null; site: string | null; score: number | null; open: boolean; cls: CoverClass }

const hostOf = (u: string | null) => { if (!u) return null; try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };
const normUrl = (u: string) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[#?].*$/, "").replace(/\/+$/, "");

/**
 * A site: the registrable part of a host. Two labels (cuyahogacounty.gov),
 * three under a two-letter country or US locality suffix (dublin.oh.us,
 * city.co.uk). A state's whole-government domain is too broad to stand for
 * one buyer, so it keeps the full host (ohiobuys.ohio.gov, not ohio.gov).
 */
const STATE_GOV = /^(ohio|michigan|in|pa|ky|wv|ny|ca|texas|illinois|wisconsin|indiana|state\.[a-z]{2}\.us|[a-z]{2})\.gov$/;
export function siteOf(host: string | null): string | null {
  if (!host) return null;
  const h = host.toLowerCase().replace(/^www\./, "");
  const parts = h.split(".");
  if (parts.length < 2) return h;
  const two = parts.slice(-2).join(".");
  if (STATE_GOV.test(two) && parts.length > 2) return h;
  const three = parts.slice(-3).join(".");
  if (/^(co|org|gov|ac|k12)\.[a-z]{2}$/.test(two) || /\.[a-z]{2}\.us$/.test(`.${two}`) || (parts.at(-1) === "us" && parts.length >= 3)) return three;
  return two;
}

/** Mail domains that send for a platform hosted elsewhere. */
const SENDER_SITE: Record<string, string[]> = {
  "bidnet.com": ["bidnetdirect.com"], "bidnetdirect.com": ["bidnetdirect.com"],
  "gobonfire.com": ["bonfirehub.com"], "bonfirehub.com": ["bonfirehub.com"],
  "diversitysoftware.com": ["gob2g.com"], "gob2g.com": ["gob2g.com"],
  "infotechexpress.com": ["bidexpress.com"], "bidexpress.com": ["bidexpress.com"],
  "opengov.com": ["opengov.com"],
};
export function senderSites(domains: string[]): Set<string> {
  const out = new Set<string>();
  for (const d of domains) {
    const dom = d.toLowerCase().includes("@") ? d.toLowerCase().split("@")[1]! : d.toLowerCase();
    for (const s of SENDER_SITE[siteOf(dom) ?? ""] ?? [siteOf(dom) ?? dom]) out.add(s);
  }
  return out;
}

const titleWords = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(w => w.length >= 4));
const FEDERAL = /(^|\.)(sam\.gov|grants\.gov)$/;

export function coverageOf(history: HistoryIn[], ctx: CoverageCtx): CoverRow[] {
  const knownUrls = new Set(ctx.known.map(k => k.url).filter(Boolean).map(u => normUrl(u!)));
  const watched = new Set(ctx.watchedHosts.map(h => siteOf(h.replace(/^www\./, ""))).filter(Boolean) as string[]);
  const waiting = new Set(ctx.waitingHosts.map(h => siteOf(h.replace(/^www\./, ""))).filter(Boolean) as string[]);
  const senders = senderSites(ctx.senderDomains);
  // An index of the known titles' words, so each Scout row is compared only with notices that share one.
  const byWord = new Map<string, number[]>();
  ctx.known.forEach((k, i) => { for (const w of titleWords(k.title)) { const l = byWord.get(w); if (l) l.push(i); else byWord.set(w, [i]); } });
  const candidates = (title: string) => { const out = new Set<number>(); for (const w of titleWords(title)) for (const i of byWord.get(w) ?? []) out.add(i); return [...out].map(i => ctx.known[i]!); };
  return history.map(h => {
    const host = hostOf(h.url);
    const site = siteOf(host);
    const open = !!h.deadline && h.deadline >= ctx.today;
    const row = (cls: CoverClass): CoverRow => ({ key: h.key, title: h.title, org: h.org, site, score: h.score, open, cls });
    const mine = { title: h.title, number: null, due_at: h.deadline ? `${h.deadline}T17:00:00Z` : null };
    if ((h.url && knownUrls.has(normUrl(h.url))) || candidates(h.title).some(k => sameSolicitation(mine, k))) return row("found");
    if (host && FEDERAL.test(host)) return row("federal");
    if (site && watched.has(site)) return row("watched");
    if (site && senders.has(site)) return row("registered");
    if (host && aggregatorHost(host)) return row("lead");
    if (site && waiting.has(site)) return row("waiting");
    return row("gap");
  });
}

export type Band = "strong" | "fair" | "low";
export const BAND_LABEL: Record<Band, string> = { strong: "Scored 4 or 5", fair: "Scored 3", low: "Scored 2 or less, or unscored" };
export const bandOf = (score: number | null): Band => score !== null && score >= 4 ? "strong" : score === 3 ? "fair" : "low";

export interface SiteLine { site: string; count: number; best: number | null; open: number; titles: string[] }
export interface CoverageSummary {
  total: number;
  /** Rows the portal reaches today, of all rows and of the ones scored 3 or more. */
  reached: number; reachedWorthIt: number; worthIt: number;
  byClass: Record<CoverClass, number>;
  byBand: Record<Band, Record<CoverClass, number>>;
  openNow: { total: number; reached: number };
  gaps: SiteLine[];
  waiting: SiteLine[];
}

function sites(rows: CoverRow[], cls: CoverClass, max: number): SiteLine[] {
  const by = new Map<string, SiteLine>();
  for (const r of rows) {
    if (r.cls !== cls) continue;
    const site = r.site ?? "(no web address)";
    const s = by.get(site) ?? { site, count: 0, best: null, open: 0, titles: [] };
    s.count++; if (r.open) s.open++;
    if (r.score !== null && (s.best === null || r.score > s.best)) s.best = r.score;
    if (s.titles.length < 2) s.titles.push(r.title.slice(0, 120));
    by.set(site, s);
  }
  return [...by.values()].sort((a, b) => (b.best ?? -1) - (a.best ?? -1) || b.count - a.count || a.site.localeCompare(b.site)).slice(0, max);
}

export function summarize(rows: CoverRow[]): CoverageSummary {
  const zero = () => Object.fromEntries(COVER_CLASSES.map(c => [c, 0])) as Record<CoverClass, number>;
  const byClass = zero();
  const byBand: Record<Band, Record<CoverClass, number>> = { strong: zero(), fair: zero(), low: zero() };
  let reached = 0, reachedWorthIt = 0, worthIt = 0, openTotal = 0, openReached = 0;
  for (const r of rows) {
    byClass[r.cls]++; byBand[bandOf(r.score)][r.cls]++;
    const ok = REACHED.includes(r.cls);
    if (ok) reached++;
    if (r.score !== null && r.score >= 3) { worthIt++; if (ok) reachedWorthIt++; }
    if (r.open) { openTotal++; if (ok) openReached++; }
  }
  return {
    total: rows.length, reached, reachedWorthIt, worthIt, byClass, byBand,
    openNow: { total: openTotal, reached: openReached },
    gaps: sites(rows, "gap", 15), waiting: sites(rows, "waiting", 15),
  };
}

/** One line for the case study: "The portal reaches 61 of the 125 the Scout scored 3 or more (49%)." */
export function coverageLine(s: CoverageSummary): string {
  if (!s.total) return "No RFP Scout history is on file for this client.";
  const pct = s.worthIt ? Math.round((100 * s.reachedWorthIt) / s.worthIt) : 0;
  return `The portal reaches ${s.reachedWorthIt} of the ${s.worthIt} solicitations the Scout scored 3 or more (${pct}%), and ${s.reached} of all ${s.total} it logged.`;
}
