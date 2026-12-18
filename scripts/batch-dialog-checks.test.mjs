import test from "node:test";
import assert from "node:assert/strict";
import { checkBatchDialog, newAlertsSince } from "./batch-dialog-checks.mjs";

const HEADLINES = [
  "Council posts water plant notice",
  "Library closes for roof repairs",
  "School board sets budget hearing",
];

test("a good dialog text for 3 leads has no problems", () => {
  const text = [
    "Draft the selected leads",
    "3 selected",
    "Council posts water plant notice",
    "Library closes for roof repairs",
    "School board sets budget hearing",
    "Start 3 stories",
  ].join("\n");
  const problems = checkBatchDialog({
    text,
    headlines: HEADLINES,
    confirmWords: "Start 3 stories",
    expectedCount: 3,
  });
  assert.deepEqual(problems, []);
});

test("the Dec 5 failure text names Start 0 stories", () => {
  const text = [
    "Draft the selected leads",
    "0 selected",
    "Council posts water plant notice is not on the desk any more",
    "Start 0 stories",
  ].join("\n");
  const problems = checkBatchDialog({
    text,
    headlines: HEADLINES,
    confirmWords: "Start 0 stories",
    expectedCount: 3,
  });
  assert.ok(problems.length > 0);
  assert.ok(
    problems.some((p) => /Start 0 stories/.test(p)),
    `expected a problem naming Start 0 stories, got: ${problems.join("; ")}`,
  );
});

test("10 selected / Start 10 stories with expectedCount 10 has no false 0 selected problem", () => {
  const headlines = Array.from({ length: 10 }, (_, i) => `Lead number ${i + 1}`);
  const text = [
    "Draft the selected leads",
    "10 selected",
    ...headlines,
    "Start 10 stories",
  ].join("\n");
  const problems = checkBatchDialog({
    text,
    headlines,
    confirmWords: "Start 10 stories",
    expectedCount: 10,
  });
  assert.deepEqual(problems, []);
});

test("one headline missing is named in the problems", () => {
  const text = [
    "Draft the selected leads",
    "3 selected",
    HEADLINES[0],
    HEADLINES[1],
    "Start 3 stories",
  ].join("\n");
  const problems = checkBatchDialog({
    text,
    headlines: HEADLINES,
    confirmWords: "Start 3 stories",
    expectedCount: 3,
  });
  assert.ok(
    problems.some((p) => p.includes(HEADLINES[2])),
    `expected a problem naming "${HEADLINES[2]}", got: ${problems.join("; ")}`,
  );
});

test("a new alert (not in the before snapshot) fails", () => {
  const fresh = "A selected lead is already drafting with this model. (lead #2194)";
  assert.deepEqual(newAlertsSince([], [fresh]), [fresh]);
});

test("the same old alert already on the dialog does not fail", () => {
  const oldNotice =
    "This draft was saved, but one or more source, evidence, or name checks need review before publication.";
  assert.deepEqual(newAlertsSince([oldNotice], [oldNotice]), []);
});

test("an old alert plus a new one fails on the new alert only", () => {
  const oldNotice =
    "This draft was saved, but one or more source, evidence, or name checks need review before publication.";
  const fresh = "A selected lead is already drafting with this model. (lead #2194)";
  assert.deepEqual(newAlertsSince([oldNotice], [oldNotice, fresh]), [fresh]);
});

test("no alerts before or after passes", () => {
  assert.deepEqual(newAlertsSince([], []), []);
});
