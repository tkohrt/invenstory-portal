// The RFP Scout's lessons as rules (patch A, Rubric v1.2). Pure.
import { describe, it, expect } from "vitest";
import { scopeFilter, regionOf, statedValue, dealBreakerHits, netOf, statesNamed } from "@/lib/rfp-screen-rules";
import { screenRfp, type RfpNoticeInput } from "@/lib/rfp-rubric";
import { GOLDEN_ROWS, GOLDEN_GATES, GOLDEN_AS_OF } from "@/lib/rfp-golden";
import type { DealBreaker } from "@/lib/rfp-profile";

const n = (title: string, description = "", o: Partial<RfpNoticeInput> = {}): RfpNoticeInput =>
  ({ title, description, notice_type: "solicitation", evidence_tier: "T1", jurisdiction: "state_local", ...o });
const geo = { geoPrimary: ["OH"], geoSecondary: ["IN", "KY", "MI", "PA", "WV"], nationalFrom: "2026-12-14" };
const before = new Date("2026-12-05T12:00:00Z"), after = new Date("2026-12-20T12:00:00Z");

describe("scope filters", () => {
  it("passes on ad-space sales and concessions (GCRTA 2026-136)", () => {
    expect(scopeFilter(n("Transit and Shelter Advertising Sales", "GCRTA seeks a contractor to sell advertising on buses and shelters."))?.rule).toBe("ad_space");
    expect(scopeFilter(n("Airport Advertising Concession Program"))?.rule).toBe("ad_space");
  });
  it("passes on legal-notice advertising, billboard leases and space rental", () => {
    expect(scopeFilter(n("Publication of Legal Notices", "Newspaper of general circulation for legal advertising."))?.rule).toBe("legal_notice");
    expect(scopeFilter(n("Billboard Lease at County Property"))?.rule).toBe("ad_space");
    expect(scopeFilter(n("Advertising Space Rental, Convention Center"))?.rule).toBe("ad_space");
  });
  it("passes on sponsorship sales unless the vendor makes something", () => {
    expect(scopeFilter(n("Sponsorship Sales Agent", "Secure corporate sponsors for the stadium on commission."))?.rule).toBe("sponsorship");
    expect(scopeFilter(n("Sponsorship Program", "Sponsorship sales plus sponsor package design, graphics and activation fabrication."))).toBeNull();
  });
  it("leaves agency work alone", () => {
    expect(scopeFilter(n("Marketing and Communications Services", "Brand strategy, creative services and paid media planning."))).toBeNull();
    expect(scopeFilter(n("Advertising Agency of Record", "Creative, media buying, and campaign development."))).toBeNull();
  });
  it("applies the profile's own words to filter out", () => {
    expect(scopeFilter(n("Printing of Ballots"), ["printing of ballots"])?.rule).toBe("negative_keyword");
    expect(scopeFilter(n("Brand refresh"), ["ballot"])).toBeNull();
  });
  it("never fires on the 20 BKL golden rows", () => {
    for (const r of GOLDEN_ROWS) expect(scopeFilter(r.notice), r.id).toBeNull();
  });
});

describe("region", () => {
  it("is null without a geography", () => {
    expect(regionOf(n("x"), { geoPrimary: [], geoSecondary: [], nationalFrom: null }, before)).toBeNull();
  });
  it("uses the place of performance first, then named states", () => {
    expect(regionOf(n("Outreach", "", { place_state: "OH" }), geo, before)?.region).toBe("primary");
    expect(regionOf(n("Tourism marketing for Visit Kentucky"), geo, before)?.region).toBe("secondary");
    expect(regionOf(n("City of Phoenix, AZ brand campaign"), geo, before)?.region).toBe("outside");
    expect(regionOf(n("City of Phoenix, AZ brand campaign"), geo, after)?.region).toBe("national");
    expect(regionOf(n("Agency of record"), geo, before)?.region).toBe("unknown");
  });
  it("does not read West Virginia as Virginia", () => {
    expect(statesNamed(n("West Virginia Tourism Office creative"))).toEqual(["WV"]);
  });
  it("treats OSU as possibly Oklahoma or Oregon State", () => {
    expect(regionOf(n("OSU Athletics Brand Campaign"), geo, before)?.ambiguousOsu).toBe(true);
    expect(regionOf(n("OSU Athletics Brand Campaign", "Stillwater campus"), geo, before)?.region).toBe("outside");
    expect(regionOf(n("OSU Wexner marketing", "Columbus, Ohio"), geo, before)?.region).toBe("primary");
  });
  it("in the screen: outside passes, ambiguous OSU cannot be scored, unknown goes on to fit", () => {
    const p = { ...geo, negativeKeywords: [], dealBreakers: [] };
    expect(screenRfp(n("Destination marketing, State of Arizona"), {}, before, p).action).toBe("pass");
    expect(screenRfp(n("OSU Athletics Brand Campaign"), {}, before, p).action).toBe("cannot_score");
    expect(screenRfp(n("Brand refresh and website"), {}, before, p).action).toBeNull();
  });
});

