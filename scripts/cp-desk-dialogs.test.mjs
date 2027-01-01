/*
  Unit CP: the two dialogs the desk had built and never mounted, mounted.

  WHAT THIS FILE IS FOR. The unit's subject is a MOUNT, not a dialog: the
  dialogs themselves were finished and tested in unit BK, and they were drawn in
  the reference and reachable nowhere. So the questions here are the ones a
  mount creates and a static read cannot answer:

    - does the press the drawing names actually open the dialog,
    - is the press gated by the same rule the other action-row presses use,
    - and does what the dialog SAVES land in the screen's own box, rather than
      in a sentence the screen has to parse back.

  HOW IT ANSWERS THEM. Two layers, both in this file:

    1. `source()` assertions on the two route files -- cheap, and they pin the
       wiring (the import, the gate, the drawn label, the `onSaved` wiring, the
       `onPaper`-gated inline list) against a later edit that keeps the dialog
       mounted but stops handing it the lead id.
    2. The REAL components, mounted in an in-process DOM: the real
       `editor-dialogs.tsx`, the real `editor-dialog-forms.ts` (so the payload
       the press builds is the payload the desk would get), the real
       `editor-dialog-bodies.ts`, and the real Radix `Dialog`. A press is a
       press: it reaches the React handler and the state update re-renders the
       portaled subtree.

  THE DOM, AND ITS BLIND SPOTS. `linkedom` is already a production dependency
  (the desk parses captured HTML with it) and `react-dom/client` needs the ~20
  globals the shim below installs. Two things are still not real, and are named
  where they are used:

    1. `typeInto` calls the element's own `onChange` with the event shape React
       would hand it, instead of typing. linkedom has no default action, so a
       dispatched keypress would not move a controlled input. The real
       keystroke path is walked in the browser by
       `scripts/cp-desk-dialogs-walk.mjs`.
    2. Every server function is a stub. Which call the dialog makes, and with
       which payload, is what is pinned here; what the desk then does with it is
       the walk's job (a real PGlite, a real row, a real draft) and unit BK's.

  Nothing in this file reaches a model: the add-to flow is pressed in `update`
  mode, which `ADD_TO_MODES` marks `ai: false`, and the headline flow types its
  own line rather than asking for suggestions.
*/
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import * as React from "react";
import ts from "typescript";
import { parseHTML } from "linkedom";
import { moduleUrl as sharedModuleUrl, noJobModelAssignmentUrl } from "./dom-harness.mjs";

/* ------------------------------------------------------------------ the DOM */

const { window, document } = parseHTML(
  "<!doctype html><html><body><div id=root></div></body></html>",
);
try {
  window.location = new URL("http://localhost/");
} catch {
  /* linkedom's location is read-only in some versions; defined below. */
}
if (!window.location)
  Object.defineProperty(window, "location", {
    value: {
      protocol: "http:",
      host: "localhost",
      hostname: "localhost",
      href: "http://localhost/",
      origin: "http://localhost",
      pathname: "/",
      search: "",
      hash: "",
    },
    configurable: true,
  });
globalThis.window = window;
globalThis.document = document;
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
const TAG_INTERFACE = {
  input: "HTMLInputElement",
  textarea: "HTMLTextAreaElement",
  select: "HTMLSelectElement",
  button: "HTMLButtonElement",
  option: "HTMLOptionElement",
  a: "HTMLAnchorElement",
  form: "HTMLFormElement",
  label: "HTMLLabelElement",
  div: "HTMLDivElement",
  p: "HTMLParagraphElement",
  span: "HTMLSpanElement",
};
for (const [tag, name] of Object.entries(TAG_INTERFACE)) {
  globalThis[name] = window[name] || document.createElement(tag).constructor;
}
for (const key of [
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "DocumentFragment",
  "SVGElement",
  "MutationObserver",
  "Text",
  "Comment",
])
  if (window[key]) globalThis[key] = window[key];
globalThis.NodeFilter = window.NodeFilter || {
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
  SHOW_ALL: 0xffffffff,
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
};
globalThis.getComputedStyle = () => ({
  getPropertyValue: () => "",
  overflow: "visible",
  overflowX: "visible",
  overflowY: "visible",
  paddingRight: "0px",
  position: "static",
  display: "block",
});
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = await import("react-dom/client");

