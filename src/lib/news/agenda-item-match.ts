/**
 * Does a lead (or a later news story) describe the same agenda ITEM?
 *
 * Two very different texts can be the same item on a council agenda:
 *
 *   "Agenda preview: Longmont council to vote Dec. 15 on economic incentive
 *    for Ursa Major Technologies"
 *   "Longmont council to weigh up to $1 million in rebates for Ursa Major"
 *
 * The wording shares almost no subject vocabulary: one says "economic
 * incentive", the other "rebates"; one "vote", the other "weigh"; and the
 * company is named in full on one side and shortened on the other. What they
 * do share is a distinctive name and a substantive topic (money / economic
 * development). This module reads exactly those two signals, conservatively:
 *
 *   - a distinctive name (a shared proper-noun run such as "Ursa Major", or a
 *     shared non-generic capitalised word such as "Boeing" or "Library"),
 *     after the newsroom's own place words and civic furniture are removed;
 *   - at least one shared SUBSTANTIVE topic bucket (money, development,
 *     appointments, law, elections), with no two sides naming disjoint
 *     buckets; OR, when the name alone is not enough, strong subject overlap.
 *
 * It deliberately does not try to be a general duplicate matcher -- the general
 * matcher lives in lead-match.ts. Its only callers are the narrow agenda-preview
 * paths: labelling a lead from an AGENDA ITEMS digest (lead-filing.ts) and
 * linking a preview to a news lead about the same item (lead-match.ts).
 *
 * Pure and deterministic: no model, no network, no database.
 */

import { sourceIdentity } from "./url-guard.ts";

export type AgendaMatchPlace = {
  city?: string | null;
  state?: string | null;
  county?: string | null;
};

export type AgendaItemMatch = {
  /** The most specific shared name, e.g. "ursa major" or "library". */
  sharedName: string | null;
  /** Substantive topic buckets shared by both texts, e.g. ["money"]. */
  sharedConcepts: string[];
  /** Shared distinguishing subject words (stemmed), e.g. ["budget", "operating"]. */
  sharedTerms: string[];
};

/** Short words that break a multi-word proper name ("An Economic Incentive
 * Agreement With Ursa Major" splits at "An"/"With"). */
const CONNECTORS = new Set([
  "a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the",
  "to", "with", "vs", "via", "per",
]);

const MONTHS = new Set([
  "jan", "january", "feb", "february", "mar", "march", "apr", "april",
  "may", "jun", "june", "jul", "july", "aug", "august", "sep", "sept",
  "september", "oct", "october", "nov", "november", "dec", "december",
]);

/** Common words that are not a proper name on their own, even when a title-
 * cased agenda puts a capital on them ("A Bill For An Ordinance Approving An
 * Economic Incentive Agreement"). Kept separate from CONTENT_GENERIC because a
 * word such as "economic" is worthless as a NAME but useful as subject content. */