describe("stated value", () => {
  it("reads a budget, not a bond or an hourly rate", () => {
    expect(statedValue("OhioMHAS has a budget of $100,000.00 for this project.")).toBe(100000);
    expect(statedValue("Not to exceed $99,800.")).toBe(99800);
    expect(statedValue("$5-25M annual media buying scope")).toBe(25000000);
    expect(statedValue("A performance bond of $1,000,000 is required.")).toBeNull();
    expect(statedValue("Rates up to $150 per hour.")).toBeNull();
    expect(statedValue("Brand refresh.")).toBeNull();
  });
});

describe("deal-breakers", () => {
  const breakers: DealBreaker[] = [
    { key: "mbe_set_aside", mode: "check", threshold: null, note: "" },
    { key: "min_years", mode: "check", threshold: null, note: "" },
    { key: "min_employees", mode: "fail", threshold: 10, note: "" },
    { key: "bonding", mode: "fail", threshold: 500000, note: "" },
    { key: "prevailing_wage", mode: "fail", threshold: null, note: "" },
  ];
  it("shows an MBE set-aside as check, and reads OhioBuys' 'MBE Set Aside No' as none", () => {
    expect(dealBreakerHits(n("Booth design", "This is an MBE set-aside: only certified MBE firms may bid."), breakers)).toEqual([
      expect.objectContaining({ key: "mbe_set_aside", standing: "check" }),
    ]);
    expect(dealBreakerHits(n("Creative Services", "Round # 1 MBE Set Aside No Begin Date"), breakers)).toEqual([]);
  });
  it("shows years in business as check while the founding date is unknown (Dublin's 5 years)", () => {
    const h = dealBreakerHits(n("Marketing agency", "Firms must have a minimum of five (5) years in business."), breakers);
    expect(h).toEqual([expect.objectContaining({ key: "min_years", standing: "check" })]);
    expect(h[0]!.reason).toMatch(/5 years/);
    const known = breakers.map(b => b.key === "min_years" ? { ...b, threshold: 8 } : b);
    expect(dealBreakerHits(n("x", "at least 5 years in business"), known)).toEqual([]);
  });
  it("fails a headcount, a bond or prevailing wage the client cannot meet", () => {
    expect(dealBreakerHits(n("x", "Vendor must have at least 50 full-time employees."), breakers)[0]).toMatchObject({ key: "min_employees", standing: "blocked" });
    expect(dealBreakerHits(n("x", "A performance bond of $750,000 is required."), breakers)[0]).toMatchObject({ key: "bonding", standing: "blocked" });
    expect(dealBreakerHits(n("x", "A performance bond of $100,000 is required."), breakers)).toEqual([]);
    expect(dealBreakerHits(n("x", "Prevailing wage rates apply to all labor."), breakers)[0]).toMatchObject({ key: "prevailing_wage", standing: "blocked" });
  });
  it("in the screen: a check never closes; a fail skips as prime", () => {
    const p = { ...geo, negativeKeywords: [], dealBreakers: breakers };
    const s = screenRfp(n("Ohio brand campaign", "Minimum of 5 years in business required."), {}, before, p);
    expect(s.gateResult).toBe("check");
    expect(s.action).toBeNull();
    expect(screenRfp(n("Ohio brand campaign", "Must have at least 50 employees."), {}, before, p).action).toBe("skip_team");
  });
});

describe("nets", () => {
  const floors = { floorBest: 50000, floorWide: null };
  it("puts strong fits over the floor in Best, the rest of what is shown in Wide", () => {
    expect(netOf({ action: "bid", fit: "High", gate_result: "check", stated_value: null }, floors)).toBe("best");
    expect(netOf({ action: "lean_bid", fit: "Medium", gate_result: "open", stated_value: 30000 }, floors)).toBe("wide");
    expect(netOf({ action: "watch", fit: "Medium", gate_result: "open", stated_value: null }, floors)).toBe("wide");
    expect(netOf({ action: "pass", fit: "Low", gate_result: "open", stated_value: null }, floors)).toBeNull();
  });
  it("patch C: shows nothing with no fit judgment (an unjudged watch is not a Wide net row)", () => {
    expect(netOf({ action: "watch", fit: null, gate_result: "open", stated_value: null }, floors)).toBeNull();
    expect(netOf({ action: "watch_gate_plan", fit: null, gate_result: "check", stated_value: null }, floors)).toBeNull();
  });
});

describe("the BKL golden set is unchanged by v1.2 without a profile", () => {
  it("screens every row as before", () => {
    for (const r of GOLDEN_ROWS) {
      const s = screenRfp(r.notice, GOLDEN_GATES, GOLDEN_AS_OF);
      expect(s.scope, r.id).toBeNull();
      expect(s.region, r.id).toBeNull();
    }
  });
});
