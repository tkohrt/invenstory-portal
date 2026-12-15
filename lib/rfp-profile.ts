// A client's RFP profile, read and cleaned (patch 58, 17 Nov 2026; expanded in
// patch A of the Underdogs sprint, 1 Dec 2026). Pure, tested in
// tests/portal/rfp-profile.test.ts. Stored in rfp_profile (0096, 0104).
//
// capabilities      what the client sells and has shipped, in plain sentences:
//                   the text the fit step judges against and must quote.
// naics             6-digit NAICS codes for the candidate pull (2 to 6 digits
//                   kept, so a sector prefix still works).
// keywords          phrases matched against notice titles and descriptions.
// --- patch A ---
// sectors           ranked: the buyers the client wants most, first.
// geoPrimary        two-letter state codes the client serves first.
// geoSecondary      neighbouring states, also in range.
// nationalFrom      the day the whole country opens (null: never, until set).
// floorBest         the smallest stated value a "Best fit" may have (dollars).
// floorWide         the same for the "Wide net" (null: no floor).
// negativeKeywords  phrases that mark a notice as not this client's kind of buy.
// dealBreakers      requirements the client may not meet: fail, check or off.
//                   "check" never closes a gate (the BKL lesson, again).
// codesProvisional  the NAICS codes are a draft, waiting on the client's own
//                   capability statement.
//
// Nothing client-specific lives here: each client's values are in the
// database. The repository is public.

export type DealBreakerKey = "mbe_set_aside" | "min_years" | "min_employees" | "bonding" | "prevailing_wage";
export type DealBreakerMode = "fail" | "check" | "off";
export interface DealBreaker { key: DealBreakerKey; mode: DealBreakerMode; threshold: number | null; note: string }

export const DEAL_BREAKERS: Record<DealBreakerKey, { label: string; threshold: string | null }> = {
  mbe_set_aside: { label: "MBE, WBE or DBE set-aside or certification required", threshold: null },
  min_years: { label: "A minimum number of years in business", threshold: "the client's years in business (blank: unknown)" },
  min_employees: { label: "A minimum number of employees", threshold: "the client's headcount" },
  bonding: { label: "Bonding above a limit", threshold: "the largest bond the client can carry, in dollars" },
  prevailing_wage: { label: "Union or prevailing wage for creative staff", threshold: null },
};
export const DEAL_BREAKER_KEYS = Object.keys(DEAL_BREAKERS) as DealBreakerKey[];
const MODES: DealBreakerMode[] = ["fail", "check", "off"];

export interface RfpProfile {
  capabilities: string; naics: string[]; keywords: string[];
  sectors: string[]; geoPrimary: string[]; geoSecondary: string[]; nationalFrom: string | null;
  floorBest: number | null; floorWide: number | null;
  negativeKeywords: string[]; dealBreakers: DealBreaker[]; codesProvisional: boolean;
}
export const EMPTY_RFP_PROFILE: RfpProfile = {
  capabilities: "", naics: [], keywords: [],
  sectors: [], geoPrimary: [], geoSecondary: [], nationalFrom: null,
  floorBest: null, floorWide: null, negativeKeywords: [], dealBreakers: [], codesProvisional: false,
};

export const CAPABILITIES_MAX = 6000;
/** Raised from 30 on 11 Dec 2026 (patch D12): a full-service agency's profile needed 42. The candidate pull matches them as one pattern (0105), so more keywords cost little. */
export const MAX_KEYWORDS = 60;
const MAX_CODES = 20, MAX_SECTORS = 15;

/** NAICS codes from free text: any run of 2 to 6 digits, deduplicated, in order. */
export function parseNaics(raw: string | string[] | null | undefined): string[] {
  const text = Array.isArray(raw) ? raw.map(String).join(" ") : typeof raw === "string" ? raw : "";
  const out: string[] = [];
  for (const m of text.matchAll(/\b\d{2,6}\b/g)) if (!out.includes(m[0]) && out.length < MAX_CODES) out.push(m[0]);
  return out;
}

/** Phrases from free text, one per line or comma-separated; at least 3 characters each. */
export function parseKeywords(raw: string | string[] | null | undefined, max = MAX_KEYWORDS): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,;]+/) : [];
  const out: string[] = [];
  for (const p of parts) {
    const k = String(p).replace(/\s+/g, " ").trim().slice(0, 60);
    if (k.length >= 3 && !out.some(o => o.toLowerCase() === k.toLowerCase()) && out.length < max) out.push(k);
  }
  return out;
}

/** Ranked lines, kept in order: one per line (commas are allowed inside a line). */
export function parseRanked(raw: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\n+/) : [];
  const out: string[] = [];
  for (const p of parts) {
    const k = String(p).replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (k.length >= 3 && !out.some(o => o.toLowerCase() === k.toLowerCase()) && out.length < MAX_SECTORS) out.push(k);
  }
  return out;
}

