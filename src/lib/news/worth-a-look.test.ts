import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rankWorthItems, presentWorthItem, presentWorthItems, signalReviewItems, type WorthSeed } from "./worth-a-look.ts";

/**
 * UX-003 (Critical): an outside audit found Dark Desk cards rendering
 * internal template strings as their headlines. Observed titles included
 * "linked from" and "Discovered this hop — fetch next" verbatim; every
 * card's two summary lines read "Why it matters — linked from" and "What
 * changed — linked from" — a label with nothing after it, because the old
 * cleanup stripped the URL out of "Attachment/document link on <url>"
 * *before* replacing the phrase, throwing away the very thing the sentence
 * was supposed to name. Several cards were exact duplicates.
 *
 * `rankWorthItems`/`presentWorthItem`/`presentWorthItems` are pure — no
 * database, no provider, no browser — so these drive the real rendering
 * code with the exact raw `frontier_items.why` shapes `investigate.ts`
 * writes (see the `persistDiscovery` calls in investigate.ts around lines
 * 1899, 1915, 1962 and 1979) and check what a reader would actually see.
 */

const ATTACHMENT_URL = "https://www.linkedin.com/company/datum-engineers";

describe("worth-a-look card text (UX-003)", () => {
  // guards: the Signals to review pile must not swallow leads or internal trails
  it("keeps story leads and unresolved trails off the signal review pile", () => {
    const ranked = rankWorthItems({
      frontier: [{ label: "Next filing", kind: "document", why: "Read the filing", status: "open", closed_reason: null }],
      leads: [{ id: 82, headline: "A lead", why: "Scanner match", evidence: "Report", newsworthiness: 18, source_urls: "[]" }],
      anomalies: [{ kind: "changed", summary: "A changed page", url: "https://records.example/notice", details: "The notice changed." }],
    });
    assert.deepEqual(signalReviewItems(ranked).map((item) => item.title), ["A changed page"]);
  });

  it("gives each signal its own question instead of one generic question for every card", () => {
    const [soil, language] = rankWorthItems({
      signals: [
        {
          id: 1,
          name: "Soil remediation at the former foundry site",
          observation: "The city's remediation reports stop after the 2024 sampling round.",
          pathway: "Compare the remediation reports with the state's closure record.",
          handoff: "CONTINUE",
          strength: 6,
        },
        {
          id: 2,
          name: "Language access at City Council",
          observation: "The city's language-access plan promises Spanish interpretation for public hearings.",
          pathway: "Check the Council agenda and hearing record for interpretation.",
          handoff: "CONTINUE",
          strength: 6,
        },
      ],
    });

    assert.ok(soil);
    assert.ok(language);
    assert.notEqual(soil.question, language.question);
    assert.match(soil.question, /soil remediation at the former foundry site/i);
    assert.match(language.question, /language access at city council/i);
  });

  it("never lets 'Attachment/document link on <url>' collapse to a bare 'linked from'", () => {
    const [card] = rankWorthItems({
      frontier: [
        {
          label: ATTACHMENT_URL,
          kind: "url",
          why: `Attachment/document link on ${ATTACHMENT_URL}`,
          status: "open",
          closed_reason: null,
        },
      ],
    }).map(presentWorthItem);

    for (const field of [card!.title, card!.happened, card!.why] as const) {
      assert.notEqual(field.trim().toLowerCase(), "linked from", `"${field}" is a dangling template fragment`);
      assert.ok(field.trim().length > 0, "no field may be blank");
    }
    // The point of the sentence is to say where the link came from — that
    // information (the source, here LinkedIn) must survive into the text.
    assert.match(`${card!.happened} ${card!.why}`, /linkedin|document/i);
  });

  it("never lets the raw 'Discovered this hop — fetch next' breadcrumb reach the screen", () => {
    const url = "https://example.gov/notice";
    const [card] = rankWorthItems({
      frontier: [
        { label: url, kind: "url", why: "Discovered this hop — fetch next", status: "open", closed_reason: null },
      ],
    }).map(presentWorthItem);

    for (const field of [card!.title, card!.happened, card!.why] as const) {
      assert.doesNotMatch(field, /discovered this hop/i, `"${field}" leaked the engine's own breadcrumb`);
    }
  });

  it("never lets a 'Fetch ... deferred' or OCR breadcrumb through unrewritten either", () => {
    const [deferred] = rankWorthItems({
      frontier: [
        {
          label: "https://example.gov/packet.pdf",
          kind: "url",
          why: "Fetch timeout — deferred, not closed",
          status: "open",
          closed_reason: null,
        },
      ],
    }).map(presentWorthItem);
    assert.doesNotMatch(deferred!.happened, /deferred, not closed/i);
    assert.doesNotMatch(deferred!.why, /deferred, not closed/i);

    const [ocr] = rankWorthItems({
      frontier: [
        {
          label: "https://example.gov/scan.pdf",
          kind: "url",
          why: "Scanned or image-only document — OCR incomplete; keep investigating",
          status: "open",
          closed_reason: null,
        },
      ],
    }).map(presentWorthItem);
    assert.doesNotMatch(ocr!.happened, /OCR incomplete/i);
    assert.doesNotMatch(ocr!.why, /OCR incomplete/i);
  });

  /*
    Unit U25, C1. After the Kid City USA dig the desk's own junk came back to
    the front page as "Signals to review · New material. Nobody has opened it
    yet.": "Courier Delivery Service", "Dark Desk encountered this again while
    reviewing a Jetdelivery page", "…a Californiacourierservices page", "…a
    Englishfortheplanet page", "…a Dictionary page". None was new — the reopen
    path treated a re-discovered page's own URL as materially new evidence.

    THE MUTATION THAT MATTERS. Deleting the `resurfaceRefusalReason` guard from
    the frontier loop in worth-a-look.ts fails "keeps the desk's own junk off
    the front page"; deleting it for `open` items too fails the second case.
  */
  it("keeps the desk's own junk off the front page", () => {
    const junk = [
      { label: "https://dictionary.com/browse/under", title: "UNDER Definition & Meaning | Dictionary.com" },
      { label: "https://englishfortheplanet.com/english-vocabulary/under", title: "under" },
      { label: "https://outlook.office.com/mail", title: "Outlook" },
    ];
    const cards = rankWorthItems({
      frontier: junk.map((page) => ({
        label: page.label,
        kind: "url",
        why: "Fetched",
        status: "reopened",
        closed_reason: "Reopened from resolved: materially new evidence.",
        evidence: page.label,
      })),
    }).map(presentWorthItem);
    assert.deepEqual(cards, [], `the desk's own junk came back: ${cards.map((c) => c.title).join(", ")}`);
  });

  it("still offers a genuinely open search hit, and a real reopened one", () => {
    const cards = rankWorthItems({
      frontier: [
        {
          label: "https://cdhs.colorado.gov/child-care-facility-search",
          kind: "url",
          why: "Search hit for \"Kid City USA\" Colorado child care license",
          status: "open",
          closed_reason: null,
          evidence: "Child care facility search",
        },
        {
          label: "https://longmontcolorado.gov/minutes-2026-04",
          kind: "url",
          why: "Fetched",
          status: "reopened",
          closed_reason: "Reopened from resolved: materially new evidence.",
          evidence: "The minutes record a vote on the daycare's conditional use permit.",
        },
      ],
    }).map(presentWorthItem);
    assert.equal(cards.length, 2, `a real item was suppressed: ${cards.map((c) => c.title).join(", ")}`);
  });

  it("collapses cards that present identically instead of showing exact duplicates", () => {
    // Two separate discovery rows for the same finding — this is exactly the
    // shape the audit saw ("several cards were exact duplicates"): distinct
    // engine records that read as the same card once written for an editor.
    const dup = (id: string): WorthSeed => ({
      id,
      kind: "url",
      title: "A record worth checking",
      happened: "This turned up while Dark Desk was reviewing a public page.",
      why: "Dark Desk found this while following an earlier record; nobody has verified it yet.",
      evidence: "https://example.gov/a",
      source_url: "https://example.gov/a",
      question: "What public record would confirm or contradict this?",
      seed: "seed",
      priority: 10,
    });
    const cards = presentWorthItems([dup("frontier:url:a"), dup("frontier:url:b")]);
    assert.equal(cards.length, 1, "identical presented cards must not both reach the screen");
  });

  it("still renders a legitimate, well-formed card unchanged", () => {
    const [card] = rankWorthItems({
      monitors: [{ url: "https://longmontcolorado.gov/agenda", title: "Council agenda", last_outcome: "removed" }],
    }).map(presentWorthItem);
    assert.match(card!.title, /council agenda|city of longmont/i);
    assert.ok(card!.why.length > 10);
  });
});

