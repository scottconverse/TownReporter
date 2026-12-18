#!/usr/bin/env node
/**
 * The Scan desk, in a browser (TES-01).
 *
 * Scan drives the lead queue everything downstream depends on, and until
 * this walk it had zero CI-gated browser coverage — the only scripts that
 * ever touched /desk/scan were the nightly, opt-in, real-money proof job and
 * two one-off audit scratch files wired into neither `npm test` nor
 * `ci.yml`. A regression here (a broken button, a silently-dropped state, a
 * stalled-run race) had no CI signal until the following morning at the
 * earliest.
 *
 * The scan portion is deliberately model-free: this walk never clicks Run
 * scan, which would fetch accepted sources. Its batch-draft portion uses
 * only scripts/fakes/fake-claude-cli.mjs, signed in via
 * FAKE_CLAUDE_SIGNED_IN=1. It asserts the screen renders: the previous-scans
 * list state (empty, on a fresh desk), the Run-scan button's own state
 * (present, enabled, not mid-scan), and the explicit batch-draft control
 * through its per-lead terminal results.
 *
 *   SCAN_DESK_BASE_URL=http://127.0.0.1:3420 node scripts/scan-desk-e2e.mjs
 */
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkedUrl } from "./browser-guard.mjs";
import { completeFirstRunSetup, fillPendingSetupCodeIfPresent } from "./first-run-setup-step.mjs";

/**
 * This walk's own listen port, registered with
 * scripts/integration-ports-are-unique.test.mjs so no other integration file
 * can quietly bind it and answer this one's requests.
 */
const PORT_SCAN_DESK = 3420;

const base = checkedUrl(
  process.env.SCAN_DESK_BASE_URL || `http://127.0.0.1:${PORT_SCAN_DESK}`,
).replace(/\/$/, "");

const stamp = Date.now();
const email = `scandesk-${stamp}@townreporter.test`;
const password = "scan-desk-e2e-pass";
const routineNoticeFixtureUrl = `https://example.com/townreporter-routine-fixture-${stamp}`;
const dailySettings = process.env.DAILY_SCAN_E2E === "1";
const evidenceDir = resolve(process.env.DAILY_SCAN_E2E_ARTIFACT_DIR || "../daily-scan-evidence");

let page;
const done = [];
let expectedFixtureTimeoutErrors = 0;

function step(name) {
  done.push(name);
  console.log(`  ok    ${name}`);
}

/*
  The desk in dark, large-text mode at phone width.

  BF5 (redesign p2a) -- these two controls moved. The design draws the theme
  toggle and the text-size control in the nav footer as "Dark"/"Light" and
  "Aa Large"/"Aa Normal" (src/components/desk-chrome.tsx:315-347, and
  scripts/desk-text-size-render.test.mjs asserts the labels), where the old
  shell had the toggle in the top bar and a `<select aria-label="Text size">`
  beside the account. At phone width the whole nav is the drawer, so an editor
  reaches both by opening it -- which is what this does. Every assertion the
  callers make is unchanged: the desk is in dark, large-text mode afterwards.
*/

// On overflow, name the widest elements that pass the right edge, so the
// failure says what to fix instead of only that something is too wide.
async function assertNoHorizontalOverflow(page, message) {
  const result = await page.evaluate(() => {
    const limit = window.innerWidth;
    if (document.documentElement.scrollWidth <= limit) return null;
    const wide = [];
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.right > limit + 1 && r.width > 0) {
        wide.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || "").slice(0, 80),
          right: Math.round(r.right),
          width: Math.round(r.width),
          text: (el.textContent || "").trim().slice(0, 60),
        });
      }
    }
    wide.sort((a, b) => a.width - b.width);
    return { scrollWidth: document.documentElement.scrollWidth, limit, wide: wide.slice(0, 8) };
  });
  if (result) throw new Error(message + " " + JSON.stringify(result));
}

async function chooseDeskAppearance(who) {
  /*
    UI1b-5: this used to look for `{ name: "Open navigation" }`. The designer
    ruled the phone menu a labelled "Menu" button, so that `aria-label` is gone
    and the visible word is the accessible name (WCAG 2.5.3 wants the spoken
    name to contain what is written on the control). Same button, same press.
  */
  await who.getByRole("button", { name: "Menu", exact: true }).click();
  const drawer = who.getByRole("dialog", { name: "Newsroom navigation" });
  const dark = drawer.getByRole("button", { name: "Dark: switch to dark appearance", exact: true });
  if (await dark.count()) await dark.click();
  const large = drawer.getByRole("button", { name: "Aa Large: switch to large text", exact: true });
  if (await large.count()) await large.click();
  await drawer.getByRole("button", { name: "Close navigation", exact: true }).click();
}

async function dump(err) {
  const message = err instanceof Error ? err.message : String(err);
  let url = "";
  let text = "";
  /*
    The batch's own rows are the one thing the body text cannot show: the
    dialog scrolls, so a full-page screenshot of a failure captures the
    dialog's top and the panel that the assertions are about falls outside it.
    The batch-panel walk dumps the same panel for the same reason. Read before
    the screenshot below, since scrolling for it can move the page.
  */
  let batchStatuses = [];
  try {
    batchStatuses = (await page?.locator("[data-draft-batch-status]").allTextContents()) ?? [];
  } catch {
    /* no batch dialog open at the failure */
  }
  try {
    url = page?.url() ?? "";
    text = ((await page?.locator("body").innerText()) ?? "").slice(0, 1500);
  } catch {
    /* page already gone */
  }
  if (dailySettings) {
    try {
      mkdirSync(evidenceDir, { recursive: true });
      writeFileSync(join(evidenceDir, "daily-scan-failure-dom.txt"), text);
      await page?.screenshot({ path: join(evidenceDir, "daily-scan-failure.png"), fullPage: true });
    } catch {
      /* Preserve the original test failure even if evidence capture fails. */
    }
  }
  console.error(
    JSON.stringify(
      { ok: false, error: message, url, text, batchStatuses, completed: done },
      null,
      2,
    ),
  );
  process.exit(1);
}

