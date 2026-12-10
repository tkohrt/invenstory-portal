import "server-only";
// Telling For Granted when web search stops working (patch D2, 9 December
// 2026). Until then a refused search looked like "nothing found": the
// AgentCore gateway changed protocol versions and every search failed
// quietly, for RFP discovery and grant discovery alike, for an unknown time.
//
// Now the first failure on a day emails info@forgranted.com, posts to the
// team Slack channel and opens an item in the admin inbox; the first
// success after that says it is back. The audit log is the record of what
// was sent (actions web_search_down and web_search_back, detail the date),
// so each goes once a day at most. Best-effort: never stops the caller.
import { db } from "./db";
import { recordRequest } from "./requests";

const RESEND_KEY = process.env.RESEND_API_KEY;
const SLACK_WEBHOOK = process.env.SLACK_ADMIN_WEBHOOK_URL;
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://portal.forgranted.com";
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slackSafe = (x: string) => x.replace(/[<>|]/g, " ");
const today = () => new Date().toISOString().slice(0, 10);

/** Within one warm instance, don't ask the database on every search. */
let lastKnown: { ok: boolean; day: string } | null = null;

async function sentToday(action: string, day: string): Promise<boolean> {
  // tenant-safe: audit_log rows for the whole service carry no tenant.
  const { data } = await db.from("audit_log").select("id").eq("action", action).eq("detail", day).is("tenant_id", null).limit(1);
  return !!data?.length;
}

async function tell(subject: string, line: string, emoji: string): Promise<void> {
  if (RESEND_KEY) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "For Granted Portal <noreply@forgranted.com>", to: ["info@forgranted.com"], subject,
          html: `<p>${esc(line)}</p><p><a href="${APP_URL}/admin/bedrock">Open the system check</a></p>`,
        }),
      });
    } catch { /* best-effort */ }
  }
  if (SLACK_WEBHOOK) {
    try {
      await fetch(SLACK_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `${emoji} *${slackSafe(subject)}* ${slackSafe(line)}  <${APP_URL}/admin/bedrock|System check>` }) });
    } catch { /* best-effort */ }
  }
}

/**
 * Report how a web search call went. `ok` false means every search the call
 * tried failed; `why` is the reason, plain enough to read in an email.
 */
export async function reportSearchHealth(ok: boolean, why?: string | null, where?: string): Promise<void> {
  try {
    const day = today();
    if (lastKnown && lastKnown.ok === ok && lastKnown.day === day) return;
    lastKnown = { ok, day };
    if (!ok) {
      if (await sentToday("web_search_down", day)) return;
      // tenant-safe: a service-wide record, no tenant.
      await db.from("audit_log").insert({ tenant_id: null, action: "web_search_down", detail: day });
      const line = `Web search is failing${where ? ` (seen in ${where})` : ""}: ${why ?? "no reason given"}. RFP discovery, lead tracing and grant "Search the web" find nothing until it is fixed; nothing is marked as searched, so each comes round again.`;
      await recordRequest({ kind: "service", detail: line, sourceKey: `web_search_down:${day}` });
      await tell("Web search is down", line, ":rotating_light:");
    } else {
      if (!(await sentToday("web_search_down", day)) || await sentToday("web_search_back", day)) return;
      // tenant-safe: a service-wide record, no tenant.
      await db.from("audit_log").insert({ tenant_id: null, action: "web_search_back", detail: day });
      await tell("Web search is working again", `A web search${where ? ` (${where})` : ""} answered normally after today's failures.`, ":white_check_mark:");
    }
  } catch (e) {
    console.error("[service-health] not reported", e instanceof Error ? e.message : e);
  }
}

/** The last down and back records, for the system check page. */
export async function searchHealthLog(limit = 6): Promise<{ action: string; detail: string; created_at: string }[]> {
  // tenant-safe: service-wide records, no tenant.
  const { data } = await db.from("audit_log").select("action, detail, created_at").in("action", ["web_search_down", "web_search_back"]).is("tenant_id", null)
    .order("created_at", { ascending: false }).limit(limit);
  return (data ?? []) as { action: string; detail: string; created_at: string }[];
}

export interface WebSearchCheck {
  configured: boolean; ok: boolean; results: number; why: string | null; protocol: string;
  log: { action: string; detail: string; created_at: string }[];
}

/**
 * One real search, reported like any other (patch D2). The system check page
 * runs it, and the weekday RFP discovery run runs it first as a canary, so an
 * outage is found within a day even when no client search is due. 0.7 cents.
 */
export async function checkWebSearch(where = "the system check"): Promise<WebSearchCheck> {
  const { agentcoreConfigured, agentcoreSearch, currentMcpVersion } = await import("./agentcore");
  const configured = agentcoreConfigured() && process.env.WEB_SEARCH_DISABLED !== "1";
  if (!configured) return { configured, ok: false, results: 0, why: "Web search is not configured here (AGENTCORE_GATEWAY_URL and the PORTAL_AWS keys), or WEB_SEARCH_DISABLED is set.", protocol: currentMcpVersion(), log: await searchHealthLog().catch(() => []) };
  const r = await agentcoreSearch("Ohio request for proposals marketing services");
  await reportSearchHealth(r.ok, r.why ?? null, where);
  return { configured, ok: r.ok, results: r.results.length, why: r.ok ? null : (r.why ?? "no reason given"), protocol: currentMcpVersion(), log: await searchHealthLog().catch(() => []) };
}
