import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  agendaDigest,
  isAgendaPreviewHeadline,
  looksLikeMeetingAgenda,
  withoutAgendaPreviewLabel,
} from "./agenda-preview.ts";
import { scanSourceExcerpt } from "./scan-source-excerpt.ts";

/*
  A synthetic council agenda in the shape of a PrimeGov compiled agenda: a long
  preamble and consent section, then the item that matters deep in the text.
  "Sample City" and every name here are invented.
*/
export function sampleAgenda(): string {
  const consent = Array.from(
    { length: 60 },
    (_, i) =>
      `8${String.fromCharCode(65 + (i % 26))}. Approval of routine claims and warrant register for period ${i + 1}, ` +
      "to be accepted as presented by the finance department without discussion.",
  ).join("\n");
  return [
    "SAMPLE CITY COUNCIL",
    "REGULAR SESSION AGENDA - December 15, 2026 - 7:00 PM",
    "1. Call to Order",
    "2. Roll Call",
    "3. Pledge of Allegiance",
    "4. Approval of the Agenda",
    "5. Approval of Minutes of the December 1 meeting",
    "6. Proclamations and Presentations",
    "7. Public Invited to Be Heard",
    consent,
    "9K. O-2027-01, A Bill For An Ordinance Approving An Economic Incentive Agreement With Ursa Major Technologies",
    "First reading. The agreement provides a sales and use tax rebate of up to $1,200,000 over ten years.",
    "9L. Board and Commission Appointments: reappoint three members to the Library Board and appoint two to the Planning Commission",
    "10. Council Comments",
    "11. Adjournment",
  ].join("\n");
}

describe("agendaDigest", () => {
  it("is not fooled by an ordinary page", () => {
    assert.equal(looksLikeMeetingAgenda("https://example.test/news", "Parking garage opens Friday. ".repeat(50)), false);
    assert.equal(agendaDigest("https://example.test/news", "Parking garage opens Friday.").items, 0);
  });

  it("keeps the ordinance first reading and the appointments, and drops the ceremony", () => {
    const text = sampleAgenda();
    assert.ok(text.length > 4500, "the item sits deeper than the scan's 4,500-character page cut");
    const digest = agendaDigest("https://sample.primegov.test/Public/CompiledDocument?x=1", text);
    assert.match(digest.text, /O-2027-01/);
    assert.match(digest.text, /Ursa Major Technologies/);
    assert.match(digest.text, /\$1,200,000/);
    assert.match(digest.text, /Library Board/);
    assert.match(digest.text, /December 15, 2026/);
    assert.doesNotMatch(digest.text, /Pledge of Allegiance/);
    assert.doesNotMatch(digest.text, /Call to Order/);
    assert.ok(digest.text.length <= 3500);
  });

  it("is what the scan's old head cut never showed the model", () => {
    const text = sampleAgenda();
    const head = scanSourceExcerpt(text.slice(0, 4500), [], 2800);
    assert.doesNotMatch(head, /Ursa Major/, "the head of the agenda has no trace of item 9K");
  });
});

describe("agenda preview label", () => {
  it("recognises the label and strips it for matching", () => {
    assert.equal(isAgendaPreviewHeadline("Agenda preview: Council to consider the Ursa Major incentive"), true);
    assert.equal(isAgendaPreviewHeadline("agenda preview - Council to consider X"), true);
    assert.equal(isAgendaPreviewHeadline("Council approves the Ursa Major incentive"), false);
    assert.equal(withoutAgendaPreviewLabel("Agenda preview: Council to consider X"), "Council to consider X");
  });
});
