/**
 * Pure checks for the Start-stories step of the scripted release walk.
 *
 * Kept in their own file so the dialog check can be fed fake dialog text
 * without a browser or a server. `checkBatchDialog` returns a list of
 * problems; the walk throws when the list is not empty, so that step is
 * recorded FAIL and the report ends with `START-WALK: FAIL`.
 */

/*
  Words that mean the dialog lost the selection. The live paper on Dec 5 2026
  said "Start 0 stories" with 10 leads picked and "... not on the desk any
  more"; "0 selected" is the dialog's own count line (queue page), and the
  loading line means the check ran before the leads were read.
  The \b keeps "10 selected" and "Start 10 stories" out of the 0 patterns.
*/
const FORBIDDEN = [
  { re: /\b0 selected\b/i, what: "says 0 selected" },
  { re: /\bStart 0 stories?\b/i, what: "says Start 0 stories" },
  { re: /not on the desk any more/i, what: "says a lead is not on the desk any more" },
  { re: /Loading the leads you selected/i, what: "still says it is loading the leads" },
];

export function checkBatchDialog({ text, headlines, confirmWords, expectedCount = 3 }) {
  const problems = [];
  const body = String(text ?? "");
  for (const { re, what } of FORBIDDEN) {
    const m = body.match(re);
    if (m) problems.push(`the dialog ${what} ("${m[0].trim()}")`);
  }
  const countRe = new RegExp(`\\b${expectedCount} selected\\b`);
  if (!countRe.test(body)) problems.push(`the dialog does not say "${expectedCount} selected"`);
  for (const h of headlines) {
    if (!body.includes(h)) problems.push(`the dialog does not list "${h}"`);
  }
  const wanted = `Start ${expectedCount} ${expectedCount === 1 ? "story" : "stories"}`;
  if (confirmWords !== wanted) {
    problems.push(`the confirm button reads "${confirmWords}", not "${wanted}"`);
  }
  return problems;
}
