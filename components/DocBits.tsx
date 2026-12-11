"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Drawer from "./Drawer";
import { updateDocTagsAction, renameDocAction, reprocessDocAction, deleteDocAction, changeDocLayerAction, finishIndexingAction } from "@/lib/server/doc-actions";
import type { DocumentWithTags, Layer } from "@/lib/types";
import { DOC_TYPES } from "@/lib/analysis";
import { OUTCOMES, asksOutcomeAtUpload, isWinning, parseOutcome } from "@/lib/doc-outcome";
import { setDocOutcomeAction } from "@/lib/server/doc-outcome-actions";
import UploadPanel from "./UploadPanel";
import { unaddedNotice, uploadingLabel, uploadingNotice } from "@/lib/upload-stage";
import { addPortalLinkAction } from "@/lib/server/doc-actions";
import Busy from "./Busy";
import LivingVoicePrompts from "./LivingVoicePrompts";
import type { TenantOrgType } from "@/lib/living-voice";

export const LAYER_META: Record<Layer, { name: string; desc: string; color: string; cls: string }> = {
  I: { name: "Public Story", desc: "Everything the world can see", color: "var(--l1)", cls: "l1" },
  II: { name: "Internal Strategy", desc: "Behind-the-scenes operational truth", color: "var(--l2)", cls: "l2" },
  III: { name: "Living Voice", desc: "The human voice from interviews", color: "var(--l3)", cls: "l3" },
};


const FILE_TYPE_MIME: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word (.docx)",
  "application/msword": "Word (.doc)",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel (.xlsx)",
  "application/vnd.ms-excel": "Excel (.xls)",
  "text/plain": "Text (.txt)", "text/markdown": "Markdown (.md)", "text/html": "Web page (.html)",
  "audio/mpeg": "Audio (.mp3)", "audio/mp4": "Audio (.m4a)", "audio/x-m4a": "Audio (.m4a)",
  "audio/wav": "Audio (.wav)", "audio/x-wav": "Audio (.wav)",
};
const FILE_TYPE_KIND: Record<string, string> = { pdf: "PDF", docx: "Word (.docx)", xlsx: "Excel (.xlsx)", note: "Written note", web: "Web page", audio: "Audio" };
function fileTypeLabel(d: DocumentWithTags): string {
  return (d.mime_type && FILE_TYPE_MIME[d.mime_type]) || (d.doc_kind && FILE_TYPE_KIND[d.doc_kind]) || (d.doc_kind ? String(d.doc_kind).toUpperCase() : "Unknown");
}

export function StatusChip({ status }: { status: DocumentWithTags["status"] }) {
  if (status === "ready") return null;
  return <span className={`status-chip ${status}`}>{status === "failed" ? "needs attention" : status}</span>;
}

export function DocCard({ d, onOpen, isAdmin }: { d: DocumentWithTags; onOpen: (id: string) => void; isAdmin?: boolean }) {
  return (
    <div className="doc-card" onClick={() => onOpen(d.id)} draggable
      onDragStart={e => { e.dataTransfer.setData("text/doc-id", d.id); e.dataTransfer.effectAllowed = "move"; }}>
      <span className={`ftype ${d.doc_kind}`}>{d.doc_kind.toUpperCase()}</span>
      <h4>{d.title}</h4>
      <div className="dmeta">
        <span>{new Date(d.created_at).toLocaleDateString(undefined, { month: "short", year: "numeric" })}</span>
        {isAdmin && <StatusChip status={d.status} />}
        <span className="provenance">{d.source === "for_granted" ? "Added by For Granted" : "Added by you"}</span>
        {isWinning(d) && <span className="win-tag" title="A winning grant: its outcome is Won">★ Winning grant</span>}
        {isAdmin && <button className="doc-dl" title="Download original" aria-label="Download original"
          onClick={async (e) => { e.stopPropagation();
            const res = await fetch(`/api/file?documentId=${d.id}`);
            if (res.ok) { const { url } = await res.json(); window.open(url, "_blank", "noopener,noreferrer"); }
          }}>⬇</button>}
      </div>
      <div className="tags">{d.tags.map(t => <span key={t} className="tag">{t}</span>)}</div>
    </div>
  );
}

