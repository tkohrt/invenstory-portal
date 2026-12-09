"use client";
// The coverage check against the RFP Scout's history (patch D): of everything
// the Scout found for this client, what the portal reaches today, and the
// sites still missing. Worked out on the page (no model call); Check coverage
// records a check, so the case study can show the gap closing week by week.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { checkCoverageAction } from "@/lib/server/rfp-discovery-actions";
import { COVER_CLASSES, COVER_LABEL, BAND_LABEL, coverageLine, type CoverageSummary, type Band } from "@/lib/rfp-coverage";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const BANDS: Band[] = ["strong", "fair", "low"];

export default function RfpCoverageCard({ tenantId, summary, trend }: {
  tenantId: string;
  /** Null when it could not be worked out (before 0104, or nothing imported). */
  summary: CoverageSummary | null;
  /** Recorded checks, newest first; null before 0109. */
  trend: { checked_at: string; totals: { total: number; reached: number; worthIt: number; reachedWorthIt: number } }[] | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const record = async () => {
    setBusy(true); setErr(null); setMsg(null);
    const r = await checkCoverageAction(tenantId).catch(() => ({ ok: false as const, error: "The check did not finish." }));
    setBusy(false);
    if (!r.ok) setErr(r.error); else { setMsg("Recorded."); router.refresh(); }
  };

  if (!summary || !summary.total) {
    return <section className="wc-card gov-admin"><h3>Coverage against the RFP Scout</h3>
      <p className="wc-sub">Import the Scout&rsquo;s history (the card below) and this shows how much of what it found the portal now reaches.</p></section>;
  }
  return (
    <section className="wc-card gov-admin">
      <h3>Coverage against the RFP Scout</h3>
      <p className="wc-sub">{coverageLine(summary)} Of the {summary.openNow.total} still open, the portal reaches {summary.openNow.reached}.
        {" "}Reached means already in the portal, on SAM.gov or Grants.gov, on a watched RFP page, from a registration For Granted gets alerts from, or an aggregator lead the trace pass follows to the issuer.</p>

      <table className="do-table sg-table">
        <thead><tr><th></th>{COVER_CLASSES.map(c => <th key={c}>{COVER_LABEL[c]}</th>)}</tr></thead>
        <tbody>
          {BANDS.map(b => (
            <tr key={b}><td><b>{BAND_LABEL[b]}</b></td>{COVER_CLASSES.map(c => <td key={c}>{summary.byBand[b][c] || ""}</td>)}</tr>
          ))}
          <tr><td><b>All</b></td>{COVER_CLASSES.map(c => <td key={c}><b>{summary.byClass[c] || ""}</b></td>)}</tr>
        </tbody>
      </table>

      {summary.gaps.length > 0 && (
        <details style={{ marginTop: 10 }} open>
          <summary><b>Sites not reached</b>, best first: each is a page to watch or a registration to make</summary>
          <ul className="gov-gates">
            {summary.gaps.map(g => (
              <li key={g.site} style={{ display: "block" }}>
                <span className="gov-gate-name">{g.site}</span>{" "}
                <span className="gov-gate-state">{g.count} found{g.best !== null ? `, best score ${g.best}` : ""}{g.open ? `, ${g.open} open now` : ""}</span>{" "}
                <span className="gov-gate-line">{g.titles.join("; ")}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {summary.waiting.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary><b>Reached once a source is turned on</b> ({summary.byClass.waiting}): on the Sources tab, waiting for approval</summary>
          <ul className="gov-gates">
            {summary.waiting.map(g => (
              <li key={g.site} style={{ display: "block" }}>
                <span className="gov-gate-name">{g.site}</span>{" "}
                <span className="gov-gate-state">{g.count} found{g.best !== null ? `, best score ${g.best}` : ""}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
        <button type="button" className="sb-btn sb-secondary sb-sm" disabled={busy || trend === null} onClick={() => void record()}
          title={trend === null ? "Apply migration 0109 first." : "Record today's coverage, for the case study."}>{busy ? "Checking…" : "Record this check"}</button>
        {trend && trend.length > 0 && <span className="gov-stamp">Recorded: {trend.slice(0, 6).map(t => `${day(t.checked_at)} ${t.totals.reachedWorthIt} of ${t.totals.worthIt}`).join(" · ")}</span>}
        {msg && <span className="acct-note" role="status" style={{ margin: 0 }}>{msg}</span>}
        {err && <span className="cl-error" role="alert">{err}</span>}
      </div>
    </section>
  );
}
