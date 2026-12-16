// Patch D9: one RFP, however many times it was posted.
//
// SAM.gov gives every amendment its own notice ID, and the same RFP can be
// filed from two pages (a city's page and its airport's page, both linking to
// one OpenGov project). Each ID was judged and sent on its own, so the band
// advertising BPA (FA706027Q0001, posted three times in two days) appeared
// twice in the 11 December email, and a Commercial Solutions Opening whose
// Area of Interest had since been closed still went out from its older posts.
//
// Rows that share a solicitation number (same agency) or the same link are
// one RFP. Only the newest posting is shown, carrying any vote given on an
// older one; and when the newest posting known says the RFP is closed,
// cancelled or archived, the whole RFP is dropped. Pure; tested in
// tests/portal/rfp-versions.test.ts.
import { urlKey } from "./web-discovery";
import { setAsideStanding, SET_ASIDE_CODE, SET_ASIDES, type GovAnswers } from "./gov-readiness";

/** The few facts about a posting this needs. */
export interface Posting {
  id: string; solicitation: string | null; agency: string | null; url: string | null;
  postedAt: string | null; firstSeenAt?: string | null; text?: string | null; typeRaw?: string | null;
  /** SAM's set-aside code(s) on this posting (rfp_notice.set_aside), when it has one. */
  setAside?: string | null;
  /** Patch D15: this posting's response deadline, when it states one. */
  dueAt?: string | null;
}

const CLOSED = [
  /\b(this|the)\s+(solicitation|rfp|rfq|notice|opportunity|area of interest|aoi|procurement|bid|requirement)\b[^.]{0,60}?\b(is|has been|was)\s+(currently\s+|now\s+|hereby\s+)?(closed|cancell?ed|archived|withdrawn|rescinded)\b/i,
  /\bclosed and archived\b/i,
  /\b(solicitation|rfp|rfq|notice|opportunity|area of interest|aoi)\b[^.]{0,40}\b(cancell?ed|withdrawn|rescinded)\b/i,
  /^\s*(cancell?ation|cancell?ed)\b/i,
];

/** True when a posting says the RFP (or the part of it being offered) is closed, cancelled or archived. */
export function saysClosed(p: Pick<Posting, "text" | "typeRaw">): boolean {
  if (p.typeRaw && /cancel/i.test(p.typeRaw)) return true;
  const head = (p.text ?? "").slice(0, 600);
  return CLOSED.some(re => re.test(head));
}

const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The keys a posting is known by: its solicitation number within its agency, and its link. */
export function keysOf(p: Posting): string[] {
  const out: string[] = [];
  const sol = norm(p.solicitation).replace(/ /g, "");
  if (sol.length >= 4) out.push(`sol:${norm(p.agency).split(" ").slice(0, 4).join(" ")}|${sol}`);
  const u = p.url ? urlKey(p.url) : null;
  if (u) out.push(`url:${u}`);
  return out;
}

const when = (p: Posting) => Date.parse(p.postedAt ?? p.firstSeenAt ?? "") || 0;

/**
 * Group postings into RFPs (postings sharing any key are one RFP). Returns,
 * for each group, the newest posting and whether the newest posting known
 * (among `shown` and `known`) says it is closed. `known` is every other
 * posting of the same RFPs in the index, so a closure notice that was never
 * judged still counts.
 */
