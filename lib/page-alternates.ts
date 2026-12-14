// Patch D7: when a watched page is empty to our reader (built in JavaScript)
// or turns the reader away, the same listing is often published another way
// on the same site: an RSS or Atom feed the page links to, a CivicPlus bids
// feed, or the WordPress JSON for the page. Pure: addresses in, addresses and
// text out. Tested in tests/portal/page-alternates.test.ts.
import { htmlToText } from "./application-text";

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");

const sameSite = (a: URL, b: string) => { try { return new URL(b, a).hostname.replace(/^www\./, "") === a.hostname.replace(/^www\./, ""); } catch { return false; } };

/** Feeds the page itself announces (<link rel="alternate" type="application/rss+xml">), on the same site only. */
export function feedLinks(html: string, base: string): string[] {
  const at = new URL(base);
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href || !sameSite(at, href)) continue;
    const abs = new URL(decode(href), at).href;
    // A site-wide comments feed is not the listing.
    if (/comments\/feed/i.test(abs)) continue;
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

/**
 * Where else the same listing may be read, best first, at most four. `html`
 * is what the page returned, when it returned anything.
 */
export function alternatesFor(url: string, html: string | null): string[] {
  let u: URL;
  try { u = new URL(url); } catch { return []; }
  const out: string[] = [];
  const add = (x: string) => { if (x !== u.href && !out.includes(x)) out.push(x); };
  // A feed the page announces, but not the site's whole blog feed when the
  // page is a WordPress page (that feed is posts, not this page).
  if (html) for (const f of feedLinks(html, url)) if (!/\/feed\/?$/.test(new URL(f).pathname) || /\/(bids?|rfps?|procurement)/i.test(f)) add(f);
  // CivicPlus: /Bids.aspx (and /Bids) lists bids; its RSS module 76 is the same list.
  if (/^\/bids(\.aspx)?\/?$/i.test(u.pathname) || (html && /CivicPlus|civicplus\.com/i.test(html) && /bid/i.test(u.pathname))) {
    add(`${u.origin}/RSSFeed.aspx?ModID=76&CID=All-bids.xml`);
  }
  // WordPress: the page's own content by its slug.
  const slug = u.pathname.split("/").filter(Boolean).pop();
  const wp = !html || /wp-content|wp-json|wordpress/i.test(html);
  if (slug && wp && /^[a-z0-9-]+$/i.test(slug)) add(`${u.origin}/wp-json/wp/v2/pages?slug=${encodeURIComponent(slug)}&_fields=title,content,link,modified`);
  return out.slice(0, 4);
}

/** An RSS or Atom feed as plain lines: each item's title, link, date and summary. */
export function feedToText(xml: string): string {
  const items = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map(m => m[0]);
  const pick = (block: string, tag: string) => decode((new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)?.[1] ?? "").trim());
  return items.map(b => {
    const link = pick(b, "link") || /<link\b[^>]*href=["']([^"']+)["']/i.exec(b)?.[1] || "";
    const date = pick(b, "pubDate") || pick(b, "updated") || pick(b, "published");
    const sum = htmlToText(pick(b, "description") || pick(b, "summary") || pick(b, "content")).replace(/\s+/g, " ").trim().slice(0, 600);
    return [`• ${htmlToText(pick(b, "title")).trim()}`, link && `(${decode(link)})`, date, sum].filter(Boolean).join("\n  ");
  }).join("\n");
}

/** The WordPress JSON for a page as its HTML, or null when it is not that. */
export function wpPageHtml(json: string): { html: string; link: string | null } | null {
  try {
    const v = JSON.parse(json) as unknown;
    const page = Array.isArray(v) ? v[0] : null;
    const html = page && typeof page === "object" ? (page as { content?: { rendered?: unknown } }).content?.rendered : null;
    if (typeof html !== "string" || !html.trim()) return null;
    const link = (page as { link?: unknown }).link;
    return { html, link: typeof link === "string" ? link : null };
  } catch { return null; }
}

/** True when the body is a feed. */
export const isFeed = (body: string, type: string) => /xml|rss|atom/.test(type) || /^\s*(<\?xml[^>]*>\s*)?<(rss|feed)\b/i.test(body);

// Patch D17 (14 Dec 2026): a bid page with nothing on it is not a broken page.
// Three watched pages (Cincinnati State, Franklin County Public Health, the
// Cincinnati Museum Center) showed "almost no readable text (it may be built
// in JavaScript)" for two weeks. They read fine; they simply had nothing open.

const LISTING = "(?:rfps?|rfqs?|rfis?|ifbs?|requests? for (?:proposals?|qualifications?|information|bids?)|invitations? (?:to|for) bids?|bids?|quotes?|solicitations?|procurements?|projects?|opportunit(?:y|ies)|postings?|listings?)";
const NOTHING_OPEN = new RegExp(`\\b(?:no|not (?:have |currently have )?any|there (?:are|is) (?:currently )?no(?:ne)?|none)\\b[^.!?]{0,90}\\b${LISTING}\\b|\\b${LISTING}\\b[^.!?]{0,60}\\b(?:none|not (?:currently )?(?:available|open|posted|accepting))\\b`, "i");

/** The page says, in its own words, that nothing is open ("There are currently no projects open for proposal"). */
export function saysNothingOpen(plain: string): boolean {
  const t = plain.replace(/\s+/g, " ").trim();
  return t.length > 0 && t.length < 600 && NOTHING_OPEN.test(t);
}

/**
 * A page too short to be a listing, but plainly a bid page that is empty for
 * now: either it says so, or it is an ordinary server-built page (its own
 * menus and footer came with it) headed for RFPs or bids, with no embedded
 * frame the list could be hiding in. An app shell that draws everything in
 * JavaScript arrives with almost no words at all, and stays an error.
 */
export function emptyForNow(plain: string, html: string): boolean {
  if (saysNothingOpen(plain)) return true;
  const words = plain.split(/\s+/).filter(Boolean).length;
  if (words < 2 || !new RegExp(`\\b${LISTING}\\b`, "i").test(plain)) return false;
  const body = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  if (/<iframe\b/i.test(body)) return false;
  const all = body.replace(/<[^>]+>/g, " ").split(/\s+/).filter(w => /[A-Za-z]{2,}/.test(w)).length;
  return all >= 120;
}
