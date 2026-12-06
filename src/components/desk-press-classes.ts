/**
 * The class lists for the desk's press-style controls.
 *
 * Kept in a module with no imports so `node --experimental-strip-types` can
 * load it in a test (the component modules import `@/` aliases and React), and
 * so the render harnesses' data: module resolution is never asked to follow a
 * second import. `desk-chrome-utils.ts` keeps the same two literals: the render
 * harness inlines only its first import, so that module cannot re-export from
 * here. `desk-press-classes.test.ts` asserts the two copies stay equal.
 */

export const countPress =
  "pressable inline-flex min-h-11 items-center border border-ink px-3 hover:bg-paper-2";
export const sortPress =
  "pressable inline-flex min-h-11 items-center border border-ink px-2 text-left hover:bg-paper-2";
