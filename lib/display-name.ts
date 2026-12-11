// Patch D4: SAM.gov sends agency names in capitals and back to front
// ("INTERIOR, DEPARTMENT OF THE") and many titles in capitals. This makes
// them read normally on everything a client sees. It only touches a string
// with no lowercase letters at all, so a name an agency typed with care
// ("City of Cleveland, Department of Port Control") is left exactly as it is.

const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "per", "the", "to", "via", "with"]);

// Kept in capitals wherever they appear. Only real acronyms: a word like
// "ARTS" or "SIGNS" is a word, not an acronym.
const ACRONYMS = new Set([
  "US", "USA", "U.S.", "BBG", "HUD", "VA", "VHA", "VBA", "NASA", "NOAA", "NIH", "CDC", "EPA", "FAA", "FEMA", "GNMA", "FHA", "USDA",
  "NPS", "BLM", "USFS", "USFWS", "USGS", "USACE", "USAF", "USMC", "USCG", "DOD", "DOE", "DOT", "DOI", "DOJ", "DOL", "DHS", "HHS", "SBA",
  "IRS", "USPS", "GSA", "GPO", "NARA", "FDIC", "FTC", "CFPB", "SSA", "NSF", "NEA", "NEH", "IMLS", "DFC", "USAID", "USTDA", "CFTC", "CPSC",
  "PBGC", "ODNI", "CSOSA", "OPM", "OMB", "IDIQ", "BPA", "RFP", "RFQ", "RFI", "SOW", "PWS", "A&E", "AV", "IT", "AI", "PR", "TV", "UAS",
  "ADA", "HVAC", "LED", "STEM", "NCR", "DC", "VISN", "VAMC", "CBOC", "MWR", "PSA", "PSAS", "WIC", "SNAP", "ESL", "K-12",
  "II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "XII",
]);

// Abbreviations SAM uses that should read as words.
const SPELLED: Record<string, string> = { DEPT: "Department", ADMIN: "Administration", NATL: "National", INTL: "International", SVCS: "Services", SVC: "Service", MGMT: "Management", GOVT: "Government" };

const hasLower = (s: string) => /[a-z]/.test(s);

function caseWord(w: string, first: boolean): string {
  const bare = w.replace(/^[("'[]+|[)"',.:;!?\]]+$/g, "");
  if (!bare) return w;
  const [lead, tail] = [w.slice(0, w.indexOf(bare)), w.slice(w.indexOf(bare) + bare.length)];
  let out: string;
  if (ACRONYMS.has(bare)) out = bare;
  else if (SPELLED[bare]) out = SPELLED[bare];
  else if (/\d/.test(bare) && !/^\d+(ST|ND|RD|TH)$/.test(bare)) out = bare;            // numbers, part numbers: as sent
  else if (bare.includes("-")) out = bare.split("-").map((p, k) => caseWord(p, first && k === 0)).join("-");
  else if (bare.includes("/")) out = bare.split("/").map(p => caseWord(p, false)).join("/");
  else {
    const low = bare.toLowerCase();
    out = !first && SMALL.has(low) ? low : low.charAt(0).toUpperCase() + low.slice(1);
  }
  return lead + out + tail;
}

/** Title case a capitals string, keeping acronyms. */
function titleCase(s: string): string {
  let first = true;
  return s.split(/(\s+)/).map(part => {
    if (/^\s+$/.test(part) || !part) return part;
    const w = caseWord(part, first);
    first = /[:.!?]$/.test(part);
    return w;
  }).join("");
}

/**
 * An agency name the way a person writes it. "INTERIOR, DEPARTMENT OF THE"
 * becomes "Department of the Interior"; "SENATE, THE" becomes "The Senate";
 * "DEPT OF DEFENSE" becomes "Department of Defense". Mixed-case input is
 * returned unchanged.
 */
export function displayAgency(s: string | null | undefined): string | null {
  if (s == null) return null;
  const v = s.trim();
  if (!v || hasLower(v)) return s;
  let m = /^(.+?),\s*(DEPARTMENT|DEPT\.?|OFFICE|BUREAU|COMMISSION|ADMINISTRATION) OF( THE)?$/.exec(v);
  let flipped = v;
  if (m) flipped = `${m[2].replace(/^DEPT\.?$/, "DEPARTMENT")} OF${m[3] ?? ""} ${m[1]}`;
  else if ((m = /^(.+?),\s*THE$/.exec(v))) flipped = `THE ${m[1]}`;
  return titleCase(flipped);
}

/** A notice title in capitals, made readable. Mixed-case titles are left alone. */
export function displayTitle(s: string): string;
export function displayTitle(s: string | null | undefined): string | null;
export function displayTitle(s: string | null | undefined): string | null {
  if (s == null) return null;
  // Patch D11: SAM's product and service code in front of a title ("R--", "Z2DA--", "9905--") means nothing to a reader.
  s = s.replace(/^\s*[A-Z0-9]{1,4}\s*--\s*/, "");
  return hasLower(s) || !/[A-Z]{2}/.test(s) ? s : titleCase(s.trim());
}
