/*
  Scott, Dec 4 2026: each row in the Dark Desk's "Signals to review" pile gets a
  quiet Dismiss. This drives the real page in the DOM harness and holds the
  three promises the order makes: the row leaves, the press does NOT open the
  start-a-file dialog, and the toast's Undo brings the row back.
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { React, createRoot, h, window, calls, Route } from "./dark-file-model-flow.harness.mjs";

const SIGNAL = {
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
};

const render = async (root) => React.act(async () => root.render(h(Route.component)));
const click = async (el) => React.act(async () => el.dispatchEvent(new window.Event("click", { bubbles: true })));
const flush = async () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const dismissButton = (container) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Dismiss");

test("Dismiss removes the card without opening the dialog, and Undo brings it back", async () => {
  calls.dismiss.length = 0;
  calls.toasts.length = 0;
  globalThis.__darkFlow.fixtures.investigations = [];
  globalThis.__darkFlow.fixtures["worth-a-look"] = [{ ...SIGNAL }];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await render(root);
  try {
    assert.ok(container.querySelector(".astra-signal-open"), "the signal should be in the rail");
    const dismiss = dismissButton(container);
    assert.ok(dismiss, "a Dismiss button should be drawn on the signal row");

    await click(dismiss);
    await flush();

    assert.ok(!container.querySelector('[role="dialog"]'), "Dismiss must not open the start-a-file dialog");
    assert.deepEqual(calls.dismiss.at(-1), { kind: SIGNAL.kind, id: SIGNAL.id, undo: undefined });

    // The optimistic removal took the card out of the cached list; a re-render
    // draws the pile from that list, so the row is gone.
    await render(root);
    assert.ok(!container.querySelector(".astra-signal-open"), "the dismissed row is still drawn");

    const toast = calls.toasts.at(-1);
    assert.equal(toast.text, "Signal dismissed");
    assert.ok(toast.undo, "the dismissal toast should carry Undo");

    await React.act(async () => { await toast.undo.run(); });
    await flush();
    assert.deepEqual(calls.dismiss.at(-1), { kind: SIGNAL.kind, id: SIGNAL.id, undo: true });

    // Undo put the card back in the cached list at its old place.
    await render(root);
    assert.ok(container.querySelector(".astra-signal-open"), "Undo did not bring the card back");
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});
