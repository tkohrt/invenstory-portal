// RFP web discovery (patch D of the Underdogs sprint, 9 December 2026). Pure,
// tested in tests/portal/rfp-discovery.test.ts; the calls are
// lib/server/rfp-discovery.ts.
//
// The RFP Scout searched the web for new issuers on an 8-week rotation of
// angles: a sector, a geography, a platform, an organization type. Patch D
// keeps that rotation in the database (rfp_rotation, one row per angle per
// client) and searches a few angles each weekday with Claude's web search.
//
// What a search finds is never taken on the model's word:
//   - a solicitation is kept only when its address is a page the search
//     really returned (exact), never a site's home page;
//   - an issuer's own page is then READ, and the same strict tip reader that
//     reads For Granted's registration alerts (patch C) files what the page
//     says, so every fact a client sees comes from the issuer's own words;
//   - a solicitation found only on an aggregator is filed as a T2 lead (never
//     scored, never shown) and goes to the trace pass, which searches for the
//     issuing agency's own page and files that instead (the source-of-truth
//     rule, sprint plan 7.2);
//   - an agency bid board the search turned up is proposed as a watched
//     source, switched off until a person turns it on.
import { untrusted } from "./untrusted";
import { urlKey } from "./web-discovery";
import { aggregatorHost, hostOf, noDashes, type Tip } from "./rfp-tips";
import { STATE_NAME_TO_CODE } from "./us-states";
import type { RfpProfile } from "./rfp-profile";

// ---------------------------------------------------------------- the rotation

export type RotationKind = "sector" | "geography" | "platform" | "org_type" | "index_sweep";
export const ROTATION_KINDS: RotationKind[] = ["sector", "geography", "platform", "org_type", "index_sweep"];
export const ROTATION_KIND_LABEL: Record<RotationKind, string> = {
  sector: "Sector", geography: "Geography", platform: "Platform", org_type: "Organization type", index_sweep: "Index sweep",
};

export interface RotationSlot {
  key: string; position: number; kind: RotationKind; label: string; question: string;
  active: boolean; origin: "profile" | "scout" | "manual";
  last_run_at: string | null; runs: number; kept: number; filed: number; last_note: string | null;
}

/** Most slots one client's weekday run may search (each is one model call and up to three searches, plus page reads). */
export const MAX_SLOTS_PER_DAY = 4;
export const SEARCHES_PER_SLOT = 3;
/** Issuer pages read per slot: each is one more model call (the tip reader). */
export const MAX_PAGES_PER_SLOT = 3;
/** Aggregator leads traced per run, across every client. */
export const MAX_TRACES_PER_RUN = 4;
/** A slot is not searched again within this many hours (a rerun the same day finds the same pages). */
export const SLOT_REST_HOURS = 20;
/** A trace that found nothing is tried once more after this many days; then it rests. */
export const TRACE_RETRY_DAYS = 5;
export const MAX_TRACE_ATTEMPTS = 2;
export const MAX_ROTATION = 16;

const CODE_TO_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(STATE_NAME_TO_CODE).map(([name, code]) => [code, name.replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\bOf\b/, "of")]),
);
export const stateName = (code: string) => CODE_TO_NAME[code.toUpperCase()] ?? code.toUpperCase();

const list = (xs: string[]) => xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
export const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/** What the client sells, for a search question: its top keywords, else its sectors. */
export function servicesPhrase(p: Pick<RfpProfile, "keywords" | "sectors">): string {
  const words = p.keywords.slice(0, 6);
  if (words.length) return list(words);
  return p.sectors.length ? `work for ${list(p.sectors.slice(0, 3))}` : "the services this client offers";
}

/**
 * Where to look, as a phrase: the client's own states, then its neighbours,
 * and the whole country once the national date has come (the region rule in
 * lib/rfp-screen-rules.ts uses the same three fields).
 */
