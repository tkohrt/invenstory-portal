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
