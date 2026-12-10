import { describe, it, expect } from "vitest";
import { supportedVersionFrom, shortFailure } from "@/lib/web-search-results";

// The refusal the AgentCore gateway gave on 9 December 2026, word for word in shape.
const refusal = JSON.stringify({ jsonrpc: "2.0", id: "tools/list-1", error: { code: -32600, message: "Unsupported protocol version: 2025-03-26", data: { requested: "2025-03-26", supported: ["2025-11-25"] } } });

describe("a gateway that moves protocol versions", () => {
  it("names the newest version it supports", () => {
    expect(supportedVersionFrom(refusal)).toBe("2025-11-25");
    const many = JSON.stringify({ error: { message: "Unsupported protocol version: x", data: { supported: ["2025-06-18", "2026-03-01", "2025-11-25", "junk"] } } });
    expect(supportedVersionFrom(many)).toBe("2026-03-01");
  });
  it("leaves every other answer alone", () => {
    expect(supportedVersionFrom("not json")).toBeNull();
    expect(supportedVersionFrom(JSON.stringify({ error: { message: "Access denied", data: { supported: ["2025-11-25"] } } }))).toBeNull();
    expect(supportedVersionFrom(JSON.stringify({ error: { message: "Unsupported protocol version", data: {} } }))).toBeNull();
  });
});

describe("failure reasons", () => {
  it("are short and plain", () => {
    expect(shortFailure(400, refusal)).toBe("HTTP 400: Unsupported protocol version: 2025-03-26");
    expect(shortFailure(403, JSON.stringify({ message: "User is not authorized" }))).toBe("HTTP 403: User is not authorized");
    expect(shortFailure(502, "<html>Bad gateway</html>")).toBe("HTTP 502: <html>Bad gateway</html>");
    expect(shortFailure(null, "")).toBe("no answer");
    expect(shortFailure(500, "x".repeat(500)).length).toBeLessThan(180);
  });
});
