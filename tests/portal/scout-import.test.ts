// The RFP Scout import's parsing (patch A). A made-up file in the Scout's
// shape: no client's data is in this repository.
import { describe, it, expect } from "vitest";
import { parseScoutState, expectedFor, dayOf, normUrl } from "@/lib/scout-import";

const state = {
  last_scan: "2026-11-18T12:30:00Z", scan_count: 3,
  seen_rfps: [
    { url: "https://example.gov/bids/brand", title: "Brand Refresh and Website", org: "Example Airport", first_seen: "2026-04-14", deadline: "2026-05-01", status: "closed", relevance_score: 4, notes: "Strong fit." },
    { url: "https://example.gov/bids/brand", title: "Brand Refresh and Website", org: "Example Airport", first_seen: "2026-04-15", deadline: "2026-05-01", status: "closed", relevance_score: 4 },
    { url: "https://www.rfpmart.com/x", title: "Request for Information: Tourism Marketing", org: "Example CVB", first_seen: "2026-05-01", deadline: "2026-05-20", status: "closed", relevance_score: 3, scope: "Destination marketing ideas." },
    { url: "https://example.gov/watch", title: "Annual marketing agency", org: "Example City", first_seen: "2026-05-01", deadline: "", status: "org_watch", relevance_score: 4 },
    { url: "https://example.gov/x", title: "Janitorial", org: "Example County", first_seen: "bad", deadline: "2026-06-01 (est.)", status: "rejected_no_fit", relevance_score: 1 },
    { url: "https://example.gov/y", title: "Booth design", org: "State Fair", first_seen: "2026-06-01", deadline: "2026-07-01", status: "closed_dealbreaker_mbe_setaside", relevance_score: 4 },
    { url: "https://example.gov/z", title: "Tobacco campaign", org: "Example Health", first_seen: "2026-06-01", deadline: "2026-07-01", status: "closed", relevance_score: 1, notes: "Budget $15,000, BELOW $50K FLOOR." },
    { url: "https://example.gov/w", title: "City destination branding RFI (likely Bremerton)", org: "Unnamed city", first_seen: "2026-06-01", deadline: "2026-07-01", status: "rejected_out_of_geography", relevance_score: 1 },
    { url: "https://example.gov/v", title: "Destination marketing, City of Laredo, Texas", org: "Laredo CVB", first_seen: "2026-06-01", deadline: "2026-07-01", status: "rejected_out_of_geography", relevance_score: 1 },
    { title: "" }, "junk",
  ],
  cycle_watches: [
    { org: "Example City", type: "Annual marketing agency", next_expected_issue: "2026-08-01 (if annual)", monitor_at: "https://example.gov/bids", notes: "Watch August." },
    { org: "Example City", type: "Annual marketing agency", notes: "Duplicate entry." },
    { nope: true },
  ],
  agency_of_record_intel: { example_airport_aor: { agency: "Some Agency", since: "2013", implication: "Locked." } },
  discovery_sources_found: [
    "https://www.example.gov/rfps/ (Example standing RFP page — scan 53)",
    "https://www.example.gov/rfps",
    "https://www.rfpalooza.com/midwest",
    { url: "https://college.example.edu/bids", org: "Example College", type: "community college", notes: "Bid page." },
    "Example Visitors Bureau (Tier 3 cycle-watch; added scan 29)",
    42,
  ],
};

describe("parseScoutState", () => {
  const r = parseScoutState(state);
  if ("error" in r) throw new Error(r.error);
  it("refuses a file that is not the Scout's", () => {
    expect(parseScoutState([])).toHaveProperty("error");
    expect(parseScoutState({ a: 1 })).toHaveProperty("error");
  });
  it("keeps every titled row, with unique keys, clean dates and scores", () => {
    expect(r.history).toHaveLength(9);
    expect(new Set(r.history.map(h => h.key)).size).toBe(9);
    expect(r.history[1]!.key).toMatch(/~2$/);
    const j = r.history.find(h => h.title === "Janitorial")!;
    expect(j.first_seen).toBeNull();
    expect(j.deadline).toBe("2026-06-01");
    expect(r.skipped.history).toBe(2);
  });
  it("splits watches into re-bids, agency notes and leads", () => {
    expect(r.watches.filter(w => w.kind === "cycle")).toHaveLength(2);
    expect(r.watches.find(w => w.kind === "cycle")!.monitor_url).toBe("https://example.gov/bids");
    const aor = r.watches.find(w => w.kind === "agency_of_record")!;
    expect(aor).toMatchObject({ org: "Example Airport", item: "Some Agency" });
    expect(r.watches.find(w => w.kind === "lead")!.org).toBe("Example Visitors Bureau");
    expect(new Set(r.watches.map(w => `${w.kind}:${w.key}`)).size).toBe(r.watches.length);
  });
  it("turns discovered pages into source candidates, once each, aggregators marked", () => {
    expect(r.sources.map(s => [s.address, s.category])).toEqual([
      ["https://www.example.gov/rfps/", "rfp"],
      ["https://www.rfpalooza.com/midwest", "aggregator"],
      ["https://college.example.edu/bids", "rfp"],
    ]);
    expect(r.sources[0]!.label).toBe("Example standing RFP page");
    expect(r.skipped.sources).toBe(2);
  });
  it("builds golden rows only from scored solicitations, never from the Scout's notes", () => {
    const keys = r.golden.map(g => g.notice.title);
    expect(keys).toContain("Brand Refresh and Website");
    expect(keys).toContain("Janitorial");
    expect(keys).not.toContain("Annual marketing agency");
    expect(keys).not.toContain("Booth design");
    // Patch A1: a low score that hung on a rule patch A changed tests nothing.
    expect(keys).not.toContain("Tobacco campaign");
    expect(keys).not.toContain("City destination branding RFI (likely Bremerton)");
    expect(keys).toContain("Destination marketing, City of Laredo, Texas");
    for (const g of r.golden) expect(JSON.stringify(g.notice)).not.toMatch(/Strong fit/);
    const rfi = r.golden.find(g => g.notice.title.startsWith("Request for Information"))!;
    expect(rfi.expected).toBe("answer");
    expect(rfi.comparable).toBe(true);
    expect(r.meta).toEqual({ scanCount: 3, lastScan: "2026-11-18T12:30:00Z" });
  });
});

describe("helpers", () => {
  it("maps scores to verdicts, strict at the ends", () => {
    expect(expectedFor(5, false)).toEqual({ expected: "bid", accept: ["lean_bid"] });
    expect(expectedFor(3, false)).toEqual({ expected: "lean_bid", accept: ["bid"] });
    expect(expectedFor(2, false)).toEqual({ expected: "pass", accept: ["lean_bid"] });
    expect(expectedFor(1, false).accept).not.toContain("lean_bid");
    expect(expectedFor(4, true).expected).toBe("answer");
  });
  it("reads dates and links", () => {
    expect(dayOf("2026-08-01 (if annual)")).toBe("2026-08-01");
    expect(dayOf("August")).toBeNull();
    expect(normUrl("https://WWW.Example.gov/a/#x")).toBe("example.gov/a");
  });
});
