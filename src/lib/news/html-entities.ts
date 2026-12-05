/**
 * Decode the HTML entities a page title carries into its stored text.
 *
 * A source title arrives from the page's own `<title>` or from a model that
 * read the page, and both may carry entities literally: the Dec 5 full walk
 * found a wire source named "[email&#160;protected]" (#11). Storing the entity
 * means every surface that prints the name prints the entity, so decode once
 * on the way into the row.
 *
 * Deliberately small and dependency-free: the five XML entities, the common
 * typographic ones a title is likely to contain, and numeric references
 * (decimal and hex). Anything it does not recognise is left exactly as it
 * came, so a title that genuinely contains "&" text is never mangled.
 */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  // A title's nbsp is layout, not a word: print it as an ordinary space.
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** `text` with recognised entities decoded; unknown entities untouched. */
export function decodeHtmlEntities(text: string): string {
  const value = String(text ?? "");
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const hex = body[1]?.toLowerCase() === "x";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      // A numeric nbsp is layout, like its named spelling: print a space.
      if (code === 0xa0) return " ";
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = NAMED[body.toLowerCase()];
    return named ?? whole;
  });
}
