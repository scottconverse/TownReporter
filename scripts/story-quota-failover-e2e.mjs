#!/usr/bin/env node
/**
 * Browser acceptance for the real Story failure that prompted this repair: an
 * uploaded packet must survive a usage limit on the model Automatic picked.
 *
 * An editor uploads a real document and leaves the writing model on Automatic.
 * A story draft on Automatic starts with Claude Sonnet (`storyLadder`,
 * provider-registry.ts). Claude's readiness probe succeeds, so the job is
 * enqueued on it, and then its first uploaded-document read comes back as a
 * usage limit. Automatic has to move the same saved document to Codex, the next
 * rung, and land a draft that still carries the packet's exact evidence marker.
 * The failure happens on the document read, not the write, so the finished
 * story proves the document survived the switch.
 *
 * The receipt on the job row names Claude while it runs (caught by the page's
 * own poll), then names Codex as what ran while still saying Automatic was asked
 * for. A mid-run hop records no skipped rung: `planAutomaticFailover` returns
 * only {next,label,reason}.
 *
 * Model-free: Claude is scripts/fakes/fake-claude-cli.mjs answering every chat
 * call with a usage limit, Codex is scripts/fakes/fake-codex-cli.mjs with
 * FAKE_CODEX_VALID_DRAFT=1. A fake DeepSeek endpoint and a fake LM Studio
 * server are up too, and the walk proves neither is needed: for a story they
 * come after Codex.
 *
 *   STORY_QUOTA_FAILOVER_BASE_URL=http://127.0.0.1:3320 \
 *   TOWNREPORTER_DEEPSEEK_BASE_URL=http://127.0.0.1:3321/v1 \
 *   CLAUDE_CLI_PATH=scripts/fakes/fake-claude-cli.mjs \
 *   FAKE_CLAUDE_SIGNED_IN=1 FAKE_CLAUDE_QUOTA_PROMPTS=1 FAKE_CLAUDE_DELAY_MS=4000 \
 *   FAKE_CLAUDE_LOG=/tmp/story-quota-claude.log \
 *   CODEX_CLI_PATH=scripts/fakes/fake-codex-cli.mjs \
 *   FAKE_CODEX_SIGNED_IN=1 FAKE_CODEX_VALID_DRAFT=1 FAKE_CODEX_DELAY_MS=1500 \
 *   node scripts/story-quota-failover-e2e.mjs
 *
 * On a machine that already runs LM Studio on 1234 with a chat model LOADED the
 * walk refuses, naming the model (see `ensureLocalServer`). Pin the rung with
 * TOWNREPORTER_QWEN_MODEL=<a model that server does not have> to run it there.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { fromCrossJSON } from "seroval";
import { checkedUrl } from "./browser-guard.mjs";
import { completeFirstRunSetup, fillPendingSetupCodeIfPresent } from "./first-run-setup-step.mjs";
import { LMSTUDIO_BASE, LMSTUDIO_PORT } from "./fakes/lmstudio-address.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** This walk's own listen ports; see scripts/integration-ports-are-unique.test.mjs. */
const PORT_STORY_QUOTA_FAILOVER = 3320;
const PORT_FAKE_DEEPSEEK = 3321;
/* The local server is not a port of this walk's own: it is LM Studio's address,
   imported so both ladder walks share one declaration (./fakes/lmstudio-address.mjs). */

const DEEPSEEK_BASE = `http://127.0.0.1:${PORT_FAKE_DEEPSEEK}/v1`;

// Verbatim from src/lib/news/provider-registry.ts and automatic-failover.ts.
const CLAUDE_LABEL = "Claude Sonnet 5.6";
const CODEX_LABEL = "Codex Sol 6.2 (balanced)";
/* The durable note is the trail "<reason> → <destination>" that
   appendStoryFailoverNote builds (automatic-failover.ts:225-239), not the
   friendly sentence; the story page prints it as "Model note: ..."
   (desk.story.$leadId.tsx:3832). */
const SWITCH_NOTE = `${CLAUDE_LABEL} reached its usage limit → ${CODEX_LABEL}`;
/** The pin, when the operator set one: the local rung then asks for this exact model. */
const PINNED_MODEL = (process.env.TOWNREPORTER_QWEN_MODEL || "").trim();

/** One line per Claude chat call (scripts/fakes/fake-claude-cli.mjs). */
const CLAUDE_LOG = (process.env.FAKE_CLAUDE_LOG || "").trim();