/* ------------------------------------------------------- the real components */

/*
  The specifiers a file really imports, read by the TypeScript parser rather
  than by a pattern over the text. Three runs of this file were spent learning
  why: `desk-copy.ts` writes "A brief is the editor…" in a comment,
  `lead-match.ts` writes `, "` in prose, and `notes.ts` writes `from "a
  different one"` inside a sentence -- a text sweep reads all three as import
  specifiers. The parser does not. Type-only declarations are skipped because
  the transpiler elides them, so they need no URL.
*/
function specifiersOf(text, fileName) {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      if (ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file, visit);
  return found;
}

function moduleUrl(text, fileName, imports = {}) {
  const output = ts.transpileModule(text, {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
  }).outputText;
  const resolved = { react: import.meta.resolve("react"), "react-dom": import.meta.resolve("react-dom"), "@/components/use-job-model-assignment": noJobModelAssignmentUrl, ...imports };
  let rewritten = output;
  for (const [name, url] of Object.entries(resolved)) {
    rewritten = rewritten.replaceAll(JSON.stringify(name), JSON.stringify(url));
  }
  const leftover = specifiersOf(text, fileName).filter((specifier) => {
    if (/^(data|file|node):/.test(specifier)) return false;
    return !(specifier in resolved);
  });
  assert.deepEqual(leftover, [], `${fileName} imports a specifier this test does not stub`);
  assert.ok(
    rewritten.includes("data:text/javascript") || !specifiersOf(text, fileName).length,
    `${fileName}: no specifier was rewritten, so the map is not matching the source`,
  );
  return `data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}`;
}
const stub = (body) => `data:text/javascript;base64,${Buffer.from(body).toString("base64")}`;
const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const JSX = { "react/jsx-runtime": import.meta.resolve("react/jsx-runtime") };

/*
  One loader for the real source files, so the graph below reads as the imports
  it is. `at` is the specifier AS THE IMPORTING FILE WRITES IT -- the `.ts`
  extension included, because a `data:` module has no base and
  `moduleUrl` rewrites the literal string it finds in the output.
*/
async function load(path, imports = {}) {
  return moduleUrl(await source(path), path, { ...JSX, ...imports });
}

const inkButtonStub = stub(
  `import{createElement}from${JSON.stringify(import.meta.resolve("react"))};
export function InkButton({children,onClick,disabled,tone="solid",type="button",small=false,ariaLabel}){
const cls="btn"+(tone==="solid"||tone==="invert"||tone==="danger"?" solid":"")+(tone==="danger"||tone==="quiet-danger"?" danger":"")+(tone==="quiet"||tone==="quiet-danger"?" quiet":"")+(small?" small":"");
return createElement("button",{type,onClick,disabled,className:cls,"aria-label":ariaLabel},children);}`,
);

const modelPickerStub = stub(
  `import{createElement}from${JSON.stringify(import.meta.resolve("react"))};
export function ModelPicker({label,value,onChange}){
return createElement("label",null,label||"Model",createElement("select",{value,onChange:(event)=>onChange&&onChange(event.target.value),"aria-label":"Model"},createElement("option",{value},value)));}`,
);

/* The live region. Real behaviour is `desk-chrome-utils.ts`'s, and the dialogs
   call it on every press; a stub that records is enough to keep the module
   graph off the router. */
const announceStubSrc = `
export const spoken = [];
export function announceToDesk(text) { spoken.push(text); }
export function __reset() { spoken.length = 0; }
`;
const announceUrl = stub(announceStubSrc);
const announce = await import(announceUrl);

