"use client";
// Buyer Profiles, For Granted's side (patch D3): the facts waiting for a
// decision (recheck flags first), bringing in the RFP Scout's notes, and each
// buyer's name, aliases, pages and approved facts. Clients see a buyer only
// through the private RFP page, and only its approved facts.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { importScoutNotesAction, decideFactAction, addFactAction, saveBuyerAction } from "@/lib/server/rfp-buyer-actions";
import { BUYER_FIELDS, BUYER_FIELD_LABEL, creditLine, type BuyerField } from "@/lib/rfp-buyer";
import type { Buyer, BuyerFact } from "@/lib/server/rfp-buyer";

type R = { ok: boolean; error?: string; note?: string };

export default function AdminBuyers({ ready, pending, buyers, approved }: {
  ready: boolean; pending: { fact: BuyerFact; buyer: Buyer }[]; buyers: Buyer[]; approved: BuyerFact[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");

  if (!ready) return <section className="wc-card"><h3>Buyer Profiles</h3><p className="wc-sub">Migration 0110 has not been applied yet.</p></section>;

  const act = async (key: string, fn: () => Promise<R>, okMsg = "Saved.") => {
    setBusy(key); setErr(null); setMsg(null);
    const r: R = await fn().catch(() => ({ ok: false, error: "That did not go through." }));
    setBusy(null);
    if (!r.ok) setErr(r.error ?? "That did not go through."); else { setMsg(r.note ?? okMsg); router.refresh(); }
  };
  const factsOf = (id: string) => approved.filter(f => f.buyer_id === id);
  const shown = buyers.filter(b => !filter || b.name.toLowerCase().includes(filter.toLowerCase()) || b.aliases.some(a => a.toLowerCase().includes(filter.toLowerCase())));

  return (
    <div>
      <section className="wc-card">
        <h3>Buyer Profiles</h3>
        <p className="wc-sub">
          One shared profile per agency that issues RFPs. A client sees a buyer on the private RFP page from its email, and only the facts approved here, each credited to where it came from.
          The RFP Scout&rsquo;s notes come in as proposed facts: who holds the work, since when, when the contract ends, the next bid window and where the buyer posts. Its judgments (&ldquo;locked&rdquo;, relevance scores) stay as that client&rsquo;s own notes.
        </p>
        <button type="button" className="sb-btn sb-secondary sb-sm" disabled={busy === "import"} onClick={() => void act("import", () => importScoutNotesAction())}>
          {busy === "import" ? "Bringing them in…" : "Bring in the RFP Scout's notes"}</button>
        {msg && <p className="acct-note" role="status">{msg}</p>}
        {err && <p className="cl-error" role="alert">{err}</p>}
      </section>

      <section className="wc-card">
        <h3>Waiting for a decision ({pending.length})</h3>
        {pending.length === 0 ? <p className="wc-sub">Nothing waiting.</p> : (
          <table className="do-table sg-table">
            <thead><tr><th>Buyer</th><th>Fact</th><th>Where it came from</th><th></th></tr></thead>
            <tbody>
              {pending.map(({ fact: f, buyer: b }) => (
                <tr key={f.id}>
                  <td><b>{b.name}</b></td>
                  <td>
                    <span className="gov-stamp">{BUYER_FIELD_LABEL[f.field]}</span><br />
                    <input aria-label="Value" value={edits[f.id] ?? f.value} onChange={e => setEdits({ ...edits, [f.id]: e.target.value })} style={{ width: "100%" }} />
                    {f.needs_check && <div className="cl-error" style={{ fontSize: 12, marginTop: 3 }}>Recheck: {f.needs_check}</div>}
                  </td>
                  <td className="gov-stamp">{creditLine(f.origin, f.as_of)}{f.source_url && <> · <a href={f.source_url} target="_blank" rel="noopener noreferrer">source ↗</a></>}</td>
                  <td className="sg-acts">
                    <button type="button" className="sb-btn sb-secondary sb-sm" disabled={!!busy}
                      title={f.needs_check ? "Approving clears the recheck flag. Check it first." : undefined}
                      onClick={() => void act(`a${f.id}`, () => decideFactAction(f.id, "approved", edits[f.id]), "Approved: clients now see it.")}>Approve</button>
                    <button type="button" className="sb-btn sb-quiet sb-sm" disabled={!!busy}
                      onClick={() => void act(`r${f.id}`, () => decideFactAction(f.id, "rejected"), "Rejected.")}>Reject</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="wc-card">
        <h3>Buyers ({buyers.length})</h3>
        <input placeholder="Find a buyer" value={filter} onChange={e => setFilter(e.target.value)} style={{ marginBottom: 8 }} />
        {shown.slice(0, 200).map(b => <BuyerRow key={b.id} b={b} facts={factsOf(b.id)} busy={busy} act={act} />)}
      </section>
    </div>
  );
}

function BuyerRow({ b, facts, busy, act }: { b: Buyer; facts: BuyerFact[]; busy: string | null; act: (k: string, fn: () => Promise<R>, ok?: string) => Promise<void> }) {
  const [form, setForm] = useState({ name: b.name, aliases: b.aliases.join("\n"), website: b.website ?? "", procurementUrl: b.procurement_url ?? "" });
  const [fact, setFact] = useState({ field: "incumbent" as BuyerField, value: "", source: "" });
  return (
    <details style={{ borderTop: "1px solid #e6e6e6", padding: "6px 0" }}>
      <summary><b>{b.name}</b> <span className="gov-stamp">{facts.length} approved fact{facts.length === 1 ? "" : "s"}{b.aliases.length ? `, ${b.aliases.length} other name${b.aliases.length === 1 ? "" : "s"}` : ""}</span></summary>
      <div className="fe-row" style={{ marginTop: 6 }}>
        <div className="fe-field"><label>Name</label><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
        <div className="fe-field"><label>Website</label><input value={form.website} onChange={e => setForm({ ...form, website: e.target.value })} placeholder="https://" /></div>
        <div className="fe-field"><label>Where it posts RFPs</label><input value={form.procurementUrl} onChange={e => setForm({ ...form, procurementUrl: e.target.value })} placeholder="https://" /></div>
      </div>
      <div className="fe-field"><label>Other names its notices use (one per line)</label>
        <textarea rows={2} value={form.aliases} onChange={e => setForm({ ...form, aliases: e.target.value })} placeholder="City of Cleveland, Department of Port Control" /></div>
      <button type="button" className="sb-btn sb-secondary sb-sm" disabled={!!busy} onClick={() => void act(`b${b.id}`, () => saveBuyerAction(b.id, form))}>Save the buyer</button>
      {facts.length > 0 && (
        <ul className="gov-gates" style={{ marginTop: 8 }}>
          {facts.map(f => <li key={f.id} style={{ display: "block" }}><span className="gov-gate-name">{BUYER_FIELD_LABEL[f.field]}</span> <span className="gov-gate-line">{f.value} <span className="gov-stamp">({creditLine(f.origin, f.as_of)})</span></span></li>)}
        </ul>
      )}
      <div className="fe-row" style={{ marginTop: 8, alignItems: "flex-end" }}>
        <div className="fe-field"><label>Add a fact</label>
          <select value={fact.field} onChange={e => setFact({ ...fact, field: e.target.value as BuyerField })}>
            {BUYER_FIELDS.map(f => <option key={f} value={f}>{BUYER_FIELD_LABEL[f]}</option>)}
          </select></div>
        <div className="fe-field"><label>Value</label><input value={fact.value} onChange={e => setFact({ ...fact, value: e.target.value })} /></div>
        <div className="fe-field"><label>Source page</label><input value={fact.source} onChange={e => setFact({ ...fact, source: e.target.value })} placeholder="https://" /></div>
        <button type="button" className="sb-btn sb-quiet sb-sm" disabled={!!busy} onClick={() => void act(`f${b.id}`, () => addFactAction(b.id, fact.field, fact.value, fact.source), "Added and approved.")}>Add</button>
      </div>
    </details>
  );
}