const base = checkedUrl(
  process.env.STORY_QUOTA_FAILOVER_BASE_URL || `http://127.0.0.1:${PORT_STORY_QUOTA_FAILOVER}`,
).replace(/\/$/, "");
const stamp = Date.now();
const marker = `AUTOMATIC_DOCUMENT_MARKER_${stamp}`;
const email = `story-quota-${stamp}@townreporter.test`;
const password = "story-quota-e2e-pass";
const snapshots = [];
const completed = [];
const fakes = [];
let page;

function step(text) {
  completed.push(text);
  console.log(`  ok    ${text}`);
}

function stopFakes() {
  for (const child of fakes) {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }
}

/** Start a fake and wait for its own "listening on" line, so nothing races the bind. */
function startFake(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, script)], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    fakes.push(child);
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
      const line = out.split("\n").find((text) => text.includes("listening on"));
      if (line) resolve(line.trim());
    });
    child.stderr.on("data", (chunk) => (out += String(chunk)));
    child.on("exit", (code) =>
      reject(new Error(`${script} exited with ${code} before it listened:\n${out.trim()}`)),
    );
    setTimeout(() => reject(new Error(`${script} never reported listening:\n${out.trim()}`)), 15_000);
  });
}

async function readJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** The state this walk cannot arrange for itself, checked loudly. */
function preconditions() {
  const problems = [];
  const declared = (process.env.TOWNREPORTER_DEEPSEEK_BASE_URL || "").replace(/\/$/, "");
  if (declared !== DEEPSEEK_BASE) {
    problems.push(
      `TOWNREPORTER_DEEPSEEK_BASE_URL must be ${DEEPSEEK_BASE} (the fake this walk starts); got ` +
        `${JSON.stringify(process.env.TOWNREPORTER_DEEPSEEK_BASE_URL ?? null)}. Without it DeepSeek ` +
        `is not enabled, and "never asked" would prove nothing.`,
    );
  }
  if (process.env.LLM_BASE_URL) {
    problems.push("LLM_BASE_URL is set: automatic pinning 'configured' would skip the whole ladder.");
  }
  if (process.env.FAKE_CODEX_VALID_DRAFT !== "1") {
    problems.push(
      "FAKE_CODEX_VALID_DRAFT=1 is required: the walk reads the draft the fake Codex CLI writes with it.",
    );
  }
  if (process.env.FAKE_CODEX_SIGNED_IN !== "1") {
    problems.push("FAKE_CODEX_SIGNED_IN=1 is required, or Codex is not ready and nothing hops.");
  }
  if (process.env.FAKE_CODEX_QUOTA_PROMPTS === "1" || process.env.FAKE_CODEX_FAIL_PROMPTS === "1") {
    problems.push(
      "FAKE_CODEX_QUOTA_PROMPTS/FAIL_PROMPTS is set: Codex is the destination, not the source. " +
        "The usage limit belongs to the fake Claude CLI (FAKE_CLAUDE_QUOTA_PROMPTS=1).",
    );
  }
  const cli = (process.env.CLAUDE_CLI_PATH || "").trim().replace(/\\/g, "/");
  if (
    !cli.endsWith("scripts/fakes/fake-claude-cli.mjs") ||
    process.env.FAKE_CLAUDE_SIGNED_IN !== "1" ||
    process.env.FAKE_CLAUDE_QUOTA_PROMPTS !== "1" ||
    !CLAUDE_LOG
  ) {
    problems.push(
      "the app needs CLAUDE_CLI_PATH=scripts/fakes/fake-claude-cli.mjs, FAKE_CLAUDE_SIGNED_IN=1, " +
        "FAKE_CLAUDE_QUOTA_PROMPTS=1 and FAKE_CLAUDE_LOG: Claude is the rung that hits its limit.",
    );
  }
  if (process.env.ANTHROPIC_API_KEY) {
    problems.push("ANTHROPIC_API_KEY is set: Claude would not go through the fake CLI.");
  }
  const offs = ["TOWNREPORTER_CLAUDE_CODE", "TOWNREPORTER_DEEPSEEK", "TOWNREPORTER_QWEN", "TOWNREPORTER_CODEX"];
  for (const off of offs) {
    if (process.env[off] === "0") problems.push(`${off}=0 switches that rung off.`);
  }
  if (problems.length) throw new Error(`preconditions:\n  ${problems.join("\n  ")}`);
}

/**
 * The local model's server: the fake in CI, the machine's own LM Studio if one
 * is already up -- but only if that rung could not run. The walk expects
 * Automatic never to need it.
 */
