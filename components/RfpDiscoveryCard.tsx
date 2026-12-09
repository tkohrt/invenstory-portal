"use client";
// RFP web discovery for one client, For Granted's controls (patch D): how many
// rotation angles each weekday run searches, the rotation itself (the RFP
// Scout's sector, geography, platform and organization-type angles, kept in
// the database), Search now, the last runs, and how the aggregator leads lane
// stands. Shown on the client's admin page while the RFP Engine is on.
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  seedRotationAction, saveRotationSlotAction, setSlotActiveAction, deleteSlotAction, setDiscoverySlotsAction,
} from "@/lib/server/rfp-discovery-actions";
import { ROTATION_KINDS, ROTATION_KIND_LABEL, MAX_SLOTS_PER_DAY, nextSlots, type RotationSlot, type RotationKind } from "@/lib/rfp-discovery";
import type { SlotResult } from "@/lib/server/rfp-discovery";

export interface DiscoveryRunRow {
  id: string; rotation_key: string | null; trigger: string; started_at: string; finished_at: string | null;
  searches: number; pages_read: number; kept: number; filed: number; leads: number; sources_proposed: number; note: string | null;
  detail: { title: string; url: string; whose: string; result: string }[];
}
export interface LeadLane { open: number; toTrace: number; traced: number; notFound: number }

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
const BLANK = { kind: "sector" as RotationKind, label: "", question: "" };

