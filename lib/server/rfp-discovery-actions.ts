"use server";
// For Granted's controls for one client's RFP web discovery and the coverage
// check (patch D). Searching a slot now is an API route
// (/api/admin/rfp-discover), because a search takes a minute.
import { revalidatePath } from "next/cache";
import { getSession } from "./session";
import { db } from "./db";
import { seedRotation, getRotation } from "./rfp-discovery";
import { checkCoverage, type CoverageCheck } from "./rfp-coverage";
import { cleanSlot, slugOf, MAX_ROTATION, MAX_SLOTS_PER_DAY } from "@/lib/rfp-discovery";

type Result = { ok: true; note?: string } | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;
const KEY = /^[a-z0-9_-]{2,80}$/;

async function admin(tenantId: string): Promise<{ userId: string } | { error: string }> {
  const s = await getSession();
  if (!s || s.role !== "admin") return { error: "Only For Granted can change this." };
  if (!UUID.test(tenantId)) return { error: "That client could not be found." };
  return { userId: s.user.id };
}
const done = (tenantId: string) => revalidatePath(`/admin/clients/${tenantId}`);

/** Fill an empty rotation from the client's RFP profile. */
export async function seedRotationAction(tenantId: string): Promise<Result> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  const r = await seedRotation(tenantId);
  if (!r.ok) return { ok: false, error: r.error ?? "The rotation could not be made." };
  await db.from("audit_log").insert({ actor_user_id: a.userId, tenant_id: tenantId, action: "rfp_rotation_seed", detail: `${r.added} slots from the RFP profile` });
  done(tenantId);
  return { ok: true, note: r.added ? `${r.added} angles added from the RFP profile.` : "The rotation already has angles; nothing changed." };
}

/** Add an angle (key null) or edit one. */
export async function saveRotationSlotAction(tenantId: string, key: string | null, input: Record<string, unknown>): Promise<Result> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  const c = cleanSlot(input);
  if (!c.ok) return c;
  const now = new Date().toISOString();
  if (key) {
    if (!KEY.test(key)) return { ok: false, error: "That angle could not be found." };
    const { error } = await db.from("rfp_rotation").update({ ...c.slot, updated_at: now }).eq("tenant_id", tenantId).eq("key", key);
    if (error) return { ok: false, error: "The angle could not be saved." };
  } else {
    const rotation = await getRotation(tenantId);
    if (rotation === null) return { ok: false, error: "Apply migration 0109 first." };
    if (rotation.length >= MAX_ROTATION) return { ok: false, error: `A rotation holds at most ${MAX_ROTATION} angles. Switch one off or edit it instead.` };
    let k = `${c.slot.kind}-${slugOf(c.slot.label)}`;
    for (let i = 2; rotation.some(s => s.key === k); i++) k = `${c.slot.kind}-${slugOf(c.slot.label)}-${i}`;
    const position = Math.max(0, ...rotation.map(s => s.position)) + 1;
    const { error } = await db.from("rfp_rotation").insert({ tenant_id: tenantId, key: k, position, origin: "manual", ...c.slot });
    if (error) return { ok: false, error: "The angle could not be added." };
  }
  await db.from("audit_log").insert({ actor_user_id: a.userId, tenant_id: tenantId, action: "rfp_rotation_save", detail: `${key ? "edited" : "added"} ${c.slot.kind}: ${c.slot.label}` });
  done(tenantId);
  return { ok: true };
}

export async function setSlotActiveAction(tenantId: string, key: string, active: boolean): Promise<Result> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  if (!KEY.test(key)) return { ok: false, error: "That angle could not be found." };
  const { error } = await db.from("rfp_rotation").update({ active, updated_at: new Date().toISOString() }).eq("tenant_id", tenantId).eq("key", key);
  if (error) return { ok: false, error: "Could not save that." };
  done(tenantId);
  return { ok: true };
}

export async function deleteSlotAction(tenantId: string, key: string): Promise<Result> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  if (!KEY.test(key)) return { ok: false, error: "That angle could not be found." };
  const { error } = await db.from("rfp_rotation").delete().eq("tenant_id", tenantId).eq("key", key);
  if (error) return { ok: false, error: "Could not remove that angle." };
  await db.from("audit_log").insert({ actor_user_id: a.userId, tenant_id: tenantId, action: "rfp_rotation_delete", detail: key });
  done(tenantId);
  return { ok: true };
}

/** How many angles each weekday run searches for this client: 0 switches discovery off. */
export async function setDiscoverySlotsAction(tenantId: string, n: number): Promise<Result> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  const slots = Math.max(0, Math.min(MAX_SLOTS_PER_DAY, Math.round(Number(n) || 0)));
  const { data, error } = await db.from("rfp_profile").update({ discovery_slots: slots, updated_by: a.userId, updated_at: new Date().toISOString() }).eq("tenant_id", tenantId).select("tenant_id");
  if (error) return { ok: false, error: "Could not save that. Has migration 0109 been applied?" };
  if (!data?.length) return { ok: false, error: "Save the client's RFP profile first." };
  await db.from("audit_log").insert({ actor_user_id: a.userId, tenant_id: tenantId, action: "rfp_discovery_slots", detail: `${slots} a weekday` });
  done(tenantId);
  return { ok: true };
}

/** Run the coverage check now and record it. */
export async function checkCoverageAction(tenantId: string): Promise<{ ok: true; check: CoverageCheck } | { ok: false; error: string }> {
  const a = await admin(tenantId);
  if ("error" in a) return { ok: false, error: a.error };
  const r = await checkCoverage(tenantId, a.userId, true);
  if (r.ok) done(tenantId);
  return r;
}
