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

/** The few facts about a posting this needs. */
export interface Posting {
  id: string; solicitation: string | null; agency: string | null; url: string | null;
  postedAt: string | null; firstSeenAt?: string | null; text?: string | null; typeRaw?: string | null;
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
export function groupPostings<T extends Posting>(shown: T[], known: Posting[] = []): { keep: T; members: T[]; closed: boolean }[] {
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
  const out: { keep: T; members: T[]; closed: boolean }[] = [];
  for (const idx of groups.values()) {
    const members = idx.filter(i => i < shown.length).map(i => shown[i]);
    if (!members.length) continue;
    const newestKnown = idx.map(i => all[i]).sort((a, b) => when(b) - when(a))[0];
    const keep = [...members].sort((a, b) => when(b) - when(a))[0];
    out.push({ keep, members, closed: saysClosed(newestKnown) });
  }
  return out;
}

/** What a result row needs for this. */
export interface RowLike { noticeId: string; solicitation: string | null; agency: string | null; url: string | null; firstSeenAt: string; clientTriage: string | null; dueAt?: string | null; rationale?: string | null }

/**
 * Patch D9: one row per RFP. The newest posting is shown and carries any vote
 * given on an older one (Not for us wins, so it stays out); an RFP whose
 * newest posting says it is closed is dropped.
 */
export function oneRowPerRfp<R extends RowLike>(rows: R[], posting: Map<R, Posting>, known: Posting[]): R[] {
  const items = rows.map(r => ({ ...(posting.get(r) ?? { id: r.noticeId, solicitation: r.solicitation, agency: r.agency, url: r.url, postedAt: null, firstSeenAt: r.firstSeenAt }), row: r }));
  const out: R[] = [];
  for (const g of groupPostings(items, known)) {
    if (g.closed) continue;
    const votes = g.members.map(m => m.row.clientTriage).filter(Boolean) as string[];
    const triage = votes.includes("not_for_us") ? "not_for_us" : votes[0] ?? null;
    // The newest posting, but a copy that knows its due date beats one that
    // does not (the same RFP filed from a second page often lacks it), and a
    // fuller reason breaks a tie.
    const best = [...g.members].sort((a, b) =>
      (Number(!!b.row.dueAt) - Number(!!a.row.dueAt)) || (when(b) - when(a)) || ((b.row.rationale ?? "").length - (a.row.rationale ?? "").length))[0];
    out.push({ ...best.row, clientTriage: triage });
  }
  return out;
}
