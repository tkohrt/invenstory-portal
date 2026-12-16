import "server-only";
import { oneRowPerRfp, type Posting } from "@/lib/rfp-versions";
// The client's RFP email: gather, plan, render, send, record (patch B of the
// Underdogs sprint, 1 Dec 2026). What goes in and how it reads is pure
// (lib/rfp-email.ts); who it goes to is pure (lib/rfp-delivery.ts). Sent with
// Resend from the same address as the team digest.
import { db } from "./db";
import { APP_URL } from "./digest";
import { feedbackSecret, clientOwnVotes } from "./rfp-feedback";
import { getRfpProfile } from "./rfp-run";
import { getGovReadiness } from "./gov-readiness";
import { recipientsFor } from "@/lib/rfp-delivery";
import { planEmail, renderEmail, isEmpty, publicNoticeUrl, onlyClientVotes, shownFits, type EmailRow, type EmailWatch } from "@/lib/rfp-email";
import { signFeedback, signView } from "@/lib/rfp-token";

const RESEND_KEY = process.env.RESEND_API_KEY;
/** Only notices whose source allows showing them to a client (0093). */
const SHOWABLE = new Set(["public_data", "public_record"]);

export interface SendResult { ok: boolean; status: "sent" | "empty" | "skipped" | "failed"; message: string; emailId?: string; counts?: Record<string, number> }

interface Joined {
  notice_id: string; action: string; fit: string | null; net: "best" | "wide" | null; region: string | null; rationale: string | null;
  evidence: { from: string; text: string }[] | null; gate_checks: { gate: string; reason: string }[] | null;
  first_seen_at: string; stated_value: number | null; client_triage: string | null;
  rfp_notice: { title: string; agency: string | null; due_at: string | null; due_date_only: boolean | null; description_url: string | null;
    solicitation_number: string | null; raw: Record<string, unknown> | null; rfp_source: { license_class: string } | null;
    posted_at: string | null; description: string | null; notice_type_raw: string | null; set_aside: string | null } | null;
}

/** Patch D19: what the client was shown before, and how each notice was rated the last time it appeared. */
async function clientShown(tenantId: string): Promise<{ any: boolean; fits: Map<string, string> }> {
  const { data } = await db.from("rfp_email").select("notice_ids, counts, sent_at").eq("tenant_id", tenantId).eq("kind", "client").eq("status", "sent")
    .order("sent_at", { ascending: false }).limit(60);
  const editions = ((data ?? []) as { notice_ids: string[] | null; counts: Record<string, unknown> | null }[]).reverse();   // oldest first
  return { any: editions.length > 0, fits: shownFits(editions) };
}

async function gatherRows(tenantId: string, asClient: boolean, shown?: Map<string, string>): Promise<EmailRow[]> {
  const { data, error } = await db.from("rfp_eligible")
    .select("notice_id, action, fit, net, region, rationale, evidence, gate_checks, first_seen_at, stated_value, client_triage, rfp_notice(title, agency, due_at, due_date_only, description_url, solicitation_number, raw, posted_at, description, notice_type_raw, set_aside, rfp_source(license_class))")
    .eq("tenant_id", tenantId).not("fit", "is", null).limit(800);
  if (error) throw new Error(`Results could not be read: ${error.message}`);
  const out: EmailRow[] = [];
  const posting = new Map<EmailRow, Posting>();
  for (const r of (data ?? []) as unknown as Joined[]) {
    const n = r.rfp_notice;
    if (!n || !SHOWABLE.has(n.rfp_source?.license_class ?? "")) continue;
    const raw = n.raw ?? {};
    const str = (k: string) => typeof raw[k] === "string" && (raw[k] as string).trim() ? (raw[k] as string).trim().slice(0, 120) : null;
    const checks = (r.gate_checks ?? []);
    out.push({
      noticeId: r.notice_id, title: n.title, agency: n.agency, dueAt: n.due_at, dueDateOnly: !!n.due_date_only,
      url: publicNoticeUrl(n.description_url), solicitation: n.solicitation_number,
      contactName: str("PrimaryContactFullname"), contactEmail: str("PrimaryContactEmail"),
      region: r.region, net: r.net, action: r.action, fit: r.fit, rationale: r.rationale,
      clientQuote: (r.evidence ?? []).find(e => e.from === "client")?.text ?? null,
      checks: [...checks.filter(c => c.gate !== "note").map(c => c.reason),
        // Patch D10: the fit reader's deal-breaker, said as a possibility to check.
        ...checks.filter(c => c.gate === "note" && /^A mandatory element the client cannot meet:/i.test(c.reason))
          .map(c => `Possible deal-breaker: ${c.reason.replace(/^A mandatory element the client cannot meet:\s*/i, "")}`)],
      scoutNote: checks.find(c => c.gate === "note" && c.reason.startsWith("Seen by the RFP Scout"))?.reason ?? null,
      firstSeenAt: r.first_seen_at, statedValue: r.stated_value === null ? null : Number(r.stated_value), clientTriage: r.client_triage,
    });
    posting.set(out[out.length - 1], { id: r.notice_id, solicitation: n.solicitation_number, agency: n.agency, url: n.description_url,
      postedAt: n.posted_at, firstSeenAt: r.first_seen_at, text: n.description, typeRaw: n.notice_type_raw, setAside: n.set_aside, dueAt: n.due_at });
  }
  // Patch D10: the client's set-aside statuses, so the newest posting's set-aside can rule an RFP out.
  const gov = await getGovReadiness(tenantId).catch(() => null);
  // Patch D15: in what the client receives, only the client's own Worth a look votes show as theirs.
  // Done before merging postings, so For Granted's vote on an older posting is not carried forward either.
  const own = asClient ? await clientOwnVotes(tenantId).catch(() => new Set<string>()) : null;
  // Patch D19: each posting remembers how the client last saw it, before postings are merged.
  const rows = (own ? onlyClientVotes(out, own) : out).map(r => shown?.has(r.noticeId) ? { ...r, shownFit: shown.get(r.noticeId)! } : r);
  const post = new Map(rows.map((r, k) => [r, posting.get(out[k])!]));
  return oneRowPerRfp(rows, post, await otherPostings(rows), { answers: gov?.answers ?? {} });
}

