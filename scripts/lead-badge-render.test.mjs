import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { moduleUrl as sharedModuleUrl, noJobModelAssignmentUrl } from "./dom-harness.mjs";

// Render the real LeadRowView component (src/components/desk-leads.tsx) --
// specifically the "seen again ×N" resurfaced badge added for a killed lead
// the scanner rediscovered (see src/lib/news/lead-match.ts and the
// fileScanLeads loop in src/lib/news/desk.ts). Everything the real component
// imports besides React (router Link, desk-chrome chips/buttons, paper date
// formatting, the model picker, model-choice labels, Notice) is stubbed here
// with a minimal in-memory module, the same pattern model-picker-render.test.mjs
// uses, so this test exercises the real badge markup without a router, a
// paper context provider, or a live server.
function moduleUrl(source, fileName, imports = {}) {
  imports = { "@/components/use-job-model-assignment": noJobModelAssignmentUrl, ...imports };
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

const deskChromeUtils = moduleUrl(
  await readFile(new URL("../src/components/desk-chrome-utils.ts", import.meta.url), "utf8"),
  "desk-chrome-utils.ts",
  { "@/components/desk-toast": deskToastStub },
);
/*
  Redesign phase 2a: the job shape, the clock and the m:ss format moved out of
  desk-chrome.tsx into src/components/desk-jobs.ts (react-refresh wants a file
  that exports components to export components only). Its only bare import is
  react, so the REAL module compiles here.
*/
const deskJobsUrl = moduleUrl(
  await readFile(new URL("../src/components/desk-jobs.ts", import.meta.url), "utf8"),
  "desk-jobs.ts",
  { react: REACT_URL },
);
const { leadOrigin } = await import(deskChromeUtils);

/*
  Unit U24: the nav list and the active-item rule moved out of desk-chrome.tsx
  into src/lib/desk-nav.ts, so a test can read them. It imports nothing, so the
  REAL module compiles here and the shell draws the nav this file asserts on
  rather than a stand-in that would keep passing if the shell stopped using it.
*/
const deskNavUrl = moduleUrl(
  await readFile(new URL("../src/lib/desk-nav.ts", import.meta.url), "utf8"),
  "desk-nav.ts",
);

function inlineModule(source) {
  const rewritten = source.replaceAll('"react"', JSON.stringify(REACT_URL));
  return `data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}`;
}

const reactRouterStub = inlineModule(`
  import { createElement } from "react";
  // Unit AK item 5: params are rendered as a data attribute so a test can tell
  // WHICH lead a link targets -- the compare chip and the "possible duplicate
  // of" link share one route template, so href alone cannot tell them apart.
  export function Link({ to, params, children, ...rest }) {
    return createElement(
      "a",
      { href: String(to ?? "#"), "data-params": JSON.stringify(params ?? null), ...rest },
      children,
    );
  }
`);

const deskChromeStub = inlineModule(`
  import { createElement } from "react";
  // ariaLabel -> aria-label, matching the real InkButton (desk-chrome.tsx):
  // the accessible name of a press is part of what these tests pin, so the
  // stub must carry it through instead of dropping it.
  export function InkButton({ children, onClick, ariaLabel, disabled }) {
    return createElement(
      "button",
      { type: "button", onClick, "aria-label": ariaLabel, disabled: disabled || undefined },
      children,
    );
  }
  export function Score({ v }) {
    return createElement("span", { className: "score" }, String(v));
  }
  /*
    UI1b-6: the real Chip draws chipLabel(s) -- the capital the old
    ".chip { text-transform: uppercase }" rule used to supply -- so the stub
    does too. A stub that rendered the raw status would keep passing while the
    desk shipped "held" instead of "Held".
  */
  export function Chip({ s }) {
    const label = { aside: "set aside", closed: "closed", exhausted: "exhausted" }[s] ?? s;
    return createElement(
      "span",
      { className: "chip st-" + s },
      label.charAt(0).toUpperCase() + label.slice(1),
    );
  }
  export function leadOrigin() {
    return "scan";
  }
  /*
    Redesign phase 2a: LeadRowView now carries an optional More menu (README
    "3. Queue": "More ▾ opens the lead menu"). The stub keeps the real element
    names -- details.more / summary.more-sum / ul.more-menu of button.more-item --
    so a render assertion about the row still describes the markup the desk
    ships. The outside-press and Escape behavior needs a live DOM, and the desk
    e2e scripts are what exercise it; this test only pins the row's shape.

    Unit BF3: an item may carry content instead of a label (the real
    DeskMoreMenu renders it in a li.more-block). Two controls the drawing moved
    into the menu are content items -- "Kill as duplicate", whose accessible
    name names both headlines, and the draft control, which carries its own
    model picker -- so the stub renders content when there is one. Without
    that, the assertions below would be describing this stub rather than the
    row.
  */
  export function DeskMoreMenu({ label = "More", items = [], ariaLabel }) {
    return createElement(
      "details",
      { className: "more" },
      createElement("summary", { className: "btn quiet more-sum", "aria-label": ariaLabel }, label),
      createElement(
        "ul",
        { className: "more-menu" },
        items.map((item) =>
          createElement(
            "li",
            { key: item.label, className: item.content ? "more-block" : undefined },
            item.content
              ? item.content
              : createElement("button", { type: "button", className: "more-item" }, item.label),
          ),
        ),
      ),
    );
  }
`);

const paperStub = inlineModule(`
  export function formatAge() {
    return "2h ago";
  }
  // Unit AK item 5: the Compare view lists each side's source URLs, and it
  // reads them with the paper's own parseUrlList. Kept byte-for-byte in step
  // with src/lib/paper.ts by the drift test below, because a stub that quietly
  // disagreed with the real parser would make every source assertion here a
  // statement about this file instead of about the desk.
  export function parseUrlList(raw) {
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
`);

const paperContextStub = inlineModule(`
  export function usePaperDateFormatters() {
    return { formatShortDate: () => "Sep 3" };
  }
  // FC13/FC18: desk-copy.ts reads usePaper() for the newsroom place words.
  export function usePaper() {
    return { name: "The Paper", city: "Longmont", timezone: "America/Denver" };
  }
`);

const modelPickerStub = inlineModule(`
  import { createElement } from "react";
  export function ModelPicker() {
    return createElement("div", { className: "model-picker-stub" });
  }
`);

const modelChoiceStub = inlineModule(`
  export function modelChoiceLabel() {
    return "Automatic";
  }
`);

/*
  F3b: LeadRowView now asks the server what its picker should open on. This
  test is about the row's MARKUP, not about the seed, and a stub that did
  nothing would leave the row rendering exactly the row these assertions
  describe -- `auto` is what the row already starts on. It is stubbed shut
  rather than left to resolve: `@/` is a bundler alias this harness has no
  loader for, and reaching for it would fail the import with
  ERR_UNSUPPORTED_RESOLVE_REQUEST, not a failed assertion.
*/
const firstRunPickerStub = inlineModule(`
  export function useFirstRunPickerSeed() {}
`);

const statesStub = inlineModule(`
  import { createElement } from "react";
  export function Notice({ children }) {
    return createElement("div", { className: "notice" }, children);
  }
`);

const providerRegistryStub = inlineModule(`
  export function defaultModelEffort() { return null; }
`);

/*
 * Unit AK items 2/4/6/7 (2026-09-26): the row's copy for a "looks already
 * printed" lead and for a lead that came back now comes from the real
 * desk-copy.ts -- printedDuplicateLine, cameBackLabel, killRecordLine and
 * DEVELOPING_LABEL. A stub would let the row and the Queue explainer drift
 * apart, which is the bug class this unit is about, so the real module is
 * loaded with its three own imports stubbed (it reaches preflight.ts,
 * lead-match.ts and paper.ts for other functions this row never calls).
 */
const preflightStub = inlineModule(`
  export function looksLikeProviderAuthFailure() { return false; }
  export function providerAuthTarget() { return ""; }
`);
// U26 (2026-09-30): desk-copy.ts's nearDuplicate() asks lead-match.ts for
// distinguishingOverlap() (it decides the "looks already printed" chip on
// subject words rather than raw title overlap).
//
// B02 (Oct 13 2026) made desk-copy.ts also ask lead-match.ts -- through
// explainPairMatch() and titleEntityOverlap() in duplicateLinkState() -- whether
// a saved "possible duplicate" link still holds, so the row says "Saved link no
// longer matches" instead of "Possible duplicate · compare" when the tightened
// matcher no longer supports the link. The rows below are about the CHIP's
// markup (headline, disposition, comparison link, the <a> target), not about
// the staleness rule, so this stub answers "the pair still matches": the chip
// renders exactly as it did before B02 and the assertion is a statement about
// the row, not about a matcher whose own behavior is pinned in
// src/lib/news/b02-duplicate-subject.test.ts.
const leadMatchStubForCopy = inlineModule(`
  export function distinguishingOverlap() { return { subjects: 0, names: 0 }; }
  export function explainPairMatch() { return { route: "possible", reason: "same subject", sharedName: null, sharedSubject: null }; }
  export function sharesTightName() { return false; }
  export function titleEntityOverlap() { return true; }
`);
// FC18 (Oct 13 2026): desk-copy.ts imports the real, self-contained
// sentence-stop helper; it has no imports, so the REAL file is loaded.
const sentenceStopStub = await readFile(new URL("../src/lib/news/sentence-stop.ts", import.meta.url), "utf8");
const paperModuleStub = inlineModule(`
  export const PAPER = { timezone: "America/Denver" };
  export const TOPICS = [];
  export const formatClockTime = () => "2:10 p.m.";
  export const formatListDateTime = () => "Oct. 8, 2:10 p.m.";
  export const parseUrlList = () => [];
`);
const deskCopy = moduleUrl(
  await readFile(new URL("../src/lib/news/desk-copy.ts", import.meta.url), "utf8"),
  "desk-copy.ts",
  {
    "./preflight.ts": preflightStub,
    "./lead-match.ts": leadMatchStubForCopy,
    "../paper.ts": paperModuleStub,
    "./sentence-stop.ts": moduleUrl(sentenceStopStub, "sentence-stop.ts", {}),
    // lead-score.ts (method B, Nov 13 2026): desk-copy.ts and desk-chrome.tsx import it; it has no imports, so the REAL file is loaded.
    "./lead-score.ts": await sharedModuleUrl("src/lib/news/lead-score.ts"),
    "./page-date.ts": await sharedModuleUrl("src/lib/news/page-date.ts"),
    react: import.meta.resolve("react"),
  },
);
const deskCopyModule = await import(deskCopy);

/*
  Unit UI1a2: `desk-leads.tsx` draws its Delete through the shared piece now.
  `action-button.ts` imports nothing but React at runtime (its one other import
  is `import type`, which the transpile drops), so the REAL module loads here
  rather than a stub -- which means the render below exercises the button that
  actually ships.
*/
const actionButtonUrl = moduleUrl(
  await readFile(new URL("../src/components/action-button.ts", import.meta.url), "utf8"),
  "action-button.ts",
  {
    react: import.meta.resolve("react"),
    "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  },
);

const { LeadRowView, LeadSourceEvidenceCount } = await import(
  moduleUrl(
    await readFile(new URL("../src/components/desk-leads.tsx", import.meta.url), "utf8"),
    "desk-leads.tsx",
    {
      "../lib/news/desk-warning.ts": await sharedModuleUrl("src/lib/news/desk-warning.ts"),
      // G26-HP-1: the real home/list-page check the row now renders.
      "../lib/news/lead-source-page.ts": await sharedModuleUrl("src/lib/news/lead-source-page.ts"),
      // The row's visible four-part score line (Nov 15 2026) comes from the
      // real module, so the wording asserted below is the desk's own.
      "../lib/news/lead-score.ts": await sharedModuleUrl("src/lib/news/lead-score.ts"),
      // F01 (live walk 2026-11-19): the row's out-of-state warning and the
      // Nearby towns it exempts come from the real modules too.
      "../lib/news/out-of-state.ts": await sharedModuleUrl("src/lib/news/out-of-state.ts"),
      "../lib/story-area.ts": await sharedModuleUrl("src/lib/story-area.ts"),
      "../lib/news/dark-place.ts": await sharedModuleUrl("src/lib/news/dark-place.ts"),
      "@tanstack/react-router": reactRouterStub,
      "@/components/desk-chrome": deskChromeStub,
      "@/components/desk-chrome-utils": deskChromeUtils,
      "@/components/desk-triage": await sharedModuleUrl("src/components/desk-triage.ts"),
      "@/components/action-button": actionButtonUrl,

      "@/components/desk-toaster": deskToasterStub,
      "@/lib/paper": paperStub,
      "@/lib/paper-context": paperContextStub,
      "@/lib/paper-context-state": paperContextStub,
      "@/components/model-picker": modelPickerStub,
      "@/components/first-run-picker-default": firstRunPickerStub,
      "@/lib/news/model-choice": modelChoiceStub,
      "@/lib/news/provider-registry": providerRegistryStub,
      "@/lib/news/page-date": await sharedModuleUrl("src/lib/news/page-date.ts"),
      "@/lib/news/desk-copy": deskCopy,
      "@/components/states": statesStub,
      react: import.meta.resolve("react"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    },
  )
);

function baseLead(overrides = {}) {
  return {
    id: 1,
    headline: "Longmont council has two closed-door executive sessions on the books",
    why: "Because it does",
    topic: "council",
    status: "killed",
    source_urls: "[]",
    evidence: null,
    newsworthiness: 8,
    created_at: new Date().toISOString(),
    resurfaced_count: 0,
    last_resurfaced_at: null,
    possible_duplicate_of: null,
    ...overrides,
  };
}

test("W467-3 Queue row: an old procedural meeting headline shows the meeting name alone", () => {
  const headline =
    "Historic Preservation Commission - December 3, 2026: item 7 Public Hearing (2026-11-30)";
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", headline }) }),
  );
  assert.match(html, /Historic Preservation Commission - December 3, 2026/);
  assert.doesNotMatch(html, /Public Hearing|item 7|2026-11-30/);
});

test("W467-3 Queue row: an ordinary lead headline keeps its previous rendering", () => {
  const headline = "Council votes on the 2027 budget Tuesday";
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", headline }) }),
  );
  assert.match(html, /Council votes on the 2027 budget Tuesday/);
});

test("a lead with resurfaced_count > 0 shows the came-back badge with its count and date, in the lead-flags badge rail (not the muted meta line)", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ resurfaced_count: 3, last_resurfaced_at: "2026-09-03T12:00:00.000Z" }),
    }),
  );
  // Unit AK item 7: the count is the same fact, in words. "seen again ×3" was
  // shorthand an editor had to decode; the row says "Came back 3 times".
  assert.match(html, /Came back 3 times/);
  assert.doesNotMatch(html, /seen again/);
  assert.match(html, /Sep 3/);
  assert.match(html, /class="chip seen-again"/);
  // The badge lives in the same "lead-flags" rail as the KILLED/PRINTED
  // chips, not the muted "meta" line -- it must be a real bordered pill an
  // editor notices, not bookkeeping text scrolled past. Assert ordering:
  // the status chip (lead-flags opens with it) comes before seen-again,
  // and the meta line's "seen again" text is gone from that <p>.
  const flagsIdx = html.indexOf('class="lead-flags"');
  const statusChipIdx = html.indexOf('class="chip st-killed"');
  const seenAgainIdx = html.indexOf('class="chip seen-again"');
  assert.ok(flagsIdx >= 0 && flagsIdx < statusChipIdx && statusChipIdx < seenAgainIdx);
  const metaIdx = html.indexOf('class="meta"');
  assert.ok(
    metaIdx >= 0 && metaIdx < flagsIdx,
    "meta line should render before the lead-flags rail",
  );
});