/*
  The server functions, recorded. `answer` keeps the whole call so a test can
  assert the payload; `__set*` puts a value in the dialog's hands the way a real
  refusal or a real save would.
*/
const actionsStubSrc = `
export const calls = [];
let mode = "ok";
let saved = null;
export function __setMode(next) { mode = next; }
export function __setSaved(next) { saved = next; }
export function __reset() { calls.length = 0; mode = "ok"; saved = null; }
export async function weaveIntoStory({ data }) {
  calls.push({ fn: "weaveIntoStory", data });
  if (mode === "refuse") return { ok: false, error: "the desk refused" };
  if (!data.saveText) {
    return { ok: true, before: "The body as the desk has it.", after: "The body with the material added.", documents: 0, notice: "Nothing saved yet." };
  }
  return { ok: true, after: data.saveText, documents: 0 };
}
export async function chooseHeadline({ data }) {
  calls.push({ fn: "chooseHeadline", data });
  if (mode === "refuse") return { ok: false, error: "the desk refused" };
  return { ok: true, headline: saved ?? data.headline };
}
export const addLead = async () => ({ ok: true });
export const holdLead = async () => ({ ok: true });
export const sourceKillPattern = async () => ({ ok: true });
export const findSources = async () => ({ ok: true });
`;
const actionsUrl = stub(actionsStubSrc);
const actions = await import(actionsUrl);

/* `@/lib/news/desk` opens a database at import time. None of these eight is
   pressed by the two dialogs under test; they are here so the module graph
   resolves. `suggestHeadlines` is named in a comment below where it would be. */
const deskStubSrc = `
export const calls = [];
export const suggestHeadlines = async ({ data }) => {
  calls.push({ fn: "suggestHeadlines", data });
  return { ok: true, options: ["A", "B", "C"], model: "deepseek-v4.1-flash" };
};
export const requestDraftReconciliationFn = async () => ({ ok: true });
export const addLead = async () => ({ ok: true });
export const openDarkInvestigation = async () => ({ ok: true });
export const addSource = async () => ({ ok: true });
export const addSourcesBulk = async () => ({ ok: true });
export const fileLead = async () => ({ ok: true });
export const findPasteDuplicate = async () => ({ ok: true, duplicate: null });
export const listSources = async () => ({ ok: true, sources: [] });
export const saveDraft = async () => ({ ok: true });
export const writeStoryFromInput = async () => ({ ok: true });
`;
const deskUrl = stub(deskStubSrc);

const dialogUrl = await load("src/components/dialog.tsx", {
  "./desk-chrome": inkButtonStub,
  "@radix-ui/react-dialog": import.meta.resolve("@radix-ui/react-dialog"),
});
const { Dialog } = await import(dialogUrl);
assert.ok(Dialog, "the real Dialog must load: every test below mounts it");

/* The real source chain. Leaves first, in the order they are imported. */
const urlGuardUrl = await load("src/lib/news/url-guard.ts");
const killReasonsUrl = await load("src/lib/news/kill-reasons.ts");
const modelCatalogUrl = await load("src/lib/news/model-catalog.ts");
const providerRegistryUrl = await load("src/lib/news/provider-registry.ts", {
  "./model-catalog.ts": modelCatalogUrl,
});
const paperUrl = await load("src/lib/paper.ts");
const preflightUrl = await load("src/lib/news/preflight.ts", {
  "./provider-registry.ts": providerRegistryUrl,
  "./desk-local-model.ts": await load("src/lib/news/desk-local-model.ts"),
});
/* U26b (2026-09-30): lead-match.ts takes the place words for its stoplist as
   a caller's parameter (NewsroomPlace), not from the shipped paper constants
   it used to import. The agenda-preview helpers are pure and load as their own
   real modules; agenda-item-match.ts needs url-guard.ts. */