/** Patch D9: every other posting of the same solicitations in the shared index, so a closure notice that was never judged still counts. */
async function otherPostings(rows: EmailRow[]): Promise<Posting[]> {
  const sols = [...new Set(rows.map(r => r.solicitation).filter((s): s is string => !!s && s.trim().length >= 4))];
  if (!sols.length) return [];
  // tenant-safe: rfp_notice is the shared index, not a tenant table.
  const { data } = await db.from("rfp_notice").select("notice_id, solicitation_number, agency, description_url, posted_at, first_seen, description, notice_type_raw, set_aside, due_at")
    .in("solicitation_number", sols.slice(0, 200)).limit(1000);
  const shown = new Set(rows.map(r => r.noticeId));
  return ((data ?? []) as { notice_id: string; solicitation_number: string | null; agency: string | null; description_url: string | null; posted_at: string | null; first_seen: string | null; description: string | null; notice_type_raw: string | null; set_aside: string | null; due_at: string | null }[])
    .filter(d => !shown.has(d.notice_id))
    .map(d => ({ id: d.notice_id, solicitation: d.solicitation_number, agency: d.agency, url: d.description_url, postedAt: d.posted_at, firstSeenAt: d.first_seen, text: d.description, typeRaw: d.notice_type_raw, setAside: d.set_aside, dueAt: d.due_at }));
}


/** Patch D11: open notices the rules set aside for this client before any fit was judged. */
async function countAlsoReviewed(tenantId: string, now: Date): Promise<number> {
  const { count } = await db.from("rfp_eligible").select("notice_id, rfp_notice!inner(due_at)", { count: "exact", head: true })
    .eq("tenant_id", tenantId).is("fit", null).or(`due_at.is.null,due_at.gt.${now.toISOString()}`, { referencedTable: "rfp_notice" });
  return count ?? 0;
}

async function gatherWatches(tenantId: string): Promise<EmailWatch[]> {
  const { data } = await db.from("rfp_watch").select("org, item, next_window, monitor_url").eq("tenant_id", tenantId).eq("kind", "cycle").limit(300);
  return ((data ?? []) as { org: string; item: string | null; next_window: string | null; monitor_url: string | null }[])
    .map(w => ({ org: w.org, item: w.item, nextWindow: w.next_window, monitorUrl: w.monitor_url }));
}

/**
 * One edition for one client. `preview` is the address of the For Granted
 * person asking: it goes only to them, ignores the pause and the review gate,
 * and does not move "new since the last edition" forward.
 */
