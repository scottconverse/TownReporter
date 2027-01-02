import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPicker, availabilityStub, registry, choiceModule, writerBar } from "./model-picker-render.harness.mjs";

function render(props = {}) {
  /*
    A completed readiness response; unknown readiness is exercised separately.
    D276: Automatic is ready when one rung of its ladder answers, so the map
    names the first rung. Every other choice still reads absent as ready, and
    Gemini's own readiness word stays unset, exactly as the empty map did.
  */
  availabilityStub.__setAvailability({ [registry.automaticLadder()[0]]: true });
  return renderToStaticMarkup(
    createElement(ModelPicker, { value: "auto", onChange() {}, ...props }),
  );
}

test("every Claude choice stays selected and warns before drafting when its CLI is signed out", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const choice of ["claude-fable", "claude-frontier", "claude-sonnet", "claude-haiku"]) for (const ready of [true, false]) {
      availabilityStub.__setAvailability(Object.assign({ [choice]: ready }, { reasons: { [choice]: "Claude is signed out on this server. Sign in once: run claude auth login on the server." } }));
      const html = renderToStaticMarkup(createElement(ModelPicker, { value: choice, onChange() {} }));
      const action = writerBar.writerDraftAction(ready ? undefined : "Claude is signed out on this server. Sign in once: run claude auth login on the server.");
      await page.setContent(html + renderToStaticMarkup(createElement("button", { type: "button" }, action.label)));
      assert.equal(await page.getByRole("button", { name: ready ? "Draft with AI" : "Draft anyway", exact: true }).isEnabled(), true);
      if (!ready) assert.match(action.warning, /If you draft anyway, the desk will use the next ready writing model/);
      const select = page.getByLabel("Writing model", { exact: true });
      await select.selectOption(choice);
      assert.equal(await select.locator("option:checked").isEnabled(), true);
      assert.equal(await select.inputValue(), choice);
      assert.match(await select.locator("option:checked").innerText(), /Claude/);
      if (!ready) {
        assert.match(await select.locator("option:checked").innerText(), /Claude is signed out on this server/);
        assert.match(await page.locator(".model-picker-help").first().innerText(), /Claude is signed out.*Sign in once/);
      }
    }
  } finally {
    availabilityStub.__setAvailability(undefined);
    await browser.close();
  }
});

test("both Gemini Pro options show the shared Connections readiness word", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const cases = [
      {
        availability: { "gemini-flash": true, "gemini-pro": false },
        expected: "Ready",
      },
      {
        availability: {
          "gemini-flash": false,
          "gemini-pro": true,
          reasons: { "gemini-flash": "Gemini program check timed out." },
        },
        expected: "Gemini program check timed out.",
      },
    ];
    for (const entry of cases) {
      availabilityStub.__setAvailability(entry.availability);
      const html = renderToStaticMarkup(createElement(ModelPicker, { value: "gemini-pro", onChange() {} }));
      await page.setContent(html);
      for (const choice of ["gemini-flash", "gemini-pro"]) {
        const line = await page.locator(`option[value="${choice}"]`).innerText();
        assert.ok(line.includes(entry.expected), `${choice} should show ${entry.expected}`);
      }
      assert.equal(writerBar.geminiReadinessWord(entry.availability), entry.expected);
    }
  } finally {
    availabilityStub.__setAvailability(undefined);
    await browser.close();
  }
});

