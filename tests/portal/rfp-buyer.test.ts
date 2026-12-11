import { describe, it, expect } from "vitest";
import { buyerKey, matchesBuyer, aliasMatch, splitOrg, windowFact, portalOf, windowDate, contractEnd, cleanNote, factsFromWatch, creditLine } from "@/lib/rfp-buyer";
import { signView, verifyView, signFeedback, verifyFeedback } from "@/lib/rfp-token";
import { renderRfpPage, renderBuyerPage, summaryOf, whenLine, type RfpView } from "@/lib/rfp-page";
import { planEmail, renderEmail, type EmailRow } from "@/lib/rfp-email";

const today = "2026-12-10";
const T = "11111111-1111-4111-8111-111111111111", N = "22222222-2222-4222-8222-222222222222", E = "33333333-3333-4333-8333-333333333333";

describe("buyers", () => {
  it("key on their words, not their punctuation or filler", () => {
    expect(buyerKey("The City of Cleveland, Department of Port Control")).toBe("city cleveland department port control");
    expect(buyerKey("Visit Cincy & Meetnky")).toBe("visit cincy meetnky");
    expect(buyerKey(null)).toBe("");
  });
  it("match a notice by key, or by a two-word alias it names as whole words", () => {
    const hopkins = { key: buyerKey("Cleveland Hopkins Airport"), aliases: ["Department of Port Control", "Cleveland"] };
    expect(matchesBuyer("City of Cleveland, Department of Port Control", hopkins)).toBe(true);
    expect(matchesBuyer("Cleveland Hopkins Airport", hopkins)).toBe(true);
    // A one-word alias never claims every Cleveland agency.
    expect(matchesBuyer("City of Cleveland, Department of Public Works", hopkins)).toBe(false);
    expect(matchesBuyer("Port Control Authority of Toledo", { key: "x", aliases: ["port control"] })).toBe(true);
    expect(matchesBuyer("Sport Controls Inc", { key: "x", aliases: ["port control"] })).toBe(false);
    // A buyer's own name never claims a longer agency by containment: only reviewer-set aliases do.
    expect(matchesBuyer("City of Cleveland, Department of Port Control", { key: buyerKey("City of Cleveland"), aliases: [] })).toBe(false);
    expect(aliasMatch("City of Cleveland, Department of Port Control", { aliases: ["City of Cleveland", "Department of Port Control"] })).toBe(3);
  });
  it("split a note's org into the buyer and the work, and keep only dated windows", () => {
    expect(splitOrg("Ohio Lottery Commission — Statewide Marketing Services")).toEqual({ buyer: "Ohio Lottery Commission", work: "Statewide Marketing Services" });
    expect(splitOrg("Cleveland Metroparks")).toEqual({ buyer: "Cleveland Metroparks", work: null });
    expect(windowFact("Plausibly active or imminent; quarterly check recommended")).toBeNull();
    expect(windowFact("N/A — pursue as direct approach, not a bid")).toBeNull();
    expect(windowFact("NEAR-TERM (revised 2026-09-08, scan 75). Re-bid expected 2027")).toBe("near-term. Re-bid expected 2027");
  });
  it("name the platform and warn where documents need a vendor account", () => {
    expect(portalOf("https://procurement.opengov.com/portal/clevelandoh/projects/318077")).toMatchObject({ site: "procurement.opengov.com", platform: "OpenGov" });
    expect(portalOf("https://procurement.opengov.com/x").loginNote).toMatch(/free vendor account/);
    expect(portalOf("https://sam.gov/opp/abc/view").loginNote).toMatch(/without an account/);
    expect(portalOf("https://www.kent.edu/procurement/bids")).toEqual({ site: "kent.edu", platform: null, loginNote: null });
    expect(portalOf("not a url").site).toBeNull();
  });
});

