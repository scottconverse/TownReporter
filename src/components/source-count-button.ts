import { createElement } from "react";
import { countPress } from "./desk-press-classes.ts";


/**
 * One count in the source strip, e.g. "357 read by the scan".
 *
 * THE LABEL IS ITS OWN ELEMENT ON PURPOSE. `countPress` is `inline-flex`, and a
 * whitespace text node between two flex items is not rendered: the strip read
 * "357read by the scan" (Dec 5 full walk, #9). The label carries its own
 * leading margin so the space survives the flex layout.
 *
 * Written with `createElement` rather than JSX so it can be rendered and
 * asserted by `node --experimental-strip-types` in a `.test.ts` file -- plain
 * Node cannot load a `.tsx` module.
 */
export function SourceCountButton({
  label,
  count,
  on,
  onPress,
}: {
  label: string;
  count: number;
  on: boolean;
  onPress: () => void;
}) {
  return createElement(
    "button",
    {
      type: "button",
      className: countPress + (on ? " font-bold" : ""),
      "aria-pressed": on,
      onClick: onPress,
    },
    createElement("strong", null, count),
    createElement("span", { className: "ml-1" }, label),
  );
}