export function groupPostings<T extends Posting>(shown: T[], known: Posting[] = []): { keep: T; members: T[]; closed: boolean; newest: Posting }[] {
  const all: Posting[] = [...shown, ...known];
  const parent = all.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byKey = new Map<string, number>();
  all.forEach((p, i) => {
    for (const k of keysOf(p)) {
      const j = byKey.get(k);
      if (j === undefined) byKey.set(k, i); else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, number[]>();
  all.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  const out: { keep: T; members: T[]; closed: boolean; newest: Posting }[] = [];
  for (const idx of groups.values()) {
    const members = idx.filter(i => i < shown.length).map(i => shown[i]);
    if (!members.length) continue;
    const newestKnown = idx.map(i => all[i]).sort((a, b) => when(b) - when(a))[0];
    const keep = [...members].sort((a, b) => when(b) - when(a))[0];
    out.push({ keep, members, closed: saysClosed(newestKnown), newest: newestKnown });
  }
  return out;
}

/** What a result row needs for this. */
export interface RowLike { noticeId: string; solicitation: string | null; agency: string | null; url: string | null; firstSeenAt: string; clientTriage: string | null; dueAt?: string | null; rationale?: string | null; checks?: string[];
  /** Patch D19: the fit this posting carried in the client's last email that showed it. */
  shownFit?: string | null }

/**
 * Patch D9: one row per RFP. The newest posting is shown and carries any vote
 * given on an older one (Not for us wins, so it stays out); an RFP whose
 * newest posting says it is closed is dropped.
 */
export function oneRowPerRfp<R extends RowLike>(rows: R[], posting: Map<R, Posting>, known: Posting[], opts: ReviewOpts = {}): R[] {
  const now = (opts.now ?? new Date()).getTime();
  const items = rows.map(r => ({ ...(posting.get(r) ?? { id: r.noticeId, solicitation: r.solicitation, agency: r.agency, url: r.url, postedAt: null, firstSeenAt: r.firstSeenAt }), row: r }));
  const out: R[] = [];
  for (const g of groupPostings(items, known)) {
    if (g.closed) continue;
    // Patch D15: the newest posting's deadline has passed, so the RFP is over,
    // whatever date an older posting carries (the Delaware vehicle-wrap notice:
    // its first posting said July 2029, its last was due 1 September 2026).
    if (g.newest.dueAt && Date.parse(g.newest.dueAt) < now) continue;
    const votes = g.members.map(m => m.row.clientTriage).filter(Boolean) as string[];
    const triage = votes.includes("not_for_us") ? "not_for_us" : votes[0] ?? null;
    // The newest posting, but a copy that knows its due date beats one that
    // does not (the same RFP filed from a second page often lacks it), and a
    // fuller reason breaks a tie.
    const best = [...g.members].sort((a, b) =>
      (Number(!!b.row.dueAt) - Number(!!a.row.dueAt)) || (when(b) - when(a)) || ((b.row.rationale ?? "").length - (a.row.rationale ?? "").length))[0];
    // Patch D10: no due date and nothing posted for 90 days means it has very
    // likely closed (the Summit County ADM campaign, posted in February).
    if (!best.row.dueAt && when(g.newest) && now - when(g.newest) > (opts.staleDays ?? STALE_DAYS) * DAY) continue;
    // Patch D10: eligibility from the NEWEST posting, which an amendment can
    // change (the band BPA's third posting added a women-owned set-aside).
    const codes = [...new Set([...(g.newest.setAside ?? "").split(","), ...setAsideFromText(g.newest.text)].map(c => c.trim().toUpperCase()).filter(Boolean))];
    let checks = best.row.checks;
    if (codes.length) {
      const st = setAsideStanding(opts.answers ?? {}, codes.join(","));
      if (st.standing === "blocked") continue;
      if (checks) checks = [...checks.filter(c => !/^Set aside for /i.test(c)), ...(st.standing === "check" ? [setAsideCheck(codes, opts.answers ?? {}) ?? st.reason] : [])];
    }
    // Patch D19: what the client last saw for this RFP, on whichever posting carried it then (the best of them).
    const SHOWN = ["High", "Medium", "Low"];
    const shown = g.members.map(m => m.row.shownFit).filter((f): f is string => !!f).sort((a, b) => SHOWN.indexOf(a) - SHOWN.indexOf(b))[0];
    out.push({ ...best.row, clientTriage: triage, ...(checks ? { checks } : {}), ...(shown ? { shownFit: shown } : {}) });
  }
  return out;
}

const DAY = 86_400_000;
/** Patch D10: an RFP with no due date and no posting for this long is treated as closed. */
export const STALE_DAYS = 90;

export interface ReviewOpts { now?: Date; answers?: GovAnswers; staleDays?: number }

/**
 * Patch D10: SAM set-aside codes a posting states in its words ("set aside
 * solely for Service-Disabled Veteran Owned Small Businesses and Woman Owned
 * Small Businesses"), for an amendment that says so without changing the
 * structured field. Only phrases tied to "set aside" or "set-aside" count.
 */
export function setAsideFromText(text: string | null | undefined): string[] {
  const t = (text ?? "").slice(0, 4000);
  const out = new Set<string>();
  for (const m of t.matchAll(/set[-\s]aside/gi)) {
    // The sentence around the words: "a total small business set-aside", "set aside solely for ...".
    const from = Math.max(0, t.lastIndexOf(".", m.index!) + 1, m.index! - 80);
    const end = t.indexOf(".", m.index! + m[0].length);
    const s = t.slice(from, end < 0 ? m.index! + 200 : Math.min(end, m.index! + 200));
    if (/service[-\s]disabled\s+veteran|sdvosb/i.test(s)) out.add("SDVOSBC");
    if (/wom[ae]n[-\s]owned|\bwosb\b|\bedwosb\b/i.test(s)) out.add("WOSB");
    if (/hub\s?zone/i.test(s)) out.add("HZC");
    if (/\b8\s?\(a\)|\b8a\b/i.test(s)) out.add("8A");
    if (!out.size && /\bsmall\s+business(es)?\b/i.test(s) && !/\bnot\b|\bno\b|unrestricted|full and open/i.test(s)) out.add("SBA");
  }
  return [...out];
}

/** Patch D10: every status the set-aside allows that the client has not confirmed, in one line. */
export function setAsideCheck(codes: string[], answers: GovAnswers): string | null {
  const statuses = (answers.set_asides?.statuses ?? {}) as Record<string, string | undefined>;
  const labels = [...new Set(codes.map(c => SET_ASIDE_CODE[c]).filter(Boolean))]
    .filter(k => statuses[k] !== "no")
    .map(k => SET_ASIDES.find(x => x.v === k)!.l);
  if (!labels.length) return null;
  return `Set aside for ${labels.length > 1 ? `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}` : labels[0]}: not confirmed for this client.`;
}
