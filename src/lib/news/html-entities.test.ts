import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeHtmlEntities } from "./html-entities.ts";

describe("decodeHtmlEntities (Dec 5 full walk, #11)", () => {
  it("decodes the entity the wire printed raw", () => {
    assert.equal(decodeHtmlEntities("[email&#160;protected]"), "[email protected]");
  });

  it("decodes named and hex references and keeps unknown text", () => {
    assert.equal(decodeHtmlEntities("Boulder &amp; Weld"), "Boulder & Weld");
    assert.equal(decodeHtmlEntities("Q&#x26;A"), "Q&A");
    assert.equal(decodeHtmlEntities("Keep &unknown; as is"), "Keep &unknown; as is");
  });
});