describe("reading the Scout's windows", () => {
  it("dates a window, counting a bare month or year from its end", () => {
    expect(windowDate("2026-07-01")).toBe("2026-07-01");
    expect(windowDate("2026-09-15 to 2026-10-10")).toBe("2026-09-15");
    expect(windowDate("~Dec 1-15 2026 for CY2027")).toBe("2026-12-31");
    expect(windowDate("~2028-2029 (six months before contract expiration of 6/30/2029)")).toBe("2029-12-31");
    expect(windowDate("2026-2027")).toBe("2027-12-31");
    expect(windowDate("Since 2013")).toBe("2013-12-31");
    expect(windowDate(null)).toBeNull();
  });
  it("finds a stated contract end", () => {
    expect(contractEnd("six months before contract expiration of 6/30/2029")).toBe("2029-06-30");
    expect(contractEnd("annual cycle")).toBeNull();
  });
  it("cleans the Scout's working marks", () => {
    expect(cleanNote("ADDED 2026-05-04 (Week 3 platform rotation). Ohio Lottery released its RFP late 2024 | web search 2026-05-17")).toBe("Ohio Lottery released its RFP late 2024");
    expect(cleanNote("Kent State bids — clean table [scan 73]")).toBe("Kent State bids , clean table");
    expect(cleanNote("")).toBeNull();
  });
});

describe("Scout notes become facts, never judgments", () => {
  it("takes who holds the work and since when", () => {
    const r = factsFromWatch({ kind: "agency_of_record", org: "Cleveland Hopkins Airport", item: "Recess Creative", next_window: "Since 2013", monitor_url: null,
      notes: "CLEvolution creative AOR effectively locked. Specialty/sub-RFPs remain a watch channel only. | web search 2026-05-17", raw: null }, today);
    expect(r.buyer).toBe("Cleveland Hopkins Airport");
    expect(r.facts.map(f => [f.field, f.value])).toEqual([["incumbent", "Recess Creative"], ["incumbent_since", "2013"]]);
    expect(r.facts[0]!.asOf).toBe("2026-05-17");
    // The judgment ("locked") travels nowhere.
    expect(JSON.stringify(r.facts)).not.toMatch(/locked|watch channel/i);
  });
  it("takes the next window and a stated contract end, flagging what has passed", () => {
    const lottery = factsFromWatch({ kind: "cycle", org: "Ohio Lottery Commission, Statewide Marketing Services", item: null,
      next_window: "~2028-2029 (six months before contract expiration of 6/30/2029)", monitor_url: null, notes: null,
      raw: { trigger: "ADDED 2026-05-04 (Week 3 platform rotation). Statewide marketing services RFP released late 2024", added: "2026-05-04" } }, today);
    expect(lottery.facts.map(f => f.field)).toEqual(["next_window", "contract_end"]);
    expect(lottery.facts.find(f => f.field === "contract_end")!.value).toBe("2029-06-30");
    expect(lottery.facts.every(f => f.needsCheck === null)).toBe(true);
    const dublin = factsFromWatch({ kind: "cycle", org: "City of Dublin (Forever Dublin)", item: null, next_window: "2026-09-15 to 2026-10-10", monitor_url: "https://dublinohiousa.gov/bids-and-requests-for-proposals/", notes: null, raw: null }, today);
    expect(dublin.facts.find(f => f.field === "next_window")!.needsCheck).toMatch(/passed/);
    expect(dublin.facts.find(f => f.field === "procurement_url")!.value).toBe("https://dublinohiousa.gov/bids-and-requests-for-proposals/");
  });
  it("flags a note the Scout called unverified, and turns a lead into a buyer with no facts", () => {
    const butler = factsFromWatch({ kind: "cycle", org: "Butler County Visitors Bureau", item: null, next_window: "2027-03-01", monitor_url: null, notes: "Digital Agency RFP listing on RFPDB, recency UNVERIFIED", raw: null }, today);
    expect(butler.facts[0]!.needsCheck).toMatch(/unverified/);
    const lead = factsFromWatch({ kind: "lead", org: "Warren County CVB", item: null, next_window: null, monitor_url: null, notes: "Kings Island region DMO, experiential fit", raw: null }, today);
    expect(lead).toEqual({ buyer: "Warren County CVB", facts: [] });
  });
  it("credits a fact by where it came from and when", () => {
    expect(creditLine("scout", "2026-05-17")).toBe("From the RFP Scout, May 2026");
    expect(creditLine("manual", null)).toBe("Confirmed by For Granted");
  });
});