const leadMatchUrl = await load("src/lib/news/lead-match.ts", {
  "./preflight.ts": preflightUrl,
  "./agenda-preview-label.ts": await load("src/lib/news/agenda-preview-label.ts"),
  "./agenda-item-match.ts": await load("src/lib/news/agenda-item-match.ts", {
    "./url-guard.ts": urlGuardUrl,
  }),
});
const leadScoreUrl = await load("src/lib/news/lead-score.ts");
const pageDateUrl = await load("src/lib/news/page-date.ts");
const deskCopyUrl = await load("src/lib/news/desk-copy.ts", {
  "./preflight.ts": preflightUrl,
  "./lead-match.ts": leadMatchUrl,
  "../paper.ts": paperUrl,
  // FC18 (Oct 13 2026): desk-copy.ts now imports the real sentence-stop helper.
  "./sentence-stop.ts": await load("src/lib/news/sentence-stop.ts"),
  // lead-score.ts (method B, Nov 13 2026): desk-copy.ts and desk-chrome.tsx import it; it has no imports, so the REAL file is loaded.
  "./lead-score.ts": leadScoreUrl,
  "./page-date.ts": pageDateUrl,
});
const sourceLinesUrl = await load("src/lib/news/source-lines.ts", {
  "./url-guard.ts": urlGuardUrl,
  "./desk-copy.ts": deskCopyUrl,
});
const logicUrl = await load("src/lib/news/editor-dialog-logic.ts", {
  "./source-lines.ts": sourceLinesUrl,
  "./url-guard.ts": urlGuardUrl,
  "./kill-reasons.ts": killReasonsUrl,
  "./lead-score.ts": leadScoreUrl,
  "./page-date.ts": pageDateUrl,
  "zod": import.meta.resolve("zod"),
});
const importStoriesUrl = await load("src/lib/news/import-stories.ts", {
  "./desk-copy.ts": deskCopyUrl,
});
const schemaUrl = await load("src/lib/news/schema.ts", {
  "zod": import.meta.resolve("zod"),
  "./lead-score.ts": leadScoreUrl,
  "./page-date.ts": pageDateUrl,
  "../paper.ts": paperUrl,
  "./url-guard.ts": urlGuardUrl,
});
const writeStoryUrl = await load("src/lib/news/write-story.ts", {
  "./schema.ts": schemaUrl,
  "./desk-copy.ts": deskCopyUrl,
});
const notesUrl = await load("src/lib/news/notes.ts", {
  "./write-story.ts": writeStoryUrl,
});
/* dark-place.ts imports nothing, so the real module loads as it is. */
const darkPlaceUrl = await load("src/lib/news/dark-place.ts");
const routineSourceLimitUrl = await load("src/lib/news/routine-notice-source-limit.ts");
const storyAreaUrl = await load("src/lib/story-area.ts", {
  "./news/dark-place.ts": darkPlaceUrl,
  // F01 (live walk 2026-11-19): story-area.ts asks out-of-state.ts whether a
  // story belongs to another state. It imports nothing, so the real file loads.
  "./news/out-of-state.ts": await load("src/lib/news/out-of-state.ts"),
});
const requestInputUrl = await load("src/lib/news/request-input.ts", {
  "zod": import.meta.resolve("zod"),
  "./provider-registry.ts": providerRegistryUrl,
  "./notes.ts": notesUrl,
  "../story-area.ts": storyAreaUrl,
  "./routine-notice-source-limit.ts": routineSourceLimitUrl,
});
const modelChoiceUrl = await load("src/lib/news/model-choice.ts", {
  "./model-catalog.ts": modelCatalogUrl,
  "./provider-registry.ts": providerRegistryUrl,
  "./preflight.ts": preflightUrl,
});
const importReviewUrl = await load("src/lib/news/import-review.ts", {
  "./desk-copy.ts": deskCopyUrl,
  "./import-stories.ts": importStoriesUrl,
});
const pasteOneStoryUrl = await load("src/lib/news/paste-one-story.ts", {
  "./import-stories.ts": importStoriesUrl,
  "./import-review.ts": importReviewUrl,
});
const formsUrl = await load("src/components/dialogs/editor-dialog-forms.ts", {
  "../../lib/news/url-guard.ts": urlGuardUrl,
  "../../lib/news/desk-copy.ts": deskCopyUrl,
  "../../lib/news/model-choice.ts": modelChoiceUrl,
  "../../lib/news/editor-dialog-logic.ts": logicUrl,
  "../../lib/news/kill-reasons.ts": killReasonsUrl,
  "../../lib/news/import-review.ts": importReviewUrl,
  "../../lib/news/paste-one-story.ts": pasteOneStoryUrl,
  "../../lib/news/import-stories.ts": importStoriesUrl,
  "../../lib/news/request-input.ts": requestInputUrl,
});
const bodiesUrl = await load("src/components/dialogs/editor-dialog-bodies.ts", {
  "../../lib/news/editor-dialog-logic.ts": logicUrl,
  "../../lib/news/kill-reasons.ts": killReasonsUrl,
  "../../lib/news/import-review.ts": importReviewUrl,
  "./editor-dialog-forms.ts": formsUrl,
  /* G23-QA-1: Add a lead asks the desk's readiness rule; this fixture has no map. */
  "../../lib/news/provider-registry.ts": stub("export const providerEntry = () => undefined;"),
  "../../lib/news/writer-bar.ts": stub("export const writerUnavailableReason = () => undefined;"),
});
const forms = await import(formsUrl);
assert.equal(
  typeof forms.addToRequest,
  "function",
  "the real forms layer must load: these tests assert the payload it builds",
);

