/*
  Which passages of a story repeat a source page word for word.

  A passage counts at eight words in a row or more. Text inside quotation marks
  never counts: a quotation is meant to match. Paragraphs are read one at a
  time, so a quotation left open at a paragraph's end cannot shift the pairs in
  the next one.
*/
const RUN = 8;
const MASK = "\u0001";
// A mark straight after a letter or a digit closes a quotation or means inches: it never opens one.
const QUOTE = /(?<![\p{L}\p{N}])["“]([^"”]*)(?:["”]|$)/gu;

type Word = { word: string; start: number; end: number };

function words(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)].map((match) => ({
    word: match[0].toLowerCase().replace(/['’]/g, ""),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

const runAt = (list: Word[], at: number) => list.slice(at, at + RUN).map((item) => item.word).join(" ");

export const paragraphsOf = (text: string): string[] =>
  text.split(/\n+/).map((part) => part.trim()).filter(Boolean);

/** The words inside each pair of quotation marks. */
export const quotationsIn = (text: string): string[] =>
  paragraphsOf(text).flatMap((part) => [...part.matchAll(QUOTE)].map((match) => match[1]!.trim()));

export function repeatedPassages(story: string, sources: readonly string[]): { passages: string[]; share: number } {
  const known = new Set<string>();
  for (const source of sources) {
    const list = words(source);
    for (let at = 0; at + RUN <= list.length; at += 1) known.add(runAt(list, at));
  }
  const passages: string[] = [];
  let total = 0;
  let copied = 0;
  for (const part of paragraphsOf(story)) {
    const masked = part.replace(QUOTE, (quote) => MASK.repeat(quote.length));
    const list = words(masked);
    const hit = new Set<number>();
    for (let at = 0; at + RUN <= list.length; at += 1) {
      if (!known.has(runAt(list, at))) continue;
      if (masked.slice(list[at]!.start, list[at + RUN - 1]!.end).includes(MASK)) continue;
      for (let index = at; index < at + RUN; index += 1) hit.add(index);
    }
    total += list.length;
    copied += hit.size;
    let first = -1;
    for (let index = 0; index <= list.length; index += 1) {
      if (hit.has(index)) {
        if (first < 0) first = index;
      } else if (first >= 0) {
        passages.push(part.slice(list[first]!.start, list[index - 1]!.end));
        first = -1;
      }
    }
  }
  return { passages, share: total ? copied / total : 0 };
}

const FACT_WORDS = /\b(?:hundred|thousand|million|billion|trillion|percent|half|double|triple|two|three|four|five|six|seven|eight|nine|ten|not|no|never|none|nor|neither|without|cannot|\w+n['’]t)\b/gi;

/** Words with a capital letter that do not start a sentence: names, places, months. */
const namesIn = (text: string) =>
  new Set([...text.matchAll(/(?<=[\p{L}\p{N},;:)'’-] )\p{Lu}[\p{L}\p{N}-]*/gu)].map((match) => match[0]));

/**
 * The same quotations, numbers, amounts and "not"s, each as many times as
 * before, and the same names. It refuses good rewordings too: then the copied
 * words stay and the editor is told, which is the safer mistake.
 */
export function keepsFacts(before: string, after: string): boolean {
  const quotes = (text: string) => quotationsIn(text).map((quote) => quote.replace(/’/g, "'")).sort().join("|");
  const numbers = (text: string) => (text.match(/\d+(?:[.,:]\d+)*/g) ?? []).sort().join("|");
  const facts = (text: string) =>
    (text.match(FACT_WORDS) ?? []).map((word) => (/n['’]t$|^cannot$/i.test(word) ? "not" : word.toLowerCase())).sort().join("|");
  const said = (text: string) => new Set(text.match(/[\p{L}\p{N}-]+/gu) ?? []);
  const kept = (from: string, to: string) => [...namesIn(from)].every((name) => said(to).has(name));
  return quotes(before) === quotes(after) && numbers(before) === numbers(after) && facts(before) === facts(after) &&
    kept(before, after) && kept(after, before);
}

/**
 * The story with its copied paragraphs replaced by the reworded ones.
 *
 * The answer is read only between its <story> tags and only when it has the
 * same paragraphs, so a remark around the story can never be printed. A
 * paragraph that copied nothing stays as it was, whatever the answer says.
 */
export function mergeRewording(body: string, answer: string, sources: readonly string[]): string {
  const inside = answer.match(/<story>([\s\S]*)<\/story>/i)?.[1];
  const before = paragraphsOf(body);
  const after = paragraphsOf(inside ?? "");
  if (after.length !== before.length) return body;
  return before.map((old, index) => {
    const next = after[index]!;
    const share = repeatedPassages(old, sources).share;
    if (!share || repeatedPassages(next, sources).share >= share) return old;
    if (next.length < old.length * 0.75 || next.length > old.length * 1.6) return old;
    return keepsFacts(old, next) ? next : old;
  }).join("\n\n");
}