export function DocDrawer({ d, onClose, isAdmin }: { d: DocumentWithTags; onClose: () => void; isAdmin?: boolean }) {
  const meta = LAYER_META[d.layer];
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [tags, setTags] = useState<string[]>(d.tags);
  const [newTag, setNewTag] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(d.title);
  const [confirmDel, setConfirmDel] = useState(false);
  const [editingLayer, setEditingLayer] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const openFile = async () => {
    setMsg(null);
    const res = await fetch(`/api/file?documentId=${d.id}`);
    if (!res.ok) { setMsg("Couldn't open this file."); return; }
    const { url } = await res.json();
    window.open(url, "_blank", "noopener,noreferrer");
  };
  // The Document Reader (Phase 1) replaces the old full-text overlay.
  const openViewer = () => router.push(`/documents/${d.id}`);
  const addTag = () => { const t = newTag.trim(); if (t && !tags.includes(t)) setTags([...tags, t]); setNewTag(""); };
  const saveTags = async () => { setBusy("tags"); await updateDocTagsAction(d.id, tags); setBusy(null); setEditing(false); router.refresh(); };
  const saveTitle = async () => { setBusy("title"); await renameDocAction(d.id, title); setBusy(null); setRenaming(false); router.refresh(); };
  const reprocess = async () => {
    setBusy("reprocess"); setMsg(null);
    try {
      const r = await reprocessDocAction(d.id);
      setMsg(r.ok ? "Reprocessed, refreshing." : r.error);
      router.refresh();
    } catch { setMsg("Could not reach the portal to reprocess. Check the connection and try again."); }
    setBusy(null);
  };
  const del = async () => { setBusy("delete"); await deleteDocAction(d.id); setBusy(null); onClose(); router.refresh(); };

  /**
   * Keep indexing until nothing is missing. Each call works for up to about 45
   * seconds and reports what is left, so a long transcript takes a few rounds;
   * the loop stops when a round makes no progress rather than spinning.
   */
  const finishIndexing = async () => {
    setBusy("index"); setMsg(null);
    let last = Infinity;
    try {
      for (let round = 0; round < 8; round++) {
        const r = await finishIndexingAction(d.id);
        if (!r.ok) { setMsg(r.error); break; }
        if (r.missing === 0) { setMsg(`Fully indexed: all ${r.total} passages are searchable.`); break; }
        if (r.missing >= last) { setMsg(`${r.missing} of ${r.total} passages still need indexing and the last round made no progress. Try again in a minute.`); break; }
        last = r.missing;
        setMsg(`Indexing: ${r.total - r.missing} of ${r.total} passages done, continuing…`);
      }
    } catch { setMsg("Could not reach the portal. Check the connection and try again."); }
    setBusy(null);
    router.refresh();
  };
  const indexPending = d.status === "ready" && (d.error_detail ?? "").startsWith("semantic index pending");
  const failed = d.status === "failed";
  // A document still "processing" minutes after it was added was cut off
  // mid-read (the function was killed at its time limit), and nothing will ever
  // finish it. It needs the same way back as a failure.
  const [openedAt] = useState(() => Date.now());
  const stalled = (d.status === "processing" || d.status === "pending")
    && openedAt - new Date(d.updated_at ?? d.created_at).getTime() > 3 * 60 * 1000;

  return (
    <Drawer onClose={onClose}>
      <span className={`ftype ${d.doc_kind}`}>{d.doc_kind.toUpperCase()}</span>
      {!renaming
        ? <h3 style={{ marginTop: 10 }}>{d.title}</h3>
        : <div style={{ marginTop: 10 }}>
            <input value={title} onChange={e => setTitle(e.target.value)} />
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button className="btn inline" onClick={saveTitle} disabled={busy === "title"}>{busy === "title" ? "Saving…" : "Save name"}</button>
              <button className="btn secondary" onClick={() => { setTitle(d.title); setRenaming(false); }}>Cancel</button>
            </div>
          </div>}
      <div className="kv"><div className="k">Layer</div><div>
        {!editingLayer
          ? <><span className="layer-dot" style={{ background: meta.color }} /> Layer {d.layer} — {meta.name}
              <button className="btn ghost" style={{ fontSize: 12, padding: "0 6px", marginLeft: 6 }} onClick={() => setEditingLayer(true)}>Edit</button></>
          : <div className="layer-edit">
              {(["I", "II", "III"] as Layer[]).map(L => (
                <button key={L} className={`chip ${LAYER_META[L].cls} ${d.layer === L ? "active" : ""}`} disabled={busy === "layer"}
                  onClick={async () => {
                    if (L === d.layer) { setEditingLayer(false); return; }
                    setBusy("layer");
                    await changeDocLayerAction(d.id, L);
                    setBusy(null); setEditingLayer(false); router.refresh();
                  }}>Layer {L} — {LAYER_META[L].name}</button>
              ))}
              <button className="btn ghost" style={{ fontSize: 12 }} onClick={() => setEditingLayer(false)}>Cancel</button>
            </div>}
      </div></div>
      <div className="kv"><div className="k">File type</div><div>{fileTypeLabel(d)}</div></div>
      <div className="kv"><div className="k">Added</div><div>{new Date(d.created_at).toLocaleDateString()} by {d.source === "for_granted" ? "For Granted" : d.uploader_name}</div></div>
      <div className="kv"><div className="k">Outcome</div><div><OutcomePicker d={d} /></div></div>
      {isAdmin && <div className="kv"><div className="k">Status</div><div>{d.status}{d.error_detail ? ` — ${d.error_detail}` : ""}</div></div>}
      {indexPending && (
        <div className="metric-gap" style={{ marginTop: 6 }}>
          The full text is in and already read for readiness and the Card Library. Some passages are not yet in the
          semantic index that &ldquo;Ask your Inven(s)tory&rdquo; searches. When this is finished, this note disappears
          and the status reads plain &ldquo;ready&rdquo;.
          <div style={{ marginTop: 8 }}>
            <button className="btn inline" onClick={finishIndexing} disabled={busy === "index"}>
              {busy === "index" ? "Indexing\u2026" : "Finish indexing"}</button>
          </div>
        </div>
      )}
      {(failed || stalled) && isAdmin && (
        <div className="metric-gap" style={{ marginTop: 6 }}>
          {stalled
            ? <>Reading this document stopped partway through and did not finish. Reprocess it to read it again.</>
            : <>This document couldn&rsquo;t be read. If the issue has been fixed, reprocess it.</>}
          <div style={{ marginTop: 8 }}><button className="btn inline" onClick={reprocess} disabled={busy === "reprocess"}>{busy === "reprocess" ? "Reprocessing…" : "↻ Reprocess"}</button></div>
        </div>
      )}
      <div className="kv"><div className="k">Tags</div><div>
        {!editing
          ? (tags.length ? tags.map(t => <span key={t} className="tag" style={{ marginRight: 4 }}>{t}</span>) : <span style={{ color: "var(--muted)" }}>none</span>)
          : <div>
              <div className="tagedit">{tags.map((t, i) => <span key={t} className="tag" onClick={() => setTags(tags.filter((_, j) => j !== i))}>{t}</span>)}</div>
              <div className="tag-input-row" style={{ marginTop: 8 }}>
                <input value={newTag} onChange={e => setNewTag(e.target.value)} placeholder="Add a tag, Enter"
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} />
                <button className="btn secondary" onClick={addTag}>Add</button>
              </div>
              <p style={{ color: "var(--muted)", fontSize: 12, marginTop: 6 }}>Click a tag to remove it.</p>
            </div>}
      </div></div>
      <div className="kv"><div className="k">Preview</div><div>{d.snippet}</div></div>
      {msg && <div className="metric-gap" style={{ marginTop: 8 }}>{msg}</div>}
      <div style={{ marginTop: 18, display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" onClick={openViewer}>View full text</button>
        <button className="btn secondary" onClick={openFile}>Download original</button>
        {!editing
          ? <button className="btn secondary" onClick={() => { setTags(d.tags); setEditing(true); }}>Edit tags</button>
          : <>
              <button className="btn inline" onClick={saveTags} disabled={busy === "tags"}>{busy === "tags" ? "Saving…" : "Save tags"}</button>
              <button className="btn secondary" onClick={() => setEditing(false)}>Cancel</button>
            </>}
        {!renaming && <button className="btn secondary" onClick={() => { setTitle(d.title); setRenaming(true); }}>Rename</button>}
      </div>
      <div style={{ marginTop: 14, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
        {!confirmDel
          ? <button className="btn secondary" style={{ color: "#c0492f", borderColor: "#e7c3ba" }} onClick={() => setConfirmDel(true)}>Delete document</button>
          : <div className="metric-gap">
              Permanently delete &ldquo;{d.title}&rdquo; and all its extracted text? This can&rsquo;t be undone.
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button className="btn inline" style={{ background: "#c0492f" }} onClick={del} disabled={busy === "delete"}>{busy === "delete" ? "Deleting…" : "Delete permanently"}</button>
                <button className="btn secondary" onClick={() => setConfirmDel(false)}>Keep it</button>
              </div>
            </div>}
      </div>
    </Drawer>
  );
}

/**
 * A document's grant outcome (Auto-Draft spec, section 8): Won, Not funded,
 * Pending, Unknown, or not set. Any document can be given one; Won is the
 * winning-grant tag. A client cannot change an outcome For Granted set (the
 * server says so).
 */
function OutcomePicker({ d }: { d: DocumentWithTags }) {
  const router = useRouter();
  const [value, setValue] = useState<string>(d.outcome ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Follow the stored value when the page refreshes with a newer one.
  const [seen, setSeen] = useState(d.outcome ?? "");
  if ((d.outcome ?? "") !== seen) { setSeen(d.outcome ?? ""); setValue(d.outcome ?? ""); }
  const save = async (next: string) => {
    const before = value;
    setValue(next); setErr(null); setBusy(true);
    try {
      const r = await setDocOutcomeAction(d.id, next || null);
      if (!r.ok) { setValue(before); setErr(r.error); }
      else router.refresh();
    } catch { setValue(before); setErr("Could not reach the portal. Check the connection and try again."); }
    setBusy(false);
  };
  const current = parseOutcome(value);
  return (
    <span className="oc-pick">
      <select className="cl-select" value={value} disabled={busy} aria-label="Grant outcome" onChange={e => void save(e.target.value)}>
        <option value="">Not set</option>
        {OUTCOMES.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      {current === "won" && <span className="win-tag">★ Winning grant</span>}
      {busy && <span className="oc-note">Saving…</span>}
      {err && <span className="cl-error">{err}</span>}
      {!current && !err && <span className="oc-note">For a grant application: Won marks it as a winning grant.</span>}
    </span>
  );
}

export function UploadDrawer({ tenantName, onClose, onDone, initialLayer, orgType = null, voiceOpen = false, typeTag = "" }: {
  tenantName: string; onClose: () => void; onDone: () => void; initialLayer?: "I" | "II" | "III";
  /** Pre-set document type (the Readiness 990 fallback passes irs_990). */
  typeTag?: string;
  /** For the Living Voice questions (1 Nov 2026). */
  orgType?: TenantOrgType;
  /** Open with the questions already showing. */
  voiceOpen?: boolean;
}) {
  // The unified upload panel (P1.5, patch 38): the same component as
  // onboarding, with the layer select shown. Chosen files wait in a review
  // list until Add is pressed (patch 59), so the drawer stays open for more
  // and closes with Done; Done asks first if files are still waiting.
  // Patch D13: while files are on their way up, Done says so and waits, and
  // closing any other way asks first. Before, the drawer closed at once and
  // nothing showed the upload until the document's card appeared.
  const [layer, setLayer] = useState<"I" | "II" | "III">(initialLayer ?? "I");
  const [waiting, setWaiting] = useState(0);
  const [uploading, setUploading] = useState(0);
  const [sure, setSure] = useState(false);
  const [leaving, setLeaving] = useState(false);
  return (
    <Drawer onClose={() => { if (uploading > 0) setLeaving(true); else onClose(); }}>
      <h3>Upload documents</h3>
      <p style={{ color: "var(--muted)", marginTop: 2 }}>Add files to {tenantName}&rsquo;s Inven(s)tory. Choose them, check them, then press Add; reading starts as each one arrives.</p>
      <UploadPanel initialLayer={initialLayer ?? "I"} typeTag={typeTag} allowLinks addLink={addPortalLinkAction}
        onLayerChange={setLayer} onUploaded={onDone} onStagedChange={setWaiting} onUploadingChange={setUploading} />
      {/* What to say, right where a Layer III file is added (1 Nov 2026). */}
      {layer === "III" && <LivingVoicePrompts orgType={orgType} compact={!voiceOpen} onSaved={() => { onDone(); onClose(); }} />}
      <div className="hint">Text is extracted, chunked, and embedded on upload — the document becomes searchable in seconds.</div>
      {sure && waiting > 0 && (
        <div className="su-unadded" role="alert">
          <span><b>{unaddedNotice(waiting)}</b> Press the Add button under the files to upload them, or close without them.</span>
          <span className="su-unadded-btns">
            <button type="button" className="btn secondary" onClick={() => setSure(false)}>Go back to them</button>
            <button type="button" className="btn secondary" onClick={onClose}>Close without them</button>
          </span>
        </div>
      )}
      {leaving && uploading > 0 && (
        <div className="su-unadded" role="alert">
          <span><b>{uploadingNotice(uploading)}</b> Keep this open until it finishes. Closing now may lose what has not arrived.</span>
          <span className="su-unadded-btns">
            <button type="button" className="btn secondary" onClick={() => setLeaving(false)}>Keep waiting</button>
            <button type="button" className="btn secondary" onClick={onClose}>Close anyway</button>
          </span>
        </div>
      )}
      <button className="btn secondary" style={{ marginTop: 10, ...(uploading > 0 ? { opacity: 0.65, cursor: "progress" } : {}) }} disabled={uploading > 0} aria-live="polite"
        onClick={() => { if (waiting > 0) setSure(true); else onClose(); }}>{uploading > 0 ? uploadingLabel(uploading) : "Done"}</button>
    </Drawer>
  );
}
