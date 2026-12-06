// The RFP Scout's lessons, written into the screen (patch A of the Underdogs
// sprint, 1 Dec 2026; Rubric v1.2). Pure, tested in
// tests/portal/rfp-screen-rules.test.ts. Called by screenRfp
// (lib/rfp-rubric.ts) before any model call.
//
// Seven months of the Scout's scans (April to November 2026) taught four rules
// a mechanical screen can hold:
//   1. A sponsorship-sales scope is not agency work, unless the vendor makes
//      the deliverable (package design, graphics, strategy, fabrication).
//   2. Selling an agency's ad space or running a concession (GCRTA 2026-136,
//      Transit and Shelter Advertising Sales) is not agency work either.
//   3. Legal-notice and public-notice advertising, billboard leases and
//      advertising-space rental are the biggest noise in government listings.
//   4. "OSU" on a national board may be Oklahoma State (or Oregon State): find
//      the region before scoring.
// Plus the profile's own words to filter out, its geography, its stated-value
// floors and its deal-breakers.
//
// Every rule reads the notice's own text, conservatively: a rule fires only on
// recognisable words. Nothing here names a client.
import { STATES, type DealBreaker, type RfpProfile } from "./rfp-profile";

export interface RuleNotice {
  title: string;
  agency?: string | null;
  description?: string | null;
  notice_type_raw?: string | null;
  /** Two-letter place-of-performance state, when the source gives one. */
  place_state?: string | null;
}

const textOf = (n: RuleNotice) => `${n.title}\n${n.agency ?? ""}\n${n.notice_type_raw ?? ""}\n${n.description ?? ""}`;
const headOf = (n: RuleNotice) => `${n.title}\n${n.agency ?? ""}`;

// --------------------------------------------------------- scope filters

export interface ScopeHit { rule: "legal_notice" | "ad_space" | "sponsorship" | "negative_keyword"; reason: string }

const LEGAL = /\b(legal (notice|advertising|ads?)|public (notice|legal notice)s? (publication|advertising)|publication of (legal|public) notices|newspaper of (general )?(record|circulation))\b/i;
const BILLBOARD = /\b(billboard (lease|leasing|space|site)|lease of (billboard|outdoor advertising)|outdoor advertising (lease|structure|sign permit))\b/i;
const SPACE_RENTAL = /\b(advertising space (rental|lease|for rent)|rental of advertising space|lease of advertising space)\b/i;
// The agency is SELLING advertising or a concession: revenue flows to the agency.
const AD_SALES = /\b((transit|shelter|bus|airport|station|stadium|arena|venue|digital signage|out-?of-?home)( and \w+)? advertising (sales|concession|program management|revenue)|advertising (sales|concession) (program|contract|services|agreement)|sale of advertising|sell(ing)? advertising (space|inventory)|advertising revenue (share|program)|concession(aire)? (for|to sell) advertising)\b/i;
const SPONSOR = /\b(sponsorships? (sales|sales agent|broker|marketing agency|procurement|program management|solicitation services)|naming[- ]rights (sales|consultant|broker|agent|marketing)|corporate (sponsorship|partnership) sales|sell(ing)? sponsorships?|secure (corporate )?sponsors)\b/i;
// The deliverable a creative vendor makes: if the scope asks for it, a
// sponsorship notice may still be agency work.
const PRODUCES = /\b(package design|packaging design|graphic(s| design)|design services|creative (services|direction|development)|brand(ing)? strategy|marketing strategy|campaign (strategy|development|creative)|fabricat(e|ion)|activation design|signage design|video production|content production)\b/i;

