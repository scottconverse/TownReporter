import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { missingDocumentPhrase, namedDocument, runAbsenceGate } from "./absence-gate.ts";

/**
 * Unit DD1, item 4 — the absence sentence named a non-document.
 *
 * The stand-in walkthrough of 2026-09-30 (`A2c-REPORT.md` §5.4) found the
 * drafted story saying, twice:
 *
 *   "TownReporter did not find **Report** among the documents it opened:
 *    Local Daycare closure linked to flurry of other abrupt closures across
 *    the country since Oct 2025, leaving families stranded."
 *
 * Three things are wrong with it and only one is cosmetic. "Report" is a bare
 * noun with no article, so the sentence does not parse. It is capitalised, so
 * it reads as the title of a document the desk went looking for. And the list
 * it is set against is a Reddit thread, so the sentence reads as though the
 * thread were the report it was looking for.
 */

const DOMAIN = "longmontcolorado.gov";
const CITY = "Longmont";

/** The sentence the model wrote, which the gate rewrote into the broken one. */
const SOURCE_SENTENCE = "No Report has been published about the closure of the centre.";
const REDDIT_TITLE =
  "Local Daycare closure linked to flurry of other abrupt closures across the country since Oct 2025, leaving families stranded.";

const findingNothing = async () => [{ url: `https://www.${DOMAIN}/survey`, title: "Rochester survey" }];

function base() {
  return {
    headline: "Kid City USA Longmont families report a one-week notice of closure",
    dek: "A Reddit account says the centre told parents it will close.",
    body: `${SOURCE_SENTENCE}\n\nStaff said nothing publicly.`,
    integrity_notes: "",
    unanswered: [] as string[],
    openedTitles: [REDDIT_TITLE],
    knownUrls: [] as string[],
    domains: [DOMAIN],
    city: CITY,
    paperName: "TownReporter",
    search: findingNothing,
    redraftAllowed: false,
  };
}

describe("a story never tells the reader what the paper's software did", () => {
  /*
    Jan 1 2027: a drafted YMCA story read "...wants to minimize disruption to
    families. TownReporter did not find that document among the documents it
    opened: Longmont plans to reopen former YMCA ...; www.timescall.com; ...".
    The writer had written an ordinary attributed sentence; the gate put that in
    its place. The sentence is now cut and its words go to the editor.
  */
  const WRITTEN = "It has not confirmed that services will continue without interruption, according to 111things.";
  const BEFORE = "Longmont says it will explore options to continue child care services.";

  it("cuts the unconfirmed sentence and keeps its neighbours as written", async () => {
    const out = await runAbsenceGate({ ...base(), body: `${BEFORE} ${WRITTEN}\n\nThe city closed the purchase in September.` });
    assert.equal(out.body, `${BEFORE}\n\nThe city closed the purchase in September.`);
  });

  it("hands the editor the exact words and still asks for the check", async () => {
    const out = await runAbsenceGate({ ...base(), body: `${BEFORE} ${WRITTEN}` });
    assert.ok(out.integrity_notes.includes(WRITTEN), out.integrity_notes);
    const entry = out.gate.find((g) => g.kind === "absence");
    assert.equal(entry?.needsCheck, true);
    assert.match(entry?.action ?? "", /taken out of the story/);
  });

  it("puts no paper name and no list of opened pages in any reader field", async () => {
    const out = await runAbsenceGate({ ...base(), dek: "Parents have a date. The closure is unverified.", body: `${SOURCE_SENTENCE}\n\nStaff spoke Monday.` });
    for (const field of [out.headline, out.dek, out.body]) {
      assert.doesNotMatch(field, /TownReporter|documents it opened|Local Daycare closure linked/);
    }
    assert.equal(out.dek, "Parents have a date.");
    assert.equal(out.body, "Staff spoke Monday.");
  });

  it("drops a heading left with nothing under it, and no other heading", async () => {
    const out = await runAbsenceGate({ ...base(), body: `Staff spoke Monday.\n\n## What is open\n\n${WRITTEN}\n\n## What is next\n\nA vote follows.` });
    assert.equal(out.body, "Staff spoke Monday.\n\n## What is next\n\nA vote follows.");
  });

  it("cuts one line of a list and keeps the others", async () => {
    const out = await runAbsenceGate({ ...base(), body: "Two dates matter.\n\n- The vote is Jan. 12\n- The fee is unverified\n- The pool opens in May" });
    assert.equal(out.body, "Two dates matter.\n\n- The vote is Jan. 12\n- The pool opens in May");
  });

  it("never empties a field: the only sentence stays as written, with a check", async () => {
    const out = await runAbsenceGate({ ...base(), headline: "Closure date unverified", body: "Staff spoke Monday." });
    assert.equal(out.headline, "Closure date unverified");
    assert.match(out.integrity_notes, /VERIFY BEFORE PRINT/);
    assert.match(out.gate.find((g) => g.kind === "absence")?.action ?? "", /left in place/);
  });

  it("names the document as a phrase in the editor's check line", () => {
    assert.equal(missingDocumentPhrase("Report"), "a report");
    assert.equal(missingDocumentPhrase(namedDocument("No city survey page confirming it was found.")), "a city survey page");
    assert.equal(missingDocumentPhrase(namedDocument("Staff said nothing publicly.")), "that document");
  });
});
