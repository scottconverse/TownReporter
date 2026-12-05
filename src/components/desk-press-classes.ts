/**
 * The class lists for the desk's press-style controls.
 *
 * Kept in a module with no imports so `node --experimental-strip-types` can
 * load it in a test (the component modules import `@/` aliases and React).
 * `desk-chrome-utils.ts` re-exports these, so every existing `countPress` /
 * `sortPress` import keeps working and the strings have one home.
 */

export const countPress =
  "pressable inline-flex min-h-11 items-center border border-ink px-3 hover:bg-paper-2";
export const sortPress =
  "pressable inline-flex min-h-11 items-center border border-ink px-2 text-left hover:bg-paper-2";
