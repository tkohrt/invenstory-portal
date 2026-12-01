// Bringing the RFP Scout's history into the portal (patch A of the Underdogs
// sprint, 1 Dec 2026). Pure, tested in tests/portal/scout-import.test.ts.
//
// The Scout ran from a Claude scheduled task (April to November 2026) and kept
// everything in one state.json on the For Granted Mac mini. The import reads
// that file when For Granted uploads it on the client's admin page; nothing
// from it is ever committed here, because the repository is public. This
// module only knows the file's SHAPE:
//
//   seen_rfps                 every opportunity it logged, with a 0-5 score
//                             and a status            -> rfp_history
//   cycle_watches             contracts to watch for re-bids -> rfp_watch (cycle)
//   agency_of_record_intel    who holds which agency's work  -> rfp_watch (agency_of_record)
//   discovery_sources_found   places it found worth watching -> signal_source,
//                             switched off, for approval on the Sources tab;
//                             entries with no web address -> rfp_watch (lead)
//
// It also derives the marketing golden set: the scored rows with a source
// link that were real solicitations, each with the verdict the Scout's score
// implies under the rubric (see expectedFor).
import { stageOf, type Action, type RfpNoticeInput } from "./rfp-rubric";
import { statesNamed } from "./rfp-screen-rules";

export interface HistoryRow {
  key: string; url: string | null; title: string; org: string | null;
  first_seen: string | null; deadline: string | null; status: string; score: number | null;
  notes: string | null; raw: Record<string, unknown>;
}
export interface WatchRow {
  kind: "cycle" | "agency_of_record" | "lead"; key: string; org: string; item: string | null;
  next_window: string | null; monitor_url: string | null; notes: string | null; raw: unknown;
}
export interface SourceCandidate { address: string; label: string; category: "rfp" | "aggregator"; note: string }
export interface GoldenCandidate {
  row_key: string; label: string; notice: RfpNoticeInput; expected: Action; accept: Action[];
  comparable: boolean; source_url: string; as_of: string; note: string;
}
export interface ScoutImport {
  history: HistoryRow[]; watches: WatchRow[]; sources: SourceCandidate[]; golden: GoldenCandidate[];
  skipped: { history: number; watches: number; sources: number };
  meta: { scanCount: number | null; lastScan: string | null };
}

const str = (v: unknown, max = 4000): string | null => {
  if (v === null || v === undefined) return null;
  const t = (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)).replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
/** A YYYY-MM-DD at the start of a value, or null ("2026-08-01 (if annual)" -> 2026-08-01). */
export const dayOf = (v: unknown): string | null => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim()) : null;
  return m && !Number.isNaN(Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)) ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const webUrl = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim().split(/\s/)[0]! : "";
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:") && /\./.test(u.hostname) ? u.href.slice(0, 1000) : null;
  } catch { return null; }
};
/** One stable key for a link: no scheme, no www, no trailing slash or fragment, lower case. */
export const normUrl = (u: string) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/#.*$/, "").replace(/\/+$/, "");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 160);
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** Aggregators and trackers: a lead, never the issuer's own words (the trust rule). */
const AGGREGATOR_HOSTS = /(^|\.)(rfpmart|rfpalooza|findrfp|rfpdb|instantmarkets|highergov|samsearch|govtribe|govspend|bidnetdirect|demandstar|govdirections|govcb|cleat|bidbanana|thebidlab|odwyerpr|everything-pr|govly|govsignals|starbridge|rfpschoolwatch|publicbidsearch|stateandfederalbids|bidprime|deltek|onvia|periscopeholdings|mygovwatch|bidsync|ohiobids)\.(com|ai|co|net|org|io)$/i;