const editorDialogsUrl = await load("src/components/dialogs/editor-dialogs.tsx", {
  "../editor-warning-consent.ts": await sharedModuleUrl("src/components/editor-warning-consent.ts"),
  "../desk-toast.ts": await sharedModuleUrl("src/components/desk-toast.ts"),
  "@tanstack/react-query": import.meta.resolve("@tanstack/react-query"),
  "@/lib/news/desk-copy": deskCopyUrl,
  "@/components/dialog": dialogUrl,
  "@/components/model-picker": modelPickerStub,
  "@/components/first-run-picker-default": stub(
    "export const useFirstRunPickerDefault = () => 'auto';",
  ),
  "@/lib/news/provider-registry": stub("export const defaultModelEffort = () => null;"),
  /* UI1a3: the Hold dialog hands the foot its pending word through this module,
     so the real one is loaded rather than stubbed. */
  "@/lib/news/dialog-press": await load("src/lib/news/dialog-press.ts"),
  "@/components/desk-chrome": inkButtonStub,
  "@/components/desk-chrome-utils": announceUrl,
  "@/lib/news/custom-ai-settings": stub(
    "export const getCustomAiConnectionsFn = async () => ({ ok: true, connections: [] });",
  ),
  "@/lib/news/dark": stub("export const openDarkInvestigation = async () => ({ ok: false, error: 'not here' }); export const listWorthALook = async () => [];"),
  "@/lib/news/desk": deskUrl,
  "@/components/scoped-actions": stub(`export {addLead, requestDraftReconciliationFn, openDarkInvestigation, fileLead, writeStoryFromInput} from ${JSON.stringify(deskUrl)}; export {chooseHeadline, holdLead, findSources} from ${JSON.stringify(actionsUrl)};`),
  "@/lib/news/draft-reconcile-actions": stub(
    "export const requestDraftReconciliationFn = async () => ({ ok: true });",
  ),
  "@/lib/news/editor-dialog-actions": actionsUrl,
  "@/lib/news/editor-dialog-logic": logicUrl,
  "@/lib/news/story-document-api": stub("export const uploadStoryDocument = async () => ({ ok: true, id: 'doc-1' });"),
  "@/lib/news/story-document-text": await load("src/lib/news/story-document-text.ts"),
  "@/lib/use-sections": stub(
    "export function useEditorSections() { return { data: [], isLoading: false, isError: false, error: null, refetch: () => {} }; }",
  ),
  "@/lib/news/url-guard": urlGuardUrl,
  /* G23-QA-1: the Add a lead shell now reads the shared readiness query. */
  "@/lib/news/provider-availability": stub("export const providerAvailability = async () => undefined;"),
  "@/lib/news/provider-availability-key": stub(
    'export const PROVIDER_AVAILABILITY_QUERY_KEY = ["provider-availability"];',
  ),
  "./editor-dialog-bodies": bodiesUrl,
  "./editor-dialog-forms": formsUrl,
});
const { AddToStoryDialog, HeadlineDialog } = await import(editorDialogsUrl);

/* --------------------------------------------------------------- the harness */

const live = [];
test.afterEach(async () => {
  for (const page of live.splice(0)) await page.close();
});

