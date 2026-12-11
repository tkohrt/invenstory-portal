import { describe, expect, it } from "vitest";
import { backlogLine, embedRefusal, refusalKey, refusalLine } from "@/lib/embed-health";

describe("embedRefusal", () => {
  it("treats a wrong or missing secret as a refusal", () => {
    expect(embedRefusal(401)).toBe("wrong_secret");
    expect(embedRefusal(403)).toBe("wrong_secret");
    expect(embedRefusal(503)).toBe("not_serving");
  });
  it("does not alert on a busy moment or a success", () => {
    for (const s of [200, 429, 500, 504, 546]) expect(embedRefusal(s)).toBeNull();
  });
});

describe("the alert", () => {
  it("names the setting to fix and what is broken meanwhile", () => {
    const line = refusalLine("wrong_secret", 401);
    expect(line).toContain("EMBED_FN_SECRET");
    expect(line).toContain("status 401");
    expect(line).toContain("falls back to keywords");
    expect(refusalLine("not_serving", 503)).toContain("may be missing");
  });
  it("is keyed once per kind per UTC day", () => {
    const a = refusalKey("wrong_secret", new Date("2026-12-11T01:00:00Z"));
    expect(a).toBe("2026-12-11 wrong_secret");
    expect(refusalKey("wrong_secret", new Date("2026-12-11T23:59:00Z"))).toBe(a);
    expect(refusalKey("wrong_secret", new Date("2026-12-12T00:01:00Z"))).not.toBe(a);
    expect(refusalKey("not_serving", new Date("2026-12-11T01:00:00Z"))).not.toBe(a);
  });
  it("counts the backlog in plain words", () => {
    expect(backlogLine(1)).toBe("1 document is not fully in the search index.");
    expect(backlogLine(9)).toBe("9 documents are not fully in the search index.");
  });
});
