import "server-only";
import { db } from "./db";
import { INDEX_PENDING, indexMissingEmbeddings } from "./ingest";

// Patch D14: every client's documents whose text is in but whose search index
// is not complete, finished in one go. For Granted only (the route checks).

/** How many documents, across every client, are waiting. */
export async function indexBacklogCount(): Promise<number> {
  // tenant-safe: admin cross-tenant maintenance count, no client content read
  const { count } = await db.from("document").select("id", { count: "exact", head: true })
    .eq("status", "ready").like("error_detail", `${INDEX_PENDING}%`);
  return count ?? 0;
}

/**
 * Work through the backlog, oldest first, until the deadline. Safe to call
 * again and again: indexMissingEmbeddings only fills gaps. A document that
 * makes no progress (the service is still refusing) is left as it is.
 */
export async function finishIndexBacklog(deadline: number): Promise<{ finished: number; touched: number; left: number; indexed: number }> {
  // tenant-safe: admin cross-tenant maintenance; each document is then worked under its own tenant_id
  const { data } = await db.from("document").select("id, tenant_id")
    .eq("status", "ready").like("error_detail", `${INDEX_PENDING}%`).order("created_at").limit(60);
  const docs = (data ?? []) as { id: string; tenant_id: string }[];
  let finished = 0, touched = 0, indexed = 0;
  for (const d of docs) {
    if (Date.now() >= deadline - 3_000) break;
    try {
      const before = await indexMissingEmbeddings(d.id, d.tenant_id, Date.now());  // past deadline: counts only
      const { missing, total } = await indexMissingEmbeddings(d.id, d.tenant_id, deadline - 2_000);
      touched++;
      indexed += Math.max(0, before.missing - missing);
      if (missing === 0) finished++;
      await db.from("document").update({
        error_detail: missing > 0 ? `${INDEX_PENDING}: ${missing} of ${total} passages not yet embedded` : null,
      }).eq("id", d.id).eq("tenant_id", d.tenant_id);
    } catch { /* one document's failure never stops the rest */ }
  }
  return { finished, touched, left: await indexBacklogCount(), indexed };
}
