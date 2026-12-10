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
  it("puts new rows in Best or Wide, soonest first; old ones only when due soon", () => {
    const p = planEmail(input([
      row("a", { dueAt: "2026-12-20T17:00:00Z" }), row("b"), row("c", { net: "wide", fit: "Low", action: "pass" }),
      row("old-soon", { firstSeenAt: "2026-11-01T00:00:00Z", dueAt: "2026-12-12T17:00:00Z" }),
      row("old-late", { firstSeenAt: "2026-11-01T00:00:00Z" }),
    ]));
    expect(p.best.map(r => r.noticeId)).toEqual(["a", "b"]);
    expect(p.wide.map(r => r.noticeId)).toEqual(["c"]);
    expect(p.due.map(r => r.noticeId)).toEqual(["old-soon"]);
    expect(p.top).toEqual([]); // D4: four opportunities is not a busy edition
    expect(p.monday).toBe(true);
  });
  it("leaves out what was turned down, has no link, is past due or is not shown", () => {
    const p = planEmail(input([
      row("no", { clientTriage: "not_for_us" }), row("nolink", { url: null }),
      row("past", { dueAt: "2026-12-01T00:00:00Z" }), row("hidden", { net: null }),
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
  it("escapes notice text, links the issuer, and carries both buttons per row", () => {
    const i = input([row("a", { title: "<script>x</script> & Co", url: "javascript:alert(1)" }), row("b", { clientQuote: "We build brands" })]);
    const r = renderEmail(i, planEmail({ ...i, rows: i.rows.map(x => x.noticeId === "a" ? { ...x, url: "https://ok.gov/a" } : x) }));
    expect(r.html).not.toContain("<script>x");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("https://ok.gov/a");
    expect(r.html.match(/Worth a look<\/a>/g)).toHaveLength(2);
    expect(r.html.match(/Not for us<\/a>/g)).toHaveLength(2);
    expect(r.html).toContain("We build brands");
    expect(r.subject).toBe("RFPs for Underdogs, Monday, December 7: 2 best fits, 0 on the wide net");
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