const NAME_GENERIC = new Set([
  "council", "councils", "board", "boards", "commission", "commissions",
  "committee", "committees", "department", "departments", "authority",
  "city", "cities", "town", "towns", "county", "counties", "state", "states",
  "meeting", "meetings", "agenda", "agendas", "item", "items", "notice",
  "notices", "public", "hearing", "hearings", "session", "sessions", "regular",
  "special", "packet", "packets", "minutes", "report", "reports", "reported",
  "update", "updates", "staff", "member", "members", "appointment",
  "appointments", "ordinance", "ordinances", "resolution", "resolutions",
  "bill", "bills", "vote", "votes", "voted", "voting", "consider", "considers",
  "considered", "approval", "approve", "approves", "approved", "adopt", "adopts",
  "adopted", "award", "awards", "awarded", "authorize", "authorizes",
  "authorized", "weigh", "weighs", "weighed", "weighing", "first", "second",
  "reading", "readings", "new", "proposed", "proposal", "proposals", "plan",
  "plans", "planned", "program", "programs", "service", "services", "policy",
  "policies", "permit", "permits", "license", "licenses", "economic", "economy",
  "incentive", "incentives", "agreement", "agreements", "contract", "contracts",
  "budget", "budgets", "tax", "taxes", "rebate", "rebates", "fee", "fees",
  "fund", "funds", "funding", "grant", "grants", "bond", "bonds", "loan",
  "loans", "lease", "leases", "purchase", "purchases", "financing", "finance",
  "revenue", "payment", "payments", "variance", "variances", "zoning",
  "rezoning", "development", "subdivision", "annexation", "easement",
  "easements", "election", "elections", "ballot", "ballots", "campaign",
  "campaigns", "initiative", "initiatives", "referendum", "announce",
  "announces", "announced", "win", "wins", "open", "opens", "close", "closes",
  "launch", "launches", "seek", "seeks", "set", "sets", "hold", "holds",
  "call", "calls", "file", "files", "ask", "asks", "say", "says", "said",
  "told", "take", "takes", "make", "makes", "give", "gives", "begin", "begins",
  "start", "starts", "end", "ends", "add", "adds", "cut", "cuts", "raise",
  "raises", "change", "changes", "expand", "expands", "reduce", "reduces",
  "increase", "increases", "million", "billion", "thousand", "dollar",
  "dollars", "year", "years", "month", "months", "week", "weeks", "day", "days",
  "today", "tomorrow", "public", "notice", "proposal", "request", "requests",
  "rule", "rules", "regulation", "regulations", "street", "streets", "road",
  "roads", "avenue", "avenues", "boulevard", "boulevards", "drive", "lane",
  "lanes", "court", "courts", "place", "parkway", "circle", "way", "highway",
  "highways", "route", "routes",
]);

/** Words too generic to say WHAT an item is about. Used only to strip content
 * tokens; substantive policy words ("economic", "tax", "rebate", "zoning",
 * "library", "parking") are kept. */
const CONTENT_GENERIC = new Set([
  "council", "councils", "board", "boards", "commission", "commissions",
  "committee", "committees", "department", "departments", "city", "cities",
  "town", "towns", "county", "counties", "state", "states", "meeting",
  "meetings", "agenda", "agendas", "item", "items", "notice", "notices",
  "public", "hearing", "hearings", "session", "sessions", "regular", "special",
  "packet", "packets", "minutes", "report", "reports", "reported", "update",
  "updates", "staff", "member", "members", "appointment", "appointments",
  "vote", "votes", "voted", "voting", "consider", "considers", "considered",
  "approval", "approve", "approves", "approved", "adopt", "adopts", "adopted",
  "award", "awards", "awarded", "authorize", "authorizes", "authorized",
  "weigh", "weighs", "weighed", "weighing", "first", "second", "reading",
  "readings", "new", "proposed", "proposal", "proposals", "plan", "plans",
  "planned", "program", "programs", "policy", "policies", "million", "billion",
  "thousand", "dollar", "dollars", "year", "years", "month", "months", "week",
  "weeks", "day", "days", "today", "tomorrow", "will", "would", "could",
  "should", "have", "has", "had", "from", "with", "that", "this", "these",
  "those", "they", "their", "there", "here", "which", "who", "what", "when",
  "where", "why", "how", "about", "after", "before", "during", "while", "than",
  "then", "them", "been", "being", "were", "was", "are", "into", "over",
  "under", "more", "most", "less", "least", "also", "only", "same", "such",
  "each", "every", "some", "any", "all", "both", "either", "neither", "nor",
  "per", "via", "request", "requests", "provide", "provides", "provided",
  "street", "streets", "road", "roads", "avenue", "avenues", "boulevard",
  "boulevards", "drive", "lane", "lanes", "court", "courts", "place",
  "parkway", "circle", "way", "highway", "highways", "route", "routes",
]);

type ConceptDef = { bucket: string; pattern: RegExp };

/**
 * Substantive topic buckets. A shared bucket is evidence about WHAT the item
 * is; `decision` is kept separate because every agenda item has a verb and
 * sharing only "vote"/"consider" proves nothing about which item it is.
 */