async function ownTheDesk() {
  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /Create the desk|Editor sign-in/ }).waitFor();
  await page.getByLabel("Name").fill("Scan Desk Editor");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await fillPendingSetupCodeIfPresent(page);
  await page.getByRole("button", { name: "Create editor account" }).click();
  await page.getByRole("link", { name: /^Queue\b/ }).waitFor({ timeout: 45_000 });
  await completeFirstRunSetup(page, base);
  step("first account owns the desk");
}

/**
 * Everything this walk proves, without ever pressing Run scan.
 *
 * A real scan fetches every accepted source and makes one real model call —
 * this walk stays model-free by never clicking the button it asserts on.
 */
async function theScreenRenders() {
  await page.goto(`${base}/desk/scan`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1, name: "Scan history", exact: true }).waitFor({ timeout: 30_000 });
  step("the Scan page renders its own heading");

  const runButton = page.getByRole("button", { name: "Run scan" });
  await runButton.waitFor({ timeout: 30_000 });
  if (await runButton.isDisabled()) {
    throw new Error("Run scan is disabled on a fresh desk with nothing running");
  }
  step("Run scan is present and enabled, and is never clicked by this walk");

  // The model picker beside Run scan is the same component Story/Dark Desk
  // use; proving it renders here is proving Scan is wired into the
  // "every AI call site gets the picker" rule, without starting a round.
  const picker = page.getByLabel("Writing model");
  await picker.waitFor({ timeout: 30_000 });
  const optionCount = await picker.locator("option").count();
  if (optionCount < 2) {
    throw new Error(`Scan's model picker only offers ${optionCount} option(s)`);
  }
  step("the Scan page shows a model picker beside Run scan");

  await page.getByRole("heading", { name: "Previous scans", exact: true }).waitFor({ timeout: 30_000 });
  step('the "Previous scans" section renders');

  // A fresh desk has run zero scans: the zero-state copy, not a skeleton or
  // an error, and the section's own count reads 0.
  await page
    .getByText("No scans yet. Run a scan when you want a new pass.")
    .waitFor({ timeout: 30_000 });
  step("a fresh desk shows the previous-scans zero state, not a skeleton or an error");

  const count = await page.locator(".sechead:has-text('Previous scans') .sec-count").innerText();
  if (count.trim() !== "0") {
    throw new Error(`Previous scans count reads "${count}", expected 0 on a fresh desk`);
  }
  step("the previous-scans count reads 0 before any scan has run");
}

function dailyTimeField(panel) {
  // Both the daily and midday time fields carry the same timezone hint. The
  // main field's label starts "Local time"; the midday one starts "Midday".
  return panel.locator("label").filter({ hasText: /^Local time/ });
}

function futureDenverTime() {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Denver",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(Date.now() + 6 * 60 * 60 * 1000));
}

async function addAcceptedSource() {
  const sourceUrl = `https://daily-settings-${stamp}.example.test/agenda`;
  await page.goto(`${base}/desk/sources`, { waitUntil: "domcontentloaded" });
  // BJ3 item 3: the form is phase 4's `AddSourcesDialog`, behind the header's
  // "+ Add a source".
  await page.getByRole("button", { name: "+ Add a source", exact: true }).click();
  await page.getByLabel("Link", { exact: true }).fill(sourceUrl);
  await page.getByLabel("Name", { exact: true }).fill("Daily settings source");
  await page.getByRole("button", { name: "Add source", exact: true }).click();
  // The dialog's sentence lands in two places: the desk's always-mounted
  // sr-only `#desk-announcer` live region and this page's notice bar. A bare
  // text match resolves to both and fails strict mode, so the walk reads the
  // notice bar itself.
  await page
    .locator("p.note")
    .filter({ hasText: /^1 new source; 0 already existed\. Newly accepted sources are read first in the next scan\.$/ })
    .waitFor({ timeout: 45_000 });
  step("an accepted source is available without fetching it");
}

async function addRoutineNoticeFixtureSource() {
  await page.goto(`${base}/desk/sources`, { waitUntil: "domcontentloaded" });
  // BJ2 item 4: the form lives behind the header's "+ Add a source", so the
  // panel no longer draws a control of its own at the top of the list.
  await page.getByRole("button", { name: "+ Add a source", exact: true }).click();
  await page.getByLabel("Link", { exact: true }).fill(routineNoticeFixtureUrl);
  await page.getByLabel("Name", { exact: true }).fill("Routine notice fixture source");
  await page.getByRole("button", { name: "Add source", exact: true }).click();
  // The dialog's sentence lands in two places: the desk's always-mounted
  // sr-only `#desk-announcer` live region and this page's notice bar. A bare
  // text match resolves to both and fails strict mode, so the walk reads the
  // notice bar itself.
  await page
    .locator("p.note")
    .filter({ hasText: /^1 new source; 0 already existed\. Newly accepted sources are read first in the next scan\.$/ })
    .waitFor({ timeout: 45_000 });
  step("a resolvable routine-check fixture source is accepted without fetching it");
}