export function placePhrase(p: Pick<RfpProfile, "geoPrimary" | "geoSecondary" | "nationalFrom">, today: string): string {
  const states = [...p.geoPrimary, ...p.geoSecondary].map(stateName);
  const national = !!p.nationalFrom && p.nationalFrom <= today;
  if (national) return states.length ? ` anywhere in the United States, starting with ${list(states.slice(0, 4))}` : " anywhere in the United States";
  return states.length ? ` in ${list(states)}` : "";
}

/**
 * A first rotation built from the client's RFP profile, for a client with
 * none. The RFP Scout's own rotation for a client is loaded as data (origin
 * "scout"), never written here: the repository is public.
 */
export function defaultRotation(p: RfpProfile, today: string): Omit<RotationSlot, "last_run_at" | "runs" | "kept" | "filed" | "last_note">[] {
  const services = servicesPhrase(p);
  const where = placePhrase(p, today);
  const out: Omit<RotationSlot, "last_run_at" | "runs" | "kept" | "filed" | "last_note">[] = [];
  const add = (kind: RotationKind, label: string, question: string) => {
    const key = `${kind}-${slugOf(label)}`;
    if (out.some(s => s.key === key) || out.length >= MAX_ROTATION) return;
    out.push({ key, position: out.length + 1, kind, label: label.slice(0, 120), question: noDashes(question).slice(0, 600), active: true, origin: "profile" });
  };
  for (const sector of p.sectors.slice(0, 3)) {
    add("sector", sector, `Requests for proposals open now from ${sector} buyers for ${services}${where}.`);
  }
  for (const code of p.geoPrimary.slice(0, 3)) {
    add("geography", stateName(code), `Requests for proposals open now from cities, counties, state agencies and public authorities in ${stateName(code)} for ${services}.`);
  }
  if (p.geoSecondary.length) {
    const names = p.geoSecondary.slice(0, 6).map(stateName);
    add("geography", list(names), `Requests for proposals open now from public bodies in ${list(names)} for ${services}.`);
  }
  if (p.nationalFrom) add("geography", "National", `Requests for proposals open now anywhere in the United States for ${services}, from state agencies, cities, public universities and tourism bodies.`);
  add("platform", "Public procurement platforms", `Solicitations for ${services}${where} posted on public procurement platforms such as OpenGov, Bonfire, BidNet Direct, Public Purchase and state e-procurement portals.`);
  add("org_type", "Transit, airports and ports", `Requests for proposals for ${services}${where} from transit authorities, airport authorities and port authorities.`);
  add("org_type", "Universities, libraries and development bodies", `Requests for proposals for ${services}${where} from public universities, library systems, convention and visitors bureaus and economic development organizations.`);
  add("index_sweep", "State and local bid indexes", `State and local bid listings for ${services}${where} on public bid indexes and trackers.`);
  return out;
}

/**
 * The slots to search next: active ones not searched in the last
 * SLOT_REST_HOURS, never-searched first, then the longest rested, then in the
 * rotation's own order. This is the rotation: every slot comes round in turn.
 */
export function nextSlots<T extends Pick<RotationSlot, "key" | "active" | "last_run_at" | "position">>(slots: T[], n: number, now = new Date()): T[] {
  const rested = now.getTime() - SLOT_REST_HOURS * 3_600_000;
  return slots
    .filter(s => s.active && (!s.last_run_at || Date.parse(s.last_run_at) < rested))
    .sort((a, b) => {
      const ta = a.last_run_at ? Date.parse(a.last_run_at) : -Infinity, tb = b.last_run_at ? Date.parse(b.last_run_at) : -Infinity;
      return ta !== tb ? ta - tb : a.position - b.position;
    })
    .slice(0, Math.max(0, Math.min(n, MAX_SLOTS_PER_DAY)));
}