// guards: Today and Queue could call attached sources opened before anyone reads them
test("Today and Queue label unread source links as attached", () => {
  const row = (notes_json) => renderToStaticMarkup(createElement(LeadRowView, { lead: baseLead({
    status: "new", source_urls: JSON.stringify(["https://city.test/one", "https://city.test/two"]), notes_json,
  }) }));
  const unread = row(null);
  assert.match(unread, />2 attached</);
  assert.doesNotMatch(unread, />2 opened</);
  assert.match(renderToStaticMarkup(createElement(LeadSourceEvidenceCount, {
    sourceUrls: JSON.stringify(["https://city.test/one", "https://city.test/two"]), notesJson: null,
  })), />2 attached</);
  assert.match(row(JSON.stringify({ opened: [{ url: "https://city.test/one" }] })), />1 opened · 1 attached</);
  assert.equal(deskCopyModule.pullFailureCopy("Permission was withdrawn", "https://longmontcolorado.gov/story"),
    "Could not save the Pull result because access to this story changed. Reload the story to check.");
  assert.equal(deskCopyModule.pullFailureCopy("The desk could not confirm the saved request", "https://longmontcolorado.gov/story"),
    "The desk could not confirm that the Pull result was saved. Reload the story to check before trying again.");
});

test("a lead with four score parts prints them under its headline; one without parts prints no line", () => {
  const parts = {
    immediacy: 3,
    impact: 4,
    conflict: 1,
    novelty: 3,
    reasons: { immediacy: "The vote is Tuesday.", impact: "", conflict: "", novelty: "" },
  };
  const withParts = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", score_parts: parts }) }),
  );
  assert.match(withParts, /Immediacy 3 · Impact 4 · Conflict 1 · Novelty 3/);
  const withoutParts = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", score_parts: null }) }),
  );
  assert.doesNotMatch(withoutParts, /Immediacy \d/);
});