test("the primary local picker names its cloud backend before it is chosen", async () => {
  availabilityStub.__setLocalChoice({ override: { baseUrl: "http://127.0.0.1:11434/v1", id: "deepseek-v4.1-flash:cloud" }, catalog: { servers: [], defaultModel: null } });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(render({ value: "local-model" }));
    // DHE1-11: the Local option is named by the model it will run...
    const text = await page.locator('option[value="local-model"]').innerText();
    assert.equal(text, "Local model (deepseek-v4.1-flash:cloud)");
    // ...and the backend status (cloud, spends credits) prints once beside the picker.
    const status = await page.locator(".model-picker-help").allInnerTexts();
    assert.equal(status.filter((line) => /spends credits/.test(line)).length, 1);
    assert.match(status.join("\n"), /Local model — deepseek-v4\.1-flash:cloud.*cloud.*spends credits/);
    assert.doesNotMatch(text, /on this computer/);
  } finally {
    availabilityStub.__setLocalChoice({ override: null, catalog: { servers: [], defaultModel: null } });
    await browser.close();
  }
});

test("THT-1/2: with nothing stored, Local model shows 'use whatever is loaded', never the cloud default", async () => {
  // The resolver's answer when nothing is stored and nothing is loaded: the
  // preferred CLOUD model as a "default". It must not name the option, fill the
  // exact-model select, or pick the effort list.
  const cloud = { baseUrl: "http://127.0.0.1:11434/v1", id: "deepseek-v4.1-flash:cloud" };
  availabilityStub.__setRole("owner");
  availabilityStub.__setLocalChoice({
    override: cloud,
    storedPick: null,
    source: "default",
    notice: null,
    catalog: { servers: [{ baseUrl: cloud.baseUrl, reachable: true, models: [{ id: cloud.id, cloud: true, loaded: false }] }], defaultModel: cloud, checkedAt: 0 },
  });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(render({ value: "local-model", effort: null, onEffortChange() {} }));
    // Release H: a reachable server with nothing loaded says so; it never names the cloud default.
    assert.equal(await page.locator('option[value="local-model"]').innerText(), "Local model (nothing loaded)");
    const sub = page.locator(".local-model-picker select").first();
    assert.equal(await sub.inputValue(), "* *");
    assert.equal(await sub.locator("option:checked").innerText(), "Use whatever model is loaded (recommended)");
  } finally {
    availabilityStub.__setLocalChoice({ override: null, catalog: { servers: [], defaultModel: null } });
    await browser.close();
  }
});

test("THT-20: the Dark Desk effort select offers each model's own default under Automatic, then the shared list", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    availabilityStub.__setAvailability({});
    const page = await browser.newPage();
    await page.setContent(render({ scope: "dark", value: "auto", effort: null, onEffortChange() {} }));
    const lines = await page.getByLabel("Thinking effort").locator("option").allInnerTexts();
    assert.match(lines[0], /each model's own default/);
    assert.ok(lines.length >= 5, lines.join(" | "));
    const sameAsStory = (await (async () => {
      await page.setContent(render({ scope: "story", value: "auto", effort: null, onEffortChange() {} }));
      return page.getByLabel("Thinking effort").locator("option").allInnerTexts();
    })());
    assert.deepEqual(lines, sameAsStory);
  } finally {
    availabilityStub.__setAvailability(undefined);
    await browser.close();
  }
});

