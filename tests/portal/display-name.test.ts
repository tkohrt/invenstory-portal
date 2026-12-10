import { describe, expect, it } from "vitest";
import { displayAgency, displayTitle } from "../../lib/display-name";
import { planEmail, renderEmail, type EmailInput, type EmailRow } from "../../lib/rfp-email";

describe("displayAgency (patch D4)", () => {
  it.each([
    ["INTERIOR, DEPARTMENT OF THE", "Department of the Interior"],
    ["VETERANS AFFAIRS, DEPARTMENT OF", "Department of Veterans Affairs"],
    ["HOUSING AND URBAN DEVELOPMENT, DEPARTMENT OF", "Department of Housing and Urban Development"],
    ["TREASURY, DEPARTMENT OF THE", "Department of the Treasury"],
    ["SENATE, THE", "The Senate"],
    ["DEPT OF DEFENSE", "Department of Defense"],
    ["UNITED STATES AGENCY FOR GLOBAL MEDIA, BBG", "United States Agency for Global Media, BBG"],
    ["GOVERNMENT NATIONAL MORTGAGE ASSOCIATION (GNMA)", "Government National Mortgage Association (GNMA)"],
    ["NATIONAL AERONAUTICS AND SPACE ADMINISTRATION", "National Aeronautics and Space Administration"],
  ])("%s", (raw, want) => expect(displayAgency(raw)).toBe(want));
  it("leaves a name typed in mixed case alone", () => {
    expect(displayAgency("City of Cleveland, Department of Port Control")).toBe("City of Cleveland, Department of Port Control");
    expect(displayAgency(null)).toBeNull();
  });
});

describe("displayTitle (patch D4)", () => {
  it("title cases capitals and keeps acronyms and numbers", () => {
    expect(displayTitle("ARROW CANYON KIOSK SIGNS DESIGN AND PURCHASE")).toBe("Arrow Canyon Kiosk Signs Design and Purchase");
    expect(displayTitle("BILLBOARD MEDIA BUY FOR DAYTON VA MEDICAL CENTER")).toBe("Billboard Media Buy for Dayton VA Medical Center");
    expect(displayTitle("T-SHIRTS FOR 250TH ANNIVERSARY, PHASE II")).toBe("T-Shirts for 250th Anniversary, Phase II");
  });
  it("leaves a mixed-case title alone", () => expect(displayTitle("Marketing Services for CLE")).toBe("Marketing Services for CLE"));
});

const row = (k: number, o: Partial<EmailRow> = {}): EmailRow => ({
  noticeId: `n${k}`, title: `NOTICE ${k}`, agency: "INTERIOR, DEPARTMENT OF THE", dueAt: `2027-01-${String(10 + k).padStart(2, "0")}T17:00:00Z`, dueDateOnly: false,
  url: `https://sam.gov/opp/${k}`, solicitation: null, contactName: null, contactEmail: null,
  region: "primary", net: "best", action: "bid", fit: "High", rationale: null, clientQuote: null,
  checks: [], scoutNote: null, firstSeenAt: "2026-12-10T10:00:00Z", statedValue: null, clientTriage: null, ...o,
});
const input = (rows: EmailRow[]): EmailInput => ({
  client: "Underdogs", today: new Date("2026-12-10T15:00:00Z"), lastSentAt: "2026-12-09T15:00:00Z", rows, watches: [],
  link: (id, v) => `https://x/f/${id}/${v}`, portalUrl: "https://portal.forgranted.com",
});

describe("Top actions (patch D4)", () => {
  it("is left out of an edition with five or fewer opportunities", () => {
    const i = input([row(1), row(2), row(3)]);
    const p = planEmail(i);
    expect(p.top).toEqual([]);
    const e = renderEmail(i, p);
    expect(e.html).not.toContain("Top actions");
    expect(e.text).not.toContain("TOP ACTIONS");
  });
  it("shows on a busy edition", () => {
    const i = input([1, 2, 3, 4, 5, 6].map(k => row(k)));
    const p = planEmail(i);
    expect(p.top).toHaveLength(3);
    expect(renderEmail(i, p).html).toContain("Top actions");
  });
  it("renders agency names and titles readably", () => {
    const i = input([row(1)]);
    const e = renderEmail(i, planEmail(i));
    expect(e.html).toContain("Department of the Interior");
    expect(e.html).not.toContain("INTERIOR, DEPARTMENT");
    expect(e.text).toContain("Notice 1 (Department of the Interior)");
  });
});
