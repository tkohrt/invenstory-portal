import "server-only";
// Buyer Profiles: reading, the Scout import, and what the RFP page and the
// Buyer Profile page show (patch D3). Rules are pure, in lib/rfp-buyer.ts.
// rfp_buyer and rfp_buyer_fact are shared, like funder_profile: not tenant
// data, admin-only, read by clients only through the signed pages, which
// show approved facts alone.
import { db } from "./db";
import {
  buyerKey, matchesBuyer, aliasMatch, factsFromWatch, cleanNote, portalOf, windowDate,
  type BuyerField, type FactOrigin, type WatchIn,
} from "@/lib/rfp-buyer";

export interface Buyer { id: string; key: string; name: string; aliases: string[]; website: string | null; procurement_url: string | null }
export interface BuyerFact {
  id: string; buyer_id: string; field: BuyerField; value: string; origin: FactOrigin; source_url: string | null; source_label: string | null;
  as_of: string | null; status: "proposed" | "approved" | "rejected"; needs_check: string | null; created_at: string;
}

const BUYER_COLS = "id, key, name, aliases, website, procurement_url";
const FACT_COLS = "id, buyer_id, field, value, origin, source_url, source_label, as_of, status, needs_check, created_at";

/** Every buyer. Null before migration 0110. A few hundred rows at most. */
export async function listBuyers(): Promise<Buyer[] | null> {
  // tenant-safe: rfp_buyer is For Granted's shared list of public buyers, not tenant data.
  const { data, error } = await db.from("rfp_buyer").select(BUYER_COLS).order("name").limit(2000);
  if (error) return null;
  return (data ?? []) as Buyer[];
}

export async function factsFor(buyerIds: string[], statuses: BuyerFact["status"][] = ["approved"]): Promise<BuyerFact[]> {
  if (!buyerIds.length) return [];
  // tenant-safe: shared buyer facts, not tenant data.
  const { data } = await db.from("rfp_buyer_fact").select(FACT_COLS).in("buyer_id", buyerIds).in("status", statuses).order("created_at", { ascending: true });
  return (data ?? []) as BuyerFact[];
}

/** The buyer a notice's agency belongs to, if For Granted has one. */
export function buyerForAgency(agency: string | null, buyers: Buyer[]): Buyer | null {
  const k = buyerKey(agency);
  const exact = buyers.find(b => b.key === k);
  if (exact) return exact;
  // The most specific alias wins.
  let best: Buyer | null = null, score = 0;
  for (const b of buyers) { const n = aliasMatch(agency, b); if (n > score) { best = b; score = n; } }
  return best;
}

async function ensureBuyer(name: string, extra: { website?: string | null; procurement_url?: string | null } = {}): Promise<Buyer | null> {
  const key = buyerKey(name);
  if (!key) return null;
  // tenant-safe: shared buyer list.
  const { data: found } = await db.from("rfp_buyer").select(BUYER_COLS).eq("key", key).maybeSingle();
  if (found) return found as Buyer;
  // tenant-safe: shared buyer list.
  const { data, error } = await db.from("rfp_buyer").insert({ key, name, website: extra.website ?? null, procurement_url: extra.procurement_url ?? null }).select(BUYER_COLS).single();
  if (error) {
    // tenant-safe: shared buyer list (a race with another insert of the same key).
    const { data: again } = await db.from("rfp_buyer").select(BUYER_COLS).eq("key", key).maybeSingle();
    return (again as Buyer | null) ?? null;
  }
  return data as Buyer;
}

/**
 * Bring the RFP Scout's notes in as PROPOSED Buyer Profile facts. Only the
 * facts travel (who holds the work, since when, contract end, next window,
 * where the buyer posts); the Scout's judgments stay in rfp_watch as that
 * client's own notes. Safe to run again: a fact already proposed, approved or
 * rejected is not added twice. Facts never record which client they came from.
 */