async function ensureLocalServer() {
  const live = await readJson(`${LMSTUDIO_BASE}/models`);
  if (live) {
    if (PINNED_MODEL) {
      const ids = (live.data ?? []).map((entry) => entry?.id).filter((id) => typeof id === "string");
      if (ids.includes(PINNED_MODEL)) {
        throw new Error(
          `a server is already on ${LMSTUDIO_BASE} and has ${PINNED_MODEL}, so the local rung could be ` +
            `tried for real. Run this walk with TOWNREPORTER_QWEN_MODEL=<a model that server ` +
            `does not have>.`,
        );
      }
      return (
        `kept the server already on ${LMSTUDIO_BASE}; it does not have the pinned ` +
        `${PINNED_MODEL} (no fake started)`
      );
    }
    const native = await readJson(`${LMSTUDIO_BASE}/api/v0/models`);
    const entries = Array.isArray(native?.data) ? native.data : [];
    const loaded = entries
      .filter((m) => m?.state === "loaded" && m?.type !== "embeddings")
      .map((m) => String(m?.id ?? ""))
      .filter(Boolean);
    if (loaded.length) {
      throw new Error(
        `a server is already on ${LMSTUDIO_BASE} with ${loaded.join(", ")} LOADED, so the local rung is ` +
          `runnable and a regressed order would write with it for real. Pin the rung with ` +
          `TOWNREPORTER_QWEN_MODEL=<a model that server does not have>, or leave the machine's ` +
          `LM Studio with nothing loaded.`,
      );
    }
    if (!entries.some((m) => typeof m?.state === "string")) {
      throw new Error(
        `a server is already on ${LMSTUDIO_BASE} but its /api/v0/models listing carries no load ` +
          `state this walk can read, so this walk cannot tell whether the local rung could run. Pin the ` +
          `rung with TOWNREPORTER_QWEN_MODEL=<a model that server does not have>.`,
      );
    }
    return (
      `kept the server already on ${LMSTUDIO_BASE}; it reports no loaded chat model ` +
      `(no fake started)`
    );
  }
  const line = await startFake("scripts/fakes/fake-lmstudio-endpoint.mjs", {
    FAKE_LMSTUDIO_PORT: String(LMSTUDIO_PORT),
  });
  return `${line} -- started because nothing answered on ${LMSTUDIO_BASE}`;
}

/**
 * Unit BW3: the composer an editor reaches is the drawn `NewStoryDialog`, opened
 * by the desk header's "+ New story" press (desk.index.tsx:956-963). The old
 * composer was a `Link` named "+ New story" onto the `#story-composer` hash, a
 * path this desk no longer draws a way into. Returns the dialog so every
 * locator stays scoped to it (the desk is still behind the modal).
 */
async function openNewStoryDialog(tabLabel) {
  await page.getByRole("button", { name: /^\+ New story/ }).click();
  const dialog = page.getByRole("dialog", { name: "New story" });
  await dialog.waitFor({ timeout: 45_000 });
  const tab = dialog.getByRole("tab", { name: tabLabel, exact: true });
  await tab.click();
  await tab.waitFor({ timeout: 10_000 });
  return dialog;
}

/**
 * The door the drawn dialog leaves open, for the walk that pressed it.
 *
 * The old composer navigated the desk to the story the instant it filed one
 * (`desk.index.tsx:455`, `void navigate({to: "/desk/story/$leadId", ...})`), so
 * a walk could press and land on the workspace. The drawn New story dialog does
 * not navigate: it starts the job and says so in its own foot note -- "Watch it
 * under Running now; it lands in Drafts" (`editor-dialog-forms.ts:312`). The
 * desk's own drafts grid is that sentence's door: one card per recent story,
 * "View progress" while it writes and "Open draft" once it is done
 * (`desk.index.tsx:1205`), so the walk lands on the same page whichever way the
 * job went -- which this walk's failover needs, since the first rung gives up
 * and the second one finishes the job while the walk is watching.
 */
async function openTheStoryJustFiled() {
  // The modal covers the desk and holds focus, so nothing behind it can be
  // pressed until it is closed. Escape is the desk's own close (`dialog.tsx:125`).
  await page.keyboard.press("Escape");
  // A fresh desk load asks for its stories immediately; a desk left open polls
  // its idle jobs only every 30 s (`job-card-state.ts:30`).
  await page.goto(`${base}/desk`, { waitUntil: "domcontentloaded" });
  const door = page
    .getByRole("region", { name: "In progress" })
    .getByRole("link", { name: /^(View progress|Open draft)$/ })
    .first();
  await door.waitFor({ timeout: 45_000 });
  await door.click();
}