// ------------------------------------------------------------ geography

export const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico",
};
const NAME_TO_CODE = new Map(Object.entries(STATES).map(([c, n]) => [n.toLowerCase(), c]));

/** State codes from free text: "OH, Indiana; KY" → ["OH","IN","KY"]. Unknown words are dropped. */
export function parseStates(raw: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[\n,;/]+/) : [];
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    const code = STATES[t.toUpperCase()] ? t.toUpperCase() : NAME_TO_CODE.get(t.toLowerCase());
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

const isoDay = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : `${m[1]}-${m[2]}-${m[3]}`;
};

/** Dollars from "50000", "$50,000", "50K", "1.5M"; null when blank or not a positive amount. */
export function parseDollars(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  if (typeof v !== "string") return null;
  const m = /^\s*\$?\s*([\d,]*\.?\d+)\s*([kKmM])?\s*$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, "")) * (m[2] ? (m[2].toLowerCase() === "k" ? 1e3 : 1e6) : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function cleanDealBreakers(raw: unknown): DealBreaker[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: DealBreaker[] = [];
  for (const r of arr) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const key = DEAL_BREAKER_KEYS.find(k => k === o.key);
    if (!key || out.some(d => d.key === key)) continue;
    const mode = MODES.find(m => m === o.mode) ?? "check";
    const threshold = o.threshold === null || o.threshold === undefined || o.threshold === "" ? null : parseDollars(String(o.threshold));
    out.push({ key, mode, threshold, note: typeof o.note === "string" ? o.note.replace(/\s+/g, " ").trim().slice(0, 300) : "" });
  }
  return out;
}

type Input = Record<string, unknown>;
const pick = (i: Input, ...keys: string[]) => { for (const k of keys) if (i[k] !== undefined) return i[k]; return undefined; };

/** Accepts the form's camelCase or the table's snake_case. */
export function cleanRfpProfile(raw: object): RfpProfile {
  const i = raw as Input;
  const cap = typeof i.capabilities === "string" ? i.capabilities.replace(/\r\n?/g, "\n").trim().slice(0, CAPABILITIES_MAX) : "";
  return {
    capabilities: cap,
    naics: parseNaics(i.naics as string | string[]),
    keywords: parseKeywords(i.keywords as string | string[]),
    sectors: parseRanked(i.sectors as string | string[]),
    geoPrimary: parseStates(pick(i, "geoPrimary", "geo_primary") as string | string[]),
    geoSecondary: parseStates(pick(i, "geoSecondary", "geo_secondary") as string | string[]),
    nationalFrom: isoDay(pick(i, "nationalFrom", "geo_national_from")),
    floorBest: parseDollars(pick(i, "floorBest", "budget_floor_best")),
    floorWide: parseDollars(pick(i, "floorWide", "budget_floor_wide")),
    negativeKeywords: parseKeywords(pick(i, "negativeKeywords", "negative_keywords") as string | string[], 40),
    dealBreakers: cleanDealBreakers(pick(i, "dealBreakers", "deal_breakers")),
    codesProvisional: pick(i, "codesProvisional", "codes_provisional") === true,
  };
}

/** The table's column names for a cleaned profile (the upsert payload, minus tenant and stamps). */
export function profileColumns(p: RfpProfile) {
  return {
    capabilities: p.capabilities, naics: p.naics, keywords: p.keywords,
    sectors: p.sectors, geo_primary: p.geoPrimary, geo_secondary: p.geoSecondary, geo_national_from: p.nationalFrom,
    budget_floor_best: p.floorBest, budget_floor_wide: p.floorWide,
    negative_keywords: p.negativeKeywords, deal_breakers: p.dealBreakers, codes_provisional: p.codesProvisional,
  };
}

/** What stops a run, in words; null when the profile can run. */
export function profileProblem(p: RfpProfile): string | null {
  if (p.capabilities.length < 80) return "Add a few sentences on what the client sells and has shipped: the fit step judges every notice against them.";
  if (!p.naics.length && !p.keywords.length) return "Add at least one NAICS code or keyword, so the scan knows which notices to look at.";
  return null;
}

// Patch D18 (14 Dec 2026): a fit judgment belongs to the notice AND to the
// capabilities text it was judged against. The scan used to reuse a judgment
// whenever the notice was unchanged, so when Underdogs' placeholder profile
// was replaced with what its CEO confirmed (media buying in-house, public
// work on record), 52 notices kept the verdict the placeholder had given them.

/** A short, stable fingerprint of the capabilities text; spacing and letter case do not change it. */
export function capabilitiesKey(capabilities: string): string {
  const t = capabilities.toLowerCase().replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** What a stored judgment is keyed on: the notice as it read, and the capabilities it was weighed against. */
export const judgedKey = (contentHash: string, capabilities: string): string => `${contentHash}:${capabilitiesKey(capabilities)}`;
