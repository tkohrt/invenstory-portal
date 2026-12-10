// The Buyer Profile behind one RFP page (patch D3). Opened with the same
// signed view link as the RFP page, so it shows only the buyer of a notice
// this client was sent: its approved facts, this client's own notes, and the
// first-party RFPs the index holds from it.
import { verifyView } from "@/lib/rfp-token";
import { feedbackSecret } from "@/lib/server/rfp-feedback";
import { buyerPageData } from "@/lib/server/rfp-buyer";
import { renderBuyerPage, gonePage, PAGE_HEADERS } from "@/lib/rfp-page";
import { APP_URL } from "@/lib/server/digest";

export const dynamic = "force-dynamic";

const gone = () => new Response(gonePage(APP_URL), { status: 404, headers: PAGE_HEADERS });

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("t");
  const b = verifyView(feedbackSecret(), token);
  if (!b) return gone();
  const d = await buyerPageData(b.tenantId, b.noticeId).catch(() => null);
  if (!d) return gone();
  const html = renderBuyerPage({
    client: d.client, name: d.name, website: d.buyer?.website ?? null, procurementUrl: d.buyer?.procurement_url ?? null,
    facts: d.facts, notes: d.notes, open: d.open, past: d.past,
  }, { back: `${APP_URL}/api/rfp/view?t=${encodeURIComponent(token!)}`, portal: APP_URL });
  return new Response(html, { headers: PAGE_HEADERS });
}