async function mount(element) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(element);
  });
  const page = {
    container,
    async click(node) {
      assert.ok(node, "expected a control to press");
      await React.act(async () => {
        node.dispatchEvent(new window.Event("click", { bubbles: true }));
      });
      await settle();
    },
    /** Blind spot 1: the handler, not a keystroke. */
    async typeInto(node, value) {
      assert.ok(node, "expected a field to type into");
      await React.act(async () => {
        propsOf(node).onChange({ target: { value } });
      });
    },
    async close() {
      await React.act(async () => {
        root.unmount();
      });
      container.remove();
      for (const layer of document.querySelectorAll(".astra-modal-layer")) layer.remove();
    },
  };
  live.push(page);
  return page;
}

async function settle() {
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function propsOf(node) {
  const key = Object.keys(node).find((name) => name.startsWith("__reactProps$"));
  assert.ok(key, "expected React to have attached props to this node");
  return node[key];
}
const buttons = () => [...document.querySelectorAll("button")];
const button = (label) =>
  buttons().find((b) => (b.textContent ?? "").trim().split("\n")[0].trim() === label);
const radio = (label) =>
  buttons().find(
    (b) => b.getAttribute("role") === "radio" && (b.textContent ?? "").startsWith(label),
  );
const lastLayer = () => [...document.querySelectorAll(".astra-modal-layer")].at(-1) ?? document.body;
const field = (selector) => lastLayer().querySelector(`.astra-modal-body ${selector}`);

/* A controlled <textarea>'s painted text, read the way THIS DOM exposes it --
   see `bh2-dialogs.test.mjs`, which measured the four columns. React writes
   `.value` only when it UPDATES a textarea; on mount it sets `defaultValue`. */
const text = (node) => (node.value !== "" ? node.value : (node.defaultValue ?? ""));

test("the add-to dialog reviews before it saves, and hands the screen the saved bytes", async () => {
  actions.__reset();
  announce.__reset();
  const savedBodies = [];
  const notes = [];
  let closed = 0;
  const page = await mount(
    React.createElement(AddToStoryDialog, {
      leadId: 42,
      open: true,
      onClose: () => closed++,
      onDone: (note) => notes.push(note),
      onSaved: (body) => savedBodies.push(body),
    }),
  );
  assert.match(lastLayer().textContent, /Add to this story/);
  assert.equal(button("Add").disabled, true, "nothing pasted cannot be added");

  /* `update` is the no-model mode: "Add as an update at the top", `ai: false`. */
  await page.click(radio("Add as an update at the top"));
  await page.typeInto(field("textarea"), "The council voted on Tuesday.");
  assert.equal(button("Add").disabled, false);

  await page.click(button("Add"));
  const first = actions.calls.filter((c) => c.fn === "weaveIntoStory");
  assert.equal(first.length, 1, "the first press calls the desk once");
  assert.equal(first[0].data.leadId, 42);
  assert.equal(first[0].data.mode, "update");
  assert.equal(first[0].data.material, "The council voted on Tuesday.");
  assert.equal("saveText" in first[0].data, false, "the review press saves nothing");
  assert.equal(savedBodies.length, 0, "nothing lands on the screen before it is saved");
  assert.match(lastLayer().textContent, /After your change/, "the editor is shown what would be saved");
  /* The compare's "Now" side is the desk's `before` -- the story the change
     lands on -- not the paragraph the editor just pasted, which is what it
     used to print under that heading. Both halves are asserted: the material
     belongs on the right-hand side only. */
  assert.match(
    lastLayer().querySelector(".astra-compare-col").textContent,
    /The body as the desk has it\./,
    'the "Now" column shows the story as it is',
  );

  await page.click(button("Add"));
  const both = actions.calls.filter((c) => c.fn === "weaveIntoStory");
  assert.equal(both.length, 2);
  assert.equal(both[1].data.saveText, "The body with the material added.", "the confirm press saves the reviewed text");
  assert.deepEqual(savedBodies, ["The body with the material added."], "the screen gets the saved bytes");
  assert.equal(closed, 1, "a save closes the dialog");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^Saved\. The story is \d+ characters now/);
  assert.ok(announce.spoken.includes(notes[0]), "the answer is spoken through the live region");
  await page.close();
});