async function dailySettingsJourney(context, observePage) {
  const originalPage = page;
  await page.goto(`${base}/desk/ops/daily-scan`, { waitUntil: "domcontentloaded" });
  // 0.6.81 (unit CX2): the daily settings live on the Daily scan card's own
  // screen. The heading wait below is what proves they are really on screen.
  await page.getByRole("heading", { name: "Daily scan", exact: true }).first().scrollIntoViewIfNeeded();
  const panel = page.locator("section", { has: page.getByRole("heading", { name: "Daily scan", exact: true }) });
  await panel.getByRole("heading", { name: "Daily scan", exact: true }).waitFor();
  const enabled = panel.getByRole("checkbox", { name: /Run once each day/ });
  if (await enabled.isChecked()) throw new Error("daily scan must start disabled");
  await dailyTimeField(panel).getByText("Timezone: America/Denver").waitFor();
  await panel
    .locator("label")
    .filter({ hasText: /^Midday local time/ })
    .getByText("Timezone: America/Denver")
    .waitFor();
  const runtime = panel.getByLabel("Writing model");
  /*
    DHE1-1 (3f5f7f12): while the shared picker's connections query is still in
    flight, model-picker.tsx renders a disabled "Saved API connections —
    loading…" option so the list is never silently short. That line is not a
    model, and the label split below trims it to "Saved API connections", so a
    read that lands mid-fetch sees one row more than the app is designed to
    offer. Wait for the query to settle, then read the list the page settles
    on -- the same full list every AI screen shows.
  */
  await runtime
    .locator('option[value="custom-connections-loading"]')
    .waitFor({ state: "detached", timeout: 45_000 });
  const labels = (await runtime.locator("option").allTextContents()).map((label) =>
    label.split("—")[0].split(" · ")[0].trim(),
  );
  // 0.6.64 (Unit AA) item 2: the daily-scan picker offers Automatic now -- a
  // scheduled run walks the writing ladder and the run record names the rung it
  // resolved to. It is the first option and the only addition; the BATCH picker
  // further down this walk also offers Automatic before the explicit providers.
  const expected = [
    "Automatic",
    "Codex Astra 6",
    "Codex Sol 6.1",
    "Codex Luna 6",
    "Gemini 3.8 Flash (Pro plan)",
    "Gemini 3.1 Pro (Pro plan)",
    "Claude Fable 5.2",
    "Claude Opus 5.5",
    "Claude Sonnet 5.5",
    "Claude Haiku 5.5",
    "Local model",
    "DeepSeek v4.1 Flash 1214",
  ];
  if (JSON.stringify(labels) !== JSON.stringify(expected)) {
    throw new Error(`daily runtime labels differ: ${JSON.stringify(labels)}`);
  }
  const historyHref = await panel.getByRole("link", { name: "Open scan history" }).getAttribute("href");
  if (!historyHref?.includes("/desk/scan")) {
    throw new Error("daily scan history link is missing");
  }
  const queueHref = await panel.getByRole("link", { name: "Open the queue" }).getAttribute("href");
  if (!queueHref?.includes("/desk/queue")) {
    throw new Error("daily queue link is missing");
  }
  await panel.getByText(/Accepted community sources \(0\)/).waitFor();
  step("owner sees disabled daily settings, timezone, exact runtimes, and queue/history links");
  for (const [name, href] of [["history", historyHref], ["queue", queueHref]]) {
    const linked = await context.newPage();
    observePage(linked, `daily-${name}-link`);
    await linked.goto(`${base}${href}`, { waitUntil: "domcontentloaded" });
    const originalPage = page;
    page = linked;
    // The redesign titles the Queue screen "Queue" (kicker "Every open lead"),
    // where it used to read "The queue"; the assertion is the same one -- the
    // link opens the real desk route and that route's own heading is there.
    await linked
      .getByRole("heading", { level: 1, name: name === "history" ? "Scan history" : "Queue", exact: true })
      .waitFor();
    page = originalPage;
    await linked.close();
  }
  step("daily settings history and queue links open their real desk routes");

  await addAcceptedSource();
  await page.goto(`${base}/desk/ops/daily-scan`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Daily scan", exact: true }).first().scrollIntoViewIfNeeded();
  const freshPanel = page.locator("section", { has: page.getByRole("heading", { name: "Daily scan", exact: true }) });
  await freshPanel.getByText(/Accepted community sources \(1\)/).waitFor();
  await freshPanel.getByRole("checkbox", { name: /Daily settings source/ }).check();
  const cap = freshPanel.getByLabel("Daily priority set");
  await cap.fill("13");
  if (!(await freshPanel.getByRole("button", { name: "Save daily scan" }).isDisabled())) {
    throw new Error("source cap above 12 did not disable Save");
  }
  await expect(cap).toHaveValue("13");
  await freshPanel.getByText(/^1 selected ·/).waitFor();
  await expect(freshPanel.getByRole("checkbox", { name: /Daily settings source/ })).toBeChecked();
  step("source count and over-cap validation are visible without silently dropping a source");

  await cap.fill("1");
  const time = dailyTimeField(freshPanel).locator('input[type="time"]');
  await time.fill("");
  await freshPanel.getByRole("button", { name: "Save daily scan" }).click();
  await freshPanel.getByText("Choose a valid time, runtime, and source limit from 1 to 12, with no more daily sources than the limit.").waitFor();
  step("an invalid local time returns actionable server feedback");

  const future = futureDenverTime();
  await time.fill(future);
  const freshRuntime = freshPanel.getByLabel("Writing model");
  await freshRuntime.selectOption("claude-haiku");
  await freshPanel.getByRole("button", { name: "Save daily scan" }).click();
  await freshPanel.getByText("Daily scan settings saved.").waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Daily scan", exact: true }).first().scrollIntoViewIfNeeded();
  const persistedPanel = page.locator("section", { has: page.getByRole("heading", { name: "Daily scan", exact: true }) });
  if ((await dailyTimeField(persistedPanel).locator('input[type="time"]').inputValue()) !== future) throw new Error("saved local time did not persist");
  if ((await persistedPanel.getByLabel("Writing model").inputValue()) !== "claude-haiku") throw new Error("saved runtime did not persist");
  if (!(await persistedPanel.getByRole("checkbox", { name: /Daily settings source/ }).isChecked())) throw new Error("saved source selection did not persist");
  step("disabled future schedule saves and survives a real reload");

  const other = await context.newPage();
  observePage(other, "daily-second-tab");
  other.setDefaultTimeout(45_000);
  await other.goto(`${base}/desk/ops/daily-scan`, { waitUntil: "domcontentloaded" });
  await other.getByRole("heading", { name: "Daily scan", exact: true }).first().scrollIntoViewIfNeeded();
  const otherPanel = other.locator("section", { has: other.getByRole("heading", { name: "Daily scan", exact: true }) });
  await otherPanel.getByRole("heading", { name: "Daily scan", exact: true }).waitFor();
  await otherPanel.getByLabel("Daily priority set").fill("3");
  await persistedPanel.getByLabel("Daily priority set").fill("2");
  await persistedPanel.getByRole("button", { name: "Save daily scan" }).click();
  await persistedPanel.getByText("Daily scan settings saved.").waitFor();
  page = other;
  await otherPanel.getByRole("button", { name: "Save daily scan" }).click();
  await otherPanel.getByText("The schedule changed in another window. Refresh and try again.").waitFor();
  await otherPanel.getByRole("button", { name: "Reload latest settings" }).click();
  await otherPanel.getByText("Latest settings reloaded.").waitFor();
  await expect.poll(() => otherPanel.getByLabel("Daily priority set").inputValue(), { timeout: 10_000 }).toBe("2");
  step("a stale second tab gets an explicit conflict and reload path");

  await otherPanel.getByLabel("Daily priority set").fill("13");
  await otherPanel.getByRole("button", { name: "Pause daily scan" }).click();
  await otherPanel.getByText("Daily scan paused. Unsaved edits retained.").waitFor();
  if ((await otherPanel.getByLabel("Daily priority set").inputValue()) !== "13") throw new Error("pause discarded dirty edits");
  step("pause works with invalid dirty edits and retains them");

  mkdirSync(evidenceDir, { recursive: true });
  await otherPanel.screenshot({ path: join(evidenceDir, "daily-scan-settings-desktop.png") });
  await other.setViewportSize({ width: 390, height: 844 });
  if (!(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) {
    throw new Error("daily scan panel has horizontal overflow at 390px");
  }
  await otherPanel.screenshot({ path: join(evidenceDir, "daily-scan-settings-mobile.png") });
  await chooseDeskAppearance(other);
  if (!(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) {
    throw new Error("daily scan panel has horizontal overflow at 390px in dark large-text mode");
  }
  await otherPanel.screenshot({ path: join(evidenceDir, "daily-scan-settings-mobile-dark-large.png") });
  await other.reload({ waitUntil: "domcontentloaded" });
  await other.getByRole("heading", { name: "Daily scan", exact: true }).first().scrollIntoViewIfNeeded();
  const cleanupPanel = other.locator("section", { has: other.getByRole("heading", { name: "Daily scan", exact: true }) });
  await cleanupPanel.getByRole("button", { name: "Resume daily scan" }).click();
  await cleanupPanel.getByText("Daily scan resumed.").waitFor();
  if (await cleanupPanel.getByRole("checkbox", { name: /Run once each day/ }).isChecked()) {
    throw new Error("cleanup unexpectedly enabled the daily schedule");
  }
  await other.close();
  page = originalPage;
  step("cleanup leaves the future schedule disabled, so no automatic scan can become due");
}

async function fileQueueLead(headline, why) {
  /*
    Filing a lead by hand moved with the redesign: the page-level
    `details.file-form` accordion on the Queue is gone and the same four fields
    live in the redesign's one "File a lead" dialog (desk.queue.tsx:884-912).
    The walk reaches it through the queue's own `#file-lead` hash, and the
    dialog's "File lead" primary submits the form, so `required` and `minLength`
    still run. Every assertion below is unchanged.

    It used to reach that dialog one step earlier, by clicking Today's
    "+ Add a lead", which was a link to this same hash. Unit BN mounted the
    drawn `AddLeadDialog` on that button (desk.index.tsx:941), so the press no
    longer navigates and no longer lands on this form -- the drawn dialog has
    no Headline/Why-now fields and does not open the saved story page. The
    destination is unchanged, so the walk names it directly; the hash is the
    door ten CI fixtures build their setup through and unit BN kept it opening
    this exact form (desk.queue.tsx:1054-1061).
  */
  await page.goto(`${base}/desk/queue#file-lead`, { waitUntil: "domcontentloaded" });
  const form = page.getByRole("dialog", { name: "File a lead" });
  await form.waitFor({ timeout: 45_000 });
  await form.getByLabel("Headline").fill(headline);
  await form.getByLabel("Why now").fill(why);
  await form.getByRole("button", { name: "File lead", exact: true }).click();
  await expect(page).toHaveURL(/\/desk\/story\/\d+$/);
  /*
    The story page's headline box is labelled with the drawn words (unit CW),
    "Headline · yours", so the box's accessible name is that whole label --
    the same rule desk-chrome.tsx records for the old "Edit" span. The
    assertion is unchanged: the box the walking editor lands in holds the
    headline they filed.
  */
  await expect(page.getByRole("textbox", { name: "Headline · yours", exact: true })).toHaveValue(
    headline,
  );
}

async function persistSuppliedScope(headline, why) {
  await fileQueueLead(headline, why);
  await page.getByRole("button", { name: /^Model & research · / }).click();

  // Draft performs the real saveReportingNotes call first. Hold only its
  // second, model-bearing draftLead request and abort it: the stored scope is
  // now supplied-only while the lead remains New, and no model call, fetch,
  // or fabricated application response reached the worker.
  await page.getByLabel("Drafting scope").selectOption("supplied");
  await page.getByLabel("Writing model").selectOption("claude-frontier");
  let heldDraftRoute;
  let markDraftHeld;
  const draftHeld = new Promise((resolve) => {
    markDraftHeld = resolve;
  });
  const holdDraftLead = async (route) => {
    const request = route.request();
    if (
      request.method() === "POST" &&
      request.headers()["x-tsr-serverfn"] === "true" &&
      request.postData()?.includes("modelChoice")
    ) {
      heldDraftRoute = route;
      markDraftHeld();
      return;
    }
    await route.continue();
  };
  await page.route("**/*", holdDraftLead);
  await page.getByRole("button", { name: "Draft with AI", exact: true }).click();
  await draftHeld;
  if (!heldDraftRoute)
    throw new Error("supplied-scope setup did not hold the model-bearing draft request");
  expectedFixtureTimeoutErrors += 1;
  await heldDraftRoute.abort("timedout");
  await page.unroute("**/*", holdDraftLead);
}

/**
 * Batch drafting uses two locally filed supplied-material leads. Their scopes
 * are persisted through real notes requests while the model calls are held,
 * so the actual batch worker can complete against the signed-in fake Claude
 * CLI without source search or network traffic.
 *
 * BF5 (redesign p2a) -- choosing the leads moved. The old panel's per-lead
 * "Include <headline> in the batch draft" checkboxes are gone; the one
 * checkbox a queue row has is the table's own "Select <headline> for
 * deletion", it feeds the bulk strip above the table, and that strip's
 * "Start N stories" press is what opens the "Draft the selected leads"
 * dialog. The dialog copies the strip's selection as it opens, so what it
 * queues cannot drift from what the strip said it would. Every assertion
 * keeps its meaning: the desk's suggestion still preserves the editor's own
 * picks (now named in the dialog's "Leads in this batch" list), a batch past
 * the usual five still opens and asks for the editor's approval (D32: a gate
 * warns, it never stands the press down), and the two chosen leads still
 * reach Claude Sonnet and come back as reviewable drafts across a reload.
 */
async function draftBatchJourney() {
  const first = `Library storytime registration ${stamp}`;
  const second = `Recreation center fall league deadline ${stamp}`;
  const extras = [
    `Library board agenda ${stamp}`,
    `Parks trail cleanup ${stamp}`,
    `Community concert schedule ${stamp}`,
    `Recycling pickup reminder ${stamp}`,
  ];
  await persistSuppliedScope(first, "Registration opens for the library program.");
  await persistSuppliedScope(second, "Residents need the recreation deadline.");
  for (const headline of extras) {
    await fileQueueLead(headline, "A locally filed lead used only to verify the selection cap.");
  }

  await page.goto(`${base}/desk/queue`, { waitUntil: "domcontentloaded" });

  const rowChoice = (headline) =>
    page.getByRole("checkbox", { name: `Select ${headline} for deletion`, exact: true });
  const bulkStrip = page.getByRole("region", { name: "Bulk actions for the leads shown" });
  const startPress = (count) =>
    bulkStrip.getByRole("button", {
      name: `Start ${count} ${count === 1 ? "story" : "stories"} from the selected leads`,
      exact: true,
    });
  const openBatchDialog = async (count) => {
    await startPress(count).click();
    const dialog = page.getByRole("dialog", { name: "Draft the selected leads" });
    await dialog.locator("#draft-batch").waitFor({ timeout: 45_000 });
    return dialog;
  };
  // The dialog is modal, so the table behind it is aria-hidden while it is
  // open: the row checkboxes can only be driven with it shut.
  const closeBatchDialog = async (dialog) => {
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
  };
  const batchList = (dialog) => dialog.getByRole("list", { name: "Leads in this batch" });

  await rowChoice(first).waitFor({ timeout: 45_000 });
  await rowChoice(first).check();
  await rowChoice(second).check();
  let batch = await openBatchDialog(2);
  await batch.getByText("2 selected").waitFor();

  // "Suggested focus size" only decides what the desk proposes: choosing it
  // must leave the editor's own picks alone, and the dialog names them.
  await batch.getByLabel("Suggested focus size").selectOption("5");
  await batch.getByText("2 selected").waitFor();
  await expect(batchList(batch).getByRole("listitem")).toHaveCount(2);
  await expect(batchList(batch).getByText(first, { exact: true })).toHaveCount(1);
  await expect(batchList(batch).getByText(second, { exact: true })).toHaveCount(1);
  const addSuggested = batch.getByRole("button", { name: /^Add suggested focus/ });
  const offered = Number(/\((\d+)\)/.exec(await addSuggested.innerText())?.[1] ?? "0");
  if (offered < 1) throw new Error("the desk offered no suggested focus to add");
  await addSuggested.click();
  await batch.getByText(`${2 + offered} selected`).waitFor();
  await expect(batchList(batch).getByRole("listitem")).toHaveCount(2 + offered);
  await expect(batchList(batch).getByText(first, { exact: true })).toHaveCount(1);
  await expect(batchList(batch).getByText(second, { exact: true })).toHaveCount(1);
  // desk-copy.ts ranks the suggestion by score, then newest, then id, and
  // always keeps the first of that order. extras[3] was filed last, so it is
  // the lead the desk proposes first.
  await expect(batchList(batch).getByText(extras[3], { exact: true })).toHaveCount(1);
  step("suggested focus adds the newest eligible lead while preserving manual selections");

  // Five is the usual size, not a cap that stands down: at five the desk
  // offers nothing more to add and says so with "(0)" (D32: a policy gate is
  // a warning, never a block).
  await closeBatchDialog(batch);
  for (const headline of extras.slice(0, 3)) {
    await rowChoice(headline).check();
  }
  await bulkStrip.getByText("5 selected", { exact: true }).waitFor();
  batch = await openBatchDialog(5);
  await batch.getByText("5 selected").waitFor();
  await batch.getByRole("button", { name: /^Add suggested focus \(0\)/ }).waitFor();
  // A sixth selected lead no longer disables the press that opens the batch:
  // there is no size cap any more (d6a9ec67 removed the 1-to-5 warning and the
  // "larger batch asks for your approval" line), so six opens the same dialog
  // with all six named.
  await closeBatchDialog(batch);
  await rowChoice(extras[3]).check();
  await bulkStrip.getByText("6 selected", { exact: true }).waitFor();
  await expect(startPress(6)).toBeEnabled();
  batch = await openBatchDialog(6);
  await batch.getByText("6 selected").waitFor();
  await closeBatchDialog(batch);
  for (const headline of extras) {
    await rowChoice(headline).uncheck();
  }
  // Back to the editor's own two: the strip and a freshly opened dialog both
  // say two again, which is the old "2 of 5 selected" assertion.
  await bulkStrip.getByText("2 selected", { exact: true }).waitFor();
  batch = await openBatchDialog(2);
  await batch.getByText("2 selected").waitFor();
  await expect(batchList(batch).getByRole("listitem")).toHaveCount(2);

  // DHD1-2 renamed this picker on the Batch dialog; the strip behind it reads
  // the same label, so the name is the dialog's own.
  const runtime = batch.getByLabel("Model for these stories");
  // Same DHE1-1 pending line as the daily row above: wait for the connections
  // query to settle before counting the models this picker offers.
  await runtime
    .locator('option[value="custom-connections-loading"]')
    .waitFor({ state: "detached", timeout: 45_000 });
  /* A gemini-cli row carries " · <status>" (model-picker.tsx), and the status
     is the server's honest reason whenever the program is missing. The list is
     about which models are offered, so the suffix is not part of the name. */
  const labels = (await runtime.locator("option").allInnerTexts()).map((line) =>
    line.split("—")[0].replace(/\s+·\s+.*$/, "").trim(),
  );
  const expected = [
    "Automatic",
    "Codex Astra 6",
    "Codex Sol 6.1",
    "Codex Luna 6",
    "Gemini 3.8 Flash (Pro plan)",
    "Gemini 3.1 Pro (Pro plan)",
    "Claude Fable 5.2",
    "Claude Opus 5.5",
    "Claude Sonnet 5.5",
    "Claude Haiku 5.5",
    "Local model",
    "DeepSeek v4.1 Flash 1214",
  ];
  if (JSON.stringify(labels) !== JSON.stringify(expected)) {
    throw new Error(`batch writing-model labels differ: ${JSON.stringify(labels)}`);
  }
  await runtime.selectOption("claude-sonnet");
  await batch.getByRole("button", { name: "Start 2 stories", exact: true }).click();
  await batch.getByText("Draft batch started with Claude Sonnet 5.5.").waitFor();

  // The batch's own results render inside the dialog too, so the walk reloads
  // and opens it again -- on one lead that is still New, since starting the
  // batch stood the strip's selection down and a reload cannot carry one.
  await closeBatchDialog(batch);
  await page.reload({ waitUntil: "domcontentloaded" });
  await rowChoice(extras[0]).waitFor({ timeout: 45_000 });
  await rowChoice(extras[0]).check();
  batch = await openBatchDialog(1);
  await batch.getByText(/Batch #\d+ · Claude Sonnet/).waitFor();
  await batch.getByRole("link", { name: `Open current story workbench: ${first}`, exact: true }).waitFor();
  await batch.getByRole("link", { name: `Open current story workbench: ${second}`, exact: true }).waitFor();

  // The offline fake returns valid draft JSON without verified evidence.
  // Polling must stop only after both durable drafts render with the required
  // editor-review warning, then the queue count must refresh from New to
  // Drafted instead of retaining stale pre-batch rows. The count lives behind
  // the modal, so the dialog is shut before it is read.
  await expect
    .poll(
      async () => {
        const states = await batch.locator("[data-draft-batch-status]").allTextContents();
        return states.length === 2 && states.every((state) => /^Batch saved draft #\d+ — review required$/.test(state.trim()));
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  await closeBatchDialog(batch);
  // Filing each of the six leads now creates its blank workbench draft.
  // The nav counts draft rows, including those four still-blank fixtures;
  // the two completed batch drafts were asserted separately above.
  await expect
    .poll(
      () => page.getByRole("link", { name: /^Drafts\b/ }).innerText(),
      { timeout: 10_000 },
    )
    .toMatch(/^Drafts\s*6$/);
  step("the Batch dialog sends two selected leads to exact Claude Sonnet, saves review warnings, and refreshes the Drafted queue count");
}

async function routineNoticePermissionsJourney(context, observePage) {
  await addRoutineNoticeFixtureSource();
  await page.goto(`${base}/desk/ops/routine-notices`, { waitUntil: "domcontentloaded" });
  // The card's own screen (0.6.81, unit CX2), which still carries the anchor
  // the summary card carries. The jump button read "Routine notices" while the
  // panel's heading is "Routine notice permissions", so the anchor is the
  // unambiguous way to name the same card.
  await page.locator("#ops-panel-routine-notices").scrollIntoViewIfNeeded();
  const panel = page.locator("#routine-notice-permissions");
  await panel.getByRole("heading", { name: "Routine notice permissions", exact: true }).waitFor();
  await panel
    .getByText(
      "Permissions alone never publish. Preview and explicitly activate routine editions below.",
    )
    .waitFor();
  await panel.getByText("No source-and-format permissions are saved.").waitFor();
  const sourcesHref = await panel.getByRole("link", { name: "Open Sources" }).getAttribute("href");
  if (!sourcesHref?.includes("/desk/sources"))
    throw new Error("routine permissions source link is missing");
  const linked = await context.newPage();
  observePage(linked, "routine-sources-link");
  await linked.goto(`${base}${sourcesHref}`, { waitUntil: "domcontentloaded" });
  await linked
    .getByRole("heading", { level: 1, name: "Sources & scan", exact: true })
    .waitFor();
  await linked.close();
  step("owner sees empty routine permissions, separate activation, and the source link");

  await panel
    .getByRole("checkbox", { name: "Routine notice fixture source — Library notices" })
    .check();
  await panel
    .getByRole("checkbox", { name: "Routine notice fixture source — Waste and recycling schedules" })
    .check();
  await panel.getByRole("button", { name: "Save routine permissions" }).click();
  await panel
    .getByText(
      "Permissions saved. Permissions alone do not activate routine editions.",
    )
    .waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#ops-panel-routine-notices").scrollIntoViewIfNeeded();
  const reloaded = page.locator("#routine-notice-permissions");
  if (
    !(await reloaded
      .getByRole("checkbox", { name: "Routine notice fixture source — Library notices" })
      .isChecked())
  ) {
    throw new Error("saved routine permission did not survive reload");
  }
  if (
    !(await reloaded
      .getByRole("checkbox", { name: "Routine notice fixture source — Waste and recycling schedules" })
      .isChecked())
  ) {
    throw new Error("saved unsupported routine permission did not survive reload");
  }
  await reloaded
    .getByText(/Revision 1/)
    .first()
    .waitFor();
  step("a source-format permission saves and survives a real reload without activating editions");

  const checks = reloaded.locator("#routine-notice-checks");
  await checks.getByRole("heading", { name: "Manual notice checks", exact: true }).waitFor();
  await checks
    .getByText(
      "Manual structural check only. It creates no lead, draft, article, scheduled work, or publication.",
    )
    .waitFor();
  const libraryCheck = checks.locator("li", { hasText: "Library notices" });
  const unavailableCheck = checks.locator("li", { hasText: "Waste and recycling schedules" });
  await libraryCheck.getByRole("button", { name: "Check captured notices" }).waitFor();
  await unavailableCheck.getByRole("button", { name: "Check captured notices" }).waitFor();
  step("saved source-format pairs expose manual checks without activating publication");

  const automationPanel = page.locator("#routine-notice-automation");
  await automationPanel.getByText("No automatic edition runs yet.").waitFor();
  const libraryAutomation = automationPanel.locator("div", {
    hasText: "Routine notice fixture source · library-notice",
  }).last();
  await libraryAutomation.getByRole("checkbox").check();
  await libraryAutomation.getByPlaceholder("Authoritative issuer").fill("Town Library");
  await libraryAutomation.getByPlaceholder("Locality").fill("Town");
  await libraryAutomation
    .getByPlaceholder("Public attribution URL")
    .fill("https://example.com/library-calendar");
  await libraryAutomation.getByPlaceholder("Area or branch (when required)").fill("Main branch");
  await automationPanel.getByRole("button", { name: "Save paused settings" }).click();
  await automationPanel.getByText("Routine editions are paused.").waitFor();
  step("owner saves explicit attribution and branch settings without activating editions");

  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page, "manual notice checks have horizontal overflow at 390px");
  await chooseDeskAppearance(page);
  await assertNoHorizontalOverflow(
    page,
    "manual notice checks have horizontal overflow at 390px in dark large-text mode",
  );
  step("manual notice checks remain readable at a narrow width in dark large-text mode");

  const other = await context.newPage();
  observePage(other, "routine-second-tab");
  other.setDefaultTimeout(45_000);
  await other.goto(`${base}/desk/ops/routine-notices`, { waitUntil: "domcontentloaded" });
  await other.locator("#ops-panel-routine-notices").scrollIntoViewIfNeeded();
  const otherPanel = other.locator("#routine-notice-permissions");
  await otherPanel
    .getByRole("heading", { name: "Routine notice permissions", exact: true })
    .waitFor();
  await otherPanel
    .getByRole("checkbox", { name: "Daily settings source — Community and arts event logistics" })
    .check();
  await reloaded
    .getByRole("checkbox", { name: "Daily settings source — Parks and recreation notices" })
    .check();
  await reloaded.getByRole("button", { name: "Save routine permissions" }).click();
  await reloaded.getByText(/Permissions saved\. Permissions alone/).waitFor();
  await otherPanel.getByRole("button", { name: "Save routine permissions" }).click();
  await otherPanel.getByText("Routine notice settings changed. Reload before saving.").waitFor();
  await otherPanel.getByRole("button", { name: "Reload latest settings" }).click();
  await otherPanel.getByText("Latest routine permissions reloaded.").waitFor();
  step("a stale routine-permissions tab gets an explicit conflict and reload path");

  await other.goto(`${base}/desk/sources`, { waitUntil: "domcontentloaded" });
  // On watch is drawn as `div.astra-row.src` rows since Redesign p2c, and its
  // reject button reads "Remove" -- one click deeper, under "More ▾", because
  // the drawn active row keeps two buttons on its single line (BJ3 item 1).
  // The Suggested and Rejected tables still say "Drop", so both markup shapes
  // are named here.
  const sourceRow = other.locator("tr, .astra-row.src", { hasText: "Daily settings source" });
  await sourceRow.locator("details.row-more > summary").click();
  await sourceRow
    .locator(".row-more-panel")
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  // FB7 (batch 8): Remove is a two-press confirm. The first press only arms it
  // ("Yes, remove" / "Keep" appear); the source is not removed until the second.
  await other.getByRole("button", { name: "Yes, remove", exact: true }).click();
  await other.getByRole("button", { name: /^Rejected / }).click();
  await other.getByRole("heading", { name: "Rejected", exact: true }).waitFor();
  await other.goto(`${base}/desk/ops/routine-notices`, { waitUntil: "domcontentloaded" });
  await other.locator("#ops-panel-routine-notices").scrollIntoViewIfNeeded();
  await other.reload({ waitUntil: "domcontentloaded" });
  await other.locator("#ops-panel-routine-notices").scrollIntoViewIfNeeded();
  await otherPanel.getByText("Saved permissions need attention").waitFor();
  await otherPanel
    .getByText(/Saved address: https:\/\/daily-settings-/)
    .first()
    .waitFor();
  await otherPanel.getByRole("checkbox", { name: "Pause routine notice permissions" }).check();
  let releaseDelayedRoutineSave;
  const delayedRoutineSave = new Promise((resolve) => {
    releaseDelayedRoutineSave = resolve;
  });
  let enteredDelayedRoutineSave;
  const routineSaveEntered = new Promise((resolve) => {
    enteredDelayedRoutineSave = resolve;
  });
  let holdRoutineSave = true;
  await other.route("**/*", async (route) => {
    const request = route.request();
    if (
      holdRoutineSave &&
      request.method() === "POST" &&
      request.postData()?.includes('"approvals"')
    ) {
      holdRoutineSave = false;
      enteredDelayedRoutineSave();
      await delayedRoutineSave;
    }
    await route.continue();
  });
  await otherPanel.getByRole("button", { name: "Save routine permissions" }).click();
  await routineSaveEntered;
  const pauseControl = otherPanel.getByRole("checkbox", {
    name: "Pause routine notice permissions",
  });
  const revokeControls = otherPanel.getByRole("button", {
    name: "Revoke saved permission",
    exact: true,
  });
  /*
    The lock is waited for, not sampled, and the claim is unchanged: the panel
    must be locked while its save is in flight, and if it never locks these two
    assertions fail exactly as before.

    Why the wait. The save's request is in flight (this walk holds it), which is
    a fact about the network; the panel's `save.isPending` render is a fact
    about React, and React commits it on the next frame. Sampling the DOM in
    between is a race this walk used to win by accident: every server function
    call used to run a client middleware that awaited a dynamic `import()`
    before the POST left the browser, and that latency put the request behind
    the commit. GR-B (`1dcc586b`, the Grok preview removal) deleted that
    middleware as dead preview machinery, and the POST now leaves inside the
    click handler -- measured 2026-09-30 in the built app: request intercepted
    at page-clock 187ms, panel locked at 200ms, so this walk failed
    deterministically on a correct desk. Same panel, same rule, one frame.
  */
  const lockedWithin = async (control, message) => {
    const deadline = Date.now() + 5_000;
    while (!(await control.isDisabled()) && Date.now() < deadline) {
      await other.waitForTimeout(25);
    }
    if (!(await control.isDisabled())) throw new Error(message);
  };
  await lockedWithin(pauseControl, "pause stayed editable while its save was pending");
  await lockedWithin(revokeControls.first(), "revoke stayed editable while its save was pending");
  releaseDelayedRoutineSave();
  await otherPanel.getByText(/Permissions saved\. Permissions alone/).waitFor();
  await other.unroute("**/*");
  await otherPanel.getByText("Paused", { exact: true }).waitFor();
  await otherPanel
    .getByText(/Saved address: https:\/\/daily-settings-/)
    .first()
    .waitFor();
  step("pausing retains an invalid recorded permission until the owner explicitly revokes it");

  while (
    await otherPanel.getByRole("button", { name: "Revoke saved permission", exact: true }).count()
  ) {
    await otherPanel
      .getByRole("button", { name: "Revoke saved permission", exact: true })
      .first()
      .click();
  }
  await otherPanel.getByRole("button", { name: "Save routine permissions" }).click();
  await otherPanel
    .getByText(/Revoked/)
    .first()
    .waitFor();
  if (await otherPanel.getByText("Saved permissions need attention").isVisible()) {
    throw new Error("explicit revocation left an invalid routine permission behind");
  }
  mkdirSync(evidenceDir, { recursive: true });
  await otherPanel.screenshot({
    path: join(evidenceDir, "routine-notice-permissions-desktop.png"),
  });
  await other.setViewportSize({ width: 390, height: 844 });
  if (!(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) {
    throw new Error("routine notice permissions have horizontal overflow at 390px");
  }
  await otherPanel.screenshot({ path: join(evidenceDir, "routine-notice-permissions-mobile.png") });
  await chooseDeskAppearance(other);
  if (!(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) {
    throw new Error(
      "routine notice permissions have horizontal overflow at 390px in dark large-text mode",
    );
  }
  await otherPanel.screenshot({
    path: join(evidenceDir, "routine-notice-permissions-mobile-dark-large.png"),
  });
  await other.close();
  step("routine permissions can pause and revoke without creating a publication");
}

async function main() {
  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(45_000);

  const consoleErrors = [];
  const note = (text) => {
    if (expectedFixtureTimeoutErrors > 0 && /net::ERR_TIMED_OUT/.test(text)) {
      expectedFixtureTimeoutErrors -= 1;
      return;
    }
    consoleErrors.push(`[after: ${done[done.length - 1] ?? "start"} | ${page.url()}] ${text}`);
  };
  const observePage = (target, label) => {
    target.on("pageerror", (e) => note(`${label}: ${String(e.message ?? e).slice(0, 200)}`));
    target.on("console", (m) => {
      if (m.type() === "error") note(`${label}: ${m.text().slice(0, 200)}`);
    });
  };
  observePage(page, "daily-first-tab");

  console.log(`scan desk: ${base}`);
  if (dailySettings) {
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(join(evidenceDir, "daily-scan-test-owner.json"), JSON.stringify({ email }, null, 2));
    console.log(`daily settings test owner: ${email}`);
  }
  await ownTheDesk();
  await theScreenRenders();
  if (dailySettings) await dailySettingsJourney(context, observePage);
  if (dailySettings) await routineNoticePermissionsJourney(context, observePage);
  await draftBatchJourney();

  await browser.close();
  if (consoleErrors.length) {
    console.error(JSON.stringify({ ok: false, consoleErrors, completed: done }, null, 2));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, completed: done }, null, 2));
}

main().catch(dump);
