"use server";
// For Granted's controls for Buyer Profiles (patch D3): bring in the RFP
// Scout's notes as proposed facts, decide each fact, add one by hand, and fix
// a buyer's name, aliases and pages. Every change is audit-logged.
import { revalidatePath } from "next/cache";
import { getSession } from "./session";
import { db } from "./db";
import { importScoutNotes } from "./rfp-buyer";
import { buyerKey, BUYER_FIELDS, type BuyerField } from "@/lib/rfp-buyer";

type Result = { ok: true; note?: string } | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;
const httpUrl = (u: unknown) => { const s = String(u ?? "").trim(); if (!s) return null; try { const x = new URL(s); return x.protocol === "https:" || x.protocol === "http:" ? x.href : undefined; } catch { return undefined; } };

async function admin(): Promise<{ userId: string } | { error: string }> {
  const s = await getSession();
  if (!s || s.role !== "admin") return { error: "Only For Granted can change this." };
  return { userId: s.user.id };
}
const done = () => revalidatePath("/admin/buyers");
const log = (userId: string, action: string, detail: string) => db.from("audit_log").insert({ actor_user_id: userId, tenant_id: null, action, detail: detail.slice(0, 500) });

export async function importScoutNotesAction(): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  const r = await importScoutNotes();
  if (!r.ok) return { ok: false, error: r.error ?? "The import did not finish. Has migration 0110 been applied?" };
  await log(a.userId, "rfp_buyer_import", `${r.buyers} buyers, ${r.facts} new facts, ${r.flagged} flagged`);
  done();
  return { ok: true, note: `${r.buyers} buyers; ${r.facts} new facts proposed, ${r.flagged} of them flagged to recheck.` };
}

/** Approve or reject a proposed fact; approving may correct its value or clear the recheck flag. */
export async function decideFactAction(factId: string, decision: "approved" | "rejected", value?: string): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  if (!UUID.test(factId)) return { ok: false, error: "That fact could not be found." };
  const patch: Record<string, unknown> = { status: decision, reviewed_by: a.userId, reviewed_at: new Date().toISOString() };
  const v = value?.replace(/[—–]/g, ",").replace(/\s+/g, " ").trim();
  if (decision === "approved" && v) { patch.value = v.slice(0, 300); patch.needs_check = null; }
  // tenant-safe: shared buyer facts.
  const { error } = await db.from("rfp_buyer_fact").update(patch).eq("id", factId);
  if (error) return { ok: false, error: /duplicate|unique/i.test(error.message) ? "That buyer already has this fact with that value." : "Could not save that." };
  await log(a.userId, "rfp_buyer_fact", `${decision} ${factId}${v ? ` as "${v.slice(0, 80)}"` : ""}`);
  done();
  return { ok: true };
}

/** A fact For Granted confirmed itself: approved at once, credited "Confirmed by For Granted". */
export async function addFactAction(buyerId: string, field: string, value: string, sourceUrl: string): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  if (!UUID.test(buyerId)) return { ok: false, error: "That buyer could not be found." };
  if (!BUYER_FIELDS.includes(field as BuyerField)) return { ok: false, error: "Choose what kind of fact this is." };
  const v = value.replace(/[—–]/g, ",").replace(/\s+/g, " ").trim().slice(0, 300);
  if (v.length < 2) return { ok: false, error: "Write the fact." };
  const src = httpUrl(sourceUrl);
  if (src === undefined) return { ok: false, error: "The source must be a web address starting with https://." };
  // tenant-safe: shared buyer facts.
  const { error } = await db.from("rfp_buyer_fact").insert({
    buyer_id: buyerId, field, value: v, origin: "manual", source_url: src, source_label: "Confirmed by For Granted",
    as_of: new Date().toISOString().slice(0, 10), status: "approved", reviewed_by: a.userId, reviewed_at: new Date().toISOString(),
  });
  if (error) return { ok: false, error: /duplicate|unique/i.test(error.message) ? "That fact is already recorded." : "Could not save that." };
  await log(a.userId, "rfp_buyer_fact", `added ${field} for ${buyerId}`);
  done();
  return { ok: true };
}

/** Rename a buyer, set the other names its notices use, and its pages. */
export async function saveBuyerAction(buyerId: string, input: { name: string; aliases: string; website: string; procurementUrl: string }): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  if (!UUID.test(buyerId)) return { ok: false, error: "That buyer could not be found." };
  const name = input.name.replace(/[—–]/g, ",").replace(/\s+/g, " ").trim().slice(0, 200);
  if (name.length < 2) return { ok: false, error: "Give the buyer a name." };
  const aliases = [...new Set(input.aliases.split(/\n|;/).map(x => x.replace(/\s+/g, " ").trim()).filter(x => x.length >= 3))].slice(0, 12);
  const website = httpUrl(input.website), proc = httpUrl(input.procurementUrl);
  if (website === undefined || proc === undefined) return { ok: false, error: "Web addresses must start with https://." };
  // tenant-safe: shared buyer list.
  const { error } = await db.from("rfp_buyer").update({ name, key: buyerKey(name), aliases, website, procurement_url: proc, updated_at: new Date().toISOString() }).eq("id", buyerId);
  if (error) return { ok: false, error: /duplicate|unique/i.test(error.message) ? "Another buyer already has that name. Add it as an alias there instead." : "Could not save that." };
  await log(a.userId, "rfp_buyer_save", `${name}: ${aliases.length} aliases`);
  done();
  return { ok: true };
}
