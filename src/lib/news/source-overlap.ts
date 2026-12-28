/*
  Which passages of a story repeat a source page word for word.

  A passage counts at eight words in a row or more. Text inside quotation marks
  never counts: a quotation is meant to match.
*/
const RUN = 8;
const MASK = "\u0001";

type Word = { word: string; start: number; end: number };

function words(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)].map((match) => ({
    word: match[0].toLowerCase().replace(/['’]/g, ""),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

const runAt = (list: Word[], at: number) => list.slice(at, at + RUN).map((item) => item.word).join(" ");

export function repeatedPassages(story: string, sources: readonly string[]): { passages: string[]; share: number } {
  const known = new Set<string>();
  for (const source of sources) {
    const list = words(source);
    for (let at = 0; at + RUN <= list.length; at += 1) known.add(runAt(list, at));
  }
  const masked = story.replace(/["“][^"”]*["”]/g, (quote) => MASK.repeat(quote.length));
  const list = words(masked);
  const hit = new Set<number>();
  for (let at = 0; at + RUN <= list.length; at += 1) {
    if (!known.has(runAt(list, at))) continue;
    if (masked.slice(list[at]!.start, list[at + RUN - 1]!.end).includes(MASK)) continue;
    for (let index = at; index < at + RUN; index += 1) hit.add(index);
  }
  const passages: string[] = [];
  let first = -1;
  for (let index = 0; index <= list.length; index += 1) {
    if (hit.has(index)) {
      if (first < 0) first = index;
    } else if (first >= 0) {
      passages.push(story.slice(list[first]!.start, list[index - 1]!.end));
      first = -1;
    }
  }
  return { passages, share: list.length ? hit.size / list.length : 0 };
}

/** A reworded story is used only when its quotations and its numbers are untouched. */
export function keepsQuotesAndNumbers(before: string, after: string): boolean {
  const quotes = (text: string) =>
    [...text.matchAll(/["“]([^"”]*)["”]/g)].map((match) => match[1]!.replace(/[’]/g, "'")).sort().join("|");
  const numbers = (text: string) => [...new Set(text.match(/\d+(?:[.,:]\d+)*/g) ?? [])].sort().join("|");
  return quotes(before) === quotes(after) && numbers(before) === numbers(after);
}
