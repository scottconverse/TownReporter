import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const route = readFileSync(join(ROOT, "src/routes/desk.setup.tsx"), "utf8");

describe("desk.setup redirect (Dec 5 full walk, #6)", () => {
  it("sends an already-onboarded owner to the Paper setup card, not Today", () => {
    assert.match(
      route,
      /if \(alreadySetUp\)[\s\S]{0,160}?navigate\(\{\s*to:\s*"\/desk\/ops",\s*hash:\s*"paper-setup"\s*\}\)/,
    );
    assert.doesNotMatch(
      route,
      /if \(alreadySetUp\)[\s\S]{0,80}?navigate\(\{\s*to:\s*"\/desk"\s*\}\)/,
    );
  });
});