test("a refused add-to stays open, keeps the box, and lands nothing", async () => {
  actions.__reset();
  actions.__setMode("refuse");
  const savedBodies = [];
  let closed = 0;
  const page = await mount(
    React.createElement(AddToStoryDialog, {
      leadId: 42,
      open: true,
      onClose: () => closed++,
      onSaved: (body) => savedBodies.push(body),
    }),
  );
  await page.click(radio("Add as an update at the top"));
  await page.typeInto(field("textarea"), "The council voted on Tuesday.");
  await page.click(button("Add"));
  assert.match(lastLayer().textContent, /the desk refused/);
  assert.equal(closed, 0, "a refusal does not close the dialog");
  assert.deepEqual(savedBodies, [], "a refusal lands nothing");
  assert.equal(text(field("textarea")), "The council voted on Tuesday.", "the editor's words stay");
  await page.close();
});

test("the headline dialog saves the line the editor typed, and hands it to the box", async () => {
  actions.__reset();
  const landed = [];
  let closed = 0;
  const page = await mount(
    React.createElement(HeadlineDialog, {
      leadId: 7,
      current: "Council approves the fee rise",
      open: true,
      onClose: () => closed++,
      onDone: () => {},
      onSaved: (headline) => landed.push(headline),
    }),
  );
  assert.match(lastLayer().textContent, /Pick a suggestion, keep yours, or type a new one/);
  assert.equal(button("Use this headline").disabled, false, "keeping the current line is a real press");

  await page.typeInto(field("input"), "Council approves the fee rise, 5-2");
  await page.click(button("Use this headline"));
  const calls = actions.calls.filter((c) => c.fn === "chooseHeadline");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].data, { id: 7, headline: "Council approves the fee rise, 5-2" });
  assert.deepEqual(landed, ["Council approves the fee rise, 5-2"], "the box gets the saved line");
  assert.equal(closed, 1);
  await page.close();
});

test("an empty headline stays disabled while a short headline can request the warning", async () => {
  actions.__reset();
  const page = await mount(
    React.createElement(HeadlineDialog, {
      leadId: 7,
      current: "",
      open: true,
      onClose: () => {},
      onDone: () => {},
    }),
  );
  assert.equal(button("Use this headline").disabled, true, "an empty headline cannot be saved");
  await page.typeInto(field("input"), "Short");
  assert.equal(button("Use this headline").disabled, false, "a short headline can request explicit consent");
  assert.match(lastLayer().textContent, /Write a headline, or pick one of the suggestions\./);
  await page.typeInto(field("input"), "Long enough to print");
  assert.equal(button("Use this headline").disabled, false);
  assert.deepEqual(actions.calls, [], "no call was made while the dialog was refusing");
  await page.close();
});

/*
  Walk H repeat (DHG-3 / H06): the Suggest headlines area has ONE picker for the
  headline job. The story screen keeps the pick and hands it to the dialog; the
  dialog's own row reads and writes that state, so what the row shows is what
  "Suggest 3 more" sends, and a pick made in the dialog is the screen's pick.
*/
const deskCalls = (await import(deskUrl)).calls;
const dialogModelRow = () => lastLayer().querySelector('select[aria-label="Model"]');
/* What the row shows: the value React last gave the <select>. */
const rowShows = () => propsOf(dialogModelRow()).value;

function ScreenWithHeadlineDialog({ initial = "auto", onPick }) {
  const [pick, setPick] = React.useState(initial === "auto" ? null : { model: initial, effort: null });
  return React.createElement(HeadlineDialog, {
    leadId: 7,
    current: "Council approves the fee rise",
    open: true,
    onClose: () => {},
    onDone: () => {},
    defaultModel: "auto",
    model: pick?.model ?? "auto",
    effort: pick ? pick.effort : null,
    modelPicked: pick !== null,
    onModelChange: (model) => {
      onPick?.(model);
      setPick({ model, effort: model === "deepseek-flash" ? "none" : null });
    },
    onEffortChange: (effort) => setPick({ model: pick?.model ?? "auto", effort }),
  });
}