test("a lead with resurfaced_count of 0 shows no came-back badge", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ resurfaced_count: 0, last_resurfaced_at: null }),
    }),
  );
  assert.doesNotMatch(html, /Came back/);
});

test("an open (non-killed) lead with a resurfaced stamp still shows the badge", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        status: "new",
        resurfaced_count: 1,
        last_resurfaced_at: "2026-09-01T00:00:00.000Z",
      }),
    }),
  );
  assert.match(html, /Came back 1 time/);
});

// QA-1 round 3: matchStrength's "possible" tier files the new lead linked to
// the existing one it resembles (possible_duplicate_of) instead of silently
// discarding or merging it -- this chip is the editor's only way to see that
// link without opening the lead. See lib/news/lead-match.ts's matchStrength
// and lib/news/lead-filing.ts's fileScanLeads.
test("a NEW lead with an available possible duplicate shows its prior headline, disposition, and comparison link", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        status: "new",
        possible_duplicate_of: 42,
        possible_duplicate: {
          id: 42,
          headline: "Earlier council executive-session lead",
          status: "killed",
        },
      }),
    }),
  );
  assert.match(html, /Possible duplicate of/);
  assert.match(html, /Earlier council executive-session lead/);
  assert.match(html, /· killed/);
  assert.match(html, /Possible duplicate · compare/);
  const chipIdx = html.indexOf("chip maybe-same");
  assert.ok(chipIdx >= 0, "expected a chip with the maybe-same class");
  // It must be a real link an editor can click through to the other lead,
  // not inert text -- assert the anchor and its target are both present.
  const tagStart = html.lastIndexOf("<a", chipIdx);
  assert.ok(tagStart >= 0, "the maybe-same chip should render as an <a> link");
  const tagEnd = html.indexOf(">", chipIdx);
  const openingTag = html.slice(tagStart, tagEnd + 1);
  assert.match(openingTag, /href="\/desk\/story\/\$leadId"/);
});

test("an unavailable possible duplicate never leaks a removed headline or turns into a comparison link", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", possible_duplicate_of: 42 }) }),
  );
  assert.match(html, /earlier lead is unavailable/i);
  assert.match(html, /Possible duplicate · unavailable/);
  assert.doesNotMatch(html, /href="\/desk\/story\/\$leadId"[^>]*>Possible duplicate · unavailable/);
});

test("a lead with no possible_duplicate_of shows no possible-duplicate chip", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ possible_duplicate_of: null }) }),
  );
  assert.doesNotMatch(html, /Possible duplicate/);
  assert.doesNotMatch(html, /maybe-same/);
});

// Unit P item 1: a General Scan can name no section this newsroom files
// under, and the leads.topic column still needs a value -- schema.ts falls
// back to the first allowed key and records the fallback in topic_unchosen.
// That fallback is not a decision. On the Queue the row must say so, in the
// badge rail an editor actually reads, so nobody writes or publishes on a
// section the model never picked (see lib/news/schema.ts's parseScanResult,
// migrations/0087_lead_topic_unchosen.sql).
test("a lead filed under a section the scan never chose says so on the Queue row", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "new", topic_unchosen: true }),
    }),
  );
  assert.match(html, /Section not chosen — pick one/);
  assert.match(html, /class="chip topic-unchosen"/);
  // Same rail as the status chip, after the meta line: a dashed pill an editor
  // notices, not bookkeeping text scrolled past.
  const metaIdx = html.indexOf('class="meta"');
  const flagsIdx = html.indexOf('class="lead-flags"');
  const chipIdx = html.indexOf('class="chip topic-unchosen"');
  assert.ok(
    metaIdx >= 0 && metaIdx < flagsIdx && flagsIdx < chipIdx,
    "the not-chosen notice belongs in the lead-flags rail, after the meta line",
  );
});

test("a lead whose section the scan did choose shows no not-chosen notice", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new", topic_unchosen: false }) }),
  );
  assert.doesNotMatch(html, /Section not chosen/);
  assert.doesNotMatch(html, /topic-unchosen/);
});