/** A slot as For Granted edits it on the client's admin page. */
export function cleanSlot(input: Record<string, unknown>): { ok: true; slot: Pick<RotationSlot, "kind" | "label" | "question" | "active"> } | { ok: false; error: string } {
  const kind = String(input.kind ?? "") as RotationKind;
  if (!ROTATION_KINDS.includes(kind)) return { ok: false, error: "Choose what kind of angle this is." };
  const label = String(input.label ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const question = noDashes(String(input.question ?? "").replace(/\s+/g, " ").trim()).slice(0, 600);
  if (label.length < 2) return { ok: false, error: "Give the angle a short name." };
  if (question.length < 20) return { ok: false, error: "Write the search question in a sentence (at least 20 characters)." };
  return { ok: true, slot: { kind, label, question, active: input.active !== false } };
}

// ---------------------------------------------------------------- the search

export const DISCOVER_RFP_SYSTEM = `You look for open government solicitations for For Granted, which watches public procurement on behalf of its clients.

Search the web for the question you are given and list the solicitations you find. Rules, in order of importance:
1. Only list a solicitation whose page appears in your search results, and give that page's exact URL. Never construct, guess, shorten or complete a URL.
2. It must be open for response now or announced as opening soon: requests for proposals, quotes or qualifications, invitations to bid, requests for information, sources sought. Leave out awards, bid results, cancellations, job postings and grants offered to applicants.
3. Prefer the issuing agency's own page or the procurement platform it posts on. You may list a page on a bid aggregator or tracker when it is all you found; say who the issuing agency is.
4. Copy facts from the results. Do not invent a due date, number or agency; use null when unsure.
5. "board_url": when your results include the issuing agency's own bids or procurement page (the list of all its solicitations), give that page's exact URL; else null.
6. At most 10 solicitations. Fewer real ones beat more doubtful ones. No em dashes.

Return ONLY this JSON, no other text:
{"solicitations":[{"title":"...","agency":"..."|null,"number":"..."|null,"kind":"rfp"|"rfq"|"itb"|"rfi"|"rfqual"|"other","due":"YYYY-MM-DD"|null,"state":"OH"|null,"url":"https://...","board_url":"https://..."|null,"summary":"..."|null}]}`;

/** What the model is told about the client: what it sells and where, nothing private. */
export function discoveryFacts(p: RfpProfile, today: string): string[] {
  return [
    p.capabilities ? `What the client offers: ${p.capabilities.replace(/\s+/g, " ").slice(0, 700)}` : null,
    p.keywords.length ? `Its kinds of work: ${p.keywords.slice(0, 15).join(", ")}` : null,
    p.sectors.length ? `Buyers it serves best: ${p.sectors.slice(0, 8).join(", ")}` : null,
    placePhrase(p, today) ? `Where: ${placePhrase(p, today).trim()}` : null,
    p.negativeKeywords.length ? `Not wanted: ${p.negativeKeywords.slice(0, 10).join(", ")}` : null,
  ].filter(Boolean) as string[];
}

export function discoverRfpUser(question: string, facts: string[], today: string): string {
  return [
    `Today is ${today}.`,
    "The client, as For Granted knows it:",
    untrusted("CLIENT_CONTEXT", facts.join("\n")),
    `Question: ${question}`,
  ].join("\n\n");
}

export interface RfpLead {
  title: string; agency: string | null; number: string | null; kind: Tip["kind"];
  due: string | null; state: string | null; url: string; url_key: string; host: string;
  summary: string | null; board_url: string | null;
}

const KINDS = new Set<Tip["kind"]>(["rfp", "rfq", "itb", "rfi", "rfqual", "other"]);
const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s.toLowerCase() !== "null" ? s.slice(0, max) : null;
};
/** The search's result pages by key, each kept as the search returned it. */
function canonical(sourceUrls: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const u of sourceUrls) { const k = urlKey(u); if (k && !m.has(k)) m.set(k, u.slice(0, 1000)); }
  return m;
}
const isHomePage = (url: string) => { try { const u = new URL(url); return (u.pathname === "/" || u.pathname === "") && !u.search; } catch { return true; } };

