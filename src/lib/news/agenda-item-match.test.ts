import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agendaIdentity, matchAgendaItemText } from "./agenda-item-match.ts";

/*
  The narrow, deterministic matcher used for the two agenda-preview jobs:
  enforcing the "Agenda preview:" label from the digest the model saw, and
  linking a preview to a news lead about the same agenda item.

  The live pair (scan 157, leads 2025 and 2042) is the positive case. The
  negatives are the ways a name-plus-topic matcher could go wrong: the same
  company on a different item, the same city and civic vocabulary with no
  subject in common, and a different agenda item on the same council.
*/

const PLACE = { city: "Longmont", state: "Colorado", county: "Boulder" };
const PREVIEW =
  "Longmont council to vote Dec. 15 on economic incentive for Ursa Major Technologies";
const NEWS = "Longmont council to weigh up to $1 million in rebates for Ursa Major";
const DIGEST_ITEM =
  "9K. O-2027-01, A Bill For An Ordinance Approving An Economic Incentive Agreement With Ursa Major Technologies First reading. The agreement provides a sales and use tax rebate of up to $1,200,000 over ten years.";
const DIGEST_HEADER =
  "SAMPLE CITY COUNCIL REGULAR SESSION AGENDA - December 15, 2026 - 7:00 PM";

describe("matchAgendaItemText", () => {
  it("matches the live scan-157 pair: same company, same money topic, different wording", () => {
    const match = matchAgendaItemText(PREVIEW, NEWS, PLACE);
    assert.ok(match, "the preview and the news lead are about the same agenda item");
    assert.equal(match.sharedName, "ursa major");
    assert.deepEqual(match.sharedConcepts, ["money"]);
  });

  it("matches a lead's headline and summary against the digest item that was actually shown", () => {
    const leadText =
      "Council to weigh tax break for tech firm The council will consider a sales and use tax rebate of up to $1,200,000 for Ursa Major Technologies.";
    const match = matchAgendaItemText(leadText, `${DIGEST_HEADER} ${DIGEST_ITEM}`, PLACE);
    assert.ok(match);
    assert.equal(match.sharedName, "ursa major technologies");
    assert.ok(match.sharedConcepts.includes("money"));
  });

  it("does not link the same company on a different agenda topic", () => {
    assert.equal(
      matchAgendaItemText(
        "Agenda preview: Council to consider a zoning variance for Ursa Major Technologies",
        NEWS,
        PLACE,
      ),
      null,
      "a zoning variance and a tax rebate are two different items even for one company",
    );
  });

  it("does not link unrelated news from the same city and council", () => {
    assert.equal(
      matchAgendaItemText("Longmont police seek driver in Main Street hit-and-run", NEWS, PLACE),
      null,
    );
    assert.equal(
      matchAgendaItemText("Longmont council approves the consent agenda", NEWS, PLACE),
      null,
    );
  });

  it("does not link a different council item that merely shares a topic bucket", () => {
    assert.equal(
      matchAgendaItemText(
        "Agenda preview: Longmont council to consider new parking permit fees downtown on Dec. 15",
        NEWS,
        PLACE,
      ),
      null,
    );
  });

  it("returns null for empty text", () => {
    assert.equal(matchAgendaItemText("", NEWS, PLACE), null);
    assert.equal(matchAgendaItemText(PREVIEW, "   ", PLACE), null);
  });

  it("keys an agenda document by its normalised source identity", () => {
    assert.equal(
      agendaIdentity("https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=1&compileOutputType=1"),
      agendaIdentity("https://SAMPLE.primegov.test/Public/CompiledDocument?meetingTemplateId=1&compileOutputType=1"),
    );
    assert.equal(agendaIdentity("not a url"), null);
  });
});