test("batch selection is separated from the headline and writing keeps its primary action visible", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "new" }),
      onBatchSelect() {},
      onDraft() {},
    }),
  );
  assert.match(html, /Include in batch draft/);
  assert.match(html, /aria-label="Include Longmont council[^"]+ in the batch draft"/);
  assert.ok(
    html.indexOf('class="hl-link"') < html.indexOf('type="checkbox"'),
    "the batch checkbox should follow the headline instead of touching or preceding it",
  );
  const draftIndex = html.indexOf(">Draft with AI</button>");
  const detailsIndex = html.indexOf("<details>");
  assert.ok(draftIndex >= 0, "the primary Draft with AI action should remain visible");
  assert.ok(detailsIndex > draftIndex, "only model configuration should be inside the disclosure");
  assert.match(html, /<summary class="meta">Model: Automatic · change<\/summary>/);
  assert.ok(
    html.indexOf('class="model-picker-stub"') > detailsIndex,
    "the model picker should remain available inside the disclosure",
  );
});

test("a held possible duplicate keeps the held-review prefix and names the actual prior disposition", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        status: "held",
        possible_duplicate_of: 42,
        possible_duplicate: {
          id: 42,
          headline: "Earlier council executive-session lead",
          status: "killed",
        },
      }),
      onDraft() {},
    }),
  );
  assert.match(html, /Held for review —/);
  assert.match(html, /Earlier council executive-session lead/);
  assert.match(html, /· killed/);
});

// The "≈ PRINTED" chip used to say only a date on hover -- an editor could
// not judge a duplicate without opening the lead and guessing. nearDuplicate
// (desk-copy.ts) now carries the matched published story's headline, and the
// chip row must name it and link to the real published story so it's
// judgeable in one click (see PrintedDup in src/lib/news/desk-copy.ts).
// Unit AK item 4 (2026-09-26): the owner's complaint opened this unit -- a
// lead stayed NEW behind a badge reading "≈ PRINTED", which named no story and
// offered no press. The chip now says "Looks already printed: <headline>" and
// links the published piece it means, and the row carries a one-press "Kill as
// duplicate" that records why.
test('a lead with a printed-duplicate match says "Looks already printed: <headline>" and links the piece', () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "new" }),
      dup: {
        slug: "bohn-farm-rezoning",
        publishedAt: "2026-08-19T12:00:00Z",
        note: "Bohn Farm rezoning heads to planning board with staff blessing",
        headline: "Bohn Farm rezoning heads to planning board with staff blessing",
      },
    }),
  );
  assert.match(html, /class="chip dup"/);
  assert.match(
    html,
    /Looks already printed: Bohn Farm rezoning heads to planning board with staff blessing/,
  );
  assert.doesNotMatch(html, /≈ printed/, "the badge that said nothing must be gone");
  // The matched headline must appear as real, readable text near the chip...
  assert.match(html, /Bohn Farm rezoning heads to planning board with staff blessing/);
  assert.match(html, /published/);
  // ...and the chip itself must be a real link to the published story, not
  // color-only text with a date on hover.
  const chipIdx = html.indexOf('class="chip dup"');
  const tagStart = html.lastIndexOf("<a", chipIdx);
  assert.ok(tagStart >= 0, "the printed chip should render as an <a> link");
  const tagEnd = html.indexOf(">", chipIdx);
  const openingTag = html.slice(tagStart, tagEnd + 1);
  assert.match(openingTag, /href="\/articles\/\$slug"/);
});

test("a lead with no dup shows no printed chip and no matched-story line", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, { lead: baseLead({ status: "new" }), dup: null }),
  );
  assert.doesNotMatch(html, /chip dup/);
  assert.doesNotMatch(html, /matches:/);
});

test("a printed-duplicate match offers one press that kills it as a duplicate, with an accessible name", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "new" }),
      dup: {
        slug: "bohn-farm-rezoning",
        publishedAt: "2026-08-19T12:00:00Z",
        note: "Bohn Farm rezoning heads to planning board with staff blessing",
        headline: "Bohn Farm rezoning heads to planning board with staff blessing",
      },
      onKillAsDuplicate: async () => {},
    }),
  );
  assert.match(html, />Kill as duplicate</);
  assert.match(
    html,
    /aria-label="Kill Longmont council has two closed-door executive sessions on the books as a duplicate of Bohn Farm rezoning heads to planning board with staff blessing"/,
  );
});

test("a killed lead shows no kill-as-duplicate press, and a lead with no match shows none either", () => {
  const dup = {
    slug: "bohn-farm-rezoning",
    publishedAt: "2026-08-19T12:00:00Z",
    note: "Bohn Farm rezoning heads to planning board with staff blessing",
    headline: "Bohn Farm rezoning heads to planning board with staff blessing",
  };
  const killed = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "killed" }),
      dup,
      onKillAsDuplicate: async () => {},
    }),
  );
  assert.doesNotMatch(killed, /Kill as duplicate/, "a killed lead cannot be killed again");
  const unmatched = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "new" }),
      dup: null,
      onKillAsDuplicate: async () => {},
    }),
  );
  assert.doesNotMatch(unmatched, /Kill as duplicate/);
});

// Unit AK item 2's UI half: a finding filed HELD against a KILLED lead because
// it carries facts the killed lead did not have (dup_kind === "developing").
// The row has to say that in plain words, name the lead it is linked to, and
// carry the old kill reason so the editor judging it does not have to open the
// other lead to find out what was killed and why.
test("a developing finding says so in words, links the killed lead, and carries the old kill reason", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        status: "held",
        dup_kind: "developing",
        possible_duplicate_of: 42,
        possible_duplicate: {
          id: 42,
          headline: "Police investigate a fight reported in northwest Longmont",
          status: "killed",
          killed_at: new Date(2026, 8, 22, 12, 0).toISOString(),
          kill_reason: "Duplicate of Council OKs the budget",
        },
      }),
    }),
  );
  assert.match(html, /Developing: new facts on a story you killed/);
  assert.match(html, /new facts against/);
  assert.match(html, /Police investigate a fight reported in northwest Longmont/);
  assert.match(html, /Killed Sep 22, 2026 — Duplicate of Council OKs the budget/);
  assert.match(html, /New facts · compare/);
  // The old "possible duplicate" wording would be a lie about this row: it is
  // not a maybe-same, it is a story that came back with more to it.
  assert.doesNotMatch(html, /Possible duplicate/);
  assert.doesNotMatch(html, /Held for review —/);
});

test("a held possible duplicate that is not a development keeps the held-review prefix", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        status: "held",
        dup_kind: "possible",
        possible_duplicate_of: 42,
        possible_duplicate: {
          id: 42,
          headline: "Earlier council executive-session lead",
          status: "killed",
        },
      }),
    }),
  );
  assert.match(html, /Held for review —/);
  assert.match(html, /possible duplicate of/);
  assert.match(html, /Possible duplicate · compare/);
  assert.doesNotMatch(html, /Developing:/);
});

// Unit AK item 5: the compare chip must open THIS lead's page -- the page that
// has both sides of the pair loaded -- not the other lead's page, which is
// where the old chip went and why it landed an editor on a page that said
// "This lead was killed. Nothing to draft."
test("the compare chip opens this lead's own page, where both sides are loaded", () => {
  const html = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({
        id: 77,
        status: "held",
        possible_duplicate_of: 42,
        possible_duplicate: { id: 42, headline: "Earlier council executive-session lead", status: "killed" },
      }),
    }),
  );
  const chipIdx = html.indexOf("chip maybe-same");
  const tagStart = html.lastIndexOf("<a", chipIdx);
  const openingTag = html.slice(tagStart, html.indexOf(">", chipIdx) + 1);
  assert.match(openingTag, /href="\/desk\/story\/\$leadId"/);
  // lead 77 is this row; 42 is the prior lead the row is linked to. The chip
  // must point at 77.
  assert.match(openingTag, /data-params="\{&quot;leadId&quot;:&quot;77&quot;\}"/);
  assert.match(html, /Possible duplicate · compare/);
  // And the "possible duplicate of <headline>" sentence still points at the
  // other lead, so an editor can open either one.
  const contextIdx = html.indexOf("possible duplicate of");
  const contextTagStart = html.lastIndexOf("<a", contextIdx);
  const contextTag = html.slice(contextTagStart, html.indexOf(">", contextIdx) + 1);
  assert.match(contextTag, /data-params="\{&quot;leadId&quot;:&quot;42&quot;\}"/);
});