/** The reply, read strictly: anything malformed is dropped, never repaired into a fact. */
export function parseRfpLeads(raw: string): Record<string, unknown>[] | null {
  const m = /\{[\s\S]*\}/.exec(raw ?? "");
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { solicitations?: unknown };
    return Array.isArray(o.solicitations) ? o.solicitations.filter(x => x && typeof x === "object").slice(0, 10) as Record<string, unknown>[] : null;
  } catch { return null; }
}

export interface Grounded { issuer: RfpLead[]; aggregator: RfpLead[]; boards: { url: string; label: string }[]; dropped: number }

/**
 * Keep only what the search really returned. A lead's URL must be one of the
 * result pages exactly (no "same site" allowance: an RFP page that does not
 * exist is the failure this stops), and not a site's home page. Past due
 * dates are dropped. The rest is split by whose page it is: the issuer's (or
 * its procurement platform's) or an aggregator's. A bid board is kept only
 * when it too is a returned page on a non-aggregator site.
 */
export function groundRfpLeads(raw: Record<string, unknown>[], sourceUrls: string[], today: string): Grounded {
  const exact = canonical(sourceUrls);
  const out: Grounded = { issuer: [], aggregator: [], boards: [], dropped: 0 };
  const seen = new Set<string>(), boardSeen = new Set<string>();
  for (const r of raw) {
    const said = str(r.url, 1000);
    const key = said ? urlKey(said) : null;
    const title = str(r.title, 400);
    // The page's address as the search returned it, not as the model wrote it.
    const url = key ? exact.get(key) ?? null : null;
    if (!url || !key || !title || isHomePage(url) || seen.has(key)) { out.dropped++; continue; }
    const due = str(r.due, 10);
    const dueOk = due && /^\d{4}-\d{2}-\d{2}$/.test(due) && !Number.isNaN(Date.parse(due)) ? due : null;
    if (dueOk && dueOk < today) { out.dropped++; continue; }
    seen.add(key);
    const host = hostOf(url) ?? "";
    const kind = String(r.kind ?? "").toLowerCase() as Tip["kind"];
    const state = str(r.state, 4);
    const bSaid = str(r.board_url, 1000);
    const bKey = bSaid ? urlKey(bSaid) : null;
    const board = bKey ? exact.get(bKey) ?? null : null;
    const boardOk = board && !isHomePage(board) && !aggregatorHost(hostOf(board)) ? board : null;
    const agency = str(r.agency, 300);
    const lead: RfpLead = {
      title: noDashes(title), agency: agency ? noDashes(agency) : null, number: str(r.number, 120), kind: KINDS.has(kind) ? kind : "other",
      due: dueOk, state: state && /^[A-Za-z]{2}$/.test(state) ? state.toUpperCase() : null, url, url_key: key, host,
      summary: str(r.summary, 600) ? noDashes(str(r.summary, 600)!) : null, board_url: boardOk,
    };
    (aggregatorHost(host) ? out.aggregator : out.issuer).push(lead);
    if (boardOk && !boardSeen.has(bKey!)) { boardSeen.add(bKey!); out.boards.push({ url: boardOk, label: lead.agency ? `${lead.agency} bids` : (hostOf(boardOk) ?? boardOk) }); }
  }
  return out;
}

/** A lead as a Tip, for filing aggregator leads (T2) through the same rows as patch C's tips. */
export function leadAsTip(l: RfpLead): Tip {
  return { title: l.title, agency: l.agency, number: l.number, kind: l.kind, due: l.due, posted: null, url: l.url, summary: l.summary, state: l.state };
}

// ---------------------------------------------------------------- tracing

