// Signed links for the client email's buttons (patch B). Each link carries
// the client, the notice, the verdict and an expiry, signed with HMAC, so a
// click needs no sign-in and cannot be pointed at another client's results.
// Pure apart from node:crypto; the secret is passed in. Tested in
// tests/portal/rfp-delivery.test.ts.
import { createHmac, timingSafeEqual } from "node:crypto";

export type Verdict = "worth_a_look" | "not_for_us";
export const VERDICTS: Verdict[] = ["worth_a_look", "not_for_us"];
export const REASONS = ["wrong_service", "too_small", "deal_breaker", "wrong_place", "no_capacity"] as const;
export type Reason = (typeof REASONS)[number];
export const REASON_LABEL: Record<Reason, string> = {
  wrong_service: "Not a service we offer", too_small: "Too small", deal_breaker: "A deal-breaker",
  wrong_place: "Wrong place", no_capacity: "No capacity right now",
};
/** Links stay good for 45 days: long enough for a forwarded email, short enough to age out. */
export const TOKEN_DAYS = 45;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TokenBody { tenantId: string; noticeId: string; verdict: Verdict; emailId: string | null; exp: number }

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const sig = (secret: string, payload: string) => createHmac("sha256", secret).update(`rfp-feedback:v1:${payload}`).digest("base64url");

export function signFeedback(secret: string, b: Omit<TokenBody, "exp">, now = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + TOKEN_DAYS * 86400;
  const payload = b64([b.tenantId, b.noticeId, b.verdict, b.emailId ?? "", String(exp)].join("."));
  return `${payload}.${sig(secret, payload)}`;
}

export function verifyFeedback(secret: string, token: unknown, now = new Date()): TokenBody | null {
  if (typeof token !== "string" || token.length > 600) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sig(secret, payload)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const parts = Buffer.from(payload, "base64url").toString("utf8").split(".");
  if (parts.length !== 5) return null;
  const [tenantId, noticeId, verdict, emailId, exp] = parts as [string, string, string, string, string];
  if (!UUID.test(tenantId) || !UUID.test(noticeId) || !VERDICTS.includes(verdict as Verdict)) return null;
  if (emailId && !UUID.test(emailId)) return null;
  const e = Number(exp);
  if (!Number.isFinite(e) || e * 1000 < now.getTime()) return null;
  return { tenantId, noticeId, verdict: verdict as Verdict, emailId: emailId || null, exp: e };
}

// ---------------------------------------------------------------- view links
// Patch D3: the private link to an RFP page. It carries the client, the
// notice and the edition, signed with a different prefix from the feedback
// links, so a view link can never record a verdict and a verdict link never
// opens a page. Good for 90 days: the RFP page is reference, not a vote.
export const VIEW_DAYS = 90;
export interface ViewBody { tenantId: string; noticeId: string; emailId: string | null; exp: number }
const viewSig = (secret: string, payload: string) => createHmac("sha256", secret).update(`rfp-view:v1:${payload}`).digest("base64url");

export function signView(secret: string, b: Omit<ViewBody, "exp">, now = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + VIEW_DAYS * 86400;
  const payload = b64([b.tenantId, b.noticeId, b.emailId ?? "", String(exp)].join("."));
  return `${payload}.${viewSig(secret, payload)}`;
}

export function verifyView(secret: string, token: unknown, now = new Date()): ViewBody | null {
  if (typeof token !== "string" || token.length > 600) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(viewSig(secret, payload)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const parts = Buffer.from(payload, "base64url").toString("utf8").split(".");
  if (parts.length !== 4) return null;
  const [tenantId, noticeId, emailId, exp] = parts as [string, string, string, string];
  if (!UUID.test(tenantId) || !UUID.test(noticeId)) return null;
  if (emailId && !UUID.test(emailId)) return null;
  const e = Number(exp);
  if (!Number.isFinite(e) || e * 1000 < now.getTime()) return null;
  return { tenantId, noticeId, emailId: emailId || null, exp: e };
}