describe("the private link", () => {
  const secret = "test-secret";
  it("opens one client's notice, for 90 days, and cannot be used as a vote", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const tok = signView(secret, { tenantId: T, noticeId: N, emailId: E }, now);
    expect(verifyView(secret, tok, now)).toMatchObject({ tenantId: T, noticeId: N, emailId: E });
    expect(verifyView(secret, tok, new Date("2027-03-20T12:00:00Z"))).toBeNull();
    expect(verifyView("other", tok, now)).toBeNull();
    expect(verifyFeedback(secret, tok, now)).toBeNull();
    const vote = signFeedback(secret, { tenantId: T, noticeId: N, verdict: "worth_a_look", emailId: null }, now);
    expect(verifyView(secret, vote, now)).toBeNull();
  });
});

const view: RfpView = {
  client: "Underdogs",
  notice: {
    title: "Marketing Services — <Airport>", agency: "City of Cleveland, Department of Port Control", office: null, number: "318077", kind: "rfp",
    posted_at: "2026-12-01T00:00:00Z", due_at: "2027-01-20T21:00:00Z", due_date_only: false,
    description: "The City seeks a firm for marketing strategy.\n\nScope includes collateral and digital.", url: "https://procurement.opengov.com/portal/clevelandoh/projects/318077",
    attachments: [], contactName: "Pat Buyer", contactEmail: "pat@example.gov", contactPhone: null, setAside: null, place: "Cleveland, OH",
  },
  result: { fit: "High", net: "best", rationale: "Airport marketing matches the client's airport branding work.", checks: ["Minimum years in business"], clientQuote: null, triage: null },
  buyerName: "Cleveland Hopkins Airport",
  facts: [{ field: "incumbent", value: "Recess Creative", origin: "scout", source_url: null, as_of: "2026-05-17" }],
  notes: [{ kind: "agency_of_record", text: "Sub-scopes like wayfinding remain open.", window: null }],
  portal: portalOf("https://procurement.opengov.com/portal/clevelandoh/projects/318077"),
};
const links = { worth: "https://p.example/fb?w", notForUs: "https://p.example/fb?n", buyer: "https://p.example/buyer?t=x", portal: "https://portal.example" };

describe("the RFP page", () => {
  const html = renderRfpPage(view, links);
  it("leads with the due date and a button to the agency's own notice, naming the site", () => {
    expect(html).toContain("Due Wednesday, January 20, 2027, 4:00 PM Eastern");
    expect(html).toContain(`href="https://procurement.opengov.com/portal/clevelandoh/projects/318077"`);
    expect(html).toContain("Open the agency&rsquo;s notice on procurement.opengov.com");
    expect(html).toMatch(/OpenGov needs a free vendor account/);
  });
  it("carries the fit, the checks, the contact, the buyer's approved facts and the client's own notes", () => {
    expect(html).toContain("Fit: High");
    expect(html).toContain("matches your airport branding work");
    expect(html).toContain("Minimum years in business");
    expect(html).toContain("Pat Buyer · pat@example.gov");
    expect(html).toContain("Holds the work now");
    expect(html).toContain("From the RFP Scout, May 2026");
    expect(html).toContain("Our notes for you");
    expect(html).toContain(links.buyer);
  });
  it("escapes the notice's text, rewrites em dashes, and points to the portal at the foot", () => {
    expect(html).toContain("Marketing Services , &lt;Airport&gt;");
    expect(html).not.toMatch(/[—–]/);
    expect(html).toContain(`<a href="https://portal.example">Log into the For Granted Portal</a> to see more detail`);
  });
  it("says where the documents are when none were listed", () => {
    expect(html).toContain("The documents are on the agency&rsquo;s notice at procurement.opengov.com.");
  });
  it("shortens a long description at a sentence", () => {
    const long = "A sentence here. ".repeat(200);
    expect(summaryOf(long, 300)!.length).toBeLessThan(310);
    expect(summaryOf(long, 300)!.endsWith("…")).toBe(true);
    expect(whenLine(null, false)).toBe("No due date stated");
    expect(whenLine("2027-01-20T00:00:00Z", true)).toBe("Wednesday, January 20, 2027");
  });
});

