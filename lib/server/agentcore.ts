import "server-only";
// Web Search on Amazon Bedrock AgentCore (the Bedrock-only build, 3 November
// 2026). The search is an MCP tool on an AgentCore Gateway created with IAM
// (SigV4) inbound authorization, so the portal signs each request with the same
// IAM access keys it uses for Bedrock. No search API key exists.
//
//   AGENTCORE_GATEWAY_URL      https://<id>.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp
//   AGENTCORE_WEB_SEARCH_TOOL  optional: the tool's exact name (else found by tools/list)
//   AGENTCORE_MCP_VERSION      optional: the MCP protocol version to ask for (default MCP_VERSION)
//
// The IAM user behind PORTAL_AWS_ACCESS_KEY_ID needs bedrock-agentcore:InvokeGateway
// on that gateway. Pricing: $7 per 1,000 queries (AgentCore pricing page).
import { createHash, createHmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { BEDROCK_REGION } from "./bedrock";
import { decodeSearchResults, gatewayRegion, parseRpcBody, pickSearchTool, searchArguments, shortFailure, supportedVersionFrom, type WebResult } from "@/lib/web-search-results";

const GATEWAY_URL = process.env.AGENTCORE_GATEWAY_URL ?? "";
/**
 * The MCP protocol version every request names (9 Dec 2026). With no
 * MCP-Protocol-Version header a server must assume 2025-03-26, and the gateway
 * stopped accepting that: every tools/list came back "Unsupported protocol
 * version: 2025-03-26, supported 2025-11-25", so no search ran. If the gateway
 * moves again, set AGENTCORE_MCP_VERSION to the version its error names.
 */
export const MCP_VERSION = "2025-11-25";
/** Learned from the gateway's own refusal (patch D2); lasts while this instance is warm. */
let learnedVersion: string | null = null;
const mcpVersion = () => learnedVersion || process.env.AGENTCORE_MCP_VERSION?.trim() || MCP_VERSION;
/** The version requests name now, for the system check page. */
export const currentMcpVersion = () => mcpVersion();

/** SHA-256 in the shape SigV4 asks for, from node:crypto. */
class Sha256 {
  private h: ReturnType<typeof createHash> | ReturnType<typeof createHmac>;
  constructor(secret?: string | Uint8Array) {
    this.h = secret ? createHmac("sha256", typeof secret === "string" ? Buffer.from(secret) : Buffer.from(secret)) : createHash("sha256");
  }
  update(data: string | Uint8Array) { this.h.update(typeof data === "string" ? Buffer.from(data) : Buffer.from(data)); }
  async digest(): Promise<Uint8Array> { return new Uint8Array(this.h.digest()); }
  reset() { /* one use per instance */ }
}

export function agentcoreConfigured(): boolean {
  return Boolean(GATEWAY_URL && process.env.PORTAL_AWS_ACCESS_KEY_ID && process.env.PORTAL_AWS_SECRET_ACCESS_KEY);
}

type Rpc = { result?: unknown; error?: { message?: string } };

/** One signed JSON-RPC call. Never throws: a failure carries a short reason (patch D2). */
async function rpc(method: string, params: Record<string, unknown>, timeoutMs: number, retried = false): Promise<{ ok: true; body: Rpc } | { ok: false; why: string }> {
  const url = new URL(GATEWAY_URL);
  const body = JSON.stringify({ jsonrpc: "2.0", id: `${method}-${Date.now()}`, method, params });
  const signer = new SignatureV4({
    service: "bedrock-agentcore",
    region: gatewayRegion(GATEWAY_URL) ?? BEDROCK_REGION,
    credentials: {
      accessKeyId: process.env.PORTAL_AWS_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.PORTAL_AWS_SECRET_ACCESS_KEY ?? "",
    },
    sha256: Sha256 as never,
  });
  const signed = await signer.sign({
    method: "POST", protocol: url.protocol, hostname: url.hostname, path: url.pathname, query: {},
    headers: { host: url.hostname, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": mcpVersion() },
    body,
  });
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: signed.headers as Record<string, string>, body, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (e) {
    const why = e instanceof Error && /timeout|abort/i.test(`${e.name} ${e.message}`) ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : `could not reach the gateway (${e instanceof Error ? e.message.slice(0, 100) : "network"})`;
    console.error("[agentcore]", why);
    return { ok: false, why };
  }
  const text = await res.text();
  if (!res.ok) {
    // The gateway moved to another protocol version: take the newest it names, once.
    const v = !retried ? supportedVersionFrom(text) : null;
    if (v && v !== mcpVersion()) {
      console.warn(`[agentcore] gateway refused protocol ${mcpVersion()}; retrying with ${v}. Set AGENTCORE_MCP_VERSION=${v} to make it stick.`);
      learnedVersion = v;
      return rpc(method, params, timeoutMs, true);
    }
    const why = shortFailure(res.status, text);
    console.error("[agentcore]", why);
    return { ok: false, why };
  }
  const parsed = parseRpcBody(text, res.headers.get("content-type")) as Rpc | null;
  return parsed ? { ok: true, body: parsed } : { ok: false, why: "the gateway's answer could not be read" };
}

// Found once per warm instance: the gateway's tool list rarely changes.
let toolCache: { name: string; schema: unknown } | null = null;

async function searchTool(): Promise<{ ok: true; name: string; schema: unknown } | { ok: false; why: string }> {
  if (toolCache) return { ok: true, ...toolCache };
  const r = await rpc("tools/list", {}, 10_000);
  if (!r.ok) return { ok: false, why: `listing the gateway's tools failed: ${r.why}` };
  if (r.body.error) return { ok: false, why: `listing the gateway's tools failed: ${String(r.body.error.message ?? "refused").slice(0, 160)}` };
  const tools = ((r.body.result as { tools?: { name?: string; inputSchema?: unknown }[] } | undefined)?.tools) ?? [];
  const name = pickSearchTool(tools, process.env.AGENTCORE_WEB_SEARCH_TOOL || null);
  if (!name) {
    console.error("[agentcore] no web search tool on the gateway", tools.map(t => t.name));
    return { ok: false, why: tools.length ? "the gateway has no web search tool" : "the gateway listed no tools" };
  }
  toolCache = { name, schema: tools.find(t => t.name === name)?.inputSchema ?? null };
  return { ok: true, ...toolCache };
}

/**
 * One web search. Never throws: a failure is { ok: false, why } and the
 * caller says so (patch D2: "why" travels up so a failure is never shown as
 * "nothing found").
 */
export async function agentcoreSearch(query: string, timeoutMs = 15_000): Promise<{ ok: boolean; results: WebResult[]; why?: string }> {
  if (!agentcoreConfigured()) return { ok: false, results: [], why: "web search is not configured here" };
  try {
    const tool = await searchTool();
    if (!tool.ok) return { ok: false, results: [], why: tool.why };
    const r = await rpc("tools/call", { name: tool.name, arguments: searchArguments(tool.schema, query.slice(0, 400)) }, timeoutMs);
    if (!r.ok) return { ok: false, results: [], why: r.why };
    if (r.body.error) { console.error("[agentcore] search refused", r.body.error.message); return { ok: false, results: [], why: `the search was refused: ${String(r.body.error.message ?? "").slice(0, 160)}` }; }
    const result = r.body.result as { isError?: boolean } | undefined;
    if (result?.isError) return { ok: false, results: [], why: "the search tool reported an error" };
    return { ok: true, results: decodeSearchResults(result) };
  } catch (e) {
    console.error("[agentcore] search failed", e instanceof Error ? e.message : e);
    return { ok: false, results: [], why: e instanceof Error ? e.message.slice(0, 160) : "the search failed" };
  }
}
