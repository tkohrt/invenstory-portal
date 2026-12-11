"use client";
// The client's RFP email, For Granted's controls (patch B of the Underdogs
// sprint): how often the client is scanned, how many fit judgments a run may
// make, who gets the email, the review gate, and the pause. Plus a preview to
// yourself and the editions sent so far.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveRfpDeliveryAction } from "@/lib/server/rfp-actions";
import { cleanDelivery, FG_INBOX, FIT_CAP_MIN, FIT_CAP_MAX, type RfpDelivery } from "@/lib/rfp-delivery";
import type { SendResult } from "@/lib/server/rfp-email";

export interface SentEdition { sent_at: string; kind: string; status: string; subject: string; recipients: string[]; counts: Record<string, number> }
export interface FeedbackTally { worth: number; notForUs: number; reasons: Record<string, number> }
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function RfpEmailCard({ tenantId, delivery, editions, tally }: {
  tenantId: string; delivery: RfpDelivery | null; editions: SentEdition[]; tally: FeedbackTally;
}) {
  const router = useRouter();
  const d0 = delivery ?? cleanDelivery({});
  const [cadence, setCadence] = useState(d0.cadence);
  const [cap, setCap] = useState(String(d0.fitCap));
  const [to, setTo] = useState(d0.to.join(", "));
  const [internal, setInternal] = useState(d0.internalTo.join(", "));
  const [left, setLeft] = useState(String(d0.internalLeft));
  const [paused, setPaused] = useState(d0.paused);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = { cadence, fitCap: cap, to, internalTo: internal, internalLeft: left, paused };
  const draft = cleanDelivery(form);
  const dirty = JSON.stringify(draft) !== JSON.stringify(d0);

  if (!delivery) return <section className="wc-card gov-admin"><h3>Client email</h3><p className="wc-sub">Migration 0106 has not been applied yet.</p></section>;

  const save = async () => {
    setBusy("save"); setErr(null); setMsg(null);
    const r = await saveRfpDeliveryAction(tenantId, form).catch(() => ({ ok: false as const, error: "That did not save." }));
    setBusy(null);
    if (!r.ok) setErr(r.error); else { setMsg("Saved."); router.refresh(); }
  };
  const send = async (mode: "preview" | "send") => {
    setBusy(mode); setErr(null); setMsg(null);
    try {
      const r = (await (await fetch(`/api/admin/rfp-email?tenant=${tenantId}&mode=${mode}`, { method: "POST" })).json()) as SendResult;
      if (!r.ok) setErr(r.message); else setMsg(r.message);
      router.refresh();
    } catch { setErr("That did not finish. Reload and look at the editions below."); }
    setBusy(null);
  };
  const fgOnly = `For Granted only (${[FG_INBOX, ...draft.internalTo.filter(e => e !== FG_INBOX)].join(", ")})`;
  const nextGoesTo = draft.paused ? "nobody (paused)" : draft.internalLeft > 0
    ? `${fgOnly}; ${draft.internalLeft} review edition${draft.internalLeft === 1 ? "" : "s"} left`
    : draft.to.length ? `${draft.to.join(", ")}, with For Granted copied` : `${fgOnly}, until a client address is added`;

  return (
    <section className="wc-card gov-admin">
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Client email</h3>
        <div style={{ flex: 1 }} />
        <button type="button" className="sb-btn sb-quiet sb-sm" onClick={() => void send("preview")} disabled={!!busy || dirty}
          title={dirty ? "Save first." : "Sends the edition as it would go out today, to you only. Does not count as sent."}>{busy === "preview" ? "Sending…" : "Send a preview to me"}</button>
        <button type="button" className="sb-btn sb-secondary sb-sm" onClick={() => void send("send")} disabled={!!busy || dirty || draft.paused}
          title={draft.paused ? "Un-pause first." : "Sends the next real edition now, to the people below."}>{busy === "send" ? "Sending…" : "Send the edition now"}</button>
      </div>
      <p className="wc-sub">{draft.cadence === "daily"
        ? "Scanned every weekday at 6:45 am Eastern (7:45 in summer), then emailed: new Best fits and Wide net, anything due within 14 days, and re-bid windows opening soon. An edition with nothing in it is not sent."
        : "Scanned on Mondays only, with no email. Set to daily to send the email."}</p>
      <p className="wc-sub"><b>The next edition goes to:</b> {nextGoesTo}.</p>

      <div className="fe-row">
        <div className="fe-field"><label htmlFor="em-cad">Scan</label>
          <select id="em-cad" value={cadence} onChange={e => setCadence(e.target.value === "daily" ? "daily" : "weekly")}>
            <option value="weekly">Weekly (Mondays), no email</option><option value="daily">Daily (weekdays), with the email</option>
          </select>
        </div>
        <div className="fe-field"><label htmlFor="em-cap">Fit judgments per run</label>
          <input id="em-cap" value={cap} onChange={e => setCap(e.target.value)} inputMode="numeric" />
          <div className="gov-stamp">{FIT_CAP_MIN} to {FIT_CAP_MAX}. Each is one model call; unchanged notices are reused free.</div>
        </div>
        <div className="fe-field"><label htmlFor="em-left">Review editions left</label>
          <input id="em-left" value={left} onChange={e => setLeft(e.target.value)} inputMode="numeric" />
          <div className="gov-stamp">While above 0, editions go to For Granted only, counting down. With no client address, they always go to For Granted.</div>
        </div>
      </div>
      <div className="fe-row">
        <div className="fe-field"><label htmlFor="em-to">Client addresses</label>
          <input id="em-to" value={to} onChange={e => setTo(e.target.value)} placeholder="name@client.com, team@client.com" />
          <div className="gov-stamp">{draft.to.length} address{draft.to.length === 1 ? "" : "es"}. Only with the client&rsquo;s written OK.</div>
        </div>
        <div className="fe-field"><label htmlFor="em-int">For Granted reviewers</label>
          <input id="em-int" value={internal} onChange={e => setInternal(e.target.value)} placeholder="shane@…, tyler@…" />
          <div className="gov-stamp">{FG_INBOX} always gets it.</div>
        </div>
      </div>
      <label className="gov-stamp" style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={paused} onChange={e => setPaused(e.target.checked)} style={{ width: "auto", flex: "none", margin: 0 }} /> Paused: send nothing (previews still work)
      </label>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
        <button type="button" className="btn inline" onClick={() => void save()} disabled={busy === "save" || !dirty}>{busy === "save" ? "Saving…" : dirty ? "Save the email settings" : "✓ Email settings saved"}</button>
        {msg && <span className="acct-note" role="status" style={{ margin: 0 }}>{msg}</span>}
        {err && <span className="cl-error" role="alert">{err}</span>}
      </div>

      <p className="wc-sub" style={{ marginTop: 12 }}><b>Taps so far:</b> {tally.worth} worth a look, {tally.notForUs} not for us
        {Object.keys(tally.reasons).length ? ` (${Object.entries(tally.reasons).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ")})` : ""}.</p>
      {editions.length > 0 && (
        <ul className="gov-gates">
          {editions.map(e => (
            <li key={e.sent_at}>
              <span className={`gov-dot ${e.status === "sent" ? "answered" : e.status === "empty" ? "unanswered" : "tbc"}`} aria-hidden />
              <span className="gov-gate-name">{when(e.sent_at)}</span>
              <span className="gov-gate-state">{e.kind}, {e.status}</span>
              <span className="gov-gate-line">{e.status === "empty" ? "Nothing new to send." : ("medium" in e.counts
                ? `${e.counts.best ?? 0} best (${e.counts.top ?? 0} top), ${e.counts.medium ?? 0} medium, ${e.counts.low ?? 0} low, ${e.counts.early ?? 0} early warnings`
                : `${e.counts.best ?? 0} best, ${e.counts.wide ?? 0} wide, ${e.counts.due ?? 0} due soon, ${e.counts.early ?? 0} early warnings`)}{e.recipients.length ? ` · ${e.recipients.length} recipient${e.recipients.length === 1 ? "" : "s"}` : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
