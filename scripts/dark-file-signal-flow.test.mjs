// guards: opening a signal fills the file with the signal's own question and tip, never a model-written one
import assert from "node:assert/strict";
import { test } from "node:test";
import { React, createRoot, h, window, calls, Route } from "./dark-file-model-flow.harness.mjs";

test("a signal opens the file dialog with its own question and tip, ready to open", async () => {
  calls.draft.length = 0;
  globalThis.__darkFlow.fixtures.investigations = [];
  globalThis.__darkFlow.fixtures.investigations = [];
  globalThis.__darkFlow.fixtures["worth-a-look"] = [{
    id: "signal:notice",
    kind: "notice",
    title: "A notice may be missing",
    happened: "The latest listing could not be found.",
    why: "The page may have changed.",
    evidence: "A saved listing link returned no result.",
    source_url: "https://example.test/notices",
    question: "Was a notice removed?",
    seed: "Check the saved notice page for a listing.",
    priority: 1,
  }];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await React.act(async () => root.render(h(Route.component)));
  try {
    const row = container.querySelector(".astra-signal-open");
    assert.ok(row, "the signal should be available in the rail");
    await React.act(async () => row.dispatchEvent(new window.Event("click", { bubbles: true })));
    const dialog = container.querySelector('[role="dialog"]');
    assert.ok(dialog, "choosing a signal should open the Start-a-file dialog");
    /*
      Scott, Dec 4 2026: "Open the file" did nothing for every signal, because
      the hand-over filled only the tip and the dialog refuses until the
      question has eight characters. The signal already owns that question, so
      it travels with the tip; neither is model-written.
    */
    assert.equal(dialog.dataset.question, "Was a notice removed?");
    assert.equal(dialog.dataset.tip, "Check the saved notice page for a listing.");
    assert.equal(dialog.dataset.explanation, "");
    assert.deepEqual(calls.draft, [], "opening a signal should not ask an AI to draft its question");
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});

test("the Dark Desk draws a real 'Open the file' control on every signal", async () => {
  /*
    Dec 5 2026 walk: PR 452's notes promise "Open the file" opens a file with
    its question filled, but no control by that name existed -- the button was
    only the dialog's primary, reachable by pressing the card's body. It is an
    explicit button now, and it does what the notes say.
  */
  globalThis.__darkFlow.fixtures.investigations = [];
  globalThis.__darkFlow.fixtures["worth-a-look"] = [{
    id: "signal:open",
    kind: "notice",
    title: "A notice may be missing",
    happened: "The latest listing could not be found.",
    why: "The page may have changed.",
    evidence: "A saved listing link returned no result.",
    source_url: "https://example.test/notices",
    question: "Was a notice removed?",
    seed: "Check the saved notice page for a listing.",
    priority: 1,
  }];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await React.act(async () => root.render(h(Route.component)));
  try {
    const control = [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Open the file");
    assert.ok(control, "a control named 'Open the file' should exist on the signal");
    await React.act(async () => control.dispatchEvent(new window.Event("click", { bubbles: true })));
    const dialog = container.querySelector('[role="dialog"]');
    assert.ok(dialog, "Open the file should open the file's dialog");
    assert.equal(dialog.dataset.question, "Was a notice removed?");
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});