export async function importScoutNotes(): Promise<{ ok: boolean; buyers: number; facts: number; flagged: number; error?: string }> {
  // tenant-safe: an admin import across every client's Scout notes; only public facts are copied out, with no tenant recorded.
  const { data, error } = await db.from("rfp_watch").select("kind, org, item, next_window, monitor_url, notes, raw").limit(2000);
  if (error) return { ok: false, buyers: 0, facts: 0, flagged: 0, error: "The Scout's notes could not be read." };
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set<string>();
  let facts = 0, flagged = 0;
  for (const w of (data ?? []) as WatchIn[]) {
    const { buyer, facts: proposed } = factsFromWatch(w, today);
    if (!buyer) continue;
    const b = await ensureBuyer(buyer, { procurement_url: proposed.find(f => f.field === "procurement_url")?.value ?? null });
    if (!b) continue;
    seen.add(b.id);
    if (!proposed.length) continue;
    // tenant-safe: shared buyer facts; ignoreDuplicates keeps a reviewer's earlier decision.
    const { data: ins } = await db.from("rfp_buyer_fact").upsert(proposed.map(f => ({
      buyer_id: b.id, field: f.field, value: f.value, origin: "scout", source_url: f.sourceUrl, source_label: f.sourceLabel,
      as_of: f.asOf, needs_check: f.needsCheck, status: "proposed",
    })), { onConflict: "buyer_id,field,value", ignoreDuplicates: true }).select("id, needs_check");
    const rows = (ins ?? []) as { needs_check: string | null }[];
    facts += rows.length; flagged += rows.filter(r => r.needs_check).length;
  }
  return { ok: true, buyers: seen.size, facts, flagged };
}

/** Facts waiting for a decision, flagged ones first, with their buyers. */
export async function pendingFacts(): Promise<{ fact: BuyerFact; buyer: Buyer }[] | null> {
  const buyers = await listBuyers();
  if (buyers === null) return null;
  // tenant-safe: shared buyer facts.
  const { data } = await db.from("rfp_buyer_fact").select(FACT_COLS).eq("status", "proposed").order("created_at").limit(500);
  const byId = new Map(buyers.map(b => [b.id, b]));
  return ((data ?? []) as BuyerFact[]).filter(f => byId.has(f.buyer_id))
    .map(f => ({ fact: f, buyer: byId.get(f.buyer_id)! }))
    .sort((a, b) => Number(!!b.fact.needs_check) - Number(!!a.fact.needs_check) || a.buyer.name.localeCompare(b.buyer.name));
}

// ---------------------------------------------------------------- the pages

export interface NoticeLine { title: string; due_at: string | null; status: string; url: string | null; number: string | null; first_seen: string }

/** RFPs the index holds from this buyer: first-party only (T1), open first, then past. */
export async function buyerNotices(b: { name: string; aliases: string[] }, agency: string | null): Promise<{ open: NoticeLine[]; past: NoticeLine[] }> {
  const names = [...new Set([b.name, agency, ...b.aliases].filter((x): x is string => !!x && x.trim().length >= 4))].slice(0, 5);
  const seen = new Map<string, NoticeLine & { key: string }>();
  for (const n of names) {
    const pattern = `%${n.replace(/[%_,()]/g, " ").trim()}%`;
    // tenant-safe: rfp_notice is the shared public index; first-party notices only.
    const { data } = await db.from("rfp_notice").select("id, title, agency, due_at, status, description_url, solicitation_number, first_seen")
      .ilike("agency", pattern).eq("evidence_tier", "T1").in("status", ["active", "closed"]).order("first_seen", { ascending: false }).limit(25);
    for (const r of (data ?? []) as { id: string; title: string; agency: string | null; due_at: string | null; status: string; description_url: string | null; solicitation_number: string | null; first_seen: string }[]) {
      if (!seen.has(r.id)) seen.set(r.id, { key: r.id, title: r.title, due_at: r.due_at, status: r.status, url: r.description_url, number: r.solicitation_number, first_seen: r.first_seen });
    }
  }
  const all = [...seen.values()];
  const now = Date.now();
  const isOpen = (n: NoticeLine) => n.status === "active" && (!n.due_at || Date.parse(n.due_at) > now);
  return {
    open: all.filter(isOpen).sort((a, c) => (a.due_at ?? "9").localeCompare(c.due_at ?? "9")).slice(0, 15),
    past: all.filter(n => !isOpen(n)).sort((a, c) => c.first_seen.localeCompare(a.first_seen)).slice(0, 15),
  };
}