describe("the Buyer Profile page", () => {
  it("lists what we know, open and past RFPs, and links back", () => {
    const html = renderBuyerPage({ client: "Underdogs", name: "Cleveland Hopkins Airport", website: null, procurementUrl: "https://www.clevelandairport.com/about-us/business-cle/bids-rfps",
      facts: view.facts, notes: [], open: [{ title: "Marketing Services", due_at: "2027-01-20T21:00:00Z", status: "active", url: "https://sam.gov/workspace/contract/opp/abc/view", number: "318077" }], past: [] }, { back: "https://p.example/view", portal: "https://portal.example" });
    expect(html).toContain("Where they post RFPs");
    expect(html).toContain("Recess Creative");
    expect(html).toContain(`href="https://sam.gov/opp/abc/view"`);
    expect(html).toContain("None yet. The engine has been watching since December 2026.");
    expect(html).toContain("Back to the RFP");
  });
});

describe("the email", () => {
  const row: EmailRow = {
    noticeId: N, title: "Marketing Services", agency: "City of Cleveland", dueAt: "2027-01-20T21:00:00Z", dueDateOnly: false,
    url: "https://procurement.opengov.com/portal/clevelandoh/projects/318077", solicitation: "318077", contactName: null, contactEmail: null,
    region: "primary", net: "best", action: "draft_submit", fit: "High", rationale: "Fits.", clientQuote: null, checks: [], scoutNote: null,
    firstSeenAt: "2026-12-10T00:00:00Z", statedValue: null, clientTriage: null,
  };
  const input = {
    client: "Underdogs", today: new Date("2026-12-11T12:00:00Z"), lastSentAt: null, rows: [row], watches: [],
    link: (n: string, v: string) => `https://portal.example/api/rfp/feedback?t=${n}.${v}`,
    view: (n: string) => `https://portal.example/api/rfp/view?t=${n}`, portalUrl: "https://portal.example",
  };
  const r = renderEmail(input, planEmail(input));
  it("links the title to the RFP itself and gives four buttons: source, overview, Worth a look, Not for us (D5)", () => {
    const src = "https://procurement.opengov.com/portal/clevelandoh/projects/318077";
    expect(r.html).toMatch(new RegExp(`font-weight:600"><a href="${src.replace(/[./]/g, "\\$&")}"`));
    const order = [">Open the RFP source</a>", ">For Granted overview</a>", "; Worth a look</a>", "; Not for us</a>"].map(b => r.html.indexOf(b));
    expect(order.every(k => k > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(r.html).toContain(`<a href="https://portal.example/api/rfp/view?t=${N}"`);
    expect(r.html).toContain("OpenGov needs a free vendor account for the documents.");
    expect(r.text).toContain(`Open the RFP source: ${src}`);
    expect(r.text).toContain(`For Granted overview: https://portal.example/api/rfp/view?t=${N}`);
  });
  it("colors the votes green and red with thumbs (D8)", () => {
    expect(r.html).toMatch(/background:#1e7b3c;color:#fff">&#128077; Worth a look<\/a>/);
    expect(r.html).toMatch(/background:#b42318;color:#fff">&#128078; Not for us<\/a>/);
    expect(r.text).toContain("👍 Worth a look:");
    expect(r.text).toContain("👎 Not for us:");
  });
  it("ends with the line to log into the portal", () => {
    expect(r.html).toContain("Log into the For Granted Portal</a> to see more detail");
    expect(r.text).toContain("Log into the For Granted Portal to see more detail: https://portal.example");
  });
});
