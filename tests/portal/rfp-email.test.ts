// Patch B: the client email's contents and rendering.
import { describe, it, expect } from "vitest";
import { planEmail, renderEmail, isEmpty, dueLine, type EmailRow, type EmailInput } from "@/lib/rfp-email";

const today = new Date("2026-12-07T12:00:00Z"); // a Monday
const row = (id: string, o: Partial<EmailRow> = {}): EmailRow => ({
  noticeId: id, title: `Notice ${id}`, agency: `Agency ${id}`, dueAt: "2026-12-30T17:00:00Z", dueDateOnly: false,
  url: `https://sam.gov/opp/${id}`, solicitation: null, contactName: null, contactEmail: null,
  region: "primary", net: "best", action: "bid", fit: "High", rationale: "Brand work in Ohio.", clientQuote: null,
  checks: [], scoutNote: null, firstSeenAt: "2026-12-06T12:00:00Z", statedValue: null, clientTriage: null, ...o,
});
const input = (rows: EmailRow[], o: Partial<EmailInput> = {}): EmailInput => ({
  client: "Underdogs", today, lastSentAt: "2026-12-04T12:00:00Z", rows, watches: [],
  link: (n, v) => `https://portal.example/api/rfp/feedback?t=${n}.${v}`, portalUrl: "https://portal.example", ...o,
});

describe("planEmail", () => {
  it("carries everything open by fit, soonest first, and tags what is new (D11)", () => {
    const p = planEmail(input([
      row("a", { dueAt: "2026-12-20T17:00:00Z" }), row("b"), row("m", { fit: "Medium", net: "wide" }), row("l", { fit: "Low", net: null, action: "pass" }),
      row("old", { firstSeenAt: "2026-11-01T00:00:00Z", dueAt: "2027-02-01T17:00:00Z" }),
    ]));
    expect(p.best.map(r => r.noticeId)).toEqual(["a", "b", "old"]);
    expect(p.medium.map(r => r.noticeId)).toEqual(["m"]);
    expect(p.low.map(r => r.noticeId)).toEqual(["l"]);
    expect(p.newIds).not.toContain("old");
    expect(p.monday).toBe(true);
  });
  it("leaves out what was turned down, has no link, is past due or was never judged", () => {
    const p = planEmail(input([
      row("no", { clientTriage: "not_for_us" }), row("nolink", { url: null }),
      row("past", { dueAt: "2026-12-01T00:00:00Z" }), row("unjudged", { fit: null, net: null }),
    ]));
    expect(isEmpty(p)).toBe(true);
  });
  it("sends everything the first time", () => {
    expect(planEmail(input([row("a", { firstSeenAt: "2026-01-01T00:00:00Z" })], { lastSentAt: null })).best).toHaveLength(1);
  });
  it("warns early about windows opening in the next 60 days", () => {
    const p = planEmail(input([], { watches: [
      { org: "City A", item: "Marketing agency", nextWindow: "2027-01-15 (if annual)", monitorUrl: "https://a.gov" },
      { org: "City B", item: null, nextWindow: "2027-06-01", monitorUrl: null },
      { org: "City C", item: null, nextWindow: "Spring", monitorUrl: null },
    ] }));
    expect(p.early.map(w => w.org)).toEqual(["City A"]);
  });
});