/** This client's own notes on a buyer (the Scout's judgments included), cleaned for reading. */
export async function clientNotesFor(tenantId: string, b: { key: string; aliases: string[] }): Promise<{ kind: string; text: string; window: string | null }[]> {
  const { data } = await db.from("rfp_watch").select("kind, org, item, next_window, notes, raw").eq("tenant_id", tenantId).limit(400);
  const out: { kind: string; text: string; window: string | null }[] = [];
  for (const w of (data ?? []) as WatchIn[]) {
    if (buyerKey(w.org) !== b.key && !matchesBuyer(w.org, b)) continue;
    const raw = (w.raw ?? {}) as Record<string, unknown>;
    const text = cleanNote([w.notes, typeof raw.trigger === "string" ? raw.trigger : null, typeof raw.action === "string" ? raw.action : null].filter(Boolean).join(" "))
      ?? (w.item ? `${w.kind === "agency_of_record" ? "Held by" : "About"} ${w.item}` : null);
    if (text) out.push({ kind: w.kind, text, window: windowDate(w.next_window) ? w.next_window : null });
  }
  return out.slice(0, 8);
}

export interface RfpPageData {
  client: string; tenantId: string; noticeId: string;
  notice: {
    title: string; agency: string | null; office: string | null; number: string | null; kind: string | null;
    posted_at: string | null; due_at: string | null; due_date_only: boolean; description: string | null; url: string | null;
    attachments: { name: string; url: string | null }[]; contactName: string | null; contactEmail: string | null; contactPhone: string | null;
    setAside: string | null; place: string | null;
  };
  result: { fit: string | null; net: string | null; rationale: string | null; checks: string[]; clientQuote: string | null; triage: string | null };
  buyer: Buyer | null; facts: BuyerFact[]; notes: { kind: string; text: string; window: string | null }[];
  portal: ReturnType<typeof portalOf>;
}

const SHOWABLE = new Set(["public_data", "public_record"]);

/**
 * What one client may see about one notice. Null when the notice is not one
 * this client's scan produced, is known only from an aggregator (T2), comes
 * from a source whose terms bar showing it, or was ruled out by For Granted.
 */