async function main() {
  preconditions();

  // DeepSeek is up and healthy: for a story it comes after Codex, so it must
  // never be asked to write.
  rmSync(CLAUDE_LOG, { force: true });
  console.log(
    `  fake  ${await startFake("scripts/fakes/fake-deepseek-endpoint.mjs", {
      FAKE_DEEPSEEK_PORT: String(PORT_FAKE_DEEPSEEK),
      FAKE_DEEPSEEK_MODE: "ready",
      // D160/D162: the rung names the pinned build, so the fake must serve and report
      // that exact id, or it reads as down.
      FAKE_DEEPSEEK_MODEL: "deepseek-v4.1-flash:1214-cloud",
    })}`,
  );
  console.log(`  fake  ${await ensureLocalServer()}`);

  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  // Same wire channel the desk's own 2s polling uses (desk.story.$leadId.tsx):
  // a desk_jobs row always carries `stage` and `model_choice` as strings, which
  // is how a getLead response is told apart from every other server function,
  // on dev and on a built server alike.
  page.on("response", async (response) => {
    try {
      if (!response.url().includes("_serverFn")) return;
      if (!(response.headers()["content-type"] || "").includes("application/json")) return;
      const decoded = fromCrossJSON(await response.json(), {});
      const job = decoded?.result?.job;
      if (job && typeof job.stage === "string" && typeof job.model_choice === "string") {
        snapshots.push({ at: Date.now(), job });
      }
    } catch {
      // Other server-function responses do not have the Story payload shape.
    }
  });

  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.getByLabel("Name").fill("Story Quota Editor");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await fillPendingSetupCodeIfPresent(page);
  await page.getByRole("button", { name: "Create editor account" }).click();
  await page.getByRole("link", { name: /^Queue\b/ }).waitFor();
  await completeFirstRunSetup(page, base);
  await page.goto(`${base}/desk`, { waitUntil: "networkidle" });
  /*
    Unit BW3: the composer an editor reaches is the drawn `NewStoryDialog`
    (src/components/dialogs/editor-dialogs.tsx), opened by the desk header's own
    "+ New story" press. Tab (a) -- "AI drafts from material" -- carries the drop
    zone, the Assignment box, the scope row and the model row, which is every
    control this press uses. The old composer's "Research & section"
    details/summary is an always-visible row here, with the same two scope values
    (`writeStoryInput.researchScope`). Nothing below this point moved.
  */
  const dialog = await openNewStoryDialog("AI drafts from material");
  step("created an isolated editor and opened the drawn New story dialog");

  await dialog.getByLabel("Choose files").setInputFiles({
    name: "quota-failover-packet.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      `Longmont City Council packet test. Exact retained evidence: ${marker}. ` +
        "The council approved the packet item after public discussion.",
    ),
  });
  /*
    The drop zone lists no file names; the drawn dialog's own sentence is where
    the attachment shows. Singular, because this press attaches exactly one
    document.
  */
  await dialog.getByText("Document ready. The drafter reads it.").waitFor({ timeout: 45_000 });
  await dialog
    .getByLabel("Assignment")
    .fill("Write a short news story from the attached packet and preserve its exact evidence marker.");
  // Supplied material only, the same pin the old composer's scope select made.
  await dialog.getByLabel("Research scope").selectOption("supplied");
  assert.equal(await dialog.getByLabel("Research scope").inputValue(), "supplied");
  // A Radix dialog has no DOM id, so the assertion reads the dialog itself --
  // the node the old `#story-composer` wrapper was.
  assert.doesNotMatch(await dialog.innerText(), /Codex does not support/i);
  assert.equal(await dialog.getByLabel("Model").inputValue(), "auto");
  step("attached a real text document and kept Automatic beside the model row");

  await dialog.getByRole("button", { name: "Start drafting", exact: true }).click();
  await openTheStoryJustFiled();
  await page.getByRole("heading", { name: "Story workspace", exact: true }).waitFor();

  const visibleSwitch = page
    .getByText(`Model note: ${SWITCH_NOTE}`, { exact: true })
    .waitFor({ timeout: 45_000 });
  const deadline = Date.now() + Number(process.env.STORY_QUOTA_FAILOVER_DEADLINE_MS || 150_000);
  while (Date.now() < deadline) {
    if (await page.getByRole("button", { name: "Redraft", exact: true }).count()) break;
    const failed = snapshots.findLast((entry) => entry.job.status === "failed");
    if (failed) throw new Error(`Story job failed: ${JSON.stringify(failed.job)}`);
    await page.waitForTimeout(500);
  }
  await page.getByRole("button", { name: "Redraft", exact: true }).waitFor({ timeout: 1_000 });
  await visibleSwitch;
  step("Automatic recovered and landed a draft");

  const finished = snapshots.findLast((entry) => entry.job.status === "completed");
  assert.ok(finished, `No completed Story job observed: ${JSON.stringify(snapshots.slice(-5))}`);
  assert.equal(
    finished.job.model_choice,
    "codex-balanced",
    "The finished job should be on Codex after Claude's usage limit",
  );
  assert.equal(finished.job.failover_note, SWITCH_NOTE);
  const receipt = JSON.parse(finished.job.result_json || "{}");
  assert.equal(receipt.requestedRuntime, "auto", `receipt: ${JSON.stringify(receipt)}`);
  assert.equal(receipt.actualRuntime, "codex-balanced", `receipt: ${JSON.stringify(receipt)}`);
  // No skippedRungs: Claude answered this job's own preflight probe, so the
  // ladder passed nothing over at enqueue.
  assert.equal(
    receipt.skippedRungs,
    undefined,
    `receipt should carry no skippedRungs (nothing was skipped at enqueue): ${JSON.stringify(receipt)}`,
  );
  assert.equal(receipt.preflightFailover, null, `receipt: ${JSON.stringify(receipt)}`);
  step(`the finished job's receipt asks for "auto" and names "codex-balanced" as what ran`);

  // Before the hop the same job was pinned to Claude -- the receipt named the
  // model Automatic had actually resolved, not the one it ended on. This is
  // the state the desk's 2s poll has to be able to see, hence the fake's delay.
  const pinned = snapshots.find(
    (entry) => entry.job.status === "running" && entry.job.model_choice === "claude-sonnet",
  );
  assert.ok(
    pinned,
    `Never observed the running job pinned to Claude: ${JSON.stringify(
      snapshots.map((entry) => [entry.job.status, entry.job.model_choice, entry.job.stage]),
    )}`,
  );
  assert.equal(JSON.parse(pinned.job.result_json || "{}").actualRuntime, "claude-sonnet");
  const sawDurableSwitchWhileRunning = snapshots.some(
    (entry) => entry.job.status === "running" && entry.job.failover_note === SWITCH_NOTE,
  );
  assert.equal(
    sawDurableSwitchWhileRunning,
    true,
    "The running Story job never exposed its durable provider switch",
  );
  step(`the running job showed Claude pinned, then the durable switch to ${CODEX_LABEL}`);

  // The wire, not just the row: Claude was asked to read the document, and
  // nothing but document reads ever reached it -- the hop happened there.
  const claudeCalls = readFileSync(CLAUDE_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.ok(claudeCalls.length >= 1, "Claude was never asked to read the document");
  assert.ok(
    claudeCalls.every((call) => call.documentRead),
    `Claude got a call that was not a document read: ${JSON.stringify(claudeCalls)}`,
  );
  const log = await readJson(`http://127.0.0.1:${PORT_FAKE_DEEPSEEK}/__log`);
  assert.ok(log, "fake-deepseek never answered GET /__log");
  const asked = log.requests.filter((entry) => !["probe", "control"].includes(entry.class));
  assert.deepEqual(asked, [], `DeepSeek comes after Codex for a story: ${JSON.stringify(asked)}`);
  step(`Claude got ${claudeCalls.length} document read(s) and nothing more; DeepSeek was never asked`);

  const body = await page.getByLabel("Story", { exact: true }).inputValue();
  assert.match(
    body,
    new RegExp(marker),
    "Codex's draft did not contain the uploaded document marker",
  );
  assert.doesNotMatch(await page.locator("body").innerText(), /failed Opinion request/i);
  step("Codex read the retained upload and its marker reached the finished story");

  await browser.close();
  stopFakes();
  assert.deepEqual(browserErrors, [], `Browser errors: ${browserErrors.join(" | ")}`);
  console.log(
    JSON.stringify(
      {
        ok: true,
        marker,
        completed,
        receipt,
        claudeCalls,
        finishedJob: finished.job,
      },
      null,
      2,
    ),
  );
}

main().catch(async (error) => {
  const body = await page
    ?.locator("body")
    .innerText()
    .catch(() => "");
  stopFakes();
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        body: body?.slice(0, 2_000),
        completed,
        snapshots: snapshots.slice(-6),
      },
      null,
      2,
    ),
  );
  process.exit(1);
});