describe("monitor change outcomes", () => {
  for (const outcome of ["fetched", "unchanged", "failed", "change-check-failed", "not-changed", "changed-error"]) {
    it(`does not announce a change for ${outcome}`, () => {
      assert.equal(rankWorthItems({monitors:[{url:"https://example.gov/record",title:"Local record",last_outcome:outcome}]}).length,0);
    });
  }
  it("announces only the valid changed outcome", () => {
    const [card]=rankWorthItems({monitors:[{url:"https://example.gov/record",title:"Local record",last_outcome:"changed"}]});
    assert.equal(card.kind,"changed");
  });
  it("an initial capture followed by an identical check creates no changed rail card", () => {
    for (const last_outcome of ["fetched","unchanged"]) assert.deepEqual(rankWorthItems({monitors:[{url:"https://example.gov/record",title:"Local record",last_outcome}]}),[]);
  });
});

describe("internal evidence gaps", () => {
  it("does not turn absent citations into new civic leads", () => {
    assert.deepEqual(rankWorthItems({ anomalies: [
      { kind: "anomaly", summary: "No cited official document links the participant to a named office.", details: "", url: null },
      { kind: "anomaly", summary: "No cited contest-specific record establishes the count.", details: "", url: null },
    ] }), []);
  });

  it("does not invent monitoring provenance for a generic investigation anomaly", () => {
    const [card] = rankWorthItems({ anomalies: [
      { kind: "anomaly", summary: "Two firms share an address; the relationship is unverified.", details: "", url: null },
    ] }).map(presentWorthItem);
    assert.match(card.why, /investigation follow-up/i);
    assert.doesNotMatch(card.why, /monitored public record/i);
    const [monitor] = rankWorthItems({ monitors: [
      { url: "https://example.gov/report", title: "Annual report", last_outcome: "changed" },
    ] }).map(presentWorthItem);
    assert.match(monitor.why, /watching|check/i);
  });

  it("does not promote supplied/captured-record scope gaps as civic anomalies or signals", () => {
    const ranked = rankWorthItems({
      anomalies: [
        {
          kind: "anomaly",
          summary: "No supplied capture establishes who backed the proposal.",
          details: "No captured record identifies the alleged second participant.",
          url: null,
        },
      ],
      signals: [
        {
          id: 7,
          name: "The supplied case file does not name the alleged second participant",
          observation: "No provided document supports the attribution.",
          pathway: "Read more supplied materials.",
          handoff: "MONITOR",
          strength: 8,
        },
      ],
    });
    assert.deepEqual(ranked, []);
  });

  it("keeps an actual named public-record absence and a legitimate unverified lead", () => {
    const ranked = rankWorthItems({
      anomalies: [
        {
          kind: "missing-record",
          summary: "Longmont's 2026 water-quality report has not appeared on the city's public records page.",
          details: "The annual report is expected each spring.",
          url: "https://longmontcolorado.gov/water/reports",
        },
      ],
      signals: [
        {
          id: 8,
          name: "Council agenda omits the promised transit update",
          observation: "The June 10 agenda is public, but its transportation section contains no transit update.",
          pathway: "Compare the agenda with the council's prior promise.",
          handoff: "FOR VERIFICATION",
          strength: 7,
        },
      ],
    });
    assert.equal(ranked.length, 2);
    assert.ok(ranked.some((item) => item.kind === "missing-record"));
    assert.ok(ranked.some((item) => item.kind === "signal"));
  });

  it("does not combine a positive supplied record with a separate negative research question", () => {
    const ranked = rankWorthItems({
      anomalies: [
        {
          kind: "anomaly",
          summary: "The supplied record confirms Acme won the contract.",
          details: "Check whether there was no competitive bidding.",
          url: "https://example.gov/contracts/acme",
        },
        {
          kind: "anomaly",
          summary: "Available public records do not name the beneficial owners.",
          details: "The state business registry is the next record to check.",
          url: "https://example.gov/business-registry",
        },
      ],
    });
    assert.equal(ranked.length, 2);
    assert.ok(ranked.some((item) => /Acme won/i.test(item.title)));
    assert.ok(ranked.some((item) => /beneficial owners/i.test(item.title)));
  });
});
