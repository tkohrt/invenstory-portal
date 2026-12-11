"use client";
// The RFP scan for one client, For Granted's controls (patch 58): the RFP
// profile the scan reads, Run the scan now, and the last run. Shown on the
// client's admin page while the RFP Engine is on. Results: /admin/clients/[id]/rfp.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveRfpProfileAction } from "@/lib/server/rfp-actions";
import { profileProblem, cleanRfpProfile, parseKeywords, MAX_KEYWORDS, DEAL_BREAKERS, DEAL_BREAKER_KEYS, STATES, type RfpProfile, type DealBreaker, type DealBreakerKey, type DealBreakerMode } from "@/lib/rfp-profile";
import { BUCKET_LABEL, type Bucket } from "@/lib/rfp-rubric";
import type { RfpRunResult } from "@/lib/server/rfp-run";

export interface LastRun { started_at: string; status: string; trigger: string; candidates: number; scored: number; counts: Partial<Record<Bucket, number>>; new_count: number }
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ORDER: Bucket[] = ["draft_submit", "open_response", "upcoming", "no_source", "spend_nothing"];

export default function RfpScanCard({ tenantId, profile, available, expanded = true, lastRun }: {
  tenantId: string; profile: RfpProfile; available: boolean; lastRun: LastRun | null;
  /** False until migration 0104: the patch A fields are hidden and not saved. */
  expanded?: boolean;
}) {
  const router = useRouter();
  const [cap, setCap] = useState(profile.capabilities);
  const [naics, setNaics] = useState(profile.naics.join(", "));
  const [kw, setKw] = useState(profile.keywords.join("\n"));
  // Patch A (0104).
  const [sectors, setSectors] = useState(profile.sectors.join("\n"));
  const [geoP, setGeoP] = useState(profile.geoPrimary.join(", "));
  const [geoS, setGeoS] = useState(profile.geoSecondary.join(", "));
  const [natFrom, setNatFrom] = useState(profile.nationalFrom ?? "");
  const [floorB, setFloorB] = useState(profile.floorBest?.toString() ?? "");
  const [floorW, setFloorW] = useState(profile.floorWide?.toString() ?? "");
  const [neg, setNeg] = useState(profile.negativeKeywords.join("\n"));
  const [prov, setProv] = useState(profile.codesProvisional);
  const [breakers, setBreakers] = useState<DealBreaker[]>(DEAL_BREAKER_KEYS.map(k =>
    profile.dealBreakers.find(d => d.key === k) ?? { key: k, mode: "off" as DealBreakerMode, threshold: null, note: "" }));
  const setBreaker = (k: DealBreakerKey, patch: Partial<DealBreaker>) => setBreakers(bs => bs.map(b => b.key === k ? { ...b, ...patch } : b));
  const form = {
    capabilities: cap, naics, keywords: kw,
    ...(expanded ? {
      sectors, geoPrimary: geoP, geoSecondary: geoS, nationalFrom: natFrom, floorBest: floorB, floorWide: floorW,
      negativeKeywords: neg, codesProvisional: prov, dealBreakers: breakers.filter(b => b.mode !== "off"),
    } : {}),
  };
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const draft = cleanRfpProfile(form);
  const saved = cleanRfpProfile(expanded ? { ...profile, dealBreakers: profile.dealBreakers.filter(b => b.mode !== "off") }
    : { capabilities: profile.capabilities, naics: profile.naics, keywords: profile.keywords });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  // Patch D12: say so when the box holds more than the limit keeps (it used to drop them silently).
  const kwTyped = parseKeywords(kw, 1000).length;
  const problem = profileProblem(saved);

  const save = async () => {
    setSaving(true); setErr(null); setMsg(null);
    const r = await saveRfpProfileAction(tenantId, form).catch(() => ({ ok: false as const, error: "That did not save." }));
    setSaving(false);
    if (!r.ok) setErr(r.error); else { setMsg("Saved."); router.refresh(); }
  };
  const run = async () => {
    setRunning(true); setErr(null); setMsg(null);
    try {
      const res = await fetch(`/api/admin/rfp-run?tenant=${tenantId}`, { method: "POST" });
      const r = (await res.json()) as RfpRunResult;
      if (!r.ok) setErr(r.error ?? "The scan did not finish.");
      else setMsg(`Scanned ${r.candidates} notices: ${r.scored} judged for fit, ${r.reused} reused from last time${r.deferred ? `, ${r.deferred} left for next week (the cap)` : ""}; ${r.newCount} new.`);
      router.refresh();
    } catch { setErr("The scan did not finish. Reload and look at the last run."); }
    setRunning(false);
  };

  if (!available) return <section className="wc-card gov-admin"><h3>RFP scan</h3><p className="wc-sub">Migration 0096 has not been applied yet.</p></section>;
  return (
    <section className="wc-card gov-admin">
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>RFP scan</h3>
        <div style={{ flex: 1 }} />
        <a className="sb-btn sb-quiet sb-sm" href={`/admin/clients/${tenantId}/rfp`}>Results</a>
        <button type="button" className="sb-btn sb-secondary" onClick={run} disabled={running || !!problem || dirty}
          title={dirty ? "Save the profile first." : problem ?? "Up to 15 model calls."}>
          {running ? "Scanning… (up to a few minutes)" : "Run the scan now"}
        </button>
      </div>
      <p className="wc-sub">Runs on its own every Monday morning. It pulls open federal notices matching the codes and keywords, applies the rubric (with the filters, states and deal-breakers below), and judges fit for up to 15 a week against the capabilities.</p>
      {lastRun ? (
        <p className="wc-sub"><b>Last run {when(lastRun.started_at)}</b> ({lastRun.trigger === "cron" ? "weekly" : "by hand"}, {lastRun.status}): {lastRun.candidates} notices, {lastRun.scored} judged, {lastRun.new_count} new. {ORDER.filter(b => lastRun.counts[b]).map(b => `${BUCKET_LABEL[b]} ${lastRun.counts[b]}`).join(" · ")}</p>
      ) : <p className="wc-sub">No scan yet.</p>}

      <div className="fe-field"><label htmlFor="rfp-cap">What the client sells and has shipped</label>
        <textarea id="rfp-cap" rows={7} value={cap} onChange={e => setCap(e.target.value)}
          placeholder="Plain sentences: services, products, verticals actually shipped in, delivery model, what they do not do. The fit judgment quotes this text." />
      </div>
      <div className="fe-row">
        <div className="fe-field"><label htmlFor="rfp-naics">NAICS codes</label>
          <input id="rfp-naics" value={naics} onChange={e => setNaics(e.target.value)} placeholder="541511, 541512" />
          <div className="gov-stamp">{draft.naics.length} code{draft.naics.length === 1 ? "" : "s"}{expanded && draft.codesProvisional ? ", provisional" : ""}</div>
          {expanded && <label className="gov-stamp" style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
            <input type="checkbox" checked={prov} onChange={e => setProv(e.target.checked)} /> Provisional: waiting on the client&rsquo;s capability statement</label>}
        </div>
        <div className="fe-field"><label htmlFor="rfp-kw">Keywords (one per line)</label>
          <textarea id="rfp-kw" rows={3} value={kw} onChange={e => setKw(e.target.value)} placeholder={"artificial intelligence\nsoftware development"} />
          <div className="gov-stamp">{draft.keywords.length} keyword{draft.keywords.length === 1 ? "" : "s"}</div>
          {kwTyped > MAX_KEYWORDS && <div className="gov-warn soft" role="status">Only the first {MAX_KEYWORDS} keywords are kept. The last {kwTyped - MAX_KEYWORDS} in this box will not be saved; remove some, or put the most important first.</div>}
        </div>
      </div>
      {expanded && (<>
        <div className="fe-row">
          <div className="fe-field"><label htmlFor="rfp-sectors">Sectors, most wanted first (one per line)</label>
            <textarea id="rfp-sectors" rows={4} value={sectors} onChange={e => setSectors(e.target.value)} placeholder={"Tourism and destination marketing\nSports organizations and venues"} />
          </div>
          <div className="fe-field"><label htmlFor="rfp-neg">Words to filter out (one per line)</label>
            <textarea id="rfp-neg" rows={4} value={neg} onChange={e => setNeg(e.target.value)} placeholder={"legal advertising\nbillboard lease"} />
            <div className="gov-stamp">Legal notices, ad-space sales and sponsorship sales are filtered for every client already.</div>
          </div>
        </div>
        <div className="fe-row">
          <div className="fe-field"><label htmlFor="rfp-geo-p">States first</label>
            <input id="rfp-geo-p" value={geoP} onChange={e => setGeoP(e.target.value)} placeholder="OH" />
            <div className="gov-stamp">{draft.geoPrimary.map(c => STATES[c]).join(", ") || "Anywhere (no geography set)"}</div>
          </div>
          <div className="fe-field"><label htmlFor="rfp-geo-s">Also in range</label>
            <input id="rfp-geo-s" value={geoS} onChange={e => setGeoS(e.target.value)} placeholder="IN, KY, MI, PA, WV" />
            <div className="gov-stamp">{draft.geoSecondary.map(c => STATES[c]).join(", ") || "None"}</div>
          </div>
          <div className="fe-field"><label htmlFor="rfp-nat">National from</label>
            <input id="rfp-nat" type="date" value={natFrom} onChange={e => setNatFrom(e.target.value)} />
            <div className="gov-stamp">{draft.nationalFrom ? "Every state is in range from this day." : "Blank: never."} A notice with no stated place is always kept.</div>
          </div>
        </div>
        <div className="fe-row">
          <div className="fe-field"><label htmlFor="rfp-fb">Best fits: smallest stated value</label>
            <input id="rfp-fb" value={floorB} onChange={e => setFloorB(e.target.value)} placeholder="50000" />
          </div>
          <div className="fe-field"><label htmlFor="rfp-fw">Wide net: smallest stated value</label>
            <input id="rfp-fw" value={floorW} onChange={e => setFloorW(e.target.value)} placeholder="Blank: no floor" />
          </div>
        </div>
        <div className="fe-field"><label>Deal-breakers</label>
          <p className="gov-stamp" style={{ marginTop: 0 }}>Read from each notice&rsquo;s own words. &ldquo;Check&rdquo; flags it and never rules it out; &ldquo;Fail&rdquo; rules it out only when the client is known to fall short.</p>
          <ul className="rfp-breakers">
            {breakers.map(b => (
              <li key={b.key}>
                <span className="rfp-br-name">{DEAL_BREAKERS[b.key].label}</span>
                <select value={b.mode} onChange={e => setBreaker(b.key, { mode: e.target.value as DealBreakerMode })} aria-label={`${DEAL_BREAKERS[b.key].label}: how to treat it`}>
                  <option value="off">Ignore</option><option value="check">Check</option><option value="fail">Fail</option>
                </select>
                {DEAL_BREAKERS[b.key].threshold && b.mode !== "off" && (
                  <input className="rfp-br-num" value={b.threshold?.toString() ?? ""} placeholder="Unknown"
                    title={DEAL_BREAKERS[b.key].threshold!} aria-label={DEAL_BREAKERS[b.key].threshold!}
                    onChange={e => setBreaker(b.key, { threshold: e.target.value.trim() ? Number(e.target.value.replace(/[$,\s]/g, "")) || null : null })} />
                )}
                {b.mode !== "off" && (
                  <input className="rfp-br-note" value={b.note} placeholder="Note shown with the flag (optional)"
                    onChange={e => setBreaker(b.key, { note: e.target.value })} aria-label="Note" />
                )}
              </li>
            ))}
          </ul>
        </div>
      </>)}
      {!expanded && <p className="gov-stamp">Sectors, states, value floors, filters and deal-breakers appear here once migration 0104 is applied.</p>}

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <button type="button" className="btn inline" onClick={save} disabled={saving || !dirty}>{saving ? "Saving…" : dirty ? "Save the RFP profile" : "✓ RFP profile saved"}</button>
        {problem && !dirty && <span className="acct-note" style={{ margin: 0 }}>{problem}</span>}
        {msg && <span className="acct-note" role="status" style={{ margin: 0 }}>{msg}</span>}
        {err && <span className="cl-error" role="alert">{err}</span>}
      </div>
    </section>
  );
}
