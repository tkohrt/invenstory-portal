// Patch D9: one RFP however many times it was posted, from the 11 December email.
import { describe, it, expect } from "vitest";
import { oneRowPerRfp, saysClosed, groupPostings, type Posting } from "@/lib/rfp-versions";

type Row = { noticeId: string; title: string; solicitation: string | null; agency: string | null; url: string | null; firstSeenAt: string; clientTriage: string | null };
const row = (noticeId: string, o: Partial<Row> = {}): Row => ({ noticeId, title: noticeId, solicitation: null, agency: null, url: null, firstSeenAt: "2026-12-10T00:00:00Z", clientTriage: null, ...o });
const run = (rows: Row[], posted: Record<string, { at: string; text?: string }>, known: Posting[] = []) =>
  oneRowPerRfp(rows, new Map(rows.map(r => [r, { id: r.noticeId, solicitation: r.solicitation, agency: r.agency, url: r.url, postedAt: posted[r.noticeId]?.at ?? null, text: posted[r.noticeId]?.text ?? null }])), known);

describe("one row per RFP", () => {
  it("shows the band BPA once, the newest posting", () => {
    const a = row("ae1e", { solicitation: "FA706027Q0001", agency: "DEPT OF DEFENSE", url: "https://sam.gov/workspace/contract/opp/ae1e/view" });
    const b = row("3653", { solicitation: "FA706027Q0001", agency: "DEPT OF DEFENSE", url: "https://sam.gov/workspace/contract/opp/3653/view" });
    const out = run([a, b], { ae1e: { at: "2026-12-08T16:08:50Z" }, "3653": { at: "2026-12-09T11:37:06Z" } });
    expect(out.map(r => r.noticeId)).toEqual(["3653"]);
  });
  it("shows Cleveland Marketing Services once when two pages link to the same OpenGov project", () => {
    const city = row("tip:city", { agency: "City of Cleveland", url: "https://procurement.opengov.com/portal/clevelandoh/projects/318077" });
    const air = row("tip:air", { agency: "Cleveland Airport System", url: "https://procurement.opengov.com/portal/clevelandoh/projects/318077" });
    const out = run([{ ...city, dueAt: "2027-01-20T21:00:00Z" } as Row, air], { "tip:city": { at: "2026-11-16" }, "tip:air": { at: "2026-11-17" } });
    expect(out).toHaveLength(1);
    expect(out[0].noticeId).toBe("tip:city"); // the copy with the due date, though the other was posted a day later
  });
  it("drops the Commercial Solutions Opening when its newest posting says the Area of Interest is closed", () => {
    const sol = { solicitation: "FA300225SC002", agency: "DEPT OF DEFENSE" };
    const rows = [row("d88f", sol), row("73bf", sol), row("ced6", sol)];
    const out = run(rows, {
      d88f: { at: "2026-07-29", text: "The 338th Enterprise Sourcing Squadron issues this Commercial Solutions Opening." },
      "73bf": { at: "2026-08-13", text: "AoI 0002 Area of Interest 0002 - Media and Creative Products" },
      ced6: { at: "2026-12-01", text: "AoI 0002 - THIS AREA OF INTEREST (AOI 2) IS CURRENTLY CLOSED AND ARCHIVED, WHITE PAPERS WILL NO LONGER BE ENTERTAINED." },
    });
    expect(out).toEqual([]);
  });
  it("counts a newer closure notice from the index that was never judged", () => {
    const r = row("old", { solicitation: "ABC-123", agency: "City of X" });
    const known: Posting[] = [{ id: "new", solicitation: "ABC-123", agency: "City of X", url: null, postedAt: "2026-12-05", text: "This solicitation has been cancelled." }];
    expect(run([r], { old: { at: "2026-11-01", text: "Request for proposals." } }, known)).toEqual([]);
  });
  it("keeps a vote given on an older posting, and Not for us wins", () => {
    const sol = { solicitation: "FA706027Q0001", agency: "DEPT OF DEFENSE" };
    expect(run([row("a", { ...sol, clientTriage: "worth_a_look" }), row("b", sol)], { a: { at: "2026-12-08" }, b: { at: "2026-12-09" } })[0])
      .toMatchObject({ noticeId: "b", clientTriage: "worth_a_look" });
    expect(run([row("a", { ...sol, clientTriage: "not_for_us" }), row("b", { ...sol, clientTriage: "worth_a_look" })], { a: { at: "2026-12-08" }, b: { at: "2026-12-09" } })[0].clientTriage).toBe("not_for_us");
  });
  it("does not merge the same number at different agencies, or rows with nothing in common", () => {
    expect(run([row("a", { solicitation: "RFP-2027-01", agency: "City of Akron" }), row("b", { solicitation: "RFP-2027-01", agency: "Summit County" })], {})).toHaveLength(2);
    expect(run([row("a"), row("b")], {})).toHaveLength(2);
  });
  it("groups through a shared link even when only one posting has the number", () => {
    const g = groupPostings([
      { id: "a", solicitation: "X-1001", agency: "A", url: "https://a.gov/rfp/1", postedAt: "2026-12-01" },
      { id: "b", solicitation: null, agency: "A", url: "https://a.gov/rfp/1", postedAt: "2026-12-02" },
    ]);
    expect(g).toHaveLength(1);
  });
});

describe("saysClosed", () => {
  it.each([
    ["THIS AREA OF INTEREST (AOI 2) IS CURRENTLY CLOSED AND ARCHIVED", true],
    ["This solicitation has been cancelled.", true],
    ["CANCELLATION: the RFP below is withdrawn", true],
    ["Proposals are due January 5. The office is closed on holidays.", false],
    ["Request for Proposals for marketing services.", false],
  ])("%s", (text, want) => expect(saysClosed({ text })).toBe(want));
  it("reads a cancellation notice type", () => expect(saysClosed({ text: "", typeRaw: "Cancellation" })).toBe(true));
});

import { logoHtml } from "@/lib/rfp-email";
describe("logo (D9)", () => {
  it("centers the hosted monogram, with alt text", () => {
    const h = logoHtml("https://portal.forgranted.com");
    expect(h).toContain(`text-align:center`);
    expect(h).toContain(`src="https://portal.forgranted.com/forgranted-logo.png"`);
    expect(h).toContain(`alt="For Granted"`);
  });
  it("leaves it out when the portal address is not safe", () => expect(logoHtml("javascript:alert(1)")).toBe(""));
});
