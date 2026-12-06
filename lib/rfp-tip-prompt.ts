// Reading an alert email or an agency's bid page into RFP tips (patch C).
//
// Pure: the prompt and the strict reading of the reply (tests/portal/rfp-
// tips.test.ts). The call is lib/server/rfp-tips.ts. What is read is text the
// portal did not write, fenced as PROCUREMENT_NOTICE; every field of the reply
// is checked or bounded here, and a link is kept only if it is really in the
// text (lib/rfp-tips.ts tipRows).
import { untrusted } from "./untrusted";
import type { Tip } from "./rfp-tips";

/** Most tips taken from one read: an alert digest rarely lists more, and a page that does is read again tomorrow. */
export const MAX_TIPS = 25;

export const TIP_SYSTEM = [
  "You extract government solicitations from one email or web page sent by a procurement portal or a public agency.",
  "List each distinct solicitation that is OPEN or ANNOUNCED for response: requests for proposals, quotes or qualifications, invitations to bid, requests for information and sources sought.",
  "Leave out: awards and award notices, bid results and tabulations, cancellations, addenda that announce nothing new, meeting minutes, surplus or property sales, job postings, grant funding offered to applicants, and anything about the reader's own account (codes, passwords, registrations, subscriptions).",
  "",
  "Copy facts only from the text. Never guess or complete one:",
  "- title: the solicitation's own title, as written.",
  "- agency: the issuing public body (city, county, authority, school district, university, state agency), or null.",
  "- number: the solicitation or bid number exactly as written, or null.",
  "- kind: rfp | rfq | itb | rfi | rfqual | other.",
  "- due: when responses are due, as YYYY-MM-DD, or YYYY-MM-DDTHH:MM in the time zone the text states or implies; null when not stated.",
  "- posted: YYYY-MM-DD when stated, else null.",
  "- url: the address written in the text that leads to THIS solicitation (it appears in parentheses after its words), copied exactly; null when there is none.",
  "- summary: up to two sentences of what is being bought, in the text's own words, or null.",
  "- state: the two-letter US state of the issuing body when the text makes it plain, else null.",
  "",
  `List at most ${MAX_TIPS}. If the text holds no solicitation, reply with an empty list.`,
  "Reply with JSON only, no prose before or after:",
  '{"solicitations":[{"title":"...","agency":null,"number":null,"kind":"rfp","due":null,"posted":null,"url":null,"summary":null,"state":null}]}',
].join("\n");

export function tipUserPrompt(text: string, sourceUrl: string | null, today: string): string {
  return [
    `Today is ${today}.`,
    sourceUrl ? `The text was read from ${sourceUrl}.` : "The text is an email sent to For Granted's procurement inbox.",
    "",
    untrusted("PROCUREMENT_NOTICE", text),
  ].join("\n");
}

const KINDS = new Set<Tip["kind"]>(["rfp", "rfq", "itb", "rfi", "rfqual", "other"]);
const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s.toLowerCase() !== "null" ? s.slice(0, max) : null;
};

/** The reply, read strictly: anything malformed is dropped, never repaired into a fact. */
export function parseTips(raw: string): Tip[] | null {
  const m = /\{[\s\S]*\}/.exec(raw ?? "");
  if (!m) return null;
  let o: unknown;
  try { o = JSON.parse(m[0]); } catch { return null; }
  const list = (o as { solicitations?: unknown })?.solicitations;
  if (!Array.isArray(list)) return null;
  const out: Tip[] = [];
  for (const item of list.slice(0, MAX_TIPS)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const title = str(r.title, 400);
    if (!title) continue;
    const kind = String(r.kind ?? "").toLowerCase() as Tip["kind"];
    const due = str(r.due, 30);
    const posted = str(r.posted, 10);
    const state = str(r.state, 10);
    out.push({
      title,
      agency: str(r.agency, 300),
      number: str(r.number, 120),
      kind: KINDS.has(kind) ? kind : "other",
      due: due && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?)?$/.test(due) ? due : null,
      posted: posted && /^\d{4}-\d{2}-\d{2}$/.test(posted) ? posted : null,
      url: str(r.url, 1000),
      summary: str(r.summary, 1500),
      state: state && /^[A-Za-z]{2}$/.test(state) ? state.toUpperCase() : null,
    });
  }
  return out;
}