describe("renderEmail", () => {
  it("escapes notice text, links the issuer, and carries both votes per row", () => {
    const i = input([row("a", { title: "<script>x</script> & Co", url: "javascript:alert(1)" }), row("b", { clientQuote: "We build brands" })]);
    const r = renderEmail(i, planEmail({ ...i, rows: i.rows.map(x => x.noticeId === "a" ? { ...x, url: "https://ok.gov/a" } : x) }));
    expect(r.html).not.toContain("<script>x");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("https://ok.gov/a");
    expect(r.html.match(/Worth a look<\/a>/g)).toHaveLength(2);
    expect(r.html.match(/Not for us<\/a>/g)).toHaveLength(2);
    expect(r.html).toContain("We build brands");
    expect(r.subject).toBe("RFPs for Underdogs, Monday, December 7: 2 best fits, 0 medium, 0 low");
    expect(r.noticeIds).toEqual(["a", "b"]);
    expect(r.text).toContain("Worth a look: https://portal.example");
  });
  it("never writes an em dash", () => {
    const i = input([row("a"), row("w", { net: "wide" })], { watches: [{ org: "X", item: "Y", nextWindow: "2027-01-01", monitorUrl: null }] });
    const r = renderEmail(i, planEmail(i));
    expect(r.html + r.text + r.subject).not.toContain("—");
  });
  it("says when something is due", () => {
    expect(dueLine({ dueAt: "2026-12-08T17:00:00Z", dueDateOnly: false }, today)).toBe("Due Dec 8, 12:00 PM ET (tomorrow)");
    expect(dueLine({ dueAt: "2026-12-18T00:00:00Z", dueDateOnly: true }, today)).toBe("Due Dec 18 (in 11 days)");
    expect(dueLine({ dueAt: null, dueDateOnly: false }, today)).toBe("No due date stated");
  });
});

