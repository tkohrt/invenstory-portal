// How a client's RFP results reach them (patch B of the Underdogs sprint,
// 1 Dec 2026). Pure, tested in tests/portal/rfp-delivery.test.ts. Stored on
// rfp_profile (0106), beside the screening profile but cleaned separately:
// none of it changes what the scan finds.
//
// cadence        weekly (the Monday cron) or daily (weekdays, with an email).
// fitCap         most fit judgments one run may make (5 to 60).
// to             the client's addresses.
// internalTo     For Granted's reviewers (info@forgranted.com is always one).
// internalLeft   the review gate: while above zero, an edition goes to For
//                Granted only and counts down by one. (D6: with no client
//                address set, editions go to For Granted anyway, with no
//                countdown; adding the client's address is the switch.)
// paused         nothing sends while true (the default).

export type Cadence = "weekly" | "daily";
export interface RfpDelivery { cadence: Cadence; fitCap: number; to: string[]; internalTo: string[]; internalLeft: number; paused: boolean }
export const DEFAULT_DELIVERY: RfpDelivery = { cadence: "weekly", fitCap: 15, to: [], internalTo: [], internalLeft: 3, paused: true };
export const FG_INBOX = "info@forgranted.com";
export const FIT_CAP_MIN = 5, FIT_CAP_MAX = 60;

const EMAIL = /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$/i;
/** Addresses from free text, lower-cased, valid only, once each, at most 10. */
export function parseEmails(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[\s,;]+/) : [];
  const out: string[] = [];
  for (const p of parts) {
    const e = p.trim().toLowerCase();
    if (EMAIL.test(e) && !out.includes(e) && out.length < 10) out.push(e);
  }
  return out;
}

const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d;
};
const pick = (i: Record<string, unknown>, ...k: string[]) => { for (const x of k) if (i[x] !== undefined) return i[x]; return undefined; };

/** Accepts the form's camelCase or the table's snake_case. */
export function cleanDelivery(raw: object): RfpDelivery {
  const i = raw as Record<string, unknown>;
  const cadence = pick(i, "cadence", "scan_cadence") === "daily" ? "daily" : "weekly";
  const paused = pick(i, "paused", "email_paused");
  return {
    cadence,
    fitCap: int(pick(i, "fitCap", "fit_cap"), FIT_CAP_MIN, FIT_CAP_MAX, DEFAULT_DELIVERY.fitCap),
    to: parseEmails(pick(i, "to", "email_to")),
    internalTo: parseEmails(pick(i, "internalTo", "email_internal_to")),
    internalLeft: int(pick(i, "internalLeft", "email_internal_left"), 0, 20, DEFAULT_DELIVERY.internalLeft),
    paused: paused === undefined ? true : paused === true,
  };
}

export function deliveryColumns(d: RfpDelivery) {
  return { scan_cadence: d.cadence, fit_cap: d.fitCap, email_to: d.to, email_internal_to: d.internalTo, email_internal_left: d.internalLeft, email_paused: d.paused };
}

export type SendKind = "client" | "internal" | "preview";
/**
 * Who one edition goes to. A preview goes only to the person asking. While
 * the review gate is open the edition is internal; after it, the client gets
 * it with For Granted copied. Null with a reason when nothing should send.
 */
export function recipientsFor(d: RfpDelivery, preview: string | null): { kind: SendKind; to: string[]; cc: string[] } | { skip: string } {
  if (preview) return { kind: "preview", to: [preview], cc: [] };
  if (d.paused) return { skip: "The email is paused for this client." };
  const internal = [FG_INBOX, ...d.internalTo.filter(e => e !== FG_INBOX)];
  // Patch D6: no client address yet means For Granted keeps getting every
  // edition, however many review editions are left. Adding the client's
  // address (only with their written OK) is what starts client delivery.
  if (d.internalLeft > 0 || !d.to.length) return { kind: "internal", to: internal, cc: [] };
  return { kind: "client", to: d.to, cc: internal };
}