function sourceFrom(raw: unknown): SourceCandidate | { lead: WatchRow } | null {
  if (typeof raw === "string") {
    const url = webUrl(raw);
    const rest = raw.replace(/^\s*\S+/, "").trim().replace(/^\(|\)$/g, "").trim();
    if (!url) {
      const org = raw.split(/[(—–-]/)[0]!.trim().slice(0, 200) || raw.slice(0, 200);
      return { lead: { kind: "lead", key: slug(raw).slice(0, 120), org, item: null, next_window: null, monitor_url: null, notes: str(raw), raw } };
    }
    const host = hostOf(url);
    const label = (rest.split(/\s[—–]\s|;|\(/)[0] ?? "").trim().slice(0, 120) || host;
    return { address: url, label, category: AGGREGATOR_HOSTS.test(host) ? "aggregator" : "rfp", note: str(`From the RFP Scout. ${rest}`, 500) ?? "From the RFP Scout." };
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    const url = webUrl(o.url);
    const name = str(o.org ?? o.name, 120);
    if (!url) return name ? { lead: { kind: "lead", key: slug(name), org: name, item: str(o.type, 200), next_window: null, monitor_url: null, notes: str(o.notes ?? o.note), raw } } : null;
    const host = hostOf(url);
    const extra = [str(o.type, 200), str(o.notes ?? o.note, 300), str(o.recommended_tier, 80)].filter(Boolean).join(" ");
    return { address: url, label: name ?? host, category: AGGREGATOR_HOSTS.test(host) ? "aggregator" : "rfp", note: str(`From the RFP Scout. ${extra}`, 500) ?? "From the RFP Scout." };
  }
  return null;
}

// ------------------------------------------------------------- golden

/**
 * Statuses that are not a solicitation the Scout judged on fit: watches,
 * pre-RFP signals, awards, duplicates, unverified rows, and verdicts that hung
 * on a rule this patch changed (the MBE deal-breaker, the $50K floor).
 */
const NOT_GOLDEN = /org_watch|pre_?rfp|^cycle_watch|^watch|awarded|duplicate|unverified|unclear|below_threshold|mbe|resolved_to|re_engagement|active_pursuit|identified|status_unclear|unresolved|submission_unconfirmed|verification_required/i;

/**
 * What the Scout's 0-5 score means under the rubric. Strict at the ends, one
 * notch of tolerance in the middle: 4-5 is a bid (a lean bid accepted), 3 a
 * lean bid (a bid accepted), 2 a pass (a lean bid accepted), 1 a pass. An RFI
 * answers instead of bidding.
 */
export function expectedFor(score: number, rfi: boolean): { expected: Action; accept: Action[] } {
  if (rfi) {
    if (score >= 3) return { expected: "answer", accept: [] };
    return score === 2 ? { expected: "pass", accept: ["answer"] } : { expected: "pass", accept: [] };
  }
  if (score >= 4) return { expected: "bid", accept: ["lean_bid"] };
  if (score === 3) return { expected: "lean_bid", accept: ["bid"] };
  if (score === 2) return { expected: "pass", accept: ["lean_bid"] };
  return { expected: "pass", accept: ["skip_team"] };
}

/**
 * Patch A1: a low score the Scout gave for a rule patch A changed is not a fit
 * judgment. Below the $50K floor (now the Wide net) and an MBE set-aside (now
 * "check") are read from its notes.
 */
const CHANGED_RULE = /\b(below|under|sub-?)\s*(the\s*)?(\$?\s?50\s?k|\$?50,000|budget floor|floor)\b|budget floor|MBE set[- ]?aside/i;

function goldenFrom(r: Record<string, unknown>, h: HistoryRow): GoldenCandidate | null {
  if (!h.url || h.score === null || h.score < 1 || h.score > 5) return null;
  if (NOT_GOLDEN.test(h.status)) return null;
  if (h.score <= 2 && h.notes && CHANGED_RULE.test(h.notes)) return null;
  // The notice as an issuer would have published it: title, buyer and the
  // facts the Scout copied (scope, budget, type). Never the Scout's own notes,
  // which carry its verdict.
  const facts = [str(r.scope, 1500), str(r.type, 200), r.budget !== undefined ? `Budget: ${str(r.budget, 200)}` : null].filter(Boolean) as string[];
  const host = hostOf(h.url);
  const notice: RfpNoticeInput = {
    title: h.title, agency: h.org, notice_type: "solicitation", notice_type_raw: null,
    description: facts.join("\n") || null, due_at: h.deadline ? `${h.deadline}T17:00:00Z` : null,
    evidence_tier: "T1", jurisdiction: /(^|\.)sam\.gov$/.test(host) ? "federal" : "state_local",
  };
  const stage = stageOf(notice);
  if (stage !== "solicitation" && stage !== "rfi") return null;
  // Out of geography by the Scout's knowledge, but nothing in the notice says
  // where: the screen cannot know, so the row tests nothing fair.
  if (/geograph/i.test(h.status) && !statesNamed(notice).length) return null;
  const e = expectedFor(h.score, stage === "rfi");
  return {
    row_key: h.key.slice(0, 200), label: `${h.org ? `${h.org}: ` : ""}${h.title}`.slice(0, 300), notice,
    ...e, comparable: facts.length > 0, source_url: h.url, as_of: h.first_seen ?? h.deadline ?? "2026-06-01",
    note: `Scout score ${h.score}, status ${h.status}.`,
  };
}

// ------------------------------------------------------------- the parse

export function parseScoutState(json: unknown): ScoutImport | { error: string } {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { error: "That is not the RFP Scout's state file (expected a JSON object)." };
  const s = json as Record<string, unknown>;
  if (!Array.isArray(s.seen_rfps)) return { error: "That file has no seen_rfps list, so it is not the RFP Scout's state file." };
  const skipped = { history: 0, watches: 0, sources: 0 };

  const history: HistoryRow[] = [];
  const golden: GoldenCandidate[] = [];
  const seenKeys = new Set<string>();
  for (const raw of s.seen_rfps as unknown[]) {
    if (!raw || typeof raw !== "object") { skipped.history++; continue; }
    const r = raw as Record<string, unknown>;
    const title = str(r.title, 500);
    if (!title) { skipped.history++; continue; }
    const url = webUrl(r.url);
    let key = `${url ? normUrl(url) : "nourl"}#${slug(title)}`.slice(0, 400);
    for (let i = 2; seenKeys.has(key); i++) key = `${key.replace(/~\d+$/, "")}~${i}`;
    seenKeys.add(key);
    const scoreN = typeof r.relevance_score === "number" ? r.relevance_score : Number(r.relevance_score);
    const notes = [r.notes, r.note, r.note_latest].map(v => str(v, 2000)).filter(Boolean).join(" | ") || null;
    const h: HistoryRow = {
      key, url, title, org: str(r.org, 300), first_seen: dayOf(r.first_seen), deadline: dayOf(r.deadline),
      status: str(r.status, 80) ?? "unknown", score: Number.isFinite(scoreN) ? Math.max(0, Math.min(5, Math.round(scoreN))) : null,
      notes, raw: r,
    };
    history.push(h);
    const g = goldenFrom(r, h);
    if (g) golden.push(g);
  }

  const watches: WatchRow[] = [];
  const watchKeys = new Set<string>();
  const addWatch = (w: WatchRow) => {
    let k = `${w.kind}:${w.key}`;
    for (let i = 2; watchKeys.has(k); i++) k = `${w.kind}:${w.key}~${i}`;
    watchKeys.add(k);
    watches.push({ ...w, key: k.slice(w.kind.length + 1) });
  };
  for (const raw of Array.isArray(s.cycle_watches) ? s.cycle_watches : []) {
    if (!raw || typeof raw !== "object") { skipped.watches++; continue; }
    const r = raw as Record<string, unknown>;
    const org = str(r.org, 300);
    if (!org) { skipped.watches++; continue; }
    const item = str(r.item ?? r.type, 300);
    addWatch({
      kind: "cycle", key: slug(`${org} ${item ?? ""}`), org, item,
      next_window: str(r.next_expected_issue ?? r.next_window ?? r.monitor_at_date, 300),
      monitor_url: webUrl(r.monitor_at) ?? webUrl(r.url),
      notes: [r.notes, r.note, r.award_info, r.pattern].map(v => str(v, 2000)).filter(Boolean).join(" | ") || null,
      raw: r,
    });
  }
  const aor = s.agency_of_record_intel;
  if (aor && typeof aor === "object" && !Array.isArray(aor)) {
    for (const [k, raw] of Object.entries(aor as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") { skipped.watches++; continue; }
      const r = raw as Record<string, unknown>;
      const org = str(r.issuer, 300) ?? k.replace(/_/g, " ").replace(/\b(aor|creative)\b/gi, "").replace(/\s+/g, " ").trim().replace(/\b[a-z]/g, c => c.toUpperCase());
      addWatch({
        kind: "agency_of_record", key: slug(k), org, item: str(r.agency ?? r.incumbent_agency, 300),
        next_window: str(r.since ? `Since ${str(r.since)}` : null, 100), monitor_url: null,
        notes: [r.implication ?? r.implication_for_underdogs, r.engagement_type, r.source].map(v => str(v, 2000)).filter(Boolean).join(" | ") || null,
        raw: r,
      });
    }
  }

  const sources: SourceCandidate[] = [];
  const srcKeys = new Set<string>();
  for (const raw of Array.isArray(s.discovery_sources_found) ? s.discovery_sources_found : []) {
    const c = sourceFrom(raw);
    if (!c) { skipped.sources++; continue; }
    if ("lead" in c) { addWatch(c.lead); continue; }
    const k = normUrl(c.address);
    if (srcKeys.has(k)) { skipped.sources++; continue; }
    srcKeys.add(k);
    sources.push(c);
  }

  return {
    history, watches, sources, golden, skipped,
    meta: { scanCount: typeof s.scan_count === "number" ? s.scan_count : null, lastScan: str(s.last_scan, 40) },
  };
}
