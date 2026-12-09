import { describe, it, expect } from "vitest";
import { coverageOf, summarize, siteOf, senderSites, bandOf, coverageLine, REACHED, type HistoryIn, type CoverageCtx } from "@/lib/rfp-coverage";

// Made-up history rows; nothing here is a real client's.
const h = (key: string, url: string | null, score: number | null, title = `Solicitation ${key}`, deadline: string | null = "2026-06-01"): HistoryIn =>
  ({ key, url, title, org: "Org", deadline, score, status: "logged" });

const ctx: CoverageCtx = {
  known: [{ title: "Marketing and Communications Services", url: "https://procurement.opengov.com/portal/clevelandoh/projects/277889", number: null, due_at: null }],
  watchedHosts: ["www.kent.edu"],
  waitingHosts: ["www.columbuslibrary.org"],
  senderDomains: ["noreply@bidnet.com", "notices@opengov.com"],
  today: "2026-12-09",
};

describe("sites", () => {
  it("reduce a host to the part that names the buyer", () => {
    expect(siteOf("procurement.opengov.com")).toBe("opengov.com");
    expect(siteOf("www.kent.edu")).toBe("kent.edu");
    expect(siteOf("app.cuyahogacounty.gov")).toBe("cuyahogacounty.gov");
    expect(siteOf("ci.dublin.oh.us")).toBe("dublin.oh.us");
    expect(siteOf("ohiobuys.ohio.gov")).toBe("ohiobuys.ohio.gov");
    expect(siteOf("development.ohio.gov")).toBe("development.ohio.gov");
    expect(siteOf(null)).toBeNull();
  });
  it("map a platform's mail domain to where its notices live", () => {
    const s = senderSites(["noreply@bidnet.com", "x@gobonfire.com", "y@cincinnati-oh.gov"]);
    expect([...s].sort()).toEqual(["bidnetdirect.com", "bonfirehub.com", "cincinnati-oh.gov"]);
  });
});

describe("the coverage check", () => {
  const rows = coverageOf([
    h("found-url", "https://procurement.opengov.com/portal/clevelandoh/projects/277889/", 4),
    h("found-title", "https://somewhere.org/x", 3, "Marketing & Communications Services"),
    h("federal", "https://sam.gov/opp/abc/view", 3),
    h("watched", "https://www.kent.edu/procurement/bids", 5),
    h("registered", "https://www.bidnetdirect.com/ohio/solicitations/123", 4),
    h("opengov-other", "https://procurement.opengov.com/portal/montgomeryoh/projects/5", 3),
    h("lead", "https://www.rfpmart.com/123.html", 2),
    h("waiting", "https://www.columbuslibrary.org/rfp", 4),
    h("gap-a", "https://www.flyclevelandhopkins.com/rfp/1", 5, "Airport brand", "2026-12-20"),
    h("gap-b", "https://www.flyclevelandhopkins.com/rfp/2", 3),
    h("gap-c", "https://www.dublinohiousa.gov/rfp", 2),
    h("nourl", null, null),
  ], ctx);
  const cls = Object.fromEntries(rows.map(r => [r.key, r.cls]));

  it("puts each Scout row in one class, first match wins", () => {
    expect(cls).toEqual({
      "found-url": "found", "found-title": "found", federal: "federal", watched: "watched", registered: "registered",
      "opengov-other": "registered", lead: "lead", waiting: "waiting", "gap-a": "gap", "gap-b": "gap", "gap-c": "gap", nourl: "gap",
    });
  });

  it("sums by class and score band, counts what is still open, and ranks the gaps best first", () => {
    const s = summarize(rows);
    expect(s.total).toBe(12);
    expect(s.reached).toBe(rows.filter(r => REACHED.includes(r.cls)).length);
    expect(s.reached).toBe(7);
    expect(s.worthIt).toBe(9);
    expect(s.reachedWorthIt).toBe(6);
    expect(s.byBand.strong.gap).toBe(1);
    expect(s.openNow).toEqual({ total: 1, reached: 0 });
    expect(s.gaps[0]).toMatchObject({ site: "flyclevelandhopkins.com", count: 2, best: 5, open: 1 });
    expect(s.gaps.map(g => g.site)).toContain("(no web address)");
    expect(s.waiting[0]!.site).toBe("columbuslibrary.org");
    expect(coverageLine(s)).toBe("The portal reaches 6 of the 9 solicitations the Scout scored 3 or more (67%), and 7 of all 12 it logged.");
    expect(coverageLine(summarize([]))).toMatch(/No RFP Scout history/);
  });

  it("bands scores", () => {
    expect([bandOf(5), bandOf(4), bandOf(3), bandOf(2), bandOf(null)]).toEqual(["strong", "strong", "fair", "low", "low"]);
  });
});