describe("the D11 layout", () => {
  const rich = () => input([
    row("tri", { dueAt: "2026-12-18T22:00:00Z" }),                                  // 11 days: top pick, yellow
    row("cle", { dueAt: "2027-01-20T21:00:00Z" }),                                  // 44 days: top pick, no tag
    row("gnma", { dueAt: "2026-12-15T19:00:00Z", checks: ["SAM.gov registration has not been confirmed."] }), // High, not top
    row("soon", { dueAt: "2026-12-10T19:00:00Z" }),                                 // 3 days: too soon to be a top pick
    row("kiosk", { fit: "Medium", dueAt: "2026-12-30T21:00:00Z", rationale: "The client sells design." }),     // 23 days: blue
    ...Array.from({ length: 17 }, (_, k) => row(`low${k}`, { fit: "Low", net: null, action: "pass", title: `Low ${k}` })),
  ], { alsoReviewed: 42 });
  it("picks top picks: High, nothing to check, five or more days, at most three", () => {
    const p = planEmail(rich());
    expect(p.topIds).toEqual(["tri", "cle"]);
    expect(p.best.slice(0, 2).map(r => r.noticeId)).toEqual(["tri", "cle"]);
  });
  it("outlines top picks in gold with a starred label, and no star by the title", () => {
    const r = renderEmail(rich(), planEmail(rich()));
    expect(r.html.match(/border:2px solid #d4a72c/g)).toHaveLength(2);
    expect(r.html.match(/&#9733; TOP PICK/g)).toHaveLength(2);
    expect(r.html).not.toMatch(/&#9733;\s*<a /);
  });
  it("tags yellow within 14 days and blue within 30", () => {
    const r = renderEmail(rich(), planEmail(rich()));
    expect(r.html).toMatch(/background:#fff1b8[^>]*>Due in 8 days</);
    expect(r.html).toMatch(/background:#e3f0fb[^>]*>Due in 23 days</);
  });
  it("gives Medium all four buttons and Low only the two votes, capped at 15 with a link", () => {
    const r = renderEmail(rich(), planEmail(rich()));
    expect(r.html.match(/Open the RFP source<\/a>/g)).toHaveLength(5); // 4 High + 1 Medium
    expect(r.counts).toMatchObject({ best: 4, medium: 1, low: 17, top: 2 });
    expect(r.html).toContain("And 2 more low fits.");
    expect(r.html).toContain("We also checked <b>42</b> more open notices");
  });
  it("has no Top actions or Due within 14 days section, and speaks to the client as you", () => {
    const r = renderEmail(rich(), planEmail(rich()));
    expect(r.html).not.toContain("Top actions");
    expect(r.html).not.toContain("Due within 14 days");
    expect(r.html).toContain("You sell design.");
  });
});

import { toYou } from "@/lib/rfp-email";
describe("toYou (D11)", () => {
  it.each([
    ["The client sells design.", "You sell design."],
    ["The client demonstrably sells marketing strategy and has shipped airport work.", "You demonstrably sell marketing strategy and have shipped airport work."],
    ["the client has no demonstrated experience", "you have no demonstrated experience"],
    ["which directly matches the client's core offerings", "which directly matches your core offerings"],
    ["The client is a small agency", "You are a small agency"],
    ["work the client focuses on", "work you focus on"],
    ["for the client.", "for you."],
  ])("%s", (a, b) => expect(toYou(a)).toBe(b));
});

describe("small D11 details", () => {
  it("adds the year to a due date in another year", () => {
    const i = input([row("far", { fit: "Low", net: null, action: "pass", dueAt: "2027-11-25T15:00:00Z" })]);
    // Patch D15: a date this far off is shown as listed, to be confirmed.
    expect(renderEmail(i, planEmail(i)).html).toContain("Listed as due Nov 25, 2027 (confirm on the source)");
  });
  it("keeps the plain wording, with the year, for a nearer date in another year", () => {
    const i = input([row("near", { fit: "Low", net: null, action: "pass", dueAt: "2027-01-20T21:00:00Z" })]);
    expect(renderEmail(i, planEmail(i)).html).toContain("Due Jan 20, 2027");
  });
});

import { onlyClientVotes, cutTitle } from "@/lib/rfp-email";
describe("patch D15: what a client reads on a first email", () => {
  it.each([
    ["which directly matches the client's core offerings that they have demonstrably shipped for multiple clients.",
      "which directly matches your core offerings that you have demonstrably shipped for multiple clients."],
    ["The client sells campaigns, but podcast advertising is adjacent to their demonstrated creative work rather than a core deliverable they have shipped.",
      "You sell campaigns, but podcast advertising is adjacent to your demonstrated creative work rather than a core deliverable you have shipped."],
    ["The agency wants their brand refreshed.", "The agency wants their brand refreshed."],
    ["This is not a creative project that Underdogs builds.", "This is not a creative project that you build."],
    ["which the profile explicitly states Underdogs does not lead and would require a partner for", "which the profile explicitly states you do not lead and would require a partner for"],
    ["a shape mismatch with Underdogs' creative agency deliverables", "a shape mismatch with your creative agency deliverables"],
    ["not the work Underdogs sells and ships.", "not the work you sell and ship."],
    ["Underdogs demonstrably sells design.", "You demonstrably sell design."],
  ])("%s", (a, b) => expect(toYou(a, "Underdogs")).toBe(b));
  it("leaves the name alone when none is given", () => {
    expect(toYou("work Underdogs builds")).toBe("work Underdogs builds");
  });
  it("shows a Worth a look as the client's only when the client cast it", () => {
    const rows = [
      { noticeId: "a", clientTriage: "worth_a_look" }, { noticeId: "b", clientTriage: "worth_a_look" },
      { noticeId: "c", clientTriage: "not_for_us" }, { noticeId: "d", clientTriage: null },
    ];
    expect(onlyClientVotes(rows, new Set(["b"])).map(r => r.clientTriage)).toEqual([null, "worth_a_look", "not_for_us", null]);
  });
  it("marks a title SAM cut at 50 characters", () => {
    const cut = "Department of Energy’s (DOE) Energy Dominance Fina";
    expect(cut.length).toBe(50);
    expect(cutTitle(`R--${cut}`, cut)).toBe(`${cut}…`);
    expect(cutTitle("Navy Band Usher", "Navy Band Usher")).toBe("Navy Band Usher");
  });
});

describe("patch D16: the heading", () => {
  it("does not call every RFP a government one", () => {
    const i = input([row("a", { fit: "High" })]);
    const r = renderEmail(i, planEmail(i));
    expect(r.html).toContain(">RFPs for Underdogs</h1>");
    expect(r.html + r.text).not.toContain("Government RFPs");
  });
});

import { movedUp, shownFits } from "@/lib/rfp-email";
describe("patch D19: Moved up", () => {
  it("is a higher fit than the client last saw", () => {
    expect(movedUp("Low", "High")).toBe(true);
    expect(movedUp("Low", "Medium")).toBe(true);
    expect(movedUp("Medium", "High")).toBe(true);
    expect(movedUp("High", "High")).toBe(false);
    expect(movedUp("High", "Low")).toBe(false);
    expect(movedUp(null, "High")).toBe(false);
    expect(movedUp(undefined, "High")).toBe(false);
  });
  it("reads an older edition's fits back from the order its ids were stored in", () => {
    const m = shownFits([{ notice_ids: ["a", "b", "c", "d", "e"], counts: { best: 2, medium: 1, low: 2, top: 1 } }]);
    expect([...m]).toEqual([["a", "High"], ["b", "High"], ["c", "Medium"], ["d", "Low"], ["e", "Low"]]);
  });
  it("prefers the fits an edition recorded, and the latest edition wins", () => {
    const m = shownFits([
      { notice_ids: ["a", "b"], counts: { best: 1, medium: 0, low: 1 } },
      { notice_ids: ["a"], counts: { best: 0, medium: 1, low: 0, fits: { a: "Medium" } } },
    ]);
    expect(m.get("a")).toBe("Medium");
    expect(m.get("b")).toBe("Low");
  });
  it("reads nothing back from the layout before fits were sections", () => {
    expect(shownFits([{ notice_ids: ["a"], counts: { best: 1, wide: 0, due: 0 } }]).size).toBe(0);
  });
  it("tags what moved up, and never calls it New", () => {
    const i = { ...input([
      row("up", { fit: "High", firstSeenAt: "2026-12-01T00:00:00Z", shownFit: "Low" }),
      row("same", { fit: "High", firstSeenAt: "2026-12-01T00:00:00Z", shownFit: "High" }),
      row("arrived", { fit: "Medium", firstSeenAt: "2026-12-14T00:00:00Z" }),
    ]), lastSentAt: "2026-12-11T21:43:00Z", hasShown: true };
    const p = planEmail(i);
    expect(p.movedIds).toEqual(["up"]);
    expect(p.newIds).toEqual(["arrived"]);
    const r = renderEmail(i, p);
    expect(r.html).toContain(">Moved up</span>");
    expect(r.html).toContain("rated higher than in your last email");
    expect(r.text).toContain("[moved up]");
    expect(r.counts.moved).toBe(1);
    expect(r.fits).toEqual({ up: "High", same: "High", arrived: "Medium" });
  });
  it("calls a best or medium fit New when it was on file before but never shown", () => {
    const rows = [
      row("unseen", { fit: "High", firstSeenAt: "2026-12-01T00:00:00Z" }),
      row("unseenLow", { fit: "Low", net: null, action: "pass", firstSeenAt: "2026-12-01T00:00:00Z" }),
    ];
    const withHistory = planEmail({ ...input(rows), lastSentAt: "2026-12-11T21:43:00Z", hasShown: true });
    expect(withHistory.newIds).toEqual(["unseen"]);
    const without = planEmail({ ...input(rows), lastSentAt: "2026-12-11T21:43:00Z" });
    expect(without.newIds).toEqual([]);
  });
  it("leaves the legend alone when nothing moved", () => {
    const i = input([row("a", { fit: "High" })]);
    expect(renderEmail(i, planEmail(i)).html).not.toContain("Moved up");
  });
});

describe("patch D19: a newer posting of an RFP the client has seen", () => {
  it("is Moved up when it now rates higher, not New", () => {
    const i = { ...input([row("repost", { fit: "Medium", firstSeenAt: "2026-12-14T00:00:00Z", shownFit: "Low" })]), lastSentAt: "2026-12-11T21:43:00Z", hasShown: true };
    const p = planEmail(i);
    expect(p.newIds).toEqual([]);
    expect(p.movedIds).toEqual(["repost"]);
  });
  it("carries no tag when it rates the same", () => {
    const i = { ...input([row("repost", { fit: "High", firstSeenAt: "2026-12-14T00:00:00Z", shownFit: "High" })]), lastSentAt: "2026-12-11T21:43:00Z", hasShown: true };
    const p = planEmail(i);
    expect(p.newIds).toEqual([]);
    expect(p.movedIds).toEqual([]);
  });
});
