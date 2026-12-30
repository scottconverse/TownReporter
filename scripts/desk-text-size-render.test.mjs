import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Renders the real DeskShell header (src/components/desk-chrome.tsx) to
// prove the Large/Normal control the readability pass added is actually in the
// header, next to Light/Dark, with real button semantics (aria-pressed, not
// decoration). Since unit BF2 it is drawn as the design's "Aa Large" button
// rather than a <select>; the behavior it toggles is unchanged. Follows the
// same stub-everything-but-React pattern lead-badge-render.test.mjs uses for
// desk-leads.tsx.
//
// DeskShell reads its Large/Normal choice from localStorage inside a
// useEffect, which renderToStaticMarkup (server rendering, no hydration)
// never runs -- so this only proves the control exists and defaults to
// Normal. Whether `.large` actually lands on the wrapping div for a
// *chosen* Large is proven separately below, against the exported pure
// `deskShellClassName` helper DeskShell itself calls to build that class
// list -- this repo's test toolchain has no jsdom to mount a real,
// interactive DOM and click through it.
function moduleUrl(source, fileName, imports = {}) {
  let output = ts.transpileModule(source, {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
  }).outputText;
  for (const [name, url] of Object.entries(imports)) {
    output = output.replaceAll(JSON.stringify(name), JSON.stringify(url));
  }
  return `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`;
}

const REACT_URL = import.meta.resolve("react");

function inlineModule(source) {
  const rewritten = source.replaceAll('"react"', JSON.stringify(REACT_URL));
  return `data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}`;
}

const routerStub = inlineModule(`
  import { createElement } from "react";
  export function Link({ to, children, activeOptions: _activeOptions, ...rest }) {
    return createElement("a", { href: String(to ?? "#"), ...rest }, children);
  }
  export function useMatchRoute() {
    return () => false;
  }
  export function useNavigate() {
    return () => Promise.resolve();
  }
  export function useRouterState() {
    return "/desk/queue";
  }
`);

const reactQueryStub = inlineModule(`
  export function useQuery() { return { data: [], isPending: false, isError: false }; }
  export function useMutation(opts) {
    return { mutate: () => {}, isError: false, isPending: false, error: null };
  }
  export function useQueryClient() {
    return { invalidateQueries: async () => {} };
  }
`);

const paperContextStub = inlineModule(`
  export function usePaper() {
    return { name: "The Longmont Leader", city: "Longmont" };
  }
  export function usePaperDateFormatters() {
    return { formatDate: () => "Wednesday, September 2, 2026" };
  }
`);

const authGatesStub = inlineModule(`
  import { createElement } from "react";
  export function UserButton() {
    return createElement("span", { className: "user-button-stub" });
  }
`);

const authClientStub = inlineModule(`
  export async function signOut() {}
`);

const useCurrentUserStub = inlineModule(`
  export function useCurrentUserState() {
    return { user: null, isPending: false };
  }
`);

const claimStub = inlineModule(`
  export async function leaveEditor() {
    return { ok: true };
  }
`);

const dialogStub = inlineModule(`
  export function NativeDialog(props) { return createElement("dialog", props); } export function DialogScrim(props) { return createElement("button", props); }
  import { createElement } from "react";
  export function Dialog({ open, title, children, primaryLabel, cancelLabel, onPrimary, onClose }) {
    if (!open) return null;
    return createElement(
      "div",
      { className: "dialog-stub", "data-title": String(title ?? "") },
      createElement("div", null, children),
      createElement("button", { type: "button", onClick: onPrimary }, primaryLabel ?? "OK"),
      createElement("button", { type: "button", onClick: onClose }, cancelLabel ?? "Cancel"),
    );
  }
  export function ChoiceCard({ label, note }) {
    return createElement("span", { className: "choice-stub" }, label ?? note ?? "");
  }
`);

/*
  Redesign BN item 1 put the drawn New-story dialog in the shell header, and it
  reaches it through the dialogs barrel (desk-chrome.tsx imports
  `@/components/dialogs`). The header render below never opens it -- it is a
  controlled dialog, shut until a press -- so the stand-in is one that stays
  shut, exactly what the real one draws while closed. desk-chrome.tsx cannot be
  compiled without the specifier resolving, the same reason the phase 0 Dialog
  is stubbed above.
*/
const newStoryStub = inlineModule(`
  import { createElement } from "react";
  export function NewStoryDialog({ open }) {
    if (!open) return null;
    return createElement("div", { className: "new-story-stub" });
  }
`);