const CONCEPTS: readonly ConceptDef[] = [
  {
    bucket: "money",
    pattern:
      /\b(?:economic|economy|incentives?|rebates?|tax(?:es|ed|ing)?|funding|funds?|grants?|subsid(?:y|ies|ize|ized)|appropriat\w*|budgets?|fees?|loans?|bonds?|leases?|purchas\w*|acquisitions?|contracts?|agreements?|payments?|financ\w*|revenue|dollars?|millions?|billions?|costs?|prices?|rates?)\b|\$\s?\d/i,
  },
  {
    bucket: "development",
    pattern:
      /\b(?:rezon\w*|zoning|land[-\s]+use|developments?|subdivisions?|annex\w*|variances?|easements?|moratorium|site[-\s]+plans?|conditional[-\s]+use|housing|apartments?|construction|buildings?|parks?|open[-\s]+space|streets?|roads?|sidewalks?|trails?|sewers?|utilities?|water)\b/i,
  },
  {
    bucket: "appointment",
    pattern:
      /\b(?:appoint\w*|reappoint\w*|nominat\w*|board\s+and\s+commission|commissioners?|trustees?|board\s+members?)\b/i,
  },
  {
    bucket: "law",
    pattern:
      /\b(?:ordinances?|resolutions?|bill\s+for|first\s+reading|second\s+reading|code\s+amendment|charter|lawsuit|litigation|settlements?|rules?|regulations?)\b/i,
  },
  {
    bucket: "election",
    pattern: /\b(?:elections?|ballots?|campaigns?|initiatives?|referend(?:um|a))\b/i,
  },
  {
    bucket: "decision",
    pattern:
      /\b(?:votes?|voted|voting|weighs?|weighed|weighing|approv\w*|consider\w*|adopts?|adopted|awards?|awarded|authoriz\w*|den(?:y|ies|ied)|reject\w*|public\s+hearing)\b/i,
  },
];

const SUBSTANTIVE_BUCKETS = new Set(["money", "development", "appointment", "law", "election"]);

function placeWordSet(place?: AgendaMatchPlace | null): Set<string> {
  const out = new Set<string>();
  for (const value of [place?.city, place?.state, place?.county]) {
    for (const word of String(value ?? "").toLowerCase().split(/[^a-z]+/)) {
      if (word.length >= 3) out.add(word);
    }
  }
  return out;
}

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

type NameInfo = {
  tokens: Set<string>;
  runs: string[][];
};

