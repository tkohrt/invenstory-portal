// Patch D14 (11 Dec 2026). From 12 November to 11 December 2026 the embed
// function refused every call from the portal (401: its secret and the
// portal's no longer matched after patch 30's redeploy). Nothing said so:
// embed.ts turns a failed call into "try again later", uploads still read
// "ready", and search fell back to keywords. These are the rules for telling
// a refusal (somebody must fix a setting) from a busy moment (it will pass).

export type EmbedRefusal = "wrong_secret" | "not_serving";

/** A status that will not fix itself. 546 (the function's resource limit), 429 and timeouts are not refusals. */
export function embedRefusal(status: number): EmbedRefusal | null {
  if (status === 401 || status === 403) return "wrong_secret";
  if (status === 503) return "not_serving";
  return null;
}

/** What to tell For Granted, in plain words, with the fix. */
export function refusalLine(kind: EmbedRefusal, status: number): string {
  const what = kind === "wrong_secret"
    ? `The search-indexing service is refusing the portal (status ${status}): the EMBED_FN_SECRET in Supabase's function secrets does not match the one in Vercel.`
    : `The search-indexing service is not serving (status ${status}): its EMBED_FN_SECRET may be missing from Supabase's function secrets.`;
  return `${what} Until it is fixed, new documents are not added to the search index and every search falls back to keywords. Make the two values the same, then press "Finish indexing for all" on the Clients page.`;
}

/** One alert per kind per day (UTC), however many calls are refused. */
export const refusalKey = (kind: EmbedRefusal, now: Date): string => `${now.toISOString().slice(0, 10)} ${kind}`;

/** The backlog card's sentence. */
export const backlogLine = (n: number): string =>
  n === 1 ? "1 document is not fully in the search index." : `${n} documents are not fully in the search index.`;