/*
  The REAL desk-copy.ts, not a stand-in.

  The shell imports chipLabel, createEditorCopy, editorTitle, openLeads,
  pileForStatus and sentenceCase from it. A hand-written stub went stale the
  moment the shell gained `editorTitle` -- that missing export is what broke
  this file -- so the real module is loaded and its three own imports are
  stubbed, the same way scripts/lead-badge-render.test.mjs stubs them.
*/
const preflightStub = inlineModule(`
  export function looksLikeProviderAuthFailure() { return false; }
  export function providerAuthTarget() { return ""; }
`);
const leadMatchStubForCopy = inlineModule(`
  export function distinguishingOverlap() { return { subjects: 0, names: 0 }; }
  export function explainPairMatch() { return { route: "possible", reason: "", sharedName: null, sharedSubject: null }; }
  export function sharesTightName() { return false; }
`);
const paperModuleStub = inlineModule(`
  export const PAPER = { timezone: "America/Denver" };
  export const TOPICS = [];
  export const formatClockTime = () => "2:10 p.m.";
  export const formatListDateTime = () => "Oct. 8, 2:10 p.m.";
  export const parseUrlList = () => [];
`);
/*
  FC18 gave desk-copy.ts a fourth import, ./sentence-stop.ts, for a scan note
  that must not be cut mid-sentence. It imports nothing itself, so the real
  file is loaded rather than stubbed -- the same treatment desk-copy.ts gets
  above, and the fix for the unresolved-specifier failure this file hit.
*/
const sentenceStopUrl = moduleUrl(
  await readFile(new URL("../src/lib/news/sentence-stop.ts", import.meta.url), "utf8"),
  "sentence-stop.ts",
);
// lead-score.ts (method B, Nov 13 2026): desk-copy.ts and desk-chrome.tsx import it; it has no imports, so the REAL file is loaded.
const leadScoreUrl = moduleUrl(
  await readFile(new URL("../src/lib/news/lead-score.ts", import.meta.url), "utf8"),
  "lead-score.ts",
);
const pageDateUrl = moduleUrl(
  await readFile(new URL("../src/lib/news/page-date.ts", import.meta.url), "utf8"),
  "page-date.ts",
);
const deskCopyUrl = moduleUrl(
  await readFile(new URL("../src/lib/news/desk-copy.ts", import.meta.url), "utf8"),
  "desk-copy.ts",
  {
    "./preflight.ts": preflightStub,
    "./lead-match.ts": leadMatchStubForCopy,
    "../paper.ts": paperModuleStub,
    "./sentence-stop.ts": sentenceStopUrl,
    "./lead-score.ts": leadScoreUrl,
    "./page-date.ts": pageDateUrl,
  },
);

/*
  DeskShell now reads Light/Dark and Normal/Large from AppearanceProvider
  (src/lib/appearance-context.ts) instead of two local read-on-mount effects
  -- same store, applied before the first paint by the head script in
  __root.tsx. This stub answers with the shipped defaults, which is what a
  server render produces: both controls therefore render in their light /
  Normal states below. `.large` still lands on the wrapping div through the
  same pure helper this test asserts against directly.
*/
const appearanceContextStub = inlineModule(`
  export function useAppearance() {
    return {
      appearance: { desk: "light", size: "normal", reader: "light" },
      surface: "light",
      setDesk: () => {},
      refreshReader: () => {},
    };
  }
  export function useHydrated() { return false; }
`);

/*
  FB5: `desk-chrome-utils.ts` reaches for the desk's toast now -- announceToDesk
  draws the visible bar as well as speaking into `#desk-announcer`. Nothing the
  markup below asserts is about toasts, so the module is stubbed shut here the
  same way every other specifier in this file is: what is under test is the
  markup that renders, not what the desk says while it renders it.
*/
const deskToastStub = moduleUrl(
  `export function deskToast() {}
export function deskToastHostMounted() { return false; }`,
  "desk-toast-stub.ts",
);
const deskToasterStub = moduleUrl(
  `export function DeskToaster() { return null; }`,
  "desk-toaster-stub.ts",
);

const deskChromeUtilsUrl = moduleUrl(
  await readFile(new URL("../src/components/desk-chrome-utils.ts", import.meta.url), "utf8"),
  "desk-chrome-utils.ts",
  { "@/components/desk-toast": deskToastStub },
);

