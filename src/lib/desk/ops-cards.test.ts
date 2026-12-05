import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { opsCardForHash } from "./ops-cards.ts";

describe("opsCardForHash", () => {
  it("lands /desk/setup's redirect on the Paper setup card (Dec 5 full walk, #6)", () => {
    assert.equal(opsCardForHash("paper-setup"), "paper-setup");
  });

  it("keeps the older bookmarks working", () => {
    assert.equal(opsCardForHash("sections"), "sections");
    assert.equal(opsCardForHash("outlets"), "named-outlets");
    assert.equal(opsCardForHash("youtube-key"), "youtube");
    assert.equal(opsCardForHash("nobody-drew-this"), null);
  });
});