test("DHG-3: the dialog's model row shows the screen's pick and Suggest 3 more sends exactly that", async () => {
  actions.__reset();
  deskCalls.length = 0;
  const page = await mount(React.createElement(ScreenWithHeadlineDialog, { initial: "deepseek-flash" }));
  assert.equal(rowShows(), "deepseek-flash", "the row reads the pick made on the screen");
  await page.click(button("Suggest 3 more"));
  const asked = deskCalls.filter((c) => c.fn === "suggestHeadlines");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].data.modelChoice, "deepseek-flash");
  assert.equal(asked[0].data.modelChoiceExplicit, true, "a pick made on the screen is a real pick");
  await page.close();
});

test("DHG-3: a pick made in the dialog is the screen's pick, and is the model the press sends", async () => {
  actions.__reset();
  deskCalls.length = 0;
  const seen = [];
  const page = await mount(React.createElement(ScreenWithHeadlineDialog, { onPick: (m) => seen.push(m) }));
  await React.act(async () => {
    propsOf(dialogModelRow()).onChange({ target: { value: "deepseek-flash" } });
  });
  assert.deepEqual(seen, ["deepseek-flash"], "the pick reached the screen's own state");
  assert.equal(rowShows(), "deepseek-flash");
  await page.click(button("Suggest 3 more"));
  const asked = deskCalls.filter((c) => c.fn === "suggestHeadlines");
  assert.equal(asked.at(-1).data.modelChoice, "deepseek-flash");
  assert.equal(asked.at(-1).data.modelEffort, "none", "DeepSeek runs with effort none");
  await page.close();
});

test("H06 / DHH-3: after Suggest 3 more the panel says which model ran, and keeps the count words", async () => {
  actions.__reset();
  deskCalls.length = 0;
  const page = await mount(React.createElement(ScreenWithHeadlineDialog, { initial: "deepseek-flash" }));
  await page.click(button("Suggest 3 more"));
  const said = lastLayer().textContent;
  assert.match(said, /Suggested by deepseek-v4\.1-flash\./);
  assert.match(said, /3 suggestions from deepseek-v4\.1-flash\. Pick one, or type your own\./);
  await page.close();
});

/*
  Release H DHI-7: the story screen's "Suggest headlines" press opens this
  dialog, and with no suggestions yet it starts the first round itself, on the
  model the row shows. "Suggest 3 more" stays as the editor's own press.
*/
function StoryWithSuggestHeadlines({ initial = "deepseek-flash" }) {
  const [open, setOpen] = React.useState(false);
  const [pick, setPick] = React.useState({ model: initial, effort: "none" });
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("button", { type: "button", onClick: () => setOpen(true) }, "Suggest headlines"),
    React.createElement(HeadlineDialog, {
      leadId: 7,
      current: "Council approves the fee rise",
      open,
      suggestFirst: true,
      onClose: () => setOpen(false),
      onDone: () => {},
      defaultModel: "auto",
      model: pick.model,
      effort: pick.effort,
      modelPicked: true,
      onModelChange: (model) => setPick({ model, effort: model === "deepseek-flash" ? "none" : null }),
      onEffortChange: (effort) => setPick((current) => ({ ...current, effort })),
    }),
  );
}

test("DHI-7: Suggest headlines opens the panel and starts the first round on the screen's model", async () => {
  actions.__reset();
  deskCalls.length = 0;
  const page = await mount(React.createElement(StoryWithSuggestHeadlines));
  assert.equal(deskCalls.filter((c) => c.fn === "suggestHeadlines").length, 0, "nothing is asked before the press");
  await page.click(button("Suggest headlines"));
  const asked = deskCalls.filter((c) => c.fn === "suggestHeadlines");
  assert.equal(asked.length, 1, "the press starts the first suggestion call without a second press");
  assert.equal(asked[0].data.modelChoice, "deepseek-flash", "the call uses the model the picker shows");
  assert.equal(asked[0].data.modelChoiceExplicit, true, "the screen's pick is a real pick");
  assert.match(lastLayer().textContent, /Suggested by deepseek-v4\.1-flash\./, "the panel reports the model that ran");
  await page.close();
});
