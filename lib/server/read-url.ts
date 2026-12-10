import "server-only";
// Reading a public web address into text, for the funder's application
// (/api/drafts/ingest) and for the grant context box (/api/drafts/context).
// One reader, so both get the same link safety (fetchableUrl), the same size
// and time limits, and the same honest failures. Moved here from the ingest
// route on 12 October 2026 (Auto-Draft patch 5); behaviour unchanged.
import {
  pdfToText, docxToText, htmlToText, looksLikeLoginWall, fetchableUrl, uploadKind, tidyText,
} from "@/lib/application-text";

import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";

const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;

/** A private, loopback, link-local or reserved address, which a public page never needs. */
function privateIp(ip: string): boolean {
  const v4 = ip.match(/^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
      // Reserved ranges the first pass missed (red-team M1, 9 Nov 2026):
      // benchmarking 198.18/15, IETF protocol 192.0.0/24, TEST-NET-1 192.0.2/24.
      || (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0 && (c === 0 || c === 2))
      || a >= 224;
  }
  const h = ip.toLowerCase();
  return h === "::" || h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
}

/** A checked hop: the URL plus the exact address the check approved. */
export interface Hop { url: URL; address: string; family: number }

/**
 * Every hop is checked (3 Nov 2026, review of patch 14): the address as
 * typed, every redirect, and what each name resolves to, so a public page
 * that redirects or resolves to an internal address is refused. Since the
 * red-team review (M1, 9 Nov 2026) the approved address is also the address
 * the request CONNECTS to (pinnedGet below), so a DNS answer that changes
 * between the check and the fetch (DNS rebinding) buys nothing; and only the
 * default web ports are allowed.
 */
async function checkedHop(raw: string): Promise<Hop> {
  const check = fetchableUrl(raw);
  if (!check.ok) throw new Plain(check.reason);
  if (check.url.port !== "" && check.url.port !== "80" && check.url.port !== "443") {
    throw new Plain("That address is not a public website.");
  }
  let addrs: { address: string; family: number }[];
  try { addrs = await lookup(check.url.hostname.replace(/^\[|\]$/g, ""), { all: true }); }
  catch { throw new Plain("That website could not be found. Check the address."); }
  if (!addrs.length || addrs.some(a => privateIp(a.address))) throw new Plain("That address is not a public website.");
  return { url: check.url, address: addrs[0].address, family: addrs[0].family };
}

class TooLarge extends Error {}

/**
 * The `lookup` that pins a socket to one approved address.
 *
 * Node 20 and later ask with `all: true` (happy-eyeballs address selection is
 * on by default) and then expect a LIST of { address, family }. Answering with
 * a bare string, as this did from patch 23 (9 Nov 2026) until patch 55
 * (17 Nov 2026), makes Node throw ERR_INVALID_IP_ADDRESS before any request
 * leaves the server, so every link read failed as "did not respond in time".
 * Both shapes are answered now; tests/portal/read-url.test.ts makes a real
 * connection through this so it cannot break silently again.
 */
export function pinnedLookup(address: string, family: number) {
  return (_host: string, opts: unknown, cb: (...a: unknown[]) => void): void => {
    const o = typeof opts === "function" ? undefined : opts as { all?: boolean } | undefined;
    const done = (typeof opts === "function" ? opts : cb) as (...a: unknown[]) => void;
    if (o?.all) done(null, [{ address, family }]);
    else done(null, address, family);
  };
}

/**
 * One GET, connected to the exact address checkedHop approved (the `lookup`
 * option pins the socket; TLS still verifies against the hostname). Redirects
 * are not followed here; readUrl re-checks each hop. Compression is declined
 * (accept-encoding: identity) because this path decodes the raw bytes itself.
 * Exported for the connection test only; everything else goes through readUrl.
 */
// Patch D7: the reader's own name first; one retry as an ordinary browser
// only when a site turns that away (401/403/429), for watched public pages.
const OWN_HEADERS = {
  "user-agent": "ForGrantedPortal/1.0 (grant application reader; +https://forgranted.com)",
  accept: "text/html,application/pdf,text/plain;q=0.9,*/*;q=0.5",
};
const BROWSER_HEADERS = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml,application/json;q=0.8,*/*;q=0.7",
  "accept-language": "en-US,en;q=0.9",
};

export function pinnedGet(hop: Hop, signal: AbortSignal, browser = false): Promise<{ status: number; location: string | null; contentType: string; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const mod = hop.url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = mod(hop.url, {
      method: "GET",
      signal,
      lookup: pinnedLookup(hop.address, hop.family) as never,
      headers: { ...(browser ? BROWSER_HEADERS : OWN_HEADERS), "accept-encoding": "identity" },
    }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_FETCH_BYTES) { req.destroy(); reject(new TooLarge()); return; }
        chunks.push(c);
      });
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        location: res.statusCode && res.statusCode >= 300 && res.statusCode < 400 ? (res.headers.location ?? null) : null,
        contentType: (res.headers["content-type"] ?? "").toString(),
        body: new Uint8Array(Buffer.concat(chunks)),
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}
const FETCH_TIMEOUT_MS = 15_000;

/** A failure written for the person, to show as it is. */
export class Plain extends Error {}

/** The original file, kept beside what was read so it can be opened later. */
export interface Original { bytes: Uint8Array; mime: string; name: string }