/*
  Redesign phase 2a: the job shape, the clock and the m:ss format moved out of
  desk-chrome.tsx into src/components/desk-jobs.ts (react-refresh wants a file
  that exports components to export components only -- desk-chrome.tsx had been
  exporting useNowMs and elapsedLabel besides). Its only bare import is react,
  so the REAL module compiles here and the elapsed format stays single-sourced
  rather than being re-implemented in this stub.
*/
const deskJobsUrl = moduleUrl(
  await readFile(new URL("../src/components/desk-jobs.ts", import.meta.url), "utf8"),
  "desk-jobs.ts",
  { react: import.meta.resolve("react") },
);

/*
  Unit U24: the nav list and the active-item rule moved out of desk-chrome.tsx
  into src/lib/desk-nav.ts, so a test can read them. It imports nothing, so the
  REAL module compiles here and the header this file renders draws the real nav
  rather than a stand-in that would keep passing if the shell stopped using it.
*/
const deskNavUrl = moduleUrl(
  await readFile(new URL("../src/lib/desk-nav.ts", import.meta.url), "utf8"),
  "desk-nav.ts",
);

/*
  desk-chrome.tsx imports the Escape-to-cancel helper from
  src/components/escape-to-cancel.ts. That file imports only react, so the REAL
  module compiles here and the shell runs the code the app ships.
*/
const escapeToCancelUrl = moduleUrl(
  await readFile(new URL("../src/components/escape-to-cancel.ts", import.meta.url), "utf8"),
  "escape-to-cancel.ts",
  { react: REACT_URL },
);

