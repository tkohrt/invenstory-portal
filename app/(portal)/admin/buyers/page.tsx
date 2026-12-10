import { redirect } from "next/navigation";
import { getSession } from "@/lib/server/session";
import AdminTabs from "@/components/AdminTabs";
import AdminBuyers from "@/components/AdminBuyers";
import { listBuyers, pendingFacts, factsFor } from "@/lib/server/rfp-buyer";

export const dynamic = "force-dynamic";

/** Buyer Profiles (patch D3): a tab of Review queues. */
export default async function BuyersPage() {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "admin") redirect("/invenstory");
  const buyers = await listBuyers();
  const [pending, approved] = buyers ? await Promise.all([pendingFacts(), factsFor(buyers.map(b => b.id))]) : [null, []];
  return (
    <div className="rq-page">
      <div className="page-head"><div><h2>Review queues</h2><p>What needs a For Granted decision, in one place.</p></div></div>
      <AdminTabs active="buyers" tabs={[
        { key: "story", href: "/admin/reviews", label: "Story Intelligence" },
        { key: "ground-truth", href: "/admin/reviews?tab=ground-truth", label: "Ground Truth" },
        { key: "requests", href: "/admin/reviews?tab=requests", label: "Client requests" },
        { key: "sources", href: "/admin/reviews?tab=sources", label: "Sources" },
        { key: "buyers", href: "/admin/buyers", label: "Buyer Profiles", badge: pending?.length ?? 0 },
      ]} />
      <AdminBuyers ready={buyers !== null} pending={pending ?? []} buyers={buyers ?? []} approved={approved} />
    </div>
  );
}
