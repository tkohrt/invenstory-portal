// Patch D8: one-tap votes, shown on the overview page and in later emails.
import { describe, it, expect } from "vitest";
import { voteButtons, voteNote, type PageLinks } from "@/lib/rfp-page";
import { renderEmail, planEmail, type EmailInput, type EmailRow } from "@/lib/rfp-email";

const links = (vote?: PageLinks["vote"]): PageLinks => ({ worth: "https://p/w", notForUs: "https://p/n", buyer: "https://p/b", portal: "https://p", vote });

describe("the overview page shows the vote", () => {
  it("offers both votes, green and red, before any vote", () => {
    const h = voteButtons(null, links());
    expect(h).toContain(`class="btn up" href="https://p/w">&#128077; Worth a look`);
    expect(h).toContain(`class="btn down" href="https://p/n">&#128078; Not for us`);
    expect(voteNote(null, links())).toBe("");
  });
  it("ticks Worth a look and offers to change it", () => {
    expect(voteButtons("worth_a_look", links())).toContain("&#10003; &#128077; Worth a look");
    expect(voteButtons("worth_a_look", links())).toContain("Change to Not for us");
    expect(voteNote("worth_a_look", links({ justVoted: "worth_a_look", reason: null, reasonForm: { action: "https://p/f", token: "T" } }))).toContain("You marked this worth a look.");
  });
  it("after a fresh Not for us, asks for an optional reason that amends the vote", () => {
    const n = voteNote("not_for_us", links({ justVoted: "not_for_us", reason: null, reasonForm: { action: "https://p/f", token: "T" } }));
    expect(n).toContain("You marked this not for us.");
    expect(n).toContain(`name="amend" value="1"`);
    expect(n).toContain(`value="wrong_service"`);
  });
  it("does not ask again once the reason is in, or on a later visit", () => {
    expect(voteNote("not_for_us", links({ justVoted: null, reason: "saved", reasonForm: { action: "x", token: "T" } }))).toContain("Thanks for the reason");
    expect(voteNote("not_for_us", links())).not.toContain("<form");
  });
});

describe("a later email shows a vote already made", () => {
  const row = (triage: string | null): EmailRow => ({
    noticeId: "n1", title: "Marketing Services", agency: "City of Cleveland", dueAt: "2027-01-20T17:00:00Z", dueDateOnly: false,
    url: "https://agency.example/rfp/1", solicitation: null, contactName: null, contactEmail: null,
    region: "primary", net: "best", action: "bid", fit: "High", rationale: "Fits.", clientQuote: null,
    checks: [], scoutNote: null, firstSeenAt: "2026-12-10T10:00:00Z", statedValue: null, clientTriage: triage,
  });
  const input = (r: EmailRow): EmailInput => ({ client: "Underdogs", today: new Date("2026-12-11T15:00:00Z"), lastSentAt: "2026-12-01T00:00:00Z",
    rows: [r], watches: [], link: (id, v) => `https://p/f/${id}/${v}`, portalUrl: "https://p" });
  it("ticks Worth a look in green and fades the other", () => {
    const i = input(row("worth_a_look"));
    const h = renderEmail(i, planEmail(i)).html;
    expect(h).toContain("&#10003; &#128077; You marked this worth a look</a>");
    expect(h).toContain("&#128078; Change to Not for us</a>");
  });
  it("shows both votes when none was made", () => {
    const i = input(row(null));
    const h = renderEmail(i, planEmail(i)).html;
    expect(h).toContain("&#128077; Worth a look</a>");
    expect(h).toContain("&#128078; Not for us</a>");
  });
});