/** First scope rule a notice trips, or null. The profile's own words come last. */
export function scopeFilter(n: RuleNotice, negativeKeywords: string[] = []): ScopeHit | null {
  const t = textOf(n), h = headOf(n);
  if (LEGAL.test(h) || (LEGAL.test(t) && !PRODUCES.test(t))) return { rule: "legal_notice", reason: "Legal or public-notice advertising: publishing notices, not agency work." };
  if (BILLBOARD.test(h) || SPACE_RENTAL.test(h) || ((BILLBOARD.test(t) || SPACE_RENTAL.test(t)) && !PRODUCES.test(t))) {
    return { rule: "ad_space", reason: "A billboard lease or advertising-space rental: buying or renting space, not agency work." };
  }
  if (AD_SALES.test(h) || (AD_SALES.test(t) && !PRODUCES.test(t))) {
    return { rule: "ad_space", reason: "The agency is selling its own advertising space or running a concession: a sales contract, not agency work." };
  }
  if (SPONSOR.test(t) && !PRODUCES.test(t)) {
    return { rule: "sponsorship", reason: "A sponsorship-sales scope with nothing for the vendor to make (no design, graphics, strategy or fabrication)." };
  }
  const low = t.toLowerCase();
  for (const k of negativeKeywords) {
    const kk = k.toLowerCase().trim();
    if (kk.length >= 3 && new RegExp(`\\b${kk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(low)) {
      return { rule: "negative_keyword", reason: `Mentions "${k}", one of the client's words to filter out.` };
    }
  }
  return null;
}

// -------------------------------------------------------------- region

export type Region = "primary" | "secondary" | "national" | "outside" | "unknown";
export interface RegionRead { region: Region; state: string | null; ambiguousOsu: boolean; why: string }

const OSU = /\bOSU\b/;
const OSU_OHIO = /\b(Ohio State|Columbus,? (OH|Ohio)|Ohio)\b/i;
const OSU_OK = /\b(Oklahoma|Stillwater)\b/i;
const OSU_OR = /\b(Oregon|Corvallis)\b/i;

/**
 * States named in a notice's title, agency or first lines. Full names ("Ohio"),
 * or ", OH" after a city. Only the opening of the description: further down,
 * a contracting office's or a past client's address is not where the work is.
 */
export function statesNamed(n: RuleNotice): string[] {
  const t = `${n.title}\n${n.agency ?? ""}\n${(n.description ?? "").slice(0, 300)}`;
  const out: string[] = [];
  for (const [code, name] of Object.entries(STATES)) {
    // "Washington" is too often a person or DC; "Ohio State" is a university IN Ohio.
    if (code === "WA" && !/\b(Washington State|State of Washington|, ?WA\b)/.test(t)) continue;
    const byName = new RegExp(`${code === "VA" ? "(?<!West )" : ""}\\b${name}\\b`, "i");
    // ", OH" after a city; codes that are also English words need a ZIP after them.
    const byCode = new RegExp(`[A-Za-z], ${code}\\b${["OK", "OR", "IN", "ME", "HI", "DE", "PA", "MA"].includes(code) ? " \\d{5}" : ""}`);
    if (byName.test(t) || byCode.test(t)) out.push(code);
  }
  return out;
}

/**
 * Where the work is, against the client's geography. "unknown" never filters:
 * a notice with no place stays in. Null when the profile sets no geography.
 */
export function regionOf(n: RuleNotice, p: Pick<RfpProfile, "geoPrimary" | "geoSecondary" | "nationalFrom">, today: Date): RegionRead | null {
  if (!p.geoPrimary.length && !p.geoSecondary.length) return null;
  const nationalOpen = !!p.nationalFrom && today.getTime() >= Date.parse(`${p.nationalFrom}T00:00:00Z`);
  const t = textOf(n);
  let ambiguousOsu = false;
  let state = n.place_state && STATES[n.place_state.toUpperCase()] ? n.place_state.toUpperCase() : null;
  if (!state && OSU.test(t)) {
    if (OSU_OK.test(t)) state = "OK";
    else if (OSU_OR.test(t)) state = "OR";
    else if (OSU_OHIO.test(t)) state = "OH";
    else ambiguousOsu = true;
  }
  const named = state ? [state] : statesNamed(n);
  const place = (s: string): Region => p.geoPrimary.includes(s) ? "primary" : p.geoSecondary.includes(s) ? "secondary" : nationalOpen ? "national" : "outside";
  if (ambiguousOsu) return { region: "unknown", state: null, ambiguousOsu, why: '"OSU" with no state named: it may be Oklahoma State or Oregon State. Check the region before scoring.' };
  if (!named.length) return { region: "unknown", state: null, ambiguousOsu, why: "No place of performance stated." };
  // Several states named: the best of them counts (a multi-state notice that includes home is in range).
  const ranked = named.map(s => ({ s, r: place(s) })).sort((a, b) => RANK[a.r] - RANK[b.r]);
  const best = ranked[0]!;
  const why = best.r === "outside" ? `The work is in ${STATES[best.s]}, outside the client's states${p.nationalFrom ? ` until the national search opens on ${p.nationalFrom}` : ""}.`
    : best.r === "national" ? `The work is in ${STATES[best.s]}: in range through the national search.`
    : `The work is in ${STATES[best.s]}.`;
  return { region: best.r, state: best.s, ambiguousOsu, why };
}
const RANK: Record<Region, number> = { primary: 0, secondary: 1, national: 2, unknown: 3, outside: 4 };

// ------------------------------------------------------------ stated value

const MONEY = /\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?:\.\d{2})?\s*(k|m|mm|million|thousand)?\b(?:\s*[-–to]+\s*\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|m|mm|million|thousand)?\b)?/gi;
const VALUE_CUE = /\b(budget|not[- ]to[- ]exceed|NTE|estimated (value|cost|amount|contract)|contract (value|amount|ceiling)|up to|maximum|ceiling|annual(ly)?|per year|total (value|award|cost)|award amount|funding (of|available))\b/i;
const unit = (u?: string) => !u ? 1 : /^k|thousand/i.test(u) ? 1e3 : 1e6;

