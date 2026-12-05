import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLIP_ELLIPSIS, clipAtWord } from "./text-clip.ts";

describe("clipAtWord (Dec 5 full walk, #14)", () => {
  it("leaves text that fits alone", () => {
    assert.equal(clipAtWord("A short finding.", 240), "A short finding.");
  });

  it("cuts on a word boundary instead of inside 'jurisdictions'", () => {
    const text =
      "The budget papers confirm the late-stage fiscal pressure, and the rest cover unrelated jurisdictions in the county.";
    const cut = clipAtWord(text, 60);
    assert.ok(cut.length <= 60, cut);
    assert.ok(cut.endsWith(CLIP_ELLIPSIS), cut);
    const body = cut.slice(0, -CLIP_ELLIPSIS.length);
    assert.ok(text.startsWith(body), cut);
    // The character after the cut in the source is a space, never a letter.
    assert.equal(text[body.length], " ", cut);
  });

  it("never returns more characters than the cap", () => {
    const long = "word ".repeat(200);
    assert.equal(clipAtWord(long, 240).length <= 240, true);
  });
});
