#!/usr/bin/env node
/**
 * The release walk, as a script: one story through the whole Publish path on
 * the throwaway Test server (:3400), in minutes instead of an hour.
 *
 * Scott chose this on Nov 1 2026 ("Plan B"): the release gate keeps its
 * real Publish press, but a script does it instead of a 70-minute agent walk.
 * It covers the path the release-path skill lists:
 *   sign in -> file a lead -> write the draft -> Publish (bar and confirm
 *   button words recorded) -> "On the paper" -> public story page ->
 *   Published list -> Drafts no longer lists it -> front page lists it.
 * Then the Start walk runs, after the Publish steps so neither result can
 * hide the other: open Drafts and record its count, open the Queue, tick 3
 * leads that can be drafted, press the strip's "Start 3 stories", check the
 * dialog lists all 3 and its confirm button reads "Start 3 stories", press
 * that button, and open Drafts again to see the count up by 3 with the 3
 * headlines listed and no error box. The Start press starts 3 real AI
 * drafting jobs on the Test server; the walk does not wait for the model to
 * finish writing, it checks that the batch was started and the drafts landed
 * on the Desk.
 *
 * It writes a Markdown report that ends with `PUBLISH-WALK: PASS|FAIL` and
 * then `START-WALK: PASS|FAIL` (or `START-WALK: SKIPPED` when
 * TEST_WALK_SKIP_START=1), one per line, the lines the release gate reads.
 * The exit code is 0 only when both pass (only the Publish result matters
 * when the Start walk is skipped). The release gate does NOT accept SKIPPED.
 *
 *   TEST_WALK_PASSWORD_FILE=C:\...\test-owner.private \
 *   TEST_WALK_REPORT=C:\Users\scott\Desktop\Goals\TownReporter-WALK-SCRIPTED-....md \
 *   node scripts/test-server-publish-walk.mjs
 *
 * Settings (all optional except the password file):
 *   TEST_WALK_BASE_URL       default http://127.0.0.1:3400
 *   TEST_WALK_EMAIL          default test-owner@townreporter.test
 *   TEST_WALK_PASSWORD_FILE  file that holds the Test login (read, never printed)
 *   TEST_WALK_APP_DIR        the Test server's code folder; its HEAD goes in the report
 *   TEST_WALK_REPORT         report path (default: ./test-server-publish-walk-report.md)
 *   TEST_WALK_SKIP_START     exactly "1": skip the Start steps (CI's fresh app has
 *                            no queue leads or model); the report ends with
 *                            `START-WALK: SKIPPED`, which the release gate does
 *                            NOT accept. Anything else runs the Start steps.
 *
 * It refuses the production port (3000) and the Dev port (3100): this walk
 * presses Publish for real, and that belongs on the Test copy only.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { confirmSectionAndWaitForPublishable } from "./confirm-section-step.mjs";
import { checkBatchDialog, newAlertsSince } from "./batch-dialog-checks.mjs";

const base = checkedUrl(process.env.TEST_WALK_BASE_URL || "http://127.0.0.1:3400").replace(/\/$/, "");
const port = Number(new URL(base).port || 80);
if (port === 3000 || port === 3100) {
  console.error(`Refusing ${base}: this walk publishes for real, so it runs on the Test server only.`);
  process.exit(2);
}
const email = process.env.TEST_WALK_EMAIL || "test-owner@townreporter.test";
const passwordFile = process.env.TEST_WALK_PASSWORD_FILE;
if (!passwordFile) {
  console.error("Set TEST_WALK_PASSWORD_FILE to the file that holds the Test login.");
  process.exit(2);
}
const reportPath = process.env.TEST_WALK_REPORT || "test-server-publish-walk-report.md";
const appDir = process.env.TEST_WALK_APP_DIR || "";
const skipStart = process.env.TEST_WALK_SKIP_START === "1";

const stamp = new Date();
const tag = stamp.toISOString().replace(/[-:T]/g, "").slice(0, 12);
const headline = `Scripted release walk: council posts a water plant notice ${tag}`;
const why = "The scripted release walk files this lead to prove the Publish path.";
const body =
  `Testerville City Council posted a notice about the water plant (${tag}). ` +
  "This story was written by the scripted release walk on the Test server.";

const steps = [];
const pageErrors = [];
const started = Date.now();

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = (await fn()) ?? "";
    steps.push({ name, ok: true, detail: String(detail), ms: Date.now() - t0 });
  } catch (err) {
    steps.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 });
    throw err;
  }
}

function testCommit() {
  if (!appDir) return "not given (set TEST_WALK_APP_DIR)";
  try {
    return execFileSync("git", ["-C", appDir, "log", "-1", "--format=%H %s"], { encoding: "utf8" }).trim();
  } catch (err) {
    return `could not read: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function writeReport(publishPass, startPass) {
  const seconds = Math.round((Date.now() - started) / 1000);
  const lines = [
    `# TownReporter scripted release walk`,
    ``,
    `- When: ${stamp.toISOString()}`,
    `- Server: ${base}`,
    `- Test server code: ${testCommit()}`,
    `- Story headline: ${headline}`,
    `- Time: ${seconds} s`,
    `- Page errors seen: ${pageErrors.length}${pageErrors.length ? ` (first: ${pageErrors[0]})` : ""}`,
    ``,
    `| # | Step | Result | Detail | Time |`,
    `|---|---|---|---|---|`,
    ...steps.map((s, i) =>
      `| ${i + 1} | ${s.name} | ${s.ok === null ? "SKIP" : s.ok ? "PASS" : "FAIL"} | ${s.detail.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 300)} | ${(s.ms / 1000).toFixed(1)} s |`,
    ),
    ``,
    `PUBLISH-WALK: ${publishPass ? "PASS" : "FAIL"}`,
    `START-WALK: ${skipStart ? "SKIPPED" : startPass ? "PASS" : "FAIL"}`,
    ``,
  ];
  writeFileSync(reportPath, lines.join("\n"));
  return seconds;
}

/** Read the Drafts "All" pill: its number is the count of draft rows. */
async function readDraftsCount(page) {
  const filters = page.getByRole("group", { name: "Filter drafts" });
  const allPill = filters.getByRole("button", { name: /^All · \d+$/ });
  await allPill.waitFor({ timeout: 30_000 });
  const text = (await allPill.innerText()).trim();
  const m = text.match(/(\d+)\s*$/);
  if (!m) throw new Error(`could not read the Drafts count from "${text}"`);
  return { count: Number(m[1]), text };
}