const { DeskShell } = await import(
  moduleUrl(
    await readFile(new URL("../src/components/desk-chrome.tsx", import.meta.url), "utf8"),
    "desk-chrome.tsx",
    {
      "@tanstack/react-router": routerStub,
      "@tanstack/react-query": reactQueryStub,
      "@/components/warning-consent-host": inlineModule("export function WarningConsentHost() { return null; }"),
    "@/components/editor-warning-consent": inlineModule("export function deskWarningConsent() { return {}; }"),
    "@/lib/paper-context-state": paperContextStub,
      "@/lib/auth/gates": authGatesStub,
      "@/lib/auth/client": authClientStub,
      "@/lib/auth/use-current-user": useCurrentUserStub,
      "@/lib/news/claim": claimStub,
      "@/lib/news/desk-copy": deskCopyUrl,
      "lucide-react": import.meta.resolve("lucide-react"),
      "@/lib/news/desk": inlineModule(
        "export async function listLeads() { return []; } export async function listLeadSearchRows() { return []; } export async function listRecentStoryWork() { return []; } export async function listFollowUps() { return []; } export async function countQueueLeads() { return 0; } export async function countDraftsDesk() { return 0; }",
      ),
      "@/lib/news/opinion": inlineModule("export async function listEditorials() { return []; }"),
      /*
        CY item 6 put the Dark Desk and Follow-ups nav counts in the shell, so
        desk-chrome.tsx now imports these two modules. The size test does not
        look at the numbers, only at type; the specifiers still have to resolve.
      */
      "@/lib/news/dark": inlineModule(
        "export async function listInvestigations() { return []; } export async function listWorthALook() { return []; }",
      ),
      "@/lib/news/follow-up-copy": inlineModule(
        "export function isAgentKind() { return false; } export function matchesFollowUpFilter() { return false; }",
      ),
      "@/lib/desk-nav": deskNavUrl,
      "@/components/desk-chrome-utils": deskChromeUtilsUrl,

      "@/components/desk-toaster": deskToasterStub,
      "@/components/escape-to-cancel": escapeToCancelUrl,
      /*
        F06 of the 2026-11-19 walk: the shell's "Give up the desk" question moves
        focus through `useConfirmFocus`. These renders never open it; the
        specifier only has to resolve.
      */
      "@/components/confirm-focus": inlineModule("export function useConfirmFocus() {}"),
      "@/components/desk-jobs": deskJobsUrl,
      /*
        FB1 units 3-4: the shell's Running box and the In-progress strip draw
        the real card from the one job query, so both specifiers have to
        resolve here. Neither is ever rendered by these static renders -- they
        have no job rows -- but the module graph is what has to load.
      */
      "@/components/JobCard": inlineModule(
        "export function DeskJobCard() { return null; } export function JobCard() { return null; }",
      ),
      "@/components/job-card-state": inlineModule(
        "export function useDeskJobs() { return { data: [], isPending: false, isError: false, refetch() {} }; } export function invalidateDeskJobs() {}",
      ),
      /*
        FC13 put the Running box's queued count in the shell, so desk-chrome.tsx
        now names the job vocabulary from @/lib/news/job-progress. Nothing here
        draws a job -- these renders have no rows -- so the stand-in only has
        to exist, the same way the two specifiers above do. The real module
        reaches the database through @/lib/db.ts, which is why it is not loaded.
      */
      "@/lib/news/job-progress": inlineModule(
        "export function runningHeadLabel() { return ''; }",
      ),
      /*
        FC13's follow-up split that label into its own module so the header
        stops pulling the server-bearing graph into the browser bundle, and
        desk-chrome.tsx imports it from there now. The module has no imports,
        so the REAL file is loaded -- the same reasoning as desk-nav.ts above
        -- and the specifier has to resolve for the shell to load at all.
      */
      "@/lib/news/lead-score": leadScoreUrl,
      "@/lib/news/page-date": pageDateUrl,
      "@/lib/news/running-head-label": moduleUrl(
        await readFile(new URL("../src/lib/news/running-head-label.ts", import.meta.url), "utf8"),
        "running-head-label.ts",
      ),
      /*
        A11 (Oct 20 2026) made desk-chrome.tsx read the nav Queue poll
        interval from @/lib/desk/queue-count-refresh. Like running-head-label
        above it has no imports, so the REAL file loads and the specifier has
        to resolve for the shell to load at all.
      */
      "@/lib/desk/queue-count-refresh": moduleUrl(
        await readFile(new URL("../src/lib/desk/queue-count-refresh.ts", import.meta.url), "utf8"),
        "queue-count-refresh.ts",
      ),
      "@/lib/appearance-context": appearanceContextStub,
      "./shortcut-sheet": moduleUrl(
        await readFile(new URL("../src/components/shortcut-sheet.tsx", import.meta.url), "utf8"),
        "shortcut-sheet.tsx",
        {
          "../lib/save-shortcut-label.ts": import.meta.resolve("../src/lib/save-shortcut-label.ts"),
          "./dialog": dialogStub,
          "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
        },
      ),
      "@/components/dialog": dialogStub,
      "@/components/dialogs": newStoryStub,
      react: import.meta.resolve("react"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    },
  )
);

const { deskShellClassName } = await import(deskChromeUtilsUrl);

test("the desk exposes accessible appearance and text size controls alongside every section", () => {
  const html = renderToStaticMarkup(
    createElement(DeskShell, { title: "Queue" }, createElement("p", null, "body")),
  );
  assert.match(html, /aria-label="Dark: switch to dark appearance"/);
  /*
    Unit BF2, defect 9: the footer is drawn as buttons -- "Dark" and "Aa Large"
    side by side -- not a text-size <select>. The Large/Normal behavior is the
    same one the select had; only the control changed.
  */
  assert.match(html, /class="astra-foot-row"/);
  assert.match(html, />Dark</);
  assert.match(html, /aria-label="Aa Large: switch to large text"/);
  assert.match(html, /aria-pressed="false"[^>]*>Aa Large</);
  assert.match(html, /Press \? for keyboard shortcuts/);
  assert.doesNotMatch(html, /<select aria-label="Text size"/);
  for (const route of [
    "/desk",
    "/desk/sources",
    "/desk/scan",
    "/desk/queue",
    "/desk/published",
    "/desk/opinion",
    "/desk/ops",
    "/desk/stats",
    "/desk/dark",
    "/desk/follow-ups",
  ])
    assert.ok(html.includes(`href="${route}"`), route);
  assert.match(html, /id="desk-announcer"[^>]*aria-live="polite"/);
});

test("the Aa control still renders on a forced-night page (Dark Desk), which hides Light/Dark", () => {
  const html = renderToStaticMarkup(
    createElement(DeskShell, { title: "Dark Desk", night: true }, createElement("p", null, "body")),
  );
  assert.doesNotMatch(html, /aria-label="Light or dark"/);
  assert.doesNotMatch(html, /aria-label="Dark: switch to dark appearance"/);
  assert.match(html, /aria-label="Aa Large: switch to large text"/);
});

test("deskShellClassName adds .large only when size is large, independent of theme", () => {
  assert.equal(deskShellClassName({ mode: "light", size: "normal" }), "desk-ltr");
  assert.equal(deskShellClassName({ mode: "light", size: "large" }), "desk-ltr large");
  assert.equal(deskShellClassName({ mode: "dark", size: "large" }), "desk-ltr night large");
  assert.equal(
    deskShellClassName({ night: true, mode: "light", size: "large" }),
    "desk-ltr night large",
  );
});
