// Patch D9: one RFP however many times it was posted, from the 11 December email.
import { describe, it, expect } from "vitest";
import { oneRowPerRfp, saysClosed, groupPostings, setAsideFromText, type Posting, type ReviewOpts } from "@/lib/rfp-versions";

type Row = { noticeId: string; title: string; solicitation: string | null; agency: string | null; url: string | null; firstSeenAt: string; clientTriage: string | null; dueAt?: string | null; checks?: string[] };
const row = (noticeId: string, o: Partial<Row> = {}): Row => ({ noticeId, title: noticeId, solicitation: null, agency: null, url: null, firstSeenAt: "2026-12-10T00:00:00Z", clientTriage: null, ...o });
const NOW = new Date("2026-12-11T12:00:00Z");
const run = (rows: Row[], posted: Record<string, { at: string; text?: string; setAside?: string }>, known: Posting[] = [], opts: Omit<ReviewOpts, "now"> = {}) =>
  oneRowPerRfp(rows, new Map(rows.map(r => [r, { id: r.noticeId, solicitation: r.solicitation, agency: r.agency, url: r.url, postedAt: posted[r.noticeId]?.at ?? null, text: posted[r.noticeId]?.text ?? null, setAside: posted[r.noticeId]?.setAside ?? null }])), known, { now: NOW, ...opts });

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

describe("probably closed: no due date and nothing posted for 90 days (D10)", () => {
  it("drops the Summit County ADM campaign posted in February", () => {
    expect(run([row("adm", { agency: "County of Summit ADM Board", url: "https://admboard.org/rfp" })], { adm: { at: "2026-02-18" } })).toEqual([]);
  });
  it("keeps a recent posting with no due date, and an old one that states a future due date", () => {
    expect(run([row("new", { url: "https://a.org/1" })], { new: { at: "2026-11-30" } })).toHaveLength(1);
    expect(run([row("old", { url: "https://a.org/2", dueAt: "2027-01-20T00:00:00Z" })], { old: { at: "2026-02-01" } })).toHaveLength(1);
  });
});

describe("eligibility from the newest posting (D10)", () => {
  const sol = { solicitation: "FA706027Q0001", agency: "DEPT OF DEFENSE", dueAt: "2026-12-29T22:00:00Z" };
  const third: Posting = { id: "3b3d", ...sol, url: null, postedAt: "2026-12-09T13:40:24Z", setAside: "SDVOSBC",
    text: "**This acquisition is set aside solely for Service-Disabled Veteran Owned Small Businesses and Woman Owned Small Businesses. A total of 4 awardees will be selected**" };
  it("reads set-asides stated in words", () => {
    expect(setAsideFromText(third.text).sort()).toEqual(["SDVOSBC", "WOSB"]);
    expect(setAsideFromText("This procurement is a total small business set-aside.")).toEqual(["SBA"]);
    expect(setAsideFromText("Open to all businesses; women-owned firms are encouraged.")).toEqual([]);
  });
  it("drops the band BPA once the client is known to hold neither status", () => {
    const no = { set_asides: { statuses: { sdvosb: "no", wosb: "no" } } } as unknown as ReviewOpts["answers"];
    expect(run([row("3653", { ...sol, checks: [] })], { "3653": { at: "2026-12-09T11:37:06Z", setAside: "SDVOSBC" } }, [third], { answers: no })).toEqual([]);
  });
  it("keeps it while the statuses are unanswered, with the newest posting's set-aside as the check", () => {
    const out = run([row("3653", { ...sol, checks: ["SAM.gov registration has not been confirmed.", "Set aside for Service-disabled veteran-owned (SDVOSB): not confirmed for this client."] })],
      { "3653": { at: "2026-12-09T11:37:06Z", setAside: "SDVOSBC" } }, [third]);
    expect(out).toHaveLength(1);
    expect(out[0].checks).toHaveLength(2);
    expect(out[0].checks![1]).toBe("Set aside for Service-disabled veteran-owned (SDVOSB) or Woman-owned small business (WOSB): not confirmed for this client.");
  });
  it("keeps it when the client holds one of the statuses", () => {
    const wosb = { set_asides: { statuses: { sdvosb: "no", wosb: "yes" } } } as unknown as ReviewOpts["answers"];
    const out = run([row("3653", { ...sol, checks: ["Set aside for Service-disabled veteran-owned (SDVOSB): not confirmed for this client."] })], { "3653": { at: "2026-12-09T11:37:06Z", setAside: "SDVOSBC" } }, [third], { answers: wosb });
    expect(out).toHaveLength(1);
    expect(out[0].checks).toEqual([]);
  });
});

describe("patch D15: a newer posting whose deadline has passed", () => {
  const now = new Date("2026-12-11T15:00:00Z");
  const row = { noticeId: "old", solicitation: "W50S6X26Q0008", agency: "DEPT OF DEFENSE", url: "https://sam.gov/opp/old/view", firstSeenAt: "2026-11-17T00:00:00Z", clientTriage: null, dueAt: "2029-07-27T03:59:00Z" };
  const posting = new Map([[row, { id: "old", solicitation: row.solicitation, agency: row.agency, url: row.url, postedAt: "2026-07-15T13:30:00Z", dueAt: row.dueAt }]]);
  it("drops the RFP, whatever date the older posting carries", () => {
    const newer = { id: "new", solicitation: row.solicitation, agency: row.agency, url: "https://sam.gov/opp/new/view", postedAt: "2026-08-24T15:26:00Z", dueAt: "2026-09-01T16:00:00Z" };
    expect(oneRowPerRfp([row], posting, [newer], { now })).toEqual([]);
  });
  it("keeps it when the newer posting is still open or states no deadline", () => {
    const open = { id: "new", solicitation: row.solicitation, agency: row.agency, url: "https://sam.gov/opp/new/view", postedAt: "2026-08-24T15:26:00Z", dueAt: "2027-01-15T16:00:00Z" };
    expect(oneRowPerRfp([row], posting, [open], { now })).toHaveLength(1);
    expect(oneRowPerRfp([row], posting, [{ ...open, dueAt: null }], { now })).toHaveLength(1);
  });
});

describe("patch D19: what the client last saw travels with the RFP, not the posting", () => {
  const now = new Date("2026-12-15T15:00:00Z");
  const mk = (id: string, shownFit?: string) => ({ noticeId: id, solicitation: "W9124D27QA004", agency: "DEPT OF DEFENSE", url: `https://sam.gov/opp/${id}/view`, firstSeenAt: "2026-12-01T00:00:00Z", clientTriage: null, dueAt: "2026-12-29T17:00:00Z", ...(shownFit ? { shownFit } : {}) });
  it("carries a fit shown on an older posting onto the row that represents the RFP now", () => {
    const older = mk("older", "Low"), newer = mk("newer");
    const posting = new Map([
      [older, { id: "older", solicitation: older.solicitation, agency: older.agency, url: older.url, postedAt: "2026-12-01T00:00:00Z" }],
      [newer, { id: "newer", solicitation: newer.solicitation, agency: newer.agency, url: newer.url, postedAt: "2026-12-10T00:00:00Z" }],
    ]);
    const out = oneRowPerRfp([older, newer], posting, [], { now });
    expect(out).toHaveLength(1);
    expect(out[0]!.noticeId).toBe("newer");
    expect(out[0]!.shownFit).toBe("Low");
  });
});