export default function RfpDiscoveryCard({ tenantId, slotsPerDay, rotation, runs, lane, searchAvailable }: {
  tenantId: string;
  /** Null before migration 0109. */
  slotsPerDay: number | null; rotation: RotationSlot[] | null;
  runs: DiscoveryRunRow[]; lane: LeadLane | null; searchAvailable: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState(BLANK);
  // Shown at once, not only after the page refresh brings the saved value back.
  const [perDay, setPerDay] = useState(slotsPerDay ?? 0);

  if (slotsPerDay === null || rotation === null) {
    return <section className="wc-card gov-admin"><h3>RFP web discovery</h3><p className="wc-sub">Migration 0109 has not been applied yet.</p></section>;
  }

  const act = async (key: string, fn: () => Promise<{ ok: boolean; error?: string; note?: string }>, okMsg?: string) => {
    setBusy(key); setErr(null); setMsg(null);
    const r: { ok: boolean; error?: string; note?: string } = await fn().catch(() => ({ ok: false, error: "That did not go through." }));
    setBusy(null);
    if (!r.ok) setErr(r.error ?? "That did not go through.");
    else { setMsg(r.note ?? okMsg ?? "Saved."); setEditing(null); setForm(BLANK); router.refresh(); }
  };
  const searchNow = async (key: string) => {
    setBusy(`run:${key}`); setErr(null); setMsg(null);
    try {
      const r = (await (await fetch(`/api/admin/rfp-discover?tenant=${tenantId}&slot=${encodeURIComponent(key)}`, { method: "POST" })).json()) as SlotResult & { error?: string };
      if (r.error) setErr(r.error); else if (!r.ok) setErr(r.note ?? "The search did not finish."); else setMsg(r.note ?? "Done.");
      router.refresh();
    } catch { setErr("The search did not finish. Reload and look at the runs below."); }
    setBusy(null);
  };
  const traceNow = async () => {
    setBusy("trace"); setErr(null); setMsg(null);
    try {
      const r = (await (await fetch(`/api/admin/rfp-discover?trace=1`, { method: "POST" })).json()) as { trace?: { tried: number; found: number; notFound: number; filed: number } };
      const t = r.trace;
      setMsg(t ? (t.tried ? `Traced ${t.tried}: ${t.found} found at the issuer, ${t.notFound} not found, ${t.filed} new tip(s).` : "Nothing waiting to trace.") : "The trace did not finish.");
      router.refresh();
    } catch { setErr("The trace did not finish."); }
    setBusy(null);
  };
  const startEdit = (s: RotationSlot) => { setEditing(s.key); setForm({ kind: s.kind, label: s.label, question: s.question }); };
  const upNext = new Set(nextSlots(rotation, perDay).map(s => s.key));

  return (
    <section className="wc-card gov-admin">
      <h3>RFP web discovery</h3>
      <p className="wc-sub">
        Each weekday at 5:15 am Eastern the portal searches the web for open solicitations from the next angles in this client&rsquo;s rotation, as the RFP Scout did.
        An issuer&rsquo;s own page is read and filed as a tip every client&rsquo;s scan meets; a find on an aggregator is a lead, traced to the issuing agency before anyone scores it; an agency bid board the search turns up waits on the Sources tab, switched off.
        Each angle is one model call with up to three searches (0.7 cents each), plus one call per issuer page read.
        {!searchAvailable && <> <b>Web search is not available in this deployment.</b></>}
      </p>

      <div className="fe-row" style={{ alignItems: "flex-end" }}>
        <div className="fe-field"><label htmlFor="dc-n">Angles searched each weekday</label>
          <select id="dc-n" value={perDay} disabled={busy === "n"} onChange={e => { const n = Number(e.target.value); setPerDay(n); void act("n", () => setDiscoverySlotsAction(tenantId, n)); }}>
            {Array.from({ length: MAX_SLOTS_PER_DAY + 1 }, (_, i) => <option key={i} value={i}>{i === 0 ? "Off" : `${i} a weekday`}</option>)}
          </select>
        </div>
        {rotation.length === 0 && (
          <button type="button" className="sb-btn sb-secondary sb-sm" disabled={busy === "seed"} onClick={() => void act("seed", () => seedRotationAction(tenantId))}>
            {busy === "seed" ? "Making…" : "Make a rotation from the RFP profile"}</button>
        )}
        {lane && (
          <button type="button" className="sb-btn sb-quiet sb-sm" disabled={busy === "trace" || !lane.toTrace}
            title="Search for the issuing agency's own page for up to two aggregator leads now." onClick={() => void traceNow()}>
            {busy === "trace" ? "Tracing…" : "Trace leads now"}</button>
        )}
      </div>
      {lane && <p className="wc-sub"><b>Leads lane (every client):</b> {lane.open} aggregator lead{lane.open === 1 ? "" : "s"} open, {lane.toTrace} waiting to be traced, {lane.notFound} not found at the issuer yet; {lane.traced} traced to the issuing agency so far.</p>}
      {msg && <p className="acct-note" role="status">{msg}</p>}
      {err && <p className="cl-error" role="alert">{err}</p>}

      {rotation.length > 0 && (
        <table className="do-table sg-table" style={{ marginTop: 8 }}>
          <thead><tr><th>Angle</th><th>Search question</th><th>Record</th><th></th></tr></thead>
          <tbody>
            {rotation.map(s => editing === s.key ? (
              <tr key={s.key}><td colSpan={4}><SlotForm form={form} setForm={setForm} busy={busy === `save:${s.key}`}
                onSave={() => void act(`save:${s.key}`, () => saveRotationSlotAction(tenantId, s.key, { ...form, active: s.active }))}
                onCancel={() => { setEditing(null); setForm(BLANK); }} /></td></tr>
            ) : (
              <tr key={s.key} style={s.active ? undefined : { opacity: 0.55 }}>
                <td><b>{s.label}</b><br /><span className="gov-stamp">{ROTATION_KIND_LABEL[s.kind]}{s.origin === "scout" ? ", from the RFP Scout" : ""}{upNext.has(s.key) ? ", next up" : ""}</span></td>
                <td className="sg-why">{s.question}</td>
                <td className="gov-stamp">{s.runs ? `${s.runs} run${s.runs === 1 ? "" : "s"}, ${s.kept} found, ${s.filed} filed. Last ${when(s.last_run_at)}.` : "Not searched yet."}{s.last_note ? <><br />{s.last_note}</> : null}</td>
                <td className="sg-acts">
                  <button type="button" className="sb-btn sb-secondary sb-sm" disabled={!!busy || !s.active || !searchAvailable} onClick={() => void searchNow(s.key)}>{busy === `run:${s.key}` ? "Searching…" : "Search now"}</button>
                  <button type="button" className="sb-btn sb-quiet sb-sm" disabled={!!busy} onClick={() => startEdit(s)}>Edit</button>
                  <button type="button" className="sb-btn sb-quiet sb-sm" disabled={!!busy} onClick={() => void act(`a:${s.key}`, () => setSlotActiveAction(tenantId, s.key, !s.active), s.active ? "Switched off." : "Switched on.")}>{s.active ? "Switch off" : "Switch on"}</button>
                  <button type="button" className="sb-btn sb-quiet sb-sm" disabled={!!busy} onClick={() => { if (window.confirm(`Remove the angle "${s.label}"?`)) void act(`d:${s.key}`, () => deleteSlotAction(tenantId, s.key), "Removed."); }}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing === "new"
        ? <SlotForm form={form} setForm={setForm} busy={busy === "save:new"} onSave={() => void act("save:new", () => saveRotationSlotAction(tenantId, null, form))} onCancel={() => { setEditing(null); setForm(BLANK); }} />
        : rotation.length > 0 && <button type="button" className="sb-btn sb-quiet sb-sm" style={{ marginTop: 8 }} onClick={() => { setEditing("new"); setForm(BLANK); }}>Add an angle</button>}

      {runs.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary><b>Last searches</b> ({runs.length})</summary>
          <ul className="gov-gates">
            {runs.map(r => (
              <li key={r.id} style={{ display: "block" }}>
                <span className="gov-gate-name">{when(r.started_at)}</span>{" "}
                <span className="gov-gate-state">{rotation.find(s => s.key === r.rotation_key)?.label ?? r.rotation_key}{r.trigger === "admin" ? ", by hand" : ""}</span>{" "}
                <span className="gov-gate-line">{r.note ?? (r.finished_at ? "" : "Still running, or stopped early.")}</span>
                {r.detail.length > 0 && (
                  <ul style={{ margin: "4px 0 0 16px" }}>
                    {r.detail.map((d, i) => (
                      <li key={i} className="gov-stamp">
                        <a href={d.url} target="_blank" rel="noopener noreferrer">{d.title}</a> ({d.whose === "aggregator" ? "aggregator" : "issuer"}): {d.result}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SlotForm({ form, setForm, busy, onSave, onCancel }: {
  form: typeof BLANK; setForm: (f: typeof BLANK) => void; busy: boolean; onSave: () => void; onCancel: () => void;
}) {
  return (
    <div style={{ marginTop: 8 }}>
      <div className="fe-row">
        <div className="fe-field"><label htmlFor="sf-kind">Kind</label>
          <select id="sf-kind" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as RotationKind })}>
            {ROTATION_KINDS.map(k => <option key={k} value={k}>{ROTATION_KIND_LABEL[k]}</option>)}
          </select>
        </div>
        <div className="fe-field"><label htmlFor="sf-label">Name</label>
          <input id="sf-label" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} placeholder="Tourism and visitors bureaus" />
        </div>
      </div>
      <div className="fe-field"><label htmlFor="sf-q">Search question</label>
        <textarea id="sf-q" rows={2} value={form.question} onChange={e => setForm({ ...form, question: e.target.value })}
          placeholder="Requests for proposals open now from convention and visitors bureaus in Ohio for destination marketing and creative services." />
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn inline" disabled={busy} onClick={onSave}>{busy ? "Saving…" : "Save the angle"}</button>
        <button type="button" className="sb-btn sb-quiet sb-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