// Owner audit, 2026-09-05: "held", "aside", "closed" and "exhausted" used to
// collapse onto the same "set aside" label (or, for "held", no dedicated
// label at all) -- an editor could not tell a lead that is coming back
// (held) from one that is done (aside/closed/exhausted) without opening it.
// This exercises the REAL Chip() component from desk-chrome.tsx (the
// LeadRowView tests above stub Chip away, since they're testing the row
// around it), so it needs its own module stubs for desk-chrome.tsx's other
// imports -- none of which Chip touches, but the module can't load without
// them resolving to something.
const reactRouterStubForChrome = inlineModule(`
  import { createElement } from "react";
  export function Link({ to, children, ...rest }) {
    return createElement("a", { href: String(to ?? "#"), ...rest }, children);
  }
  export function useMatchRoute() { return () => false; }
  export function useNavigate() { return () => {}; }
  export function useRouterState() { return "/"; }
`);
const reactQueryStub = inlineModule(`
  export function useQuery() { return { data: [] }; }
  export function useMutation() { return { mutate() {}, isPending: false, isError: false }; }
  export function useQueryClient() { return { invalidateQueries: async () => {} }; }
`);
const paperContextStubForChrome = inlineModule(`
  export function usePaper() { return { name: "The Paper", city: "Longmont" }; }
  export function usePaperDateFormatters() { return { formatDate: () => "" }; }
`);
const authGatesStub = inlineModule(`
  import { createElement } from "react";
  export function UserButton() { return createElement("span"); }
`);
const authClientStub = inlineModule(`
  export async function signOut() {}
`);
const currentUserStub = inlineModule(`
  export function useCurrentUserState() { return { user: null, isPending: false }; }
`);
const claimStub = inlineModule(`
  export async function leaveEditor() { return { ok: true }; }
`);
// Chip() does not touch the appearance context, but desk-chrome.tsx imports it
// (Light/Dark and Normal/Large moved there -- src/lib/appearance-context.ts),
// so the module cannot load without it resolving.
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