test("an unreadable Gemini key is disclosed before the draft press", () => {
  availabilityStub.__setConnections([{ id: "gemini", name: "Gemini", modelId: "gemini-3.5-flash", enabled: true, readinessError: "The saved API key cannot be decrypted. Re-enter it in Server settings before drafting." }]);
  try {
    const html = render({ value: "custom:gemini" });
    // THV-4: this connection is named "Gemini", not "Gemini (key)", so the
    // option label names the key route and the readiness sentence follows it.
    assert.match(html, /Gemini \(key\) — key can&#x27;t be read\. Fix it in Server -&gt; Connections\./);
    assert.doesNotMatch(html, /\(key\) \(key\)/);
    assert.doesNotMatch(html, /value="custom:gemini"[^>]*disabled=""/);
  } finally { availabilityStub.__setConnections([]); }
});

test("a connection already named \"(key)\" renders the key route exactly once", () => {
  /*
    THV-4 labels the saved-connection option with the key route. An operator who
    already named the connection "Gemini (key)" -- the name readinessFailureMessage
    itself teaches -- must not read "Gemini (key) (key)" in the option, the
    select's title, or the readiness sentence.
  */
  availabilityStub.__setConnections([
    { id: "gemini", name: "Gemini (key)", modelId: "gemini-3.5-flash", enabled: true, readinessError: "The saved API key cannot be decrypted. Re-enter it in Server settings before drafting." },
  ]);
  try {
    const html = render({ value: "custom:gemini" });
    assert.doesNotMatch(html, /\(key\) \(key\)/);
    assert.match(html, /Gemini \(key\) — gemini-3\.5-flash/);
    assert.match(html, /Gemini \(key\) — key can&#x27;t be read\. Fix it in Server -&gt; Connections\./);
    assert.match(html, /value="custom:gemini"[^>]*selected=""/);
  } finally { availabilityStub.__setConnections([]); }
});

test("a pending readiness response says checking before an explicit draft press", () => {
  availabilityStub.__setAvailability(undefined);
  const html = renderToStaticMarkup(createElement(ModelPicker, { value: "claude-haiku", onChange() {} }));
  assert.match(html, /Checking this model&#x27;s readiness on the server/);
});

test("every story picker exposes keyboard-native setup help and real operator links", () => {
  for (const compact of [false, true]) {
    const html = render({ compact });
    assert.match(html, /<details[\s>]/);
    assert.match(html, /<summary[^>]*>Set up a writing model<\/summary>/);
    assert.match(html, /https:\/\/developers.openai.com\/codex\/cli\//);
    assert.match(html, /https:\/\/code.claude.com\/docs\/en\/setup/);
    assert.match(
      html,
      /https:\/\/github.com\/scottconverse\/TownReporter\/blob\/main\/docs\/setup.md/,
    );
    assert.match(html, /computer running TownReporter/);
    assert.match(html, /sign in/);
    assert.match(html, /reload this page/);
  }
});

/*
  Read from the registry, not typed out.

  Until 0.6.2 this test pinned the four labels as literals, which is a second
  place to update when a provider is added -- and a place that can be forgotten
  while still passing, because a hardcoded list agrees with itself. It now
  asserts the SHAPE (Automatic first, then exactly the registry's story
  providers in display order) so adding a local-model entry makes this test
  cover it with nothing here to edit.
*/
test("the Story picker offers Automatic plus exactly the registry's story providers", () => {
  const html = render();
  /*
    D273: one row per model. `codex-balanced` and `codex-frontier` are the same
    model, so the menu draws only the one "Codex Sol 6.2" row; the registry
    entry stays for Automatic's ladder and for stored values.
  */
  const expected = [
    "Automatic",
    ...registry
      .providersFor("story")
      .filter((e) => e.id !== "codex-balanced")
      .map((e) => e.label),
  ];
  const rendered = [...html.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((m) => m[1].split(" — ")[0].trim());
  assert.deepEqual(rendered, expected);
  // Zen and Local Qwen were removed from the picker 2026-09-02 ("it's not
  // working it seems" -- Claude/Codex only for now).
  assert.doesNotMatch(html, /Local Qwen|Zen MiMo/);
});

test("the Dark Desk picker offers the registry's dark providers, and says it digs", () => {
  // 0.6.2: Dark Desk was the one surface with no picker at all. Its label
  // differs from Story's on purpose -- the model there digs, it does not write.
  const html = render({ scope: "dark" });
  // D273: one Codex Sol row, as on every surface.
  const expected = [
    "Automatic",
    ...registry
      .providersFor("dark")
      .filter((e) => e.id !== "codex-balanced")
      .map((e) => e.label),
  ];
  const rendered = [...html.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((m) => m[1].split(" — ")[0].trim());
  assert.deepEqual(rendered, expected);
  assert.match(html, /Digging model/);
  assert.match(html, /unfinished stage moves to the next provider/);
});

test("the Opinion picker offers the registry's opinion providers with one Codex Sol row", () => {
  const html = render({ scope: "opinion" });
  // D273: one row per model; the balanced label is gone from every menu.
  const expected = [
    "Automatic",
    ...registry
      .providersFor("opinion")
      .filter((e) => e.id !== "codex-balanced")
      .map((e) => e.label),
  ];
  const rendered = [...html.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((m) => m[1].split(" — ")[0].trim());
  assert.deepEqual(rendered, expected);
  assert.ok(rendered.includes("Codex Sol 6.2"), "Opinion must offer Codex Sol 6.2");
  assert.equal(rendered.filter((label) => label.startsWith("Codex Sol 6.2")).length, 1, "one Sol row, not two");
  assert.doesNotMatch(html, /Local Qwen|Zen MiMo/);
});

test("Opinion setup help explains its voice prerequisite without advertising Story-only models", () => {
  const html = render({ scope: "opinion" });
  assert.match(html, /TOWNREPORTER_VOICE_FILE/);
  assert.match(html, /outside the repository/);
  assert.match(html, /approved restart procedure/);
  assert.doesNotMatch(html, /Local Qwen|Zen MiMo/);
});

test("disabled picker retains accessible setup help, associated label, and technical-fallback explanation", () => {
  const html = render({ value: "codex-frontier", disabled: true });
  assert.match(html, /<select[^>]* disabled=""/);
  assert.match(html, /Prefers Codex Sol 6\.2 for this run/);
  assert.match(html, /technical failure.*unfinished call.*next ready writing model/);
  assert.match(html, /content refusal stops the run/);
  assert.match(html, /<summary[^>]*>Set up a writing model<\/summary>/);
  const selectId = html.match(/<select[^>]*id="([^"]+)"/)?.[1];
  assert.ok(selectId, "select must have an ID for its explicit label");
  assert.ok(html.includes(`for="${selectId}"`), "visible label must identify the select");
  assert.doesNotMatch(html, /<details[^>]*disabled|<summary[^>]*disabled/);
});

/*
  The stored local-model pick is owner-only on the server (`saveLocalModel`,
  src/lib/news/provider-settings.ts): the address that pick holds is where every
  local-model prompt AND the operator's LLM_API_KEY go. So an editor sees the
  choice -- which model would run -- and one line saying who can change it, and
  the owner keeps the real select.
*/
test("a non-owner sees the local model choice read-only, with the owner-only line", () => {
  availabilityStub.__setAvailability(undefined);
  availabilityStub.__setRole("editor");
  try {
    const html = renderToStaticMarkup(createElement(ModelPicker, { value: "local-model", onChange() {} }));
    assert.match(html, /Only the owner can change model connections\./);
    // The label is still drawn, and the read-only branch names the choice
    // itself (the stub's catalog is empty and no pick is stored).
    assert.match(html, /Local model/);
    assert.match(html, /No local model is chosen for this desk\./);
    // No way to change it: no model list and no Refresh button for an editor.
    assert.doesNotMatch(html, /Choose a model…/);
    assert.doesNotMatch(html, /Use whatever model is loaded/);
    assert.doesNotMatch(html, /model-picker-refresh/);
  } finally {
    availabilityStub.__setRole("owner");
  }
});

test("the owner keeps the local model controls", () => {
  availabilityStub.__setAvailability(undefined);
  const html = renderToStaticMarkup(createElement(ModelPicker, { value: "local-model", onChange() {} }));
  assert.match(html, /model-picker-refresh/);
  assert.doesNotMatch(html, /Only the owner can change model connections\./);
});

/*
  0.6.19: LLM_BASE_URL unset used to mean "Local model" rendered as a plain,
  always-selectable option that could only fail once picked (owner report
  2026-09-05). These pin the fix: an unavailable option is a disabled
  <option> that says so in its own text, and the help line names it too --
  whether or not it is the current selection.
*/
test("an unavailable provider remains selectable with its reason", () => {
  availabilityStub.__setAvailability({ "local-model": false });
  const html = renderToStaticMarkup(createElement(ModelPicker, { value: "local-model", onChange() {} }));
  // DHE1-11: the Local option is named by its model (here none is chosen yet);
  // the backend status prints once beside the picker, not inside the option.
  assert.match(html, /<option[^>]*value="local-model"[^>]*>Local model<\/option>/);
  assert.match(html, /<span class="model-picker-help">Local model — backend not checked yet — TownReporter cannot reach a local model/);
  // The option remains marked; provider help belongs to the selected model.
  assert.match(html, /TownReporter cannot reach a local model\. Start LM Studio/);
  assert.match(html, /then click Refresh\. See docs\/local-models\.md\./);
});

/*
  Unit P item 7: a native select clips its selected option's text at its own
  content box, so an option text longer than the box is a sentence with its
  ending missing on the control that decides what a run spends. Every shipped
  option is asserted against the measured bound, and against the rule that
  shortening the visible line must not lose the sentence -- the full
  `label — detail` stays reachable as the option's `title`
  (see pickerOptionText / pickerOptionTitle in src/lib/news/model-choice.ts).
*/
test("every shipped picker option fits the measured select box and keeps its full line as a title", () => {
  const { PICKER_OPTION_TEXT_MAX, pickerOptionText, pickerOptionTitle } = choiceModule;
  for (const scope of ["story", "scan", "opinion", "dark", "forced"]) {
    for (const option of registry.providersFor(scope)) {
      const text = pickerOptionText({
        value: option.id,
        label: option.label,
        detail: option.detail,
        optionDetail: option.optionDetail,
      });
      assert.ok(
        text.length <= PICKER_OPTION_TEXT_MAX,
        `${scope} option "${text}" is ${text.length} chars, over ${PICKER_OPTION_TEXT_MAX}`,
      );
      // A clause-length detail is not dropped, it moves to the title.
      const title = pickerOptionTitle({
        value: option.id,
        label: option.label,
        detail: option.detail,
        optionDetail: option.optionDetail,
      });
      if (option.detail) assert.ok(title.includes(option.detail), `${scope} title must carry the detail`);
    }
  }
});

test("selecting the unavailable provider replaces the normal help with the specific one", () => {
  availabilityStub.__setAvailability({ "local-model": false });
  const html = renderToStaticMarkup(
    createElement(ModelPicker, { value: "local-model", onChange() {} }),
  );
  assert.match(html, /TownReporter cannot reach a local model\. Start LM Studio/);
  assert.match(html, /then click Refresh\. See docs\/local-models\.md\./);
  assert.doesNotMatch(html, /Uses only Local model for this run; no fallback/);
});

test("every offered provider available leaves no option disabled and no 'not set up' copy", () => {
  const available = Object.fromEntries(registry.PICKER_PROVIDER_IDS.map((id) => [id, true]));
  availabilityStub.__setAvailability(available);
  const html = renderToStaticMarkup(createElement(ModelPicker, { value: "auto", onChange() {} }));
  assert.doesNotMatch(html, /disabled=""/);
  assert.doesNotMatch(html, /not set up/);
});

test("saved API connections supplement rather than replace all built-in picker choices", () => {
  availabilityStub.__setConnections([{ id: "abc", name: "Newsroom LiteLLM", modelId: "my-model", enabled: true }]);
  for (const scope of ["story", "dark", "opinion"]) {
    const html = render({ scope, value: "custom:abc" });
    // `[^>]*` rather than a literal space: 0.6.63 gave every option a `title`
    // (Unit P item 7), which sits between the value and `selected`.
    assert.match(html, /value="custom:abc"[^>]*selected=""/);
    // THV-4: the connection is named "Newsroom LiteLLM" and its own key is
    // what reaches it, so the option says "(key)" -- this is the label an
    // editor needs to tell the key route apart from a built-in model. The
    // value stays `custom:abc` (asserted above).
    assert.match(html, /Newsroom LiteLLM \(key\) — my-model/);
    assert.match(html, /Prefers Newsroom LiteLLM \(key\) \(my-model\) for this run/);
    assert.match(html, /technical failure can move the unfinished call/);
    assert.match(html, /value="auto"/);
    assert.match(html, /value="local-model"/);
    assert.match(html, /value="claude-frontier"/);
  }
  availabilityStub.__setConnections([]);
});

test("disabled and deleted custom picks remain visible without selecting Automatic", () => {
  for (const rows of [[], [{ id: "abc", name: "Disabled API", modelId: "my-model", enabled: false }]]) {
    availabilityStub.__setConnections(rows);
    const html = render({ value: "custom:abc" });
    assert.match(html, /value="custom:abc"[^>]*selected=""/);
    assert.doesNotMatch(html, /value="auto"[^>]*selected=""/);
    assert.match(html, /custom connection is unavailable or has no model/i);
    assert.match(html, /choose another model/i);
  }
  availabilityStub.__setConnections([]);
});

/*
  0.6.63 (Unit Y item 4) took Grok out of every picker; GR-C removed the
  provider and its transport entirely (`grok-oauth` has no registry entry at
  all now, see RETIRED_PROVIDER_IDS in src/lib/news/provider-registry.ts), so
  the retirement is only real if the MENUS show it: no surface's option list
  may offer it, and no rendered option may carry the retired value.
*/
test("no picker surface offers SuperGrok", () => {
  for (const scope of ["story", "scan", "opinion", "dark", "forced"]) {
    const html = render({ scope });
    assert.doesNotMatch(html, /grok/i, `the ${scope} picker must offer no Grok option`);
    assert.doesNotMatch(
      html,
      /value="grok-oauth"/,
      `the ${scope} picker must not carry the retired value`,
    );
  }
});

/*
  A newsroom, a `desk_jobs` row, a draft batch or a page-watch row can still
  hold `grok-oauth` from 0.6.x. The run normalises it to Automatic
  (`storyModelChoice`, src/lib/news/model-choice.ts), so the control has to
  SHOW Automatic -- a select whose value matches no option renders empty --
  and its help has to say why, in the one sentence model-choice.ts owns.
*/
const RETIRED_NOTE =
  "Grok (SuperGrok) has been removed from TownReporter, so this falls back to Automatic. Choose another model on the Models screen.";

function matchesRetiredNote(html) {
  assert.ok(
    html.includes(RETIRED_NOTE),
    `the picker must show the retirement note verbatim; got:\n${html}`,
  );
}

test("a stored SuperGrok choice shows Automatic, explains itself, and offers no Grok back", () => {
  const html = render({ value: "grok-oauth" });
  matchesRetiredNote(html);
  assert.match(html, /value="auto"[^>]*selected=""/, "the control must show Automatic");
  assert.doesNotMatch(html, /value="grok-oauth"/);
  // The note explains the fallback; the surface's own help still says what
  // Automatic will actually do, read from the ladder itself: the story order,
  // and that meeting stories and evidence checks start elsewhere. "Local model"
  // names no model of its own: it runs whatever LM Studio has loaded.
  assert.match(html, /a story draft tries Claude Sonnet 5\.6, Codex Sol 6\.2 \(balanced\), Gemini Neon \(Pro plan\), Gemini Helium \(Pro plan\), DeepSeek v4\.1 Flash 1214, then Local model\. Meeting stories and evidence checks start with DeepSeek v4\.1 Flash 1214\./);
});

test("a stored SuperGrok choice on the forced surface falls back to Automatic", () => {
  const html = render({ scope: "forced", value: "grok-oauth" });
  matchesRetiredNote(html);
  assert.match(html, /value="auto"[^>]*selected=""/);
  assert.doesNotMatch(html, /value="grok-oauth"/);
});

for (const [choice, error, sentence] of [
  ["claude-haiku", "Claude is signed out. Open Claude Code, sign in, then try again.", "Claude is signed out on this server. Sign in once: run claude auth login on the server."],
  ["claude-sonnet", "Claude Code CLI not found. Install it.", "Claude Code is not installed on this server."],
  /*
    THV-4: this connection is named "Custom", not "Custom (key)",
    so the option label (and the sentence built from it) names the key route.
  */
  ["custom:broken", "The saved API key cannot be decrypted.", "Custom (key) — key can't be read. Fix it in Server -> Connections."],
]) test(`${choice}: option and readiness line disclose the server reason`, async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const custom = choice.startsWith("custom:") ? { id: "broken", name: "Custom", enabled: true, modelId: "test", readinessError: error } : null;
  const availability = Object.assign({ [choice]: false }, { reasons: { [choice]: sentence } });
  availabilityStub.__setAvailability(availability);
  availabilityStub.__setConnections(custom ? [custom] : []);
  try {
    const page = await browser.newPage();
    // The picker names a custom connection by its connection name with the key
    // route spelled out (model-picker.tsx, THV-4); the drawer's status line is
    // handed that same name, so both lines say the same words.
    const input = { choice, availability, customConnection: custom, label: custom ? `${custom.name} (key)` : "Claude" };
    const reason = writerBar.writerUnavailableReason?.(input);
    const dot = writerBar.readinessDot(false, { state: "ready", reason: "Story checked." }, reason);
    await page.setContent(renderToStaticMarkup(createElement("div", {},
      createElement(ModelPicker, { value: choice, onChange() {} }),
      createElement("span", { role: "status" }, dot.label))));
    const option = page.getByLabel("Writing model", { exact: true }).locator(`option[value="${choice}"]`);
    assert.ok((await option.innerText()).includes(sentence));
    assert.equal(await option.isEnabled(), true);
    assert.ok((await page.getByRole("status").innerText()).includes(sentence));
    assert.ok((await page.locator(".model-picker-help").first().innerText()).includes(sentence));
  } finally {
    availabilityStub.__setConnections([]);
    availabilityStub.__setAvailability(undefined);
    await browser.close();
  }
});


test("Gemini Pro plan choices remain selectable with their own setup warning", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const choice of ["gemini-flash", "gemini-pro"]) {
      const reason = "The Gemini program is not signed in. Open a terminal on the server and run agy, then sign in with your Google account.";
      availabilityStub.__setAvailability({ "gemini-flash": false, reasons: { "gemini-flash": reason } });
      await page.setContent(renderToStaticMarkup(createElement(ModelPicker, { value: choice, onChange() {} })));
      const select = page.getByLabel("Writing model", { exact: true });
      await select.selectOption(choice);
      assert.equal(await select.inputValue(), choice);
      assert.equal(await select.locator("option:checked").isEnabled(), true);
      assert.match(await select.locator("option:checked").innerText(), /Gemini .*Pro plan/);
      assert.match(await page.locator(".model-picker-help").first().innerText(), /Gemini program is not signed in.*run agy/);
    }
  } finally { availabilityStub.__setAvailability(undefined); await browser.close(); }
});

// FB23 (Oct 11 walk): the narrow Daily scan sidebar clipped the chosen model's
// name. With showSelectedValue the full name is printed under the select.
test("FB23: showSelectedValue prints the full chosen name under the select", () => {
  const html = renderToStaticMarkup(createElement(ModelPicker, { scope: "scan", value: "auto", onChange() {}, showSelectedValue: true }));
  assert.match(html, /Selected: Automatic/);
  const plain = renderToStaticMarkup(createElement(ModelPicker, { scope: "scan", value: "auto", onChange() {} }));
  assert.doesNotMatch(plain, /Selected: /);
});
