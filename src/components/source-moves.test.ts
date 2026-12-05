import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import { SourceCountButton } from "./source-count-button.ts";

describe("SourceCountButton (Dec 5 full walk, #9)", () => {
  it("keeps the space between the number and its label", () => {
    const html = renderToStaticMarkup(
      createElement(SourceCountButton, {
        label: "read by the scan",
        count: 357,
        on: false,
        onPress: () => {},
      }),
    );
    // The label is its own element with its own margin: the button is
    // inline-flex, and a whitespace text node between flex items is dropped.
    assert.match(html, /<strong>357<\/strong><span class="ml-1">read by the scan<\/span>/);
    assert.doesNotMatch(html, /357<\/strong> read by the scan/);
  });
});
