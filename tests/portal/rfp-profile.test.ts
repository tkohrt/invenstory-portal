// A client's RFP profile (patch 58).
import { describe, it, expect } from "vitest";
import { parseNaics, parseKeywords, cleanRfpProfile, profileProblem, CAPABILITIES_MAX, EMPTY_RFP_PROFILE, parseStates, parseDollars, parseRanked, cleanDealBreakers, profileColumns } from "@/lib/rfp-profile";

describe("parseNaics", () => {
  it("pulls 2- to 6-digit codes out of any separator, once each", () => {
    expect(parseNaics("541511, 541512;541511\n54 and 5415")).toEqual(["541511", "541512", "54", "5415"]);
    expect(parseNaics(["541519", "x"])).toEqual(["541519"]);
    expect(parseNaics("1234567 or 9")).toEqual([]);
    expect(parseNaics(null)).toEqual([]);
  });
  it("keeps at most 20", () => {
    expect(parseNaics(Array.from({ length: 30 }, (_, i) => String(541500 + i)).join(" "))).toHaveLength(20);
  });
});

describe("parseKeywords", () => {
  it("splits on lines, commas and semicolons, drops short ones and repeats, keeps case", () => {
    expect(parseKeywords("artificial intelligence\nAI, Machine Learning; machine learning\n  software   development ")).toEqual(
      ["artificial intelligence", "Machine Learning", "software development"]);
  });
  it("caps length and count", () => {
    expect(parseKeywords("x".repeat(100))[0]).toHaveLength(60);
    expect(parseKeywords(Array.from({ length: 80 }, (_, i) => `keyword ${i}`))).toHaveLength(60);
  });
});

describe("cleanRfpProfile and profileProblem", () => {
  it("cleans every field and survives junk", () => {
    expect(cleanRfpProfile({ capabilities: 7, naics: { a: 1 }, keywords: null, sectors: 5, geo_primary: {}, deal_breakers: "x", budget_floor_best: "abc" })).toEqual(EMPTY_RFP_PROFILE);
    expect(cleanRfpProfile({ capabilities: "y".repeat(CAPABILITIES_MAX + 50) }).capabilities).toHaveLength(CAPABILITIES_MAX);
  });
  it("needs real capabilities and something to search on", () => {
    expect(profileProblem(cleanRfpProfile({ capabilities: "short", naics: "541511" }))).toMatch(/sentences/);
    const cap = "Custom software development; mobile and web applications; AI readiness assessments and proofs of concept.";
    expect(profileProblem(cleanRfpProfile({ capabilities: cap }))).toMatch(/NAICS code or keyword/);
    expect(profileProblem(cleanRfpProfile({ capabilities: cap, keywords: "artificial intelligence" }))).toBeNull();
  });
});

describe("the patch A fields", () => {
  it("reads states by code or name, in order, once", () => {
    expect(parseStates("OH, indiana; KY / Ohio, Narnia")).toEqual(["OH", "IN", "KY"]);
    expect(parseStates(["mi", "West Virginia"])).toEqual(["MI", "WV"]);
  });
  it("reads dollars in the forms people type", () => {
    expect(parseDollars("$50,000")).toBe(50000);
    expect(parseDollars("50K")).toBe(50000);
    expect(parseDollars("1.5M")).toBe(1500000);
    expect(parseDollars("")).toBeNull();
    expect(parseDollars("-4")).toBeNull();
    expect(parseDollars(0)).toBeNull();
  });
  it("keeps ranked sectors in order and strips list numbers", () => {
    expect(parseRanked("1. Tourism\n2) Sports, venues\n\ntourism\nx")).toEqual(["Tourism", "Sports, venues"]);
  });
  it("cleans deal-breakers: known keys once, a mode, a threshold", () => {
    expect(cleanDealBreakers([
      { key: "mbe_set_aside", mode: "check", note: " until  confirmed " },
      { key: "mbe_set_aside", mode: "fail" },
      { key: "bonding", mode: "fail", threshold: "$500K" },
      { key: "registered_vendor", mode: "fail" },
      { key: "min_years", mode: "nonsense", threshold: "" },
    ])).toEqual([
      { key: "mbe_set_aside", mode: "check", threshold: null, note: "until confirmed" },
      { key: "bonding", mode: "fail", threshold: 500000, note: "" },
      { key: "min_years", mode: "check", threshold: null, note: "" },
    ]);
  });
  it("round-trips through the table's column names", () => {
    const p = cleanRfpProfile({
      capabilities: "c", naics: "541810", keywords: "branding", sectors: "Tourism\nSports",
      geoPrimary: "OH", geoSecondary: "IN, KY", nationalFrom: "2026-12-14T00:00:00Z", floorBest: "50000", floorWide: "",
      negativeKeywords: "legal notice", dealBreakers: [{ key: "min_years", mode: "check" }], codesProvisional: true,
    });
    expect(p.nationalFrom).toBe("2026-12-14");
    expect(p.floorWide).toBeNull();
    expect(cleanRfpProfile(profileColumns(p))).toEqual(p);
  });
});

import { capabilitiesKey, judgedKey } from "@/lib/rfp-profile";
describe("patch D18: a judgment is keyed on the capabilities it was made against", () => {
  it("changes when the capabilities text changes", () => {
    const a = judgedKey("abc", "It would team with a media-buying partner.");
    const b = judgedKey("abc", "It plans and buys media in-house.");
    expect(a).not.toBe(b);
    expect(a.startsWith("abc:")).toBe(true);
  });
  it("does not change for spacing or letter case", () => {
    expect(capabilitiesKey("Brand strategy.  Paid media")).toBe(capabilitiesKey(" brand strategy. paid   MEDIA "));
  });
  it("never equals the bare notice hash, so a judgment stored before the patch is redone once", () => {
    expect(judgedKey("abc", "anything")).not.toBe("abc");
    expect(capabilitiesKey("")).toMatch(/^[0-9a-f]{8}$/);
  });
});