export const TRACE_SYSTEM = `You trace a government solicitation found on a bid aggregator back to the issuing agency, for For Granted.

Search the web for the issuing agency's OWN page for this solicitation: the agency's website, or the procurement platform the agency itself posts on (OpenGov, Bonfire, BidNet Direct, Public Purchase, a state e-procurement portal). An aggregator, tracker or reposting site does not count.

Rules:
1. Give a URL only if that exact page appears in your search results. Never construct or guess one.
2. It must be the same solicitation: the same buyer and the same work (the same number when one is known).
3. "board_url" is the agency's list of all its solicitations, if your results include it; else null.
4. If you cannot find the agency's own page, say so with nulls.

Return ONLY this JSON, no other text:
{"url":"https://..."|null,"board_url":"https://..."|null,"agency":"..."|null}`;

export interface TraceTarget { title: string; agency: string | null; number: string | null; due_at: string | null; description: string | null; url: string | null }

export function traceUser(t: TraceTarget, today: string): string {
  return [
    `Today is ${today}.`,
    "The solicitation, as the aggregator listed it:",
    untrusted("PROCUREMENT_NOTICE", [
      `Title: ${t.title}`,
      t.agency ? `Agency: ${t.agency}` : null,
      t.number ? `Number: ${t.number}` : null,
      t.due_at ? `Due: ${t.due_at.slice(0, 10)}` : null,
      t.description ? `Listing: ${t.description.slice(0, 800)}` : null,
      t.url ? `Seen at: ${t.url}` : null,
    ].filter(Boolean).join("\n")),
    "Find the issuing agency's own page for it.",
  ].join("\n\n");
}

/** The trace's answer, checked: an exact returned page, not an aggregator, not a home page. */
export function groundTrace(raw: string, sourceUrls: string[]): { url: string | null; board: string | null } {
  const m = /\{[\s\S]*\}/.exec(raw ?? "");
  let o: Record<string, unknown> = {};
  if (m) { try { o = JSON.parse(m[0]) as Record<string, unknown>; } catch { o = {}; } }
  const exact = canonical(sourceUrls);
  const ok = (v: unknown) => {
    const said = str(v, 1000);
    const k = said ? urlKey(said) : null;
    const u = k ? exact.get(k) ?? null : null;
    return u && !isHomePage(u) && !aggregatorHost(hostOf(u)) ? u : null;
  };
  return { url: ok(o.url), board: ok(o.board_url) };
}

const STOP = new Set(["the", "and", "for", "of", "to", "a", "an", "in", "on", "services", "service", "request", "requests", "proposal", "proposals", "rfp", "rfq", "rfi", "bid", "bids", "invitation", "qualifications", "quote", "quotes", "with", "from", "by", "or", "at"]);
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(w => w.length >= 3 && !STOP.has(w)));
const numKey = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** How alike two titles are: shared words over all words (0 to 1). */
export function titleSimilarity(a: string, b: string): number {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared);
}

/**
 * Is the issuer's notice the same solicitation as the aggregator's lead? The
 * same number settles it either way; without one, the titles must mostly
 * agree and the due dates (when both are known) fall within a day.
 */
export function sameSolicitation(
  a: { title: string; number: string | null; due_at: string | null },
  b: { title: string; number: string | null; due_at: string | null },
): boolean {
  const na = numKey(a.number), nb = numKey(b.number);
  if (na.length >= 3 && nb.length >= 3) return na === nb || na.endsWith(nb) || nb.endsWith(na);
  if (a.due_at && b.due_at && Math.abs(Date.parse(a.due_at) - Date.parse(b.due_at)) > 36 * 3_600_000) return false;
  return titleSimilarity(a.title, b.title) >= 0.5;
}

/** Whether an untraced aggregator lead is due a trace now (never traced, or one miss rested long enough). */
export function traceDue(raw: { trace?: { attempts?: number; at?: string; status?: string } } | null, now = new Date()): boolean {
  const t = raw?.trace;
  if (!t) return true;
  if (t.status === "found") return false;
  if ((t.attempts ?? 0) >= MAX_TRACE_ATTEMPTS) return false;
  return !t.at || now.getTime() - Date.parse(t.at) > TRACE_RETRY_DAYS * 86_400_000;
}
