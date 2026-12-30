// W467-3: old transcript leads stored with procedural agenda headlines must
// display as the meeting name alone on Today and the Story page, while an
// ordinary headline keeps its stored text. The pure rule is pinned in
// src/lib/news/desk-copy.test.ts and the Queue row in
// scripts/lead-badge-render.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { parseHTML } from "linkedom";
import { screenModule } from "./screen-render-harness.mjs";

const PROCEDURAL_HEADLINE =
  "Historic Preservation Commission - December 3, 2026: item 7 Public Hearing (2026-11-30)";
const PLAIN_HEADLINE = "Historic Preservation Commission - December 3, 2026";

const real = ["@/lib/news/desk-copy"];
const story = await screenModule(
  "src/routes/desk.story.$leadId.tsx",
  {
    DeskShell: "({ title, children }) => h('div', { 'data-desk-title': title }, children)",
    Link: "({ to, className, children, ...rest }) => h('a', { href: String(to ?? '#'), className, ...rest }, children)",
  },
  [...real, "@/lib/news/story-readiness", "@/lib/news/lead-score", "@/lib/news/page-date"],
);
const today = await screenModule(
  "src/routes/desk.index.tsx",
  { tonightDrafts: "() => ({ rows: [], readyToPrint: 0, readyToCheck: 0 })", asDeskHomeData: "(d) => d", TRIAGE_LEGEND: "[]", Link: "({ to, className, children, ...rest }) => h('a', { href: String(to ?? '#'), className, ...rest }, children)" },
  real,
);

function leadRow(headline, overrides = {}) {
  return {
    id: 1801,
    headline,
    why: "The commission heard the application.",
    topic: "government",
    topic_unchosen: false,
    status: "new",
    source_urls: "[]",
    evidence: "[]",
    newsworthiness: 8,
    created_at: "2026-11-30T12:00:00Z",
    investigation_id: null,
    notes_json: null,
    possible_duplicate_of: null,
    possible_duplicate: null,
    meeting_video_id: null,
    meeting_lead_purpose: null,
    ...overrides,
  };
}

function seedToday(headline) {
  const lead = leadRow(headline);
  globalThis.screenData = {
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
    sources: [],
    leads: {
      rows: [
        {
          id: lead.id,
          headline: lead.headline,
          status: lead.status,
          created_at: lead.created_at,
          article_slug: null,
        },
      ],
      open: [lead],
      held: [],
    },
    scans: [],
    "drafts-desk": [],
    "published-desk": [],
    memory: [],
    investigations: [],
    "worth-a-look": [],
    "follow-ups": [],
    "follow-up-findings": [],
  };
}

function seedStory(headline) {
  globalThis.screenData = {
    lead: {
      lead: leadRow(headline),
      draft: null,
      topicConfirmed: null,
      namedOutlets: [],
      outletOverrides: [],
    },
    sources: [],
    memory: [],
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
  };
}

test("W467-3 Today: an old procedural meeting headline displays as the meeting name", () => {
  seedToday(PROCEDURAL_HEADLINE);
  const html = render(h(today.Route.component));
  const { document } = parseHTML(html);
  const links = [...document.querySelectorAll(".today-lead-hl")];
  assert.equal(links.length, 1, "Today draws the open lead");
  assert.equal(links[0].textContent.trim(), PLAIN_HEADLINE);
  assert.doesNotMatch(links[0].textContent, /Public Hearing|item 7|2026-11-30/);
});

test("W467-3 Today: an ordinary headline is unchanged", () => {
  const ordinary = "Council votes on the 2027 budget Tuesday";
  seedToday(ordinary);
  const html = render(h(today.Route.component));
  const { document } = parseHTML(html);
  assert.equal(document.querySelector(".today-lead-hl")?.textContent.trim(), ordinary);
});

test("W467-3 Story: the page title and lead panel show the meeting name, not the procedural item", () => {
  seedStory(PROCEDURAL_HEADLINE);
  const html = render(h(story.Route.component));
  const { document } = parseHTML(html);
  const shell = document.querySelector("[data-desk-title]");
  assert.ok(shell, "the Story page renders DeskShell");
  assert.equal(shell.getAttribute("data-desk-title"), PLAIN_HEADLINE);
  const sideHeadline = document.querySelector("h2.side-h");
  assert.ok(sideHeadline, "the lead panel renders its headline");
  assert.equal(sideHeadline.textContent.trim(), PLAIN_HEADLINE);
  assert.doesNotMatch(sideHeadline.textContent, /Public Hearing|item 7|2026-11-30/);
});

test("W467-3 Story: an ordinary headline is unchanged", () => {
  const ordinary = "Council votes on the 2027 budget Tuesday";
  seedStory(ordinary);
  const html = render(h(story.Route.component));
  const { document } = parseHTML(html);
  assert.equal(document.querySelector("[data-desk-title]")?.getAttribute("data-desk-title"), ordinary);
  assert.equal(document.querySelector("h2.side-h")?.textContent.trim(), ordinary);
});
