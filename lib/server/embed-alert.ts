import "server-only";
import { embedRefusal, refusalKey, refusalLine } from "@/lib/embed-health";

// Patch D14: tell For Granted, once a day, when the embed function refuses the
// portal. Best-effort throughout: an alert that fails must never fail a search
// or an upload.
const RESEND_KEY = process.env.RESEND_API_KEY;
const SLACK_WEBHOOK = process.env.SLACK_ADMIN_WEBHOOK_URL;
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://portal.forgranted.com";
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Keys this server instance has already dealt with, so a burst of refused calls asks the database once. */
const seen = new Set<string>();

export async function reportEmbedStatus(status: number): Promise<void> {
  const kind = embedRefusal(status);
  if (!kind) return;
  const key = refusalKey(kind, new Date());
  if (seen.has(key)) return;
  seen.add(key);
  try {
    const { db } = await import("./db");
    // tenant-safe: a portal-wide health alert, not a client's row; tenant_id is null
    const { data } = await db.from("audit_log").select("id").is("tenant_id", null).eq("action", "embed_refused").eq("detail", key).limit(1);
    if (data?.length) return;
    // tenant-safe: a portal-wide health alert, not a client's row; tenant_id is null
    await db.from("audit_log").insert({ tenant_id: null, action: "embed_refused", detail: key });
    const line = refusalLine(kind, status);
    if (SLACK_WEBHOOK) {
      await fetch(SLACK_WEBHOOK, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: `:rotating_light: *Search indexing is down.* ${line}  <${APP_URL}/admin/clients|Open the Clients page>` }),
      }).catch(() => {});
    }
    if (RESEND_KEY) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "For Granted Portal <noreply@forgranted.com>", to: ["info@forgranted.com"],
          subject: "Portal: search indexing is down",
          html: `<p>${esc(line)}</p><p><a href="${APP_URL}/admin/clients">Open the Clients page</a></p>`,
        }),
      }).catch(() => {});
    }
  } catch { /* best-effort */ }
}