export async function sendRfpEmail(tenantId: string, opts: { preview?: string | null; userId?: string | null; now?: Date } = {}): Promise<SendResult> {
  const now = opts.now ?? new Date();
  const prof = await getRfpProfile(tenantId);
  if (!prof.delivery) return { ok: false, status: "failed", message: "The email settings are missing. Has migration 0106 been applied?" };
  const who = recipientsFor(prof.delivery, opts.preview ?? null);
  if ("skip" in who) return { ok: true, status: "skipped", message: who.skip };
  // tenant-safe: one tenant row by id.
  const { data: t } = await db.from("tenant").select("name").eq("id", tenantId).maybeSingle();
  const client = (t as { name: string } | null)?.name ?? "your organization";
  // "New" is new since the last edition THIS audience received (patch D11): the
  // client's first email treats everything as new, however many review
  // editions For Granted saw before it.
  const { data: last } = await db.from("rfp_email").select("sent_at").eq("tenant_id", tenantId).in("kind", who.kind === "client" ? ["client"] : ["internal"]).eq("status", "sent")
    .order("sent_at", { ascending: false }).limit(1).maybeSingle();
  const lastSentAt = (last as { sent_at: string } | null)?.sent_at ?? null;

  // The edition's id is made first so every link can name it.
  const edition = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const { data: rec, error: recErr } = await db.from("rfp_email").insert({
    tenant_id: tenantId, edition, kind: who.kind, recipients: [...who.to, ...who.cc], subject: "(being assembled)", status: "failed", sent_by: opts.userId ?? null,
  }).select("id").single();
  if (recErr || !rec) return { ok: false, status: "failed", message: "The edition could not be recorded. Has migration 0106 been applied?" };
  const emailId = (rec as { id: string }).id;
  const finish = (patch: Record<string, unknown>) => db.from("rfp_email").update(patch).eq("tenant_id", tenantId).eq("id", emailId);

  let rows: EmailRow[];
  // A preview shows what the client would get, so it follows the client's rule too.
  // Patch D19: the client's own history decides "Moved up"; For Granted's review copies do not use it.
  const shown = who.kind !== "internal" ? await clientShown(tenantId).catch(() => null) : null;
  try { rows = await gatherRows(tenantId, who.kind !== "internal", shown?.fits); } catch (e) {
    await finish({ error: String(e).slice(0, 500) });
    return { ok: false, status: "failed", message: "The results could not be read." };
  }
  const secret = feedbackSecret();
  const input = {
    client, today: now, lastSentAt, rows, watches: await gatherWatches(tenantId), portalUrl: APP_URL, alsoReviewed: await countAlsoReviewed(tenantId, now),
    hasShown: !!shown?.any,
    link: (noticeId: string, verdict: "worth_a_look" | "not_for_us") =>
      `${APP_URL}/api/rfp/feedback?t=${encodeURIComponent(signFeedback(secret, { tenantId, noticeId, verdict, emailId: who.kind === "preview" ? null : emailId }, now))}`,
    // Patch D3: the private RFP page, signed for this client and notice.
    view: (noticeId: string) =>
      `${APP_URL}/api/rfp/view?t=${encodeURIComponent(signView(secret, { tenantId, noticeId, emailId: who.kind === "preview" ? null : emailId }, now))}`,
  };
  const plan = planEmail(input);
  if (isEmpty(plan)) {
    await finish({ subject: "(nothing new)", status: "empty" });
    return { ok: true, status: "empty", message: "Nothing to send: no open results and no windows opening soon.", emailId };
  }
  const r = renderEmail(input, plan);
  const subject = who.kind === "client" ? r.subject : `[${who.kind === "preview" ? "Preview" : "Review before the client sees it"}] ${r.subject}`;
  if (!RESEND_KEY) {
    await finish({ subject, counts: { ...r.counts, fits: r.fits }, notice_ids: r.noticeIds, error: "RESEND_API_KEY is not set" });
    return { ok: false, status: "failed", message: "Email is not configured (RESEND_API_KEY)." };
  }
  let sent = false, err: string | null = null;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "For Granted <noreply@forgranted.com>", reply_to: "info@forgranted.com", to: who.to, cc: who.cc.length ? who.cc : undefined, subject, html: r.html, text: r.text }),
    });
    sent = res.ok;
    if (!res.ok) err = `Resend ${res.status}: ${(await res.text()).slice(0, 300)}`;
  } catch (e) { err = String(e).slice(0, 300); }
  // Patch D19: each notice's fit is kept with the edition, so the next one can tell what moved up.
  await finish({ subject, counts: { ...r.counts, fits: r.fits }, notice_ids: r.noticeIds, status: sent ? "sent" : "failed", error: err });
  // The review gate counts down only on a real internal edition.
  if (sent && who.kind === "internal" && prof.delivery.internalLeft > 0) {
    await db.from("rfp_profile").update({ email_internal_left: Math.max(0, prof.delivery.internalLeft - 1) }).eq("tenant_id", tenantId);
  }
  await db.from("audit_log").insert({ actor_user_id: opts.userId ?? null, tenant_id: tenantId, action: "rfp_email",
    detail: `${who.kind} ${sent ? "sent" : "failed"} to ${who.to.length + who.cc.length}; best ${r.counts.best} (top ${r.counts.top}), medium ${r.counts.medium}, low ${r.counts.low}, new ${r.counts.new}, early ${r.counts.early}` });
  return sent
    ? { ok: true, status: "sent", message: `Sent (${who.kind}): ${r.counts.best} best fits (${r.counts.top} top picks), ${r.counts.medium} medium, ${r.counts.low} low, ${r.counts.early} early warnings.`, emailId, counts: r.counts }
    : { ok: false, status: "failed", message: `The email did not send. ${err ?? ""}`.trim(), emailId };
}