/**
 * The largest dollar figure stated as the work's value (near a budget word),
 * or null. Bonds, insurance limits and fees are not the work's value.
 */
export function statedValue(text: string | null | undefined): number | null {
  const t = text ?? "";
  let best: number | null = null;
  for (const m of t.matchAll(MONEY)) {
    const at = m.index ?? 0;
    const before = t.slice(Math.max(0, at - 80), at), after = t.slice(at, at + m[0].length + 40);
    if (/\b(bond|insurance|liability|coverage|fee|deposit|penalt|per hour|hourly|\/hr)\b/i.test(before.slice(-40) + after)) continue;
    if (!VALUE_CUE.test(before) && !VALUE_CUE.test(after)) continue;
    const hi = m[3] ? Number(m[3].replace(/,/g, "")) * unit(m[4] ?? m[2]) : Number(m[1]!.replace(/,/g, "")) * unit(m[2]);
    if (Number.isFinite(hi) && hi >= 1000 && (best === null || hi > best)) best = Math.round(hi);
  }
  return best;
}

// --------------------------------------------------------- deal-breakers

export interface DealBreakerHit { key: DealBreaker["key"]; standing: "blocked" | "check"; reason: string }

const MBE_SETASIDE = /\b(MBE|WBE|DBE|EDGE|minority[- ]business(es)?( enterprise)?|women[- ]owned business( enterprise)?|disadvantaged business enterprise|minority set[- ]aside)\b[^.\n]{0,60}\b(set[- ]aside|required|must be certified|certification is required|only|reserved)\b|\b(set[- ]aside|reserved)\b[^.\n]{0,40}\b(MBE|WBE|DBE|minority|women[- ]owned)\b/i;
// OhioBuys prints "MBE Set Aside No" on every solicitation: that is the absence of one.
const MBE_NONE = /\b(MBE|minority) set[- ]?aside\s*:?\s*(no|none|n\/a)\b/i;
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20 };
const num = (s: string) => WORDS[s.toLowerCase()] ?? Number(s);
const YEARS = /\b(?:minimum of|at least|no fewer than|not less than)\s+(\w+)\s*(?:\(\d+\)\s*)?(?:consecutive\s+|continuous\s+)?years?\s+(?:in business|of (?:continuous )?(?:business )?operation|in operation|in existence|established)|\bin business (?:for )?(?:at least |a minimum of )?(\w+)\s*(?:\(\d+\)\s*)?(?:consecutive\s+)?years\b/i;
const EMPLOYEES = /\b(?:minimum of|at least|no fewer than)\s+(\d+)\s+(?:full[- ]time\s+)?(?:employees|staff members|FTEs?)\b/i;
const BOND = /\b(performance|payment|bid|surety)\s+bond[^.\n]{0,80}?\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|m|million)?/i;
const PREVAILING = /\b(prevailing wage|Davis[- ]Bacon|union (labor|labour|shop|crew)s?)\b/i;