const { Chip } = await import(
  moduleUrl(
    await readFile(new URL("../src/components/desk-chrome.tsx", import.meta.url), "utf8"),
    "desk-chrome.tsx",
    {
      "@tanstack/react-router": reactRouterStubForChrome,
      "@tanstack/react-query": reactQueryStub,
      "@/lib/paper-context": paperContextStubForChrome,
      "@/lib/paper-context-state": paperContextStubForChrome,
      "@/lib/auth/gates": authGatesStub,
      "@/lib/auth/client": authClientStub,
      "@/lib/auth/use-current-user": currentUserStub,
      "@/lib/news/claim": claimStub,
      /*
        The REAL desk-copy.ts (loaded above), not a stub. desk-chrome.tsx
        imports chipLabel, createEditorCopy, editorTitle, openLeads,
        pileForStatus and sentenceCase from it; a hand-written stub silently
        went stale the moment the shell gained `editorTitle`, and the whole
        point of these tests is that they describe the desk rather than
        themselves.
      */
      "@/lib/news/desk-copy": deskCopy,
      "@/lib/desk-nav": deskNavUrl,
      "@/components/desk-chrome-utils": deskChromeUtils,

      "@/components/desk-toaster": deskToasterStub,
      "@/components/desk-jobs": deskJobsUrl,
      "@/components/escape-to-cancel": moduleUrl(
        await readFile(new URL("../src/components/escape-to-cancel.ts", import.meta.url), "utf8"),
        "escape-to-cancel.ts",
        { react: REACT_URL },
      ),
      /*
        F06 (2026-11-19 walk) made desk-chrome.tsx import useConfirmFocus for
        the Queue's inline confirm. Its only import is react, so the REAL file
        is loaded; Chip() never reads it, but the specifier has to resolve for
        the module to load.
      */
      "@/components/confirm-focus": moduleUrl(
        await readFile(new URL("../src/components/confirm-focus.ts", import.meta.url), "utf8"),
        "confirm-focus.ts",
        { react: REACT_URL },
      ),
      /*
        FB1 units 3-4: the shell's Running box draws the real card from the one
        job query, so both specifiers have to resolve for desk-chrome.tsx to
        load. Nothing here starts or renders a job.
      */
      "@/components/JobCard": inlineModule(
        "export function DeskJobCard() { return null; } export function JobCard() { return null; }",
      ),
      "@/components/job-card-state": inlineModule(
        "export function useDeskJobs() { return { data: [], isPending: false, isError: false, refetch() {} }; } export function invalidateDeskJobs() {}",
      ),
      "@/lib/appearance-context": appearanceContextStub,
      "./shortcut-sheet": moduleUrl(
        await readFile(new URL("../src/components/shortcut-sheet.tsx", import.meta.url), "utf8"),
        "shortcut-sheet.tsx",
        {
          "../lib/save-shortcut-label.ts": import.meta.resolve("../src/lib/save-shortcut-label.ts"),
          "./dialog": inlineModule("export function Dialog() { return null; }"),
          "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
        },
      ),
      /*
        Redesign phase 2a: the shell's shortcut sheet ("?") is the phase 0
        Dialog (src/components/dialog.tsx) -- the only dialog the desk uses.
        Chip() never opens it, but desk-chrome.tsx cannot load without the
        specifier resolving, the same reason the appearance context is stubbed
        here. desk-text-size-render.test.mjs stubs it the same way.
      */
      "@/components/dialog": inlineModule(
        "export function Dialog() { return null; } export function ChoiceCard() { return null; } export function NativeDialog() { return null; } export function DialogScrim() { return null; }",
      ),
      /*
        Redesign BN item 1 put the drawn New-story dialog in the shell header
        through the dialogs barrel (`@/components/dialogs`). Chip() never opens
        it -- a controlled dialog is shut until a press, and draws nothing then
        -- but desk-chrome.tsx cannot load without the specifier resolving, the
        same reason the Dialog above is stubbed.
      */
      "@/components/dialogs": inlineModule(
        "export function NewStoryDialog() { return null; }",
      ),
      "lucide-react": import.meta.resolve("lucide-react"),
      "@/lib/news/desk": inlineModule(
        "export async function listLeads() { return []; } export async function listLeadSearchRows() { return []; } export async function listDeskJobs() { return []; } export async function listFollowUps() { return []; } export async function countQueueLeads() { return 0; } export async function countDraftsDesk() { return 0; }",
      ),
      "@/lib/news/opinion": inlineModule("export async function listEditorials() { return []; }"),
      "@/components/warning-consent-host": inlineModule("export function WarningConsentHost() { return null; }"),
      "@/components/editor-warning-consent": inlineModule("export function deskWarningConsent() { return {}; }"),
      /*
        CY item 6 put the Dark Desk and Follow-ups nav counts in the shell, so
        desk-chrome.tsx now imports these two modules. Chip() does not read
        either, but the module cannot load without the specifiers resolving --
        the same reason the Dialog and NewStoryDialog above are stubbed.
      */
      "@/lib/news/dark": inlineModule(
        "export async function listInvestigations() { return []; } export async function listWorthALook() { return []; }",
      ),
      "@/lib/news/follow-up-copy": inlineModule(
        "export function isAgentKind() { return false; } export function matchesFollowUpFilter() { return false; }",
      ),
      /*
        FC13 (Oct 13 2026): desk-chrome.tsx imports the value runningHeadLabel
        from job-progress.ts, which pulls jobs.ts. Chip() never reads either;
        the specifiers only have to resolve for the module to load.
      */
      "@/lib/news/job-progress": inlineModule(
        "export function runningHeadLabel() { return ''; }",
      ),
      /*
        FC13's follow-up split that label into its own module so the header stops
        pulling the server-bearing graph into the browser bundle, and
        desk-chrome.tsx imports it from there now. Self-contained, so the same
        shared URL the other fixtures resolve it to is used here rather than a
        stub -- Chip() never reads it; the specifier only has to resolve for the
        module to load.
      */
      "@/lib/news/running-head-label": await sharedModuleUrl("src/lib/news/running-head-label.ts"),
      "@/lib/news/lead-score": await sharedModuleUrl("src/lib/news/lead-score.ts"),
      "@/lib/news/page-date": await sharedModuleUrl("src/lib/news/page-date.ts"),
      /*
        A11 (Oct 20 2026) made desk-chrome.tsx read the nav Queue poll interval
        from @/lib/desk/queue-count-refresh. It has no imports, so the real
        module loads through the same shared URL the other fixtures use --
        Chip() never reads it; the specifier only has to resolve.
      */
      "@/lib/desk/queue-count-refresh": await sharedModuleUrl("src/lib/desk/queue-count-refresh.ts"),
      "@/lib/news/jobs": inlineModule(
        "export const jobStages = () => []; export function queuedJobWaitReason() { throw new Error('lead-badge fixture: jobs.ts not loaded'); } export function requestJobCancel() { throw new Error('lead-badge fixture: jobs.ts not loaded'); }",
      ),
      react: import.meta.resolve("react"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    },
  )
);

test("a zero-score lead with a persisted scan run is labelled as scanner-filed", () => {
  assert.equal(leadOrigin({ scan_run_id: 20, newsworthiness: 0 }), "from the scanner");
});

test("Dark Desk provenance wins over a persisted scan run", () => {
  assert.equal(
    leadOrigin({ investigation_id: 7, scan_run_id: 20, newsworthiness: 0 }),
    "from Dark Desk",
  );
});

test("a genuinely manual zero-score lead remains labelled as editor-filed", () => {
  assert.equal(leadOrigin({ scan_run_id: null, newsworthiness: 0 }), "filed by you");
});

/*
  UI1b-6: THIS PIN WAS UPDATED. It used to assert `>held<`, with a note that
  the capital came from the `.chip` CSS uppercase transform rather than the
  markup. UI1b-5 removed that transform ("Chips: sentence case, no ALL CAPS"),
  so the word is now capitalised where the desk renders it -- `chipLabel`, the
  function this stub inlines -- and the visible word is "Held". The chip is
  sentence case, not shouted and not lower case.
*/
test("a held lead renders the Held chip with the st-held class", () => {
  const html = renderToStaticMarkup(createElement(Chip, { s: "held" }));
  assert.match(html, /class="chip st-held"/);
  assert.match(html, />Held</, "the chip word lost its capital first letter");
  assert.doesNotMatch(html, />HELD</, "chips are not ALL CAPS (README §7)");
});

test("set-aside, closed, and exhausted leads each render their own labelled, styled chip -- none falls through to the unstyled default", () => {
  /* UI1b-6: the labels were `set aside` / `closed` / `exhausted` here; the
     desk draws them in sentence case now, so the pins carry the capital. */
  const cases = [
    { s: "aside", cls: "st-aside", label: "Set aside" },
    { s: "closed", cls: "st-closed", label: "Closed" },
    { s: "exhausted", cls: "st-exhausted", label: "Exhausted" },
  ];
  for (const { s, cls, label } of cases) {
    const html = renderToStaticMarkup(createElement(Chip, { s }));
    assert.match(
      html,
      new RegExp(`class="chip ${cls}"`),
      `expected ${s} to render class chip ${cls}`,
    );
    assert.match(html, new RegExp(`>${label}<`), `expected ${s} to render the label "${label}"`);
  }
});

/*
 * Unit AK items 5 and 6 (2026-09-26): the Compare view and the killed lead's
 * record (src/components/desk-lead-compare.tsx).
 *
 * The owner's complaint was a link labelled COMPARE that opened a page holding
 * neither half of the comparison and reading "This lead was killed. Nothing to
 * draft." So the two things pinned here are: the six facts of each side reach
 * the page in plain words, and each of the three presses exists, is named, and
 * has words for what it did -- success and failure both.
 */
const duplicateReviewUrl = moduleUrl(
  await readFile(new URL("../src/lib/news/duplicate-review.ts", import.meta.url), "utf8"),
  "duplicate-review.ts",
);
const { LeadComparePanel, KilledLeadRecord } = await import(
  moduleUrl(
    await readFile(new URL("../src/components/desk-lead-compare.tsx", import.meta.url), "utf8"),
    "desk-lead-compare.tsx",
    {
      "../lib/news/desk-warning.ts": await sharedModuleUrl("src/lib/news/desk-warning.ts"),
      // G26-HP-1: the real home/list-page check the row now renders.
      "../lib/news/lead-source-page.ts": await sharedModuleUrl("src/lib/news/lead-source-page.ts"),
      "@tanstack/react-router": reactRouterStub,
      "@/components/desk-chrome": deskChromeStub,
      "@/components/desk-toast": deskToastStub,
      "@/components/fast-kill": inlineModule("export const KILL_TOAST_MS = 15000;"),
      "@/components/states": statesStub,
      "@/lib/paper": paperStub,
      "@/lib/news/desk-copy": deskCopy,
      "@/lib/news/duplicate-review": duplicateReviewUrl,
      react: import.meta.resolve("react"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    },
  )
);

const fixedDate = () => "Sep 22";

// The press-to-words mapping lives in desk-copy.ts (a component module may
// only export components), so it is read from the real copy module loaded
// above, not from the panel.
const { comparePressNote } = await import(deskCopy);

function compareSides(overrides = {}) {
  return {
    current: {
      id: 218,
      headline: "Police investigate a stabbing on Loomiller Court",
      why: "A person was taken to the hospital.",
      status: "held",
      source_urls: JSON.stringify(["https://www.dailycamera.com/2026/09/25/loomiller-stabbing/"]),
      created_at: "2026-09-25T12:00:00.000Z",
      ...overrides.current,
    },
    prior: {
      id: 209,
      headline: "Police investigate a fight reported in northwest Longmont",
      why: "Officers were called to the block.",
      status: "killed",
      source_urls: JSON.stringify(["https://www.dailycamera.com/crime/"]),
      created_at: "2026-09-22T09:00:00.000Z",
      killed_at: "2026-09-22T18:00:00.000Z",
      kill_reason: "Duplicate of Council OKs the budget",
      ...overrides.prior,
    },
  };
}

test("the Compare view shows both leads' six facts side by side, in plain words", () => {
  const { current, prior } = compareSides();
  const html = renderToStaticMarkup(
    createElement(LeadComparePanel, { current, prior, formatDate: fixedDate }),
  );
  assert.match(html, /Compare these two leads/);
  // The two sides are labelled by what they are, not "lead A / lead B".
  assert.match(html, />This lead</);
  assert.match(html, />The lead it matched</);
  // Headline, why, sources, when it was filed and its status -- both sides.
  assert.match(html, /Police investigate a stabbing on Loomiller Court/);
  assert.match(html, /Police investigate a fight reported in northwest Longmont/);
  assert.match(html, /A person was taken to the hospital\./);
  assert.match(html, /Officers were called to the block\./);
  assert.match(html, /https:\/\/www\.dailycamera\.com\/2026\/09\/25\/loomiller-stabbing\//);
  assert.match(html, /https:\/\/www\.dailycamera\.com\/crime\//);
  assert.match(html, /filed Sep 22/);
  assert.match(html, /class="chip st-held"/);
  assert.match(html, /class="chip st-killed"/);
  // The kill record of the matched side, so "same story?" is answered by
  // reading rather than by remembering.
  assert.match(html, /Killed Sep 22, 2026 — Duplicate of Council OKs the budget/);
  // Both sides link to their own lead page, so an editor can open either.
  assert.match(html, /data-params="\{&quot;leadId&quot;:&quot;218&quot;\}"/);
  assert.match(html, /data-params="\{&quot;leadId&quot;:&quot;209&quot;\}"/);
});

test("the Compare view offers the three presses an editor can reach, each named and each with an accessible name", () => {
  const { current, prior } = compareSides();
  const html = renderToStaticMarkup(
    createElement(LeadComparePanel, {
      current,
      prior,
      formatDate: fixedDate,
      onNotADuplicate: async () => ({ ok: true }),
      onKillThis: async () => ({ ok: true }),
      onReopenPrior: async () => ({ ok: true }),
    }),
  );
  assert.match(html, />Not a duplicate — move to New</);
  assert.match(html, />Same story — kill this one</);
  assert.match(html, />Newer facts — reopen the old one</);
  assert.match(
    html,
    /aria-label="Not a duplicate — move to New: Police investigate a stabbing on Loomiller Court"/,
  );
  assert.match(
    html,
    /aria-label="Same story — kill this one: Police investigate a stabbing on Loomiller Court"/,
  );
  assert.match(
    html,
    /aria-label="Newer facts — reopen the old one: Police investigate a fight reported in northwest Longmont"/,
  );
  // Nothing is claimed before a press: no status line, no saved note.
  assert.doesNotMatch(html, /role="status"/);
  assert.doesNotMatch(html, /no longer claims a twin|Killed as a duplicate of|Reopened /);
});

test("the Compare view explains a disabled reopen instead of offering it mutely", () => {
  const { current, prior } = compareSides({
    prior: { status: "held", killed_at: null, kill_reason: null },
  });
  const html = renderToStaticMarkup(
    createElement(LeadComparePanel, {
      current,
      prior,
      formatDate: fixedDate,
      onReopenPrior: async () => ({ ok: true }),
    }),
  );
  assert.match(html, /Reopening is for a killed lead; this one is held\./);
  const labelIdx = html.indexOf(">Newer facts — reopen the old one<");
  assert.ok(labelIdx >= 0, "the reopen press is still offered, just disabled");
  const tagStart = html.lastIndexOf("<button", labelIdx);
  const tag = html.slice(tagStart, html.indexOf(">", tagStart) + 1);
  assert.match(tag, /disabled/, "a live lead's reopen press must be disabled");
});

test("Compare keeps the kill press for killed leads and hides it for published stories", () => {
  for (const status of ["killed", "published"]) {
    const { current, prior } = compareSides({ current: { status } });
    const html = renderToStaticMarkup(
      createElement(LeadComparePanel, {
        current,
        prior,
        formatDate: fixedDate,
        onKillThis: async () => ({ ok: true }),
      }),
    );
    if (status === "killed") {
      // DHD2-8: on a lead that is already killed the press reads as what it does now.
      assert.match(html, />Already killed — add duplicate note</);
      assert.match(html, /aria-label="Already killed — add duplicate note: /);
    } else {
      assert.doesNotMatch(html, /Same story — kill this one/);
      assert.doesNotMatch(html, /aria-label="Same story/);
    }
  }
});

// The feedback half of items 5 and 6 cannot be rendered here -- there is no
// jsdom, react-dom/client or act() in this repo's test tooling (only
// renderToStaticMarkup), so no press can be fired in a test. The mapping from
// a press's result to the words the editor reads is therefore a pure exported
// function, and it is tested directly: every press reports, and a press that
// failed reports in the editor's words rather than going quiet.
test("every Compare press reports what it did, and which lead it did it to", () => {
  const { current, prior } = compareSides();
  const sides = { current, prior };
  const ok = (press) => comparePressNote(press, { ok: true }, sides);

  const notADupe = ok("not-a-duplicate");
  assert.equal(notADupe.kind, "ok");
  assert.equal(
    notADupe.text,
    "Moved to New: Police investigate a stabbing on Loomiller Court no longer claims a twin.",
  );
  const kill = ok("kill");
  assert.equal(kill.kind, "ok");
  assert.equal(
    kill.text,
    "Killed as a duplicate of Police investigate a fight reported in northwest Longmont.",
  );
  const reopen = ok("reopen");
  assert.equal(reopen.kind, "ok");
  assert.equal(
    reopen.text,
    "Reopened Police investigate a fight reported in northwest Longmont — it is back on the desk as New.",
  );
  // Three presses, three different sentences: a press that reported the same
  // thing as another would leave the editor unable to tell what changed.
  assert.equal(new Set([notADupe.text, kill.text, reopen.text]).size, 3);
});

test("a Compare press that did not land says so, and a press the desk never answered does not read as success", () => {
  const sides = compareSides();
  const refused = comparePressNote("kill", { ok: false, error: "Only a held lead can be reopened." }, sides);
  assert.equal(refused.kind, "err");
  assert.equal(refused.text, "Only a held lead can be reopened.");
  const blank = comparePressNote("kill", { ok: false, error: "   " }, sides);
  assert.equal(blank.kind, "err");
  assert.match(blank.text, /did not answer that press/);
  const thrown = comparePressNote("kill", null, sides);
  assert.equal(thrown.kind, "err");
  assert.match(thrown.text, /did not answer that press/);
  // None of the three failure shapes may read as the success sentence.
  for (const res of [refused, blank, thrown]) {
    assert.doesNotMatch(res.text, /Killed as a duplicate of/);
  }
});

test("a killed lead's page shows what the lead was and how to reopen it, not an empty page", () => {
  const { prior } = compareSides();
  const html = renderToStaticMarkup(
    createElement(KilledLeadRecord, {
      lead: prior,
      onReopen: async () => ({ ok: true }),
      formatDate: fixedDate,
    }),
  );
  assert.match(html, /This lead was killed/);
  assert.match(html, /Police investigate a fight reported in northwest Longmont/);
  assert.match(html, /Officers were called to the block\./);
  assert.match(html, /https:\/\/www\.dailycamera\.com\/crime\//);
  assert.match(html, /filed Sep 22/);
  assert.match(html, /class="chip st-killed"/);
  assert.match(html, /Killed Sep 22, 2026 — Duplicate of Council OKs the budget/);
  assert.match(html, />Reopen</);
  assert.match(
    html,
    /aria-label="Reopen Police investigate a fight reported in northwest Longmont"/,
  );
  // The page this unit was opened about said only that the lead was killed.
  assert.doesNotMatch(html, /Nothing to draft/);
});

test("a killed lead's page without a reopen press still keeps the record, and says when the desk kept none", () => {
  const html = renderToStaticMarkup(
    createElement(KilledLeadRecord, {
      lead: compareSides().prior,
      formatDate: fixedDate,
    }),
  );
  assert.match(html, /This lead was killed/);
  assert.doesNotMatch(html, />Reopen</);
  const old = renderToStaticMarkup(
    createElement(KilledLeadRecord, {
      lead: { ...compareSides().prior, killed_at: null, kill_reason: null },
      formatDate: fixedDate,
    }),
  );
  assert.match(old, /Killed before the desk started recording why — no reason was kept/);
});

test("a reopened lead's record says the kill was undone instead of forgetting it", () => {
  const html = renderToStaticMarkup(
    createElement(KilledLeadRecord, {
      lead: { ...compareSides().prior, status: "new" },
      reopened: true,
      formatDate: fixedDate,
    }),
  );
  assert.match(html, /Reopened — it was killed Sep 22, 2026 — Duplicate of Council OKs the budget/);
  assert.match(html, /role="note">Reopened — it was killed/);
  // A lead that is back on the desk is not offered a second reopen.
  assert.doesNotMatch(html, />Reopen</);
});

// FA04: a reopened lead that was never drafted has no draft headline to show,
// so its Story page must open on the lead's own title, not the killed heading.
test("a reopened undrafted lead's Story page headline is the lead's own title, never 'This lead was killed'", () => {
  const html = renderToStaticMarkup(
    createElement(KilledLeadRecord, {
      lead: { ...compareSides().prior, status: "new", headline: "Police investigate a fight reported in northwest Longmont" },
      reopened: true,
      formatDate: fixedDate,
    }),
  );
  const heading = html.match(/<h2 id="lead-killed-heading"[^>]*>([^<]*)<\/h2>/);
  assert.equal(heading?.[1], "Police investigate a fight reported in northwest Longmont");
});

// A stub that disagrees with the real parser would make every source
// assertion above a statement about the stub. The real function is lifted out
// of src/lib/paper.ts here and run against both the examples the desk actually
// stores and the stub, so the two can only drift by failing this test.
test("the Compare view's URL parser stub matches the real parseUrlList in src/lib/paper.ts", async () => {
  const paperSource = await readFile(new URL("../src/lib/paper.ts", import.meta.url), "utf8");
  const start = paperSource.indexOf("export function parseUrlList");
  assert.ok(start >= 0, "parseUrlList should still be exported by src/lib/paper.ts");
  const end = paperSource.indexOf("\n}", start);
  assert.ok(end > start, "could not find the end of parseUrlList");
  const real = await import(moduleUrl(paperSource.slice(start, end + 2), "parseUrlList-slice.ts"));
  const { parseUrlList: stub } = await import(paperStub);
  const samples = [
    null,
    undefined,
    "",
    "[]",
    '["https://www.dailycamera.com/crime/"]',
    '["https://a.test/1","https://b.test/2"]',
    "not json at all",
    '{"url":"https://a.test/1"}',
    "[1,\"https://a.test/1\"]",
    '[["https://a.test/1"]]',
    "[\"https://www.longmontcolorado.gov/\"]",
  ];
  for (const raw of samples) {
    assert.deepEqual(
      stub(raw),
      real.parseUrlList(raw),
      `the stub and src/lib/paper.ts disagreed on ${JSON.stringify(raw)}`,
    );
  }
});

/*
 * Unit BY (2026-09-27): the Queue tints the row that is picked for the bulk
 * bar, as the drawing does --
 * `Desk Screens.dc.html:284` builds `rowStyle` with
 * `+ (selected ? "background:var(--panel)" : "")`. The row's only picked state
 * is the one selection box (`deleteSelected`), and this pins the markup half of
 * the pair: the class goes on when the box is ticked and stays off when it is
 * not. The CSS half is asserted against the real stylesheet right below, so a
 * rename on either side fails here instead of quietly dropping the tint.
 */
test("a ticked Queue row carries the picked class and an unticked row does not", async () => {
  const row = (deleteSelected) =>
    renderToStaticMarkup(
      createElement(LeadRowView, {
        lead: baseLead({ status: "new" }),
        roomy: true,
        deleteSelected,
        onDeleteSelect() {},
      }),
    );
  const picked = row(true);
  const plain = row(false);
  assert.match(
    picked,
    /class="lead-row roomy picked"/,
    "a ticked row should be marked as picked so the sheet can tint it",
  );
  assert.doesNotMatch(
    plain,
    /lead-row roomy picked/,
    "an unticked row must not carry the picked class -- the tint means 'in the bulk bar's set'",
  );
  assert.match(
    plain,
    /class="lead-row roomy"/,
    "the unticked row should still render as the Queue row it was",
  );
  // The killed row's own state is a different axis and must survive the tint:
  // `.lead-row.dead` (styles.css) is a colour on the row's own text, so it
  // composes with the picked row's background tint rather than multiplying it.
  // (It used to be `opacity:.5`, which dimmed the tint underneath it too --
  // 25ad13d4, "Fix Release 2 Queue and Dark Desk audit defects".)
  const killed = renderToStaticMarkup(
    createElement(LeadRowView, {
      lead: baseLead({ status: "killed" }),
      roomy: true,
      deleteSelected: true,
      onDeleteSelect() {},
    }),
  );
  assert.match(killed, /class="lead-row dead roomy picked"/);
  const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(
    styles,
    /\.desk-ltr \.lead-row\.dead \{color:var\(--fg2\)\}/,
    "the killed row dims its own text and leaves the picked row's fill alone",
  );
});

test("killed and published rows offer Edit, Hold, Kill and Draft so the server can warn on press", () => {
  for (const status of ["killed", "published"]) {
    const html = renderToStaticMarkup(createElement(LeadRowView, {
      lead: baseLead({status}), onEdit() {}, onHold() {}, onKill() {}, onDraft() {},
    }));
    assert.match(html, />Edit the lead</);
    assert.match(html, />Hold</);
    assert.match(html, />Kill</);
    assert.match(html, />Draft with AI</);
  }
});

/*
  F01 (live walk 2026-11-19): a Plymouth Superior Court story about Duxbury,
  Mass. was filed under "Nearby" on the Longmont, Colorado paper. The row now
  says so in plain words. Warn, never block: no press or status is asserted,
  only the chip, because there is no block to assert.
*/
test("F01: a lead about another state draws the out-of-state warning chip", () => {
  const html = renderToStaticMarkup(createElement(LeadRowView, {
    lead: baseLead({
      headline: "Judge Sets Lindsay Clancy Retrial for March 29, 2027",
      why: "The retrial was set in Plymouth Superior Court in Duxbury, Mass.",
      status: "new",
    }),
  }));
  assert.match(html, /class="chip out-of-state"/);
  assert.match(html, /This story may be about another state, not Colorado/);
});

test("F01: a Longmont lead draws no out-of-state warning", () => {
  const html = renderToStaticMarkup(createElement(LeadRowView, {
    lead: baseLead({ status: "new" }),
  }));
  assert.doesNotMatch(html, /class="chip out-of-state"/);
});