export async function rfpPageData(tenantId: string, noticeId: string, opts: { viewerEmailId?: string | null } = {}): Promise<RfpPageData | null> {
  const { data: e } = await db.from("rfp_eligible")
    .select("fit, net, rationale, evidence, gate_checks, client_triage, admin_triage, rfp_notice(id, title, agency, office, solicitation_number, notice_type, posted_at, due_at, due_date_only, description, description_url, attachments, set_aside, place_of_performance, evidence_tier, raw, rfp_source(license_class))")
    .eq("tenant_id", tenantId).eq("notice_id", noticeId).maybeSingle();
  if (!e) return null;
  type N = { id: string; title: string; agency: string | null; office: string | null; solicitation_number: string | null; notice_type: string | null; posted_at: string | null; due_at: string | null; due_date_only: boolean | null; description: string | null; description_url: string | null; attachments: unknown; set_aside: string | null; place_of_performance: Record<string, unknown> | null; evidence_tier: string; raw: Record<string, unknown> | null; rfp_source: { license_class: string } | null };
  const row = e as unknown as { fit: string | null; net: string | null; rationale: string | null; evidence: { from: string; text: string }[] | null; gate_checks: { gate: string; reason: string }[] | null; client_triage: string | null; admin_triage: string | null; rfp_notice: N | null };
  const n = row.rfp_notice;
  if (!n || n.evidence_tier !== "T1" || row.admin_triage === "rejected" || !SHOWABLE.has(n.rfp_source?.license_class ?? "")) return null;
  // tenant-safe: one tenant row by id.
  const { data: t } = await db.from("tenant").select("name").eq("id", tenantId).maybeSingle();
  const raw = n.raw ?? {};
  const s = (k: string) => typeof raw[k] === "string" && (raw[k] as string).trim() ? (raw[k] as string).trim().slice(0, 200) : null;
  const attachments = (Array.isArray(n.attachments) ? n.attachments : []).slice(0, 20).map((a: unknown) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const url = typeof o.url === "string" ? o.url : typeof o.href === "string" ? o.href : null;
    const name = typeof o.name === "string" ? o.name : typeof o.title === "string" ? o.title : url ? decodeURIComponent(url.split("/").pop() ?? "Document") : "Document";
    return { name: name.slice(0, 160), url };
  });
  const pop = n.place_of_performance ?? {};
  const place = [pop.city, pop.state, pop.zip].filter(x => typeof x === "string" && x).join(", ") || null;
  const url = n.description_url ? n.description_url.replace(/^https:\/\/sam\.gov\/workspace\/contract\/opp\//, "https://sam.gov/opp/") : null;
  // Patch D15: a Worth a look that For Granted cast on a review copy is not shown as the client's,
  // unless the page was opened from a For Granted review copy.
  let triage = row.client_triage;
  if (triage === "worth_a_look") {
    const { data: ed } = opts.viewerEmailId
      ? await db.from("rfp_email").select("kind").eq("tenant_id", tenantId).eq("id", opts.viewerEmailId).maybeSingle()
      : { data: null };
    if ((ed as { kind: string } | null)?.kind !== "internal") {
      const { clientOwnVotes } = await import("./rfp-feedback");
      const own = await clientOwnVotes(tenantId).catch(() => new Set<string>());
      if (!own.has(noticeId)) triage = null;
    }
  }
  const buyers = await listBuyers() ?? [];
  const buyer = buyerForAgency(n.agency, buyers);
  const [facts, notes] = buyer ? await Promise.all([factsFor([buyer.id]), clientNotesFor(tenantId, buyer)]) : [[], []];
  return {
    client: (t as { name: string } | null)?.name ?? "your organization", tenantId, noticeId,
    notice: {
      title: n.title, agency: n.agency, office: n.office, number: n.solicitation_number, kind: n.notice_type,
      posted_at: n.posted_at, due_at: n.due_at, due_date_only: !!n.due_date_only, description: n.description, url,
      attachments, contactName: s("PrimaryContactFullname"), contactEmail: s("PrimaryContactEmail"), contactPhone: s("PrimaryContactPhone"),
      setAside: n.set_aside && n.set_aside !== "none" ? n.set_aside : null, place,
    },
    result: {
      fit: row.fit, net: row.net, rationale: row.rationale?.replace(/\s*\(quotes not found word for word\)$/, "") ?? null,
      checks: (row.gate_checks ?? []).filter(c => c.gate !== "note").map(c => c.reason).slice(0, 6),
      clientQuote: (row.evidence ?? []).find(x => x.from === "client")?.text ?? null, triage,
    },
    buyer, facts, notes, portal: portalOf(url),
  };
}

export interface BuyerPageData {
  client: string; name: string; buyer: Buyer | null; facts: BuyerFact[];
  notes: { kind: string; text: string; window: string | null }[]; open: NoticeLine[]; past: NoticeLine[];
}

/** The Buyer Profile behind one notice, for the client the link was signed for. */
export async function buyerPageData(tenantId: string, noticeId: string): Promise<BuyerPageData | null> {
  const page = await rfpPageData(tenantId, noticeId);
  if (!page) return null;
  const b = page.buyer ?? { name: page.notice.agency ?? "This buyer", aliases: [] as string[], key: buyerKey(page.notice.agency) };
  const { open, past } = await buyerNotices({ name: b.name, aliases: b.aliases }, page.notice.agency);
  return { client: page.client, name: page.buyer?.name ?? page.notice.agency ?? "This buyer", buyer: page.buyer, facts: page.facts, notes: page.notes, open, past };
}

/** How many proposed facts wait for a decision, for the Review queues badge. 0 before 0110. */
export async function countPendingBuyerFacts(): Promise<number> {
  // tenant-safe: shared buyer facts.
  const { count, error } = await db.from("rfp_buyer_fact").select("id", { count: "exact", head: true }).eq("status", "proposed");
  return error ? 0 : count ?? 0;
}