/** Lead ids of the draft rows currently listed, from their story links. */
async function listedDraftLeadIds(page) {
  const hrefs = await page
    .locator("main .drafts-row a.hl-link")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href") || ""));
  return new Set(
    hrefs
      .map((href) => href.match(/\/desk\/story\/(\d+)(?:[?#]|$)/))
      .filter(Boolean)
      .map((m) => Number(m[1])),
  );
}

/** Press the Drafts footer's "Show 25 more" until every matching row is listed. */
async function loadAllDraftRows(page) {
  const more = page.locator("main .astra-list-foot button.astra-list-more");
  while ((await more.count()) > 0) {
    const before = await page.locator("main .drafts-row a.hl-link").count();
    await more.click();
    await page.waitForFunction(
      ({ before, footer }) =>
        !document.querySelector(footer) ||
        document.querySelectorAll("main .drafts-row a.hl-link").length > before,
      { before, footer: "main .astra-list-foot button.astra-list-more" },
      { timeout: 30_000 },
    );
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  // The walk talks to the Test server only: anything else, including the
  // production and Dev ports, is refused at the network layer too.
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const p = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || p === 3000 || p === 3100) {
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  page.on("pageerror", (e) => pageErrors.push(e.message.slice(0, 200)));
  let publishPass = false;
  let startPass = false;
  let signedIn = false;
  let articleUrl = "";
  let draftsBaseline = 0;
  let pickedHeadlines = [];
  let existingDraftLeadIds = new Set();
  let runningDraftLeadIds = new Set();
  try {
    await step("Sign in as the Test editor", async () => {
      const password = readFileSync(passwordFile, "utf8").trim();
      await page.goto(`${base}/login`, { waitUntil: "networkidle" });
      await page.locator("input[type=email]").fill(email);
      await page.locator("input[type=password]").first().fill(password);
      const resp = page.waitForResponse(
        (r) => r.url().includes("/sign-in/email") && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: /^sign in with email$/i }).click();
      const status = (await resp).status();
      if (status !== 200) throw new Error(`sign-in returned HTTP ${status}`);
      await page.waitForURL(/\/desk/, { timeout: 60_000 });
      signedIn = true;
      return `HTTP ${status}, now on ${new URL(page.url()).pathname}`;
    });

    await step("File a lead yourself", async () => {
      await page.goto(`${base}/desk/queue#file-lead`, { waitUntil: "domcontentloaded" });
      await page.getByLabel("Headline").fill(headline);
      await page.getByLabel("Why now").fill(why);
      await page.getByRole("button", { name: "File lead" }).click();
      await page.getByLabel("Story", { exact: true }).waitFor({ timeout: 30_000 });
      return `draft opened at ${new URL(page.url()).pathname}`;
    });

    await step("Write the draft and save it", async () => {
      await page.getByLabel("Headline").fill(headline);
      await page.getByLabel("Summary").fill(why);
      await page.getByLabel("Story", { exact: true }).fill(body);
      await confirmSectionAndWaitForPublishable(page);
      return "saved; Publish button is live";
    });

    let barWords = "";
    let confirmWords = "";
    await step("Press Publish and confirm", async () => {
      const publish = page.getByRole("button", { name: /^Publish in / });
      barWords = (await publish.innerText()).trim();
      await publish.click();
      // No warnings: "Yes, print it in <section>". Warnings: "Publish anyway in <section>".
      const confirm = page.getByRole("button", { name: /^(Yes, print it|Publish anyway in )/ });
      await confirm.waitFor({ timeout: 15_000 });
      confirmWords = (await confirm.innerText()).trim();
      await confirm.click();
      await page.getByText("On the paper").first().waitFor({ timeout: 30_000 });
      return `bar button "${barWords}", confirm button "${confirmWords}", desk says "On the paper"`;
    });

    await step("Open the public story page", async () => {
      await page.getByRole("link", { name: "Read it on the paper" }).click();
      await page.waitForURL(/\/articles\//, { timeout: 20_000, waitUntil: "commit" });
      articleUrl = page.url();
      await page.getByRole("heading", { level: 1, name: /water plant notice/i }).waitFor();
      await page.getByText(/Testerville City Council posted a notice about the water plant/).waitFor();
      return new URL(articleUrl).pathname;
    });

    await step("Public page works signed out", async () => {
      const anon = await browser.newContext();
      try {
        const p = await anon.newPage();
        const resp = await p.goto(articleUrl, { waitUntil: "domcontentloaded" });
        if (!resp || resp.status() !== 200) throw new Error(`HTTP ${resp?.status()}`);
        await p.getByRole("heading", { level: 1, name: /water plant notice/i }).waitFor();
        return "HTTP 200, headline shows";
      } finally {
        await anon.close();
      }
    });

    await step("Published list shows the story", async () => {
      await page.goto(`${base}/desk/published`, { waitUntil: "domcontentloaded" });
      // Inside <main> only: the site-wide search box keeps a hidden copy of
      // every headline, so a page-wide text match proves nothing.
      await page.locator("main").getByText(headline).first().waitFor({ timeout: 30_000 });
      return "listed";
    });

    await step("Drafts no longer lists the story", async () => {
      await page.goto(`${base}/desk/drafts`, { waitUntil: "domcontentloaded" });
      // The list must have loaded first, or "not listed" proves nothing.
      await page.locator("main").getByText("Drafts", { exact: true }).first().waitFor();
      await page.waitForLoadState("networkidle").catch(() => {});
      const n = await page.locator("main").getByText(headline).count();
      if (n !== 0) throw new Error(`Drafts still lists it ${n} time(s)`);
      return "not listed";
    });

    await step("Front page lists the story", async () => {
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      await page.locator("main").getByText(headline).first().waitFor({ timeout: 30_000 });
      return "listed";
    });

    publishPass = true;
  } catch {
    publishPass = false;
  }

  /*
    The Start walk, separate from the Publish result above: a Start failure
    must not change PUBLISH-WALK, and a Publish failure does not by itself
    decide the Start run. START-WALK stays FAIL when sign-in never succeeded
    or when any Start step fails.
  */
  if (skipStart) {
    steps.push({
      name: "Start walk: skipped",
      ok: null,
      detail: "TEST_WALK_SKIP_START=1: this app has no queue leads or model (CI)",
      ms: 0,
    });
  } else if (signedIn) {
    try {
      await step("Drafts page: record the count", async () => {
        await page.goto(`${base}/desk/drafts`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle").catch(() => {});
        const { count, text } = await readDraftsCount(page);
        draftsBaseline = count;
        await loadAllDraftRows(page);
        existingDraftLeadIds = await listedDraftLeadIds(page);
        // Read-only look at the Running filter, so the Queue step can skip
        // leads that already have a queued or running draft job.
        const filters = page.getByRole("group", { name: "Filter drafts" });
        const runningPill = filters.getByRole("button", { name: /^Running · \d+$/ });
        const runningText = (await runningPill.innerText()).trim();
        const runningCount = Number((runningText.match(/(\d+)\s*$/) || [0, 0])[1]);
        if (runningCount > 0) {
          await runningPill.click();
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.waitForTimeout(500);
          await loadAllDraftRows(page);
          runningDraftLeadIds = await listedDraftLeadIds(page);
          await filters.getByRole("button", { name: /^All · \d+$/ }).click();
          await page.waitForLoadState("networkidle").catch(() => {});
        }
        return `${text}${runningCount > 0 ? `, running ${runningCount}` : ""}`;
      });

      await step("Queue: tick 3 draftable leads", async () => {
        await page.goto(`${base}/desk/queue`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle").catch(() => {});
        // The default "Open" tab lists leads that are not killed, published
        // or held, which is the server's own "can be drafted" set. Skip any
        // lead already on the Drafts list or already drafting, so this batch
        // always adds 3 new draft rows.
        const skip = new Set([...existingDraftLeadIds, ...runningDraftLeadIds]);
        const boxes = page.getByRole("checkbox", { name: /^Select .+ for deletion$/ });
        await boxes.first().waitFor({ timeout: 30_000 });
        const chosen = [];
        const chosenIds = new Set();
        const more = page.locator("main .astra-list-foot button.astra-list-more");
        for (;;) {
          const total = await boxes.count();
          for (let i = 0; i < total && chosen.length < 3; i += 1) {
            const box = boxes.nth(i);
            const label = (await box.getAttribute("aria-label")) || "";
            const m = label.match(/^Select (.+) for deletion$/);
            if (!m) continue;
            const title = m[1].trim();
            const idText = await box.evaluate(
              (el) => el.closest("[data-triage-row]")?.getAttribute("data-triage-row") || "",
            );
            if (!/^\d+$/.test(idText)) throw new Error(`could not read the lead id for "${title}"`);
            const leadId = Number(idText);
            if (skip.has(leadId) || chosenIds.has(leadId)) continue;
            await box.check();
            chosenIds.add(leadId);
            chosen.push(title);
          }
          if (chosen.length >= 3 || (await more.count()) === 0) break;
          const before = await boxes.count();
          await more.click();
          await page.waitForFunction(
            (n) =>
              document.querySelectorAll('main input.queue-pick[aria-label$=" for deletion"]').length > n,
            before,
            { timeout: 30_000 },
          );
        }
        if (chosen.length < 3) throw new Error(`only ${chosen.length} draftable leads found on the queue`);
        pickedHeadlines = chosen;
        const strip = page.getByRole("region", { name: "Bulk actions for the leads shown" });
        await strip.getByText("3 selected", { exact: true }).waitFor({ timeout: 15_000 });
        return chosen.join(" | ");
      });

      await step("Press the strip's Start 3 stories", async () => {
        const strip = page.getByRole("region", { name: "Bulk actions for the leads shown" });
        const start = strip.getByRole("button", { name: /^Start 3 stories( from the selected leads)?$/ });
        await start.waitFor({ timeout: 15_000 });
        const words = (await start.innerText()).trim();
        if (words !== "Start 3 stories") throw new Error(`the strip button reads "${words}"`);
        if (await start.isDisabled()) throw new Error("the strip's Start 3 stories button is disabled");
        await start.click();
        return `strip button "${words}"`;
      });

      let dialogButtonWords = "";
      await step("Dialog lists the 3 leads and reads Start 3 stories", async () => {
        const dialog = page.getByRole("dialog", { name: "Draft the selected leads" });
        await dialog.waitFor({ timeout: 30_000 });
        // The leads pool loads after the dialog opens: the list appears only
        // once "Loading the leads you selected..." is gone.
        const list = dialog.getByRole("list", { name: "Leads in this batch" });
        await list.waitFor({ timeout: 30_000 });
        await dialog.getByText(/Loading the leads you selected/).waitFor({ state: "hidden" }).catch(() => {});
        const items = (await list.getByRole("listitem").allInnerTexts()).map((t) => t.trim());
        for (const h of pickedHeadlines) {
          if (!items.includes(h)) {
            throw new Error(`the dialog list is missing "${h}" (it lists: ${items.join(" | ")})`);
          }
        }
        const confirm = dialog.getByRole("button", { name: /^Start \d+ stories?$/ });
        await confirm.waitFor({ timeout: 15_000 });
        dialogButtonWords = (await confirm.innerText()).trim();
        const dialogText = await dialog.innerText();
        const problems = checkBatchDialog({
          text: dialogText,
          headlines: pickedHeadlines,
          confirmWords: dialogButtonWords,
          expectedCount: 3,
        });
        if (problems.length) throw new Error(problems.join("; "));
        return `dialog lists 3 leads, confirm button "${dialogButtonWords}"`;
      });

      await step("Press the dialog's Start 3 stories", async () => {
        const dialog = page.getByRole("dialog", { name: "Draft the selected leads" });
        const confirm = dialog.getByRole("button", { name: /^Start 3 stories$/ });
        const alertsNow = async () =>
          (await dialog.getByRole("alert").allInnerTexts().catch(() => []))
            .map((t) => t.trim().replace(/\s+/g, " "))
            .filter(Boolean);
        // The dialog also shows the previous batch, whose completed items may
        // carry a review-needed Notice. Only a NEW alert is this press failing.
        const beforeAlerts = await alertsNow();
        await confirm.click();
        // A started batch turns the primary button into "Batch started" and
        // shows a status notice; a refusal shows a new Notice kind="err", which
        // is role="alert".
        let outcome = "";
        let newAlerts = [];
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          newAlerts = newAlertsSince(beforeAlerts, await alertsNow());
          if (newAlerts.length > 0) {
            outcome = "alert";
            break;
          }
          if ((await dialog.getByRole("button", { name: /^Batch started$/ }).count()) > 0) {
            outcome = "started";
            break;
          }
          await page.waitForTimeout(200);
        }
        if (outcome === "alert") {
          throw new Error(`the dialog showed a new error: ${newAlerts.join(" / ").slice(0, 250)}`);
        }
        if (outcome !== "started") {
          newAlerts = newAlertsSince(beforeAlerts, await alertsNow());
          if (newAlerts.length > 0) {
            throw new Error(`the dialog showed a new error: ${newAlerts.join(" / ").slice(0, 250)}`);
          }
          throw new Error("no Batch started answer within 60 s");
        }
        const statuses = await dialog.getByRole("status").allInnerTexts().catch(() => []);
        const started = statuses.map((t) => t.trim()).filter((t) => /Draft batch started/i.test(t));
        return started[0] ?? 'dialog button now reads "Batch started"';
      });

      await step("Drafts shows the 3 new drafts and no error", async () => {
        await page.goto(`${base}/desk/drafts`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle").catch(() => {});
        const expected = draftsBaseline + 3;
        let count = -1;
        let text = "";
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          ({ count, text } = await readDraftsCount(page));
          if (count === expected) break;
          await page.waitForTimeout(500);
        }
        if (count !== expected) {
          throw new Error(`the Drafts pill reads "${text}", expected ${expected} (was ${draftsBaseline})`);
        }
        for (const h of pickedHeadlines) {
          await page
            .locator("main")
            .getByRole("heading", { name: h, exact: true })
            .first()
            .waitFor({ timeout: 30_000 });
        }
        const alerts = await page.locator("main").getByRole("alert").allInnerTexts().catch(() => []);
        if (alerts.length > 0) {
          throw new Error(`error box on Drafts: ${alerts.join(" / ").slice(0, 250)}`);
        }
        return `count ${draftsBaseline} -> ${count}, 3 headlines listed, no error box`;
      });

      startPass = true;
    } catch {
      startPass = false;
    }
  }

  await browser.close();
  const seconds = writeReport(publishPass, startPass);
  const allPass = skipStart ? publishPass : publishPass && startPass;
  console.log(
    JSON.stringify(
      {
        ok: allPass,
        publishPass,
        startPass,
        startSkipped: skipStart,
        seconds,
        report: reportPath,
        steps: steps.map((s) => `${s.ok === null ? "skip" : s.ok ? "ok  " : "FAIL"} ${s.name}`),
      },
      null,
      2,
    ),
  );
  process.exit(allPass ? 0 : 1);
}

main();
