// Patch B: delivery settings, who an edition goes to, and the signed links.
import { describe, it, expect } from "vitest";
import { cleanDelivery, deliveryColumns, parseEmails, recipientsFor, DEFAULT_DELIVERY, FG_INBOX } from "@/lib/rfp-delivery";
import { signFeedback, verifyFeedback, TOKEN_DAYS } from "@/lib/rfp-token";

describe("delivery settings", () => {
  it("defaults to weekly, a cap of 15, three internal editions, paused", () => {
    expect(cleanDelivery({})).toEqual(DEFAULT_DELIVERY);
  });
  it("cleans and clamps, and round-trips through the table's names", () => {
    const d = cleanDelivery({ cadence: "daily", fitCap: "400", to: "A@x.com, bad, a@x.com; b@y.org", internalTo: ["t@fg.com"], internalLeft: -2, paused: false });
    expect(d).toEqual({ cadence: "daily", fitCap: 60, to: ["a@x.com", "b@y.org"], internalTo: ["t@fg.com"], internalLeft: 0, paused: false });
    expect(cleanDelivery(deliveryColumns(d))).toEqual(d);
  });
  it("reads emails strictly", () => {
    expect(parseEmails("x@y, <a@b.com>, c@d.co")).toEqual(["c@d.co"]);
  });
});

describe("who an edition goes to", () => {
  const base = cleanDelivery({ to: "kumar@example.com", internalTo: "shane@example.com", paused: false });
  it("a preview goes only to the person asking, even when paused", () => {
    expect(recipientsFor({ ...base, paused: true }, "me@fg.com")).toEqual({ kind: "preview", to: ["me@fg.com"], cc: [] });
  });
  it("paused sends nothing", () => {
    expect(recipientsFor({ ...base, paused: true }, null)).toHaveProperty("skip");
  });
  it("the review gate keeps it internal, For Granted's inbox always included", () => {
    expect(recipientsFor(base, null)).toEqual({ kind: "internal", to: [FG_INBOX, "shane@example.com"], cc: [] });
  });
  it("after the gate, the client gets it with For Granted copied", () => {
    expect(recipientsFor({ ...base, internalLeft: 0 }, null)).toEqual({ kind: "client", to: ["kumar@example.com"], cc: [FG_INBOX, "shane@example.com"] });
    // D6: no client address means For Granted keeps getting it, with no review editions needed.
    expect(recipientsFor({ ...base, internalLeft: 0, to: [] }, null)).toEqual({ kind: "internal", to: [FG_INBOX, "shane@example.com"], cc: [] });
  });
});

describe("signed links", () => {
  const t = "11111111-1111-4111-8111-111111111111", n = "22222222-2222-4222-8222-222222222222", e = "33333333-3333-4333-8333-333333333333";
  const now = new Date("2026-12-07T12:00:00Z");
  it("round-trips", () => {
    const tok = signFeedback("s3cret", { tenantId: t, noticeId: n, verdict: "not_for_us", emailId: e }, now);
    expect(verifyFeedback("s3cret", tok, now)).toMatchObject({ tenantId: t, noticeId: n, verdict: "not_for_us", emailId: e });
    expect(verifyFeedback("s3cret", signFeedback("s3cret", { tenantId: t, noticeId: n, verdict: "worth_a_look", emailId: null }, now), now)?.emailId).toBeNull();
  });
  it("refuses a wrong secret, a tampered body and an expired link", () => {
    const tok = signFeedback("s3cret", { tenantId: t, noticeId: n, verdict: "worth_a_look", emailId: null }, now);
    expect(verifyFeedback("other", tok, now)).toBeNull();
    const [p, m] = tok.split(".");
    const forged = Buffer.from(Buffer.from(p!, "base64url").toString().replace("worth_a_look", "not_for_us")).toString("base64url");
    expect(verifyFeedback("s3cret", `${forged}.${m}`, now)).toBeNull();
    expect(verifyFeedback("s3cret", tok, new Date(now.getTime() + (TOKEN_DAYS + 1) * 86400_000))).toBeNull();
    expect(verifyFeedback("s3cret", "junk", now)).toBeNull();
    expect(verifyFeedback("s3cret", 42, now)).toBeNull();
  });
});
