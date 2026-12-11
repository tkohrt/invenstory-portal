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

describe("the email (patch D4)", () => {
  it("renders agency names and titles readably", () => {
    const i = input([row(1)]);
    const e = renderEmail(i, planEmail(i));
    expect(e.html).toContain("Department of the Interior");
    expect(e.html).not.toContain("INTERIOR, DEPARTMENT");
    expect(e.text).toContain("Notice 1 (Department of the Interior)");
  });
});

describe("SAM title codes (D11)", () => {
  it("drops the product and service code in front of a title", () => {
    expect(displayTitle("R--Department of Energy's (DOE) Energy Dominance Financing")).toBe("Department of Energy's (DOE) Energy Dominance Financing");
    expect(displayTitle("Z2DA--REPAIR BLDG 12")).toBe("Repair Bldg 12");
    expect(displayTitle("9905--Equipment - Main Lobby Wayfinding Signage")).toBe("Equipment - Main Lobby Wayfinding Signage");
    expect(displayTitle("T-SHIRTS FOR 250TH ANNIVERSARY")).toBe("T-Shirts for 250th Anniversary");
  });
});
