// Patch D7: other ways to read a watched page's listing.
import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { alternatesFor, feedLinks, feedToText, wpPageHtml, isFeed } from "@/lib/page-alternates";
import { statusFailure } from "@/lib/server/read-url";

describe("alternatesFor", () => {
  it("offers the CivicPlus bids feed for a Bids.aspx page", () => {
    expect(alternatesFor("https://www.greenecountyohio.gov/Bids.aspx", null)).toContain("https://www.greenecountyohio.gov/RSSFeed.aspx?ModID=76&CID=All-bids.xml");
  });
  it("offers the WordPress page JSON by slug when the page is WordPress or unseen", () => {
    const html = `<html><head><link rel="stylesheet" href="/wp-content/x.css"></head><body></body></html>`;
    expect(alternatesFor("https://www.cincymuseum.org/rfps/", html)).toContain("https://www.cincymuseum.org/wp-json/wp/v2/pages?slug=rfps&_fields=title,content,link,modified");
  });
  it("puts a feed the page announces first, and never another site's", () => {
    const html = `<link rel="alternate" type="application/rss+xml" href="/bids/feed/"><link rel="alternate" type="application/rss+xml" href="https://evil.example/feed"><link rel="alternate" type="application/rss+xml" href="/comments/feed/">`;
    expect(feedLinks(html, "https://a.org/bids/")).toEqual(["https://a.org/bids/feed/"]);
    expect(alternatesFor("https://a.org/bids/", html)[0]).toBe("https://a.org/bids/feed/");
  });
  it("offers nothing for an address it cannot read", () => expect(alternatesFor("not a url", null)).toEqual([]));
});

describe("feedToText", () => {
  it("reads RSS items with title, link, date and summary", () => {
    const xml = `<?xml version="1.0"?><rss><channel><item><title>RFP 26-01 Marketing &amp; Branding</title><link>https://a.org/bids/1</link><pubDate>Thu, 10 Dec 2026</pubDate><description><![CDATA[<p>Proposals due January 5.</p>]]></description></item></channel></rss>`;
    const t = feedToText(xml);
    expect(t).toContain("• RFP 26-01 Marketing & Branding");
    expect(t).toContain("(https://a.org/bids/1)");
    expect(t).toContain("Proposals due January 5.");
    expect(isFeed(xml, "text/html")).toBe(true);
  });
  it("reads Atom entries", () => {
    expect(feedToText(`<feed><entry><title>Bid A</title><link href="https://a.org/a"/><updated>2026-12-10</updated></entry></feed>`)).toContain("(https://a.org/a)");
  });
});

describe("wpPageHtml", () => {
  it("takes the first page's rendered content", () => {
    expect(wpPageHtml(JSON.stringify([{ link: "https://a.org/rfps/", content: { rendered: "<p>Open RFPs</p>" } }]))).toEqual({ html: "<p>Open RFPs</p>", link: "https://a.org/rfps/" });
    expect(wpPageHtml("[]")).toBeNull();
    expect(wpPageHtml("not json")).toBeNull();
  });
});

describe("statusFailure (D7)", () => {
  it("says a 403 is a block, not a sign-in, unless the page is a login form", () => {
    expect(statusFailure(403, "<html>Access denied</html>", "Try later.")).toMatch(/turned our reader away \(status 403\)/);
    expect(statusFailure(403, `<form><input type="password"> Sign in</form>`, "Try later.")).toMatch(/needs a sign-in/);
    expect(statusFailure(401, "", "Try later.")).toMatch(/needs a sign-in/);
    expect(statusFailure(404, "", "Try later.")).toBe("That page answered with an error (404). Try later.");
  });
});

import { saysNothingOpen, emptyForNow } from "@/lib/page-alternates";
describe("patch D17: a bid page with nothing on it", () => {
  it.each([
    "There are currently no projects open for proposal.",
    "We do not have any requests for proposals at this time. Please check back at a later date.",
    "Currently, there are no active procurement opportunities.",
    "No open bids at this time.",
    "Current Solicitations: none available.",
  ])("says nothing is open: %s", t => expect(saysNothingOpen(t)).toBe(true));
  it.each([
    "RFP 2027-01 Marketing Services. Proposals due January 5, 2027.",
    "Request for Proposals",
    "",
    "No smoking on the premises. Bids are opened publicly every Tuesday.".repeat(12),
  ])("does not: %s", t => expect(saysNothingOpen(t)).toBe(false));

  const site = (main: string, extra = "") => `<html><body><nav>${"About Visit Exhibits Programs Membership Support Tickets Calendar ".repeat(20)}</nav><main>${main}</main>${extra}<footer>${"Contact Careers Privacy Accessibility Press Hours ".repeat(10)}</footer></body></html>`;
  it("takes an ordinary page headed for RFPs, with nothing listed, as empty for now", () => {
    expect(emptyForNow("Request for Proposals\nrfp@cincymuseum.org", site("<h1>Request for Proposals</h1><p>rfp@cincymuseum.org</p>"))).toBe(true);
  });
  it("leaves an app shell that draws everything in JavaScript as an error", () => {
    expect(emptyForNow("Bids", `<html><body><div id="root"></div><script src="/app.js"></script><h1>Bids</h1></body></html>`)).toBe(false);
  });
  it("leaves a page whose list may sit in an embedded frame as an error", () => {
    expect(emptyForNow("Current Bids", site("<h1>Current Bids</h1>", `<iframe src="https://vendor.example/bids"></iframe>`))).toBe(false);
  });
  it("is not fooled by a short page about something else", () => {
    expect(emptyForNow("Welcome to our museum", site("<h1>Welcome to our museum</h1>"))).toBe(false);
  });
});