/** Each deal-breaker the notice's text raises, judged by the profile's mode. "off" never reports. */
export function dealBreakerHits(n: RuleNotice, breakers: DealBreaker[]): DealBreakerHit[] {
  const t = textOf(n);
  const out: DealBreakerHit[] = [];
  const mode = (k: DealBreaker["key"]) => breakers.find(b => b.key === k);
  const push = (b: DealBreaker | undefined, blocked: boolean, reason: string) => {
    if (!b || b.mode === "off") return;
    out.push({ key: b.key, standing: b.mode === "fail" && blocked ? "blocked" : "check", reason: b.note ? `${reason} ${b.note}` : reason });
  };

  const mbe = mode("mbe_set_aside");
  if (mbe && !MBE_NONE.test(t) && MBE_SETASIDE.test(t)) push(mbe, true, "A minority, women or disadvantaged business set-aside or certification appears to be required.");

  const yrs = mode("min_years");
  const ym = YEARS.exec(t);
  if (yrs && ym) {
    const need = num(ym[1] ?? ym[2] ?? "");
    const have = yrs.threshold;
    if (Number.isFinite(need) && need > 0) {
      if (have !== null && have >= need) { /* met */ }
      else push(yrs, have !== null, `Requires at least ${need} years in business${have === null ? "; the client's founding date is not confirmed" : `; the client has ${have}`}.`);
    }
  }

  const emp = mode("min_employees");
  const em = EMPLOYEES.exec(t);
  if (emp && em) {
    const need = Number(em[1]);
    if (emp.threshold === null || emp.threshold < need) push(emp, emp.threshold !== null, `Requires at least ${need} employees${emp.threshold === null ? "; the client's headcount is not confirmed" : `; the client has about ${emp.threshold}`}.`);
  }

  const bond = mode("bonding");
  const bm = BOND.exec(t);
  if (bond && bm) {
    const amt = Number(bm[2]!.replace(/,/g, "")) * unit(bm[3]);
    if (bond.threshold === null || amt > bond.threshold) push(bond, bond.threshold !== null, `Requires a ${bm[1]!.toLowerCase()} bond of about $${Math.round(amt).toLocaleString("en-US")}${bond.threshold !== null ? `, above the client's $${bond.threshold.toLocaleString("en-US")}` : ""}.`);
  }

  const pw = mode("prevailing_wage");
  if (pw && PREVAILING.test(t)) push(pw, true, "Prevailing-wage or union labour terms apply.");

  return out;
}

// ---------------------------------------------------------------- nets

export type Net = "best" | "wide";

/**
 * Which list a result belongs on in the client email (Patch B): Best fits pass
 * every gate (a "check" is not a fail) with Medium or High fit, and clear the
 * Best floor when a value is stated; the Wide net is the rest of what is worth
 * showing. Null: not shown (passed, skipped, unscorable, or an award).
 */
export function netOf(r: { action: string; fit: string | null; gate_result: string; stated_value: number | null }, p: Pick<RfpProfile, "floorBest" | "floorWide">): Net | null {
  if (["pass", "skip_team", "cannot_score", "track_recompete"].includes(r.action)) return null;
  // Patch C: no fit, no net. An early-stage notice is a watch and is never
  // judged, so it reached the Wide net with nothing saying it suited the
  // client (the first edition's only row). It reaches the client as an early
  // warning or once it opens and is judged.
  if (!r.fit) return null;
  if (p.floorWide !== null && r.stated_value !== null && r.stated_value < p.floorWide) return null;
  const strong = r.fit === "High" || r.fit === "Medium";
  const meetsFloor = p.floorBest === null || r.stated_value === null || r.stated_value >= p.floorBest;
  if (strong && r.gate_result !== "closed" && meetsFloor && ["bid", "lean_bid", "answer"].includes(r.action)) return "best";
  return "wide";
}
