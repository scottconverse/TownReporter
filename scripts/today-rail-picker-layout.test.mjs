// guards: Today's right rail clipped its model controls at 1440 and 1280 px
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { doorModule, cleanupDoorModules } from "./model-picker-doors.harness.mjs";

const local = { baseUrl: "http://127.0.0.1:1234/v1", id: "fixture-local-32b" };
const catalog = {
  servers: [{
    kind: "lmstudio",
    baseUrl: local.baseUrl,
    reachable: true,
    status: "running",
    models: [{ id: local.id, loaded: true }],
  }],
  defaultModel: local,
  checkedAt: 1,
};

test("Today's scan model picker stacks, so the label and both selects fit the 340px rail", async () => {
  /*
    Dec 5 2026 walk (w-170-home-final.png), at 1440 and 1280 px: the rail is a
    fixed 340px, but the shared picker's base grid asks for a `minmax(260px,
    420px)` value column beside an `auto` label. The label wrapped to four
    lines, the select was squeezed to ~150px ("Automatic — Recommen…") and the
    Thinking-effort select clipped too. The opt-in `stacked` layout puts the
    label on its own line and the controls across the full width.
  */
  globalThis.screenData = {
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
    sources: [],
    leads: [],
    scans: [],
    "drafts-desk": [],
    "published-desk": [],
    investigations: [],
    "worth-a-look": [],
    memory: [],
    "follow-ups": [],
    "follow-up-findings": [],
    editorials: [],
    "local-model-choice": { override: local, catalog },
    "local-model-catalog": catalog,
    "custom-ai-connections": [],
  };
  try {
    const module = await import(await doorModule("src/routes/desk.index.tsx"));
    const html = renderToStaticMarkup(createElement(module.Route.component));
    const { document } = parseHTML(html);
    const scanPicker = [...document.querySelectorAll('[data-model-picker="shared"]')]
      .find((picker) => /Model for this scan/.test(picker.textContent ?? ""));
    assert.ok(scanPicker, "Today must draw the scan model picker");
    assert.ok(
      scanPicker.classList.contains("stacked"),
      "the rail picker must use the stacked layout, not the auto-value grid",
    );
    assert.match(
      scanPicker.querySelector(".model-picker-label")?.textContent ?? "",
      /Model for this scan/,
    );
  } finally {
    cleanupDoorModules();
  }
});