function nameInfo(text: string, place: Set<string>): NameInfo {
  const raw = text.match(/[A-Za-z][A-Za-z0-9'’.-]*/g) ?? [];
  const tokens = new Set<string>();
  const runs: string[][] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length >= 2) runs.push(current);
    current = [];
  };
  for (const original of raw) {
    const clean = original
      .toLowerCase()
      .replace(/['’]s$/, "")
      .replace(/[^a-z0-9]/g, "");
    if (!clean) {
      flush();
      continue;
    }
    const acronym = /^[A-Z]{2,6}$/.test(original.replace(/[^A-Za-z]/g, ""));
    const capitalized = /^[A-Z]/.test(original) || acronym;
    if (!capitalized || CONNECTORS.has(clean)) {
      flush();
      continue;
    }
    if (
      place.has(clean) ||
      NAME_GENERIC.has(clean) ||
      MONTHS.has(clean) ||
      /^\d+$/.test(clean)
    ) {
      // A generic word inside a title-cased phrase does not become a name, but
      // it also does not erase the distinctive words around it.
      continue;
    }
    tokens.add(clean);
    current.push(clean);
  }
  flush();
  return { tokens, runs };
}

function contentTokens(text: string, place: Set<string>, nameTokens: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (raw.length < 4 || /^\d+$/.test(raw)) continue;
    if (place.has(raw) || CONTENT_GENERIC.has(raw) || MONTHS.has(raw) || NAME_GENERIC.has(raw)) {
      // NAME_GENERIC is mostly civic/finance vocabulary; the substantive words
      // that must survive (economic, incentive, rebate, tax, zoning, library,
      // parking) are deliberately NOT in it.
      if (!SUBSTANTIVE_CONTENT.has(raw)) continue;
    }
    if (nameTokens.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

/** Common but substantive subject words that also happen to be title-cased
 * often enough to be in NAME_GENERIC; they still count as subject content. */
const SUBSTANTIVE_CONTENT = new Set([
  "economic", "economy", "incentive", "incentives", "agreement", "agreements",
  "contract", "contracts", "budget", "budgets", "tax", "taxes", "rebate",
  "rebates", "fee", "fees", "fund", "funds", "funding", "grant", "grants",
  "bond", "bonds", "loan", "loans", "lease", "leases", "purchase", "purchases",
  "variance", "variances", "zoning", "rezoning", "development", "subdivision",
  "annexation", "easement", "easements", "election", "elections", "ballot",
  "ballots", "campaign", "campaigns", "ordinance", "ordinances", "resolution",
  "resolutions", "appointment", "appointments", "rule", "rules", "regulation",
  "regulations",
]);

function conceptBuckets(text: string): Set<string> {
  const out = new Set<string>();
  for (const concept of CONCEPTS) {
    if (concept.pattern.test(text)) out.add(concept.bucket);
  }
  return out;
}

function sharedName(a: NameInfo, b: NameInfo): string | null {
  // Prefer a multi-word name that appears contiguously in both ("Ursa Major"
  // inside "Ursa Major Technologies").
  let bestRun: string[] | null = null;
  for (const ra of a.runs) {
    for (const rb of b.runs) {
      const [shorter, longer] = ra.length <= rb.length ? [ra, rb] : [rb, ra];
      let found = false;
      for (let start = 0; start + shorter.length <= longer.length && !found; start += 1) {
        let same = true;
        for (let i = 0; i < shorter.length; i += 1) {
          if (longer[start + i] !== shorter[i]) {
            same = false;
            break;
          }
        }
        if (same) found = true;
      }
      if (found && (!bestRun || shorter.length > bestRun.length)) bestRun = shorter;
    }
  }
  if (bestRun) return bestRun.join(" ");
  const common = [...a.tokens].filter((token) => b.tokens.has(token));
  if (!common.length) return null;
  // Deterministic: longest, then alphabetical.
  common.sort((x, y) => y.length - x.length || x.localeCompare(y));
  return common[0]!;
}

/**
 * Returns the shared evidence when the two texts are about the same agenda
 * item, or null when they are not (or when the evidence is too thin to say).
 */
export function matchAgendaItemText(
  aText: string,
  bText: string,
  place?: AgendaMatchPlace | null,
): AgendaItemMatch | null {
  const a = String(aText ?? "");
  const b = String(bText ?? "");
  if (!a.trim() || !b.trim()) return null;
  const placeSet = placeWordSet(place);
  const namesA = nameInfo(a, placeSet);
  const namesB = nameInfo(b, placeSet);
  const name = sharedName(namesA, namesB);

  const bucketsA = conceptBuckets(a);
  const bucketsB = conceptBuckets(b);
  const substantiveA = [...bucketsA].filter((bucket) => SUBSTANTIVE_BUCKETS.has(bucket));
  const substantiveB = [...bucketsB].filter((bucket) => SUBSTANTIVE_BUCKETS.has(bucket));
  const sharedBuckets = substantiveA.filter((bucket) => substantiveB.includes(bucket));

  const contentA = contentTokens(a, placeSet, namesA.tokens);
  const contentB = contentTokens(b, placeSet, namesB.tokens);
  const sharedTerms = [...contentA].filter((term) => contentB.has(term)).sort();

  // If BOTH texts name a substantive topic and none of them agree (zoning
  // variance vs. economic incentive), this is two different items even when
  // the company named is the same.
  if (substantiveA.length > 0 && substantiveB.length > 0 && sharedBuckets.length === 0) {
    return null;
  }

  if (name) {
    if (sharedBuckets.length > 0) {
      return { sharedName: name, sharedConcepts: sharedBuckets, sharedTerms };
    }
    if (sharedTerms.length >= 2) {
      return { sharedName: name, sharedConcepts: sharedBuckets, sharedTerms };
    }
    return null;
  }

  // No distinctive name: require strong subject-word overlap AND a shared
  // substantive topic bucket, so generic "council approves a contract" prose
  // cannot link two different items.
  if (sharedBuckets.length > 0 && sharedTerms.length >= 3) {
    return { sharedName: null, sharedConcepts: sharedBuckets, sharedTerms };
  }
  return null;
}

/** The source identity of an agenda document URL, used as the per-agenda key
 * in `scan_runs.source_coverage` and in the preview-lead lookup. */
export function agendaIdentity(url: string): string | null {
  return sourceIdentity(url);
}
