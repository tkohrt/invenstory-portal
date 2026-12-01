"use client";
// Patch A (1 Dec 2026): bring the RFP Scout's history in, once. For Granted
// chooses the Scout's state.json from the Mac mini; the portal reads it and
// keeps the rows, never the file. Importing again only updates.
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ScoutImportResult } from "@/lib/server/scout-import";

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function ScoutImportCard({ tenantId, status }: {
  tenantId: string; status: { history: number; watches: number; lastImport: string | null } | null;
}) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const go = async () => {
    if (!file) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const body = new FormData(); body.append("state", file);
      const r = (await (await fetch(`/api/admin/rfp-scout-import?tenant=${tenantId}`, { method: "POST", body })).json()) as ScoutImportResult;
      if (!r.ok) setErr(r.error ?? "The import did not finish.");
      else {
        setMsg(`Imported scan ${r.scanCount ?? "?"}: ${r.history} opportunities seen, ${r.watches} watches and notes, ${r.sourcesAdded} sources waiting for approval on the Sources tab${r.sourcesKnown ? ` (${r.sourcesKnown} already there)` : ""}, ${r.golden} rows for the marketing golden set.`);
        setFile(null); router.refresh();
      }
    } catch { setErr("The import did not finish. Reload and look at the counts."); }
    setBusy(false);
  };

  if (!status) return <section className="wc-card gov-admin"><h3>RFP Scout history</h3><p className="wc-sub">Migration 0104 has not been applied yet.</p></section>;
  return (
    <section className="wc-card gov-admin">
      <h3>RFP Scout history</h3>
      <p className="wc-sub">
        {status.history
          ? <>On file: {status.history} opportunities the Scout logged and {status.watches} watches and agency notes{status.lastImport ? `, imported ${when(status.lastImport)}` : ""}. Scans now note anything the Scout saw before.</>
          : <>Nothing imported yet. Choose the Scout&rsquo;s <code>state.json</code> (on the Mac mini, in Documents/ForGranted/&lt;client&gt;). The rows are kept; the file is not.</>}
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input type="file" accept=".json,application/json" onChange={e => setFile(e.target.files?.[0] ?? null)} aria-label="The Scout's state.json" />
        <button type="button" className="sb-btn sb-secondary" onClick={() => void go()} disabled={!file || busy}>{busy ? "Importing…" : status.history ? "Import again" : "Import"}</button>
        {msg && <span className="acct-note" role="status" style={{ margin: 0 }}>{msg}</span>}
        {err && <span className="cl-error" role="alert">{err}</span>}
      </div>
    </section>
  );
}