/** The checked, pinned fetch both readers share: every hop approved, redirects followed, failures said plainly. */
export interface FetchOpts { browserRetry?: boolean }
async function fetchChecked(raw: string, instead: string, opts: FetchOpts = {}): Promise<{ res: Awaited<ReturnType<typeof pinnedGet>>; url: URL }> {
  const first = await fetchOnce(raw, instead, false);
  if (opts.browserRetry && [401, 403, 429].includes(first.res.status)) {
    const again = await fetchOnce(raw, instead, true).catch(() => null);
    if (again && again.res.status >= 200 && again.res.status < 300) return again;
  }
  return finish(first, instead);
}

/** The honest failure for a status: a real sign-in, a site that turned the reader away, or another error. */
export function statusFailure(status: number, body: string, instead: string): string {
  const lower = `${instead.charAt(0).toLowerCase()}${instead.slice(1)}`;
  if (status === 401 || (status === 403 && looksLikeLoginWall(body, htmlToText(body)))) return `That page needs a sign-in. Open it yourself and ${lower}`;
  if (status === 403 || status === 429) return `That site turned our reader away (status ${status}): usually bot protection, not a login. ${instead}`;
  return `That page answered with an error (${status}). ${instead}`;
}

function finish(r: { res: Awaited<ReturnType<typeof pinnedGet>>; url: URL }, instead: string) {
  if (r.res.status < 200 || r.res.status >= 300) {
    throw new Plain(statusFailure(r.res.status, new TextDecoder("utf-8", { fatal: false }).decode(r.res.body.slice(0, 200_000)), instead));
  }
  return r;
}

async function fetchOnce(raw: string, instead: string, browser: boolean): Promise<{ res: Awaited<ReturnType<typeof pinnedGet>>; url: URL }> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let at = await checkedHop(raw);
  const check = { url: at.url };
  let res: Awaited<ReturnType<typeof pinnedGet>>;
  for (let hop = 0; ; hop++) {
    try {
      res = await pinnedGet(at, signal, browser);
    } catch (e) {
      if (e instanceof TooLarge) throw new Plain(`That file is too large to read from a link. ${instead}`);
      // Say which failure it was, and leave the real cause in the logs: until
      // patch 55 every connection failure read as a slow page, which hid a
      // reader that could not connect at all for eight days.
      const err = e as { name?: string; code?: string; message?: string };
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError" || err?.code === "ABORT_ERR";
      console.error("[read-url] fetch failed", at.url.hostname, err?.code ?? err?.name ?? "", err?.message ?? "");
      throw new Plain(timedOut ? `That page did not respond in time. ${instead}` : `That page could not be reached. ${instead}`);
    }
    if (!res.location) break;
    if (hop >= MAX_REDIRECTS) throw new Plain(`That page redirects too many times. ${instead}`);
    at = await checkedHop(new URL(res.location, at.url).toString());
    check.url = at.url;
  }
  return { res, url: check.url };
}

/**
 * A page's raw HTML, through the same link safety as readUrl (patch 63). For
 * readers that need the markup itself (a funder's own social links live in
 * its anchors, which readUrl's plain text drops). Throws Plain when the
 * address is not a web page.
 */
export async function readHtml(raw: string, instead: string, opts: FetchOpts = {}): Promise<{ html: string; url: string }> {
  const { res, url } = await fetchChecked(raw, instead, opts);
  const body = new TextDecoder("utf-8", { fatal: false }).decode(res.body);
  if (!res.contentType.toLowerCase().includes("html") && !/<html|<body|<a\s/i.test(body.slice(0, 5000))) {
    throw new Plain(`That address is not a web page. ${instead}`);
  }
  return { html: body, url: url.href };
}

/** Patch D7: any text body (a feed, JSON), for the alternates a watched page falls back to. */
export async function readRaw(raw: string, instead: string, opts: FetchOpts = {}): Promise<{ body: string; contentType: string; url: string }> {
  const { res, url } = await fetchChecked(raw, instead, opts);
  return { body: new TextDecoder("utf-8", { fatal: false }).decode(res.body), contentType: res.contentType.toLowerCase(), url: url.href };
}

/**
 * Fetch a web address and read it. `instead` finishes each failure with what
 * to do instead, e.g. "Paste the questions instead."
 */
export async function readUrl(raw: string, instead: string): Promise<{ text: string; url: string; original?: Original }> {
  const { res, url: finalUrl } = await fetchChecked(raw, instead);
  const check = { url: finalUrl };
  const buf = res.body;
  const type = res.contentType.toLowerCase();
  const base = (check.url.pathname.split("/").pop() || "page").slice(0, 120);
  if (type.includes("pdf") || uploadKind(check.url.pathname, buf) === "pdf") {
    return { text: await pdfToText(buf), url: check.url.href,
      original: { bytes: buf, mime: "application/pdf", name: /\.pdf$/i.test(base) ? base : `${base}.pdf` } };
  }
  if (type.includes("officedocument.wordprocessingml") || uploadKind(check.url.pathname, buf) === "docx") {
    return { text: await docxToText(buf), url: check.url.href,
      original: { bytes: buf, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: /\.docx$/i.test(base) ? base : `${base}.docx` } };
  }
  const body = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  const text = type.includes("html") || /<html|<body|<p[\s>]/i.test(body.slice(0, 5000)) ? htmlToText(body) : tidyText(body);
  if (looksLikeLoginWall(body, text)) {
    throw new Plain(`That page is a sign-in screen, so what it holds is behind a login. Open it yourself and ${instead.charAt(0).toLowerCase()}${instead.slice(1)}`);
  }
  if (text.split(/\s+/).length < 40) {
    throw new Plain(`That page has almost no readable text (it may be built in JavaScript). ${instead}`);
  }
  return { text, url: check.url.href };
}
