"use client";
// Patch D14: shown on the Clients page only while documents are waiting for
// the search index. One button finishes all of them, a round at a time.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { backlogLine } from "@/lib/embed-health";

interface Round { ok?: boolean; finished: number; left: number; indexed: number; error?: string }

export default function IndexBacklogCard({ count }: { count: number }) {
  const router = useRouter();
  const [left, setLeft] = useState(count);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (count === 0 && left === 0 && !msg) return null;

  const run = async () => {
    setBusy(true); setErr(null); setMsg("Working…");
    let total = 0, remaining = left;
    try {
      // Up to 15 rounds of about 50 seconds. Stop early when a round indexes nothing: the service is not answering.
      for (let i = 0; i < 15 && remaining > 0; i++) {
        const res = await fetch("/api/admin/index-backlog", { method: "POST" });
        const r = (await res.json()) as Round;
        if (!res.ok || !r.ok) { setErr(r.error ?? "That did not finish. Try again."); break; }
        total += r.indexed; remaining = r.left; setLeft(r.left);
        setMsg(`${total.toLocaleString()} passages indexed so far; ${r.left} document${r.left === 1 ? "" : "s"} left.`);
        if (r.indexed === 0) { setErr("Nothing could be indexed this round. The indexing service may be refusing the portal: check that EMBED_FN_SECRET matches in Supabase and Vercel."); break; }
      }
      if (remaining === 0) setMsg(`Done. ${total.toLocaleString()} passages indexed; every document is searchable.`);
    } catch { setErr("That did not finish. Reload and try again."); }
    setBusy(false);
    router.refresh();
  };

  return (
    <section className="wc-card" style={{ borderLeft: "4px solid #b8860b" }}>
      <h3>Search index</h3>
      {left > 0 && <p className="wc-sub" style={{ marginTop: 0 }}><b>{backlogLine(left)}</b> Their text is stored and readable, but &ldquo;Ask your Inven(s)tory&rdquo; and search cannot find their passages yet.</p>}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {left > 0 && <button type="button" className="btn inline" onClick={run} disabled={busy}>{busy ? "Indexing…" : "Finish indexing for all"}</button>}
        {msg && <span className="acct-note" role="status" style={{ margin: 0 }}>{msg}</span>}
        {err && <span className="cl-error" role="alert">{err}</span>}
      </div>
    </section>
  );
}
