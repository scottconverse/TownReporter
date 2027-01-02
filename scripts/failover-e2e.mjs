#!/usr/bin/env node
/**
 * Automatic's story ladder and the mid-run hop, walked in a real browser.
 *
 * THE ORDER (provider-registry.ts, `storyLadder`): a story draft on Automatic
 * tries Claude Sonnet, Codex, Gemini Neon, Gemini Helium, DeepSeek, then the
 * local model. Scans, Dark Desk and meeting stories start with DeepSeek; this
 * walk does not cover those (daily-scan-automatic-e2e.mjs walks the scan).
 *
 * WHAT IT PROVES, over two drafts, asserted from the job row the desk's own
 * page polls (getLead):
 *
 *   draft 1 -- left on Automatic. The first rung, Claude, is NOT READY, so the
 *              preflight walks past it and pins Codex before the job exists.
 *              The receipt says requested "auto", actual "codex-balanced",
 *              with no failover note and nothing switched. DeepSeek is up and
 *              is never asked to write. The local model is never needed, so no
 *              skipped rung is recorded.
 *
 *   draft 2 -- DeepSeek picked BY HAND in the redraft dialog. It is ready at
 *              the preflight, then its research answer is prose, not JSON,
 *              twice (the same model is re-asked once), and its write answer is
 *              a provider-shaped 429. The 429 hops the running job to Codex
 *              with the durable note. The receipt keeps "deepseek-flash" as
 *              what was asked for and names Codex as what ran. The state before
 *              the hop is caught from the page's own 2s poll, hence the fake's
 *              chat delay.
 *
 * NOT PROVED HERE: a DeepSeek endpoint answering 503 at the probe being passed
 * over. DeepSeek is fifth for a story, behind Codex, so no story draft this
 * walk can make reaches that probe.
 *
 * Model-free: DeepSeek is scripts/fakes/fake-deepseek-endpoint.mjs
 * (TOWNREPORTER_DEEPSEEK_BASE_URL), Codex is scripts/fakes/fake-codex-cli.mjs
 * with FAKE_CODEX_VALID_DRAFT=1, and the local server is
 * scripts/fakes/fake-lmstudio-endpoint.mjs on 1234, which has nothing loaded.
 * Nothing here spends money, needs a subscription, or touches a credential.
 *
 *   TOWNREPORTER_DEEPSEEK_BASE_URL=http://127.0.0.1:3318/v1 \
 *   CLAUDE_CLI_PATH=scripts/fakes/no-claude-program \
 *   CODEX_CLI_PATH=scripts/fakes/fake-codex-cli.mjs \
 *   FAKE_CODEX_SIGNED_IN=1 FAKE_CODEX_VALID_DRAFT=1 FAKE_CODEX_DELAY_MS=1500 \
 *   FAILOVER_BASE_URL=http://127.0.0.1:3317 node scripts/failover-e2e.mjs
 *
 * A machine whose LM Studio on 1234 has a chat model LOADED is refused (see
 * `ensureLocalServer`), unless TOWNREPORTER_QWEN_MODEL pins a model that server
 * does not have.
 *
 * RUN (2): THE SAME WALK WITH A CLAUDE CLI (FAILOVER_WITH_CLAUDE_CLI=1).
 * A live paper has the CLI, and then DeepSeek takes a different road: the CLI
 * is started against a per-call relay route
 * (src/lib/news/deepseek-relay.server.ts) that forwards `POST /v1/messages`.
 * Run (2) starts the app with
 * `CLAUDE_CLI_PATH=scripts/fakes/fake-deepseek-relay-cli.mjs`. That stand-in
 * reports itself signed OUT of Claude, so draft 1 proves the same thing: the
 * first rung is not ready. DeepSeek's own road needs the program, not a Claude
 * sign-in. In draft 2 the news skill writer runs first as a CLI agent, hits the
 * 429 through the relay, and the desk falls back to the four-pass writer on the
 * same pick, whose research (unreadable twice) and write (429) also travel the
 * relay. So run (2) expects TWO write-shaped 429s and every draft call on
 * `/v1/messages`.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { fromCrossJSON } from "seroval";
import { checkedUrl } from "./browser-guard.mjs";
import { completeFirstRunSetup, fillPendingSetupCodeIfPresent } from "./first-run-setup-step.mjs";
import { LMSTUDIO_BASE, LMSTUDIO_PORT } from "./fakes/lmstudio-address.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * This walk's own listen ports, registered with
 * scripts/integration-ports-are-unique.test.mjs. Rung 2's server is NOT one of
 * them: it is LM Studio's own address, imported so this walk and the other
 * ladder walk cannot each declare it -- see ./fakes/lmstudio-address.mjs.
 */
const PORT_FAILOVER = 3317;
const PORT_FAKE_DEEPSEEK = 3318;

const DEEPSEEK_BASE = `http://127.0.0.1:${PORT_FAKE_DEEPSEEK}/v1`;

// Labels and wording come from src/lib/news/provider-registry.ts and
// src/lib/news/automatic-failover.ts. Asserted verbatim so a rename there
// fails this walk instead of silently changing what it proves.
const DEEPSEEK_LABEL = "DeepSeek v4.1 Flash 1214";
// D160: the exact tag the desk pins DeepSeek to (the fake must list this id,
// or the readiness probe refuses the rung -- see the startFake call below).
const PINNED_DEEPSEEK_MODEL = "deepseek-v4.1-flash:1214-cloud";
const CODEX_LABEL = "Codex Sol 6.2 (balanced)";

/** Set when the operator pins the local rung's model; see `ensureLocalServer`. */
const PINNED_MODEL = (process.env.TOWNREPORTER_QWEN_MODEL || "").trim();

/**
 * RUN (2): the app was started with a Claude CLI that goes through the desk's
 * DeepSeek relay. Off by default, so CI and every existing run keep the
 * no-CLI expectations byte for byte.
 */
const WITH_CLAUDE_CLI = process.env.FAILOVER_WITH_CLAUDE_CLI === "1";
/** The stand-in CLI run (2) requires the app to have been started with. */
const RELAY_CLI = "scripts/fakes/fake-deepseek-relay-cli.mjs";
/** Run (1): a program path that does not exist, so this machine has no Claude CLI. */
const NO_CLAUDE_CLI = "scripts/fakes/no-claude-program";

/**
 * DeepSeek's thinking time, standing in for a real provider's. Draft 2's whole
 * DeepSeek phase is three chat calls (two unreadable research answers, then the
 * write that hits the quota), so 1.5s each is ~4.5s -- comfortably longer than
 * the desk page's 2s poll, which is what lets the walk catch the receipt while
 * the job is still pinned to DeepSeek.
 */
const DEEPSEEK_DELAY_MS = 1_500;

const base = checkedUrl(process.env.FAILOVER_BASE_URL || `http://127.0.0.1:${PORT_FAILOVER}`).replace(
  /\/$/,
  "",
);

const stamp = Date.now();
const email = `failover-${stamp}@townreporter.test`;
const password = "failover-e2e-pass";
const headline = `Council weighs a fake-ladder drill ${stamp}`;
const why = "Filed by hand so the draft has no source URLs to fetch.";

let page;
const done = [];
const fakes = [];
/** Every getLead response body seen while the page was polling. */
const jobSnapshots = [];

function step(name) {
  done.push(name);
  console.log(`  ok    ${name}`);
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

async function dump(err) {
  const message = err instanceof Error ? err.message : String(err);
  let url = "";
  let text = "";
  try {
    url = page?.url() ?? "";
    text = ((await page?.locator("body").innerText()) ?? "").slice(0, 1500);
  } catch {
    /* page already gone */
  }
  stopFakes();
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: message,
        url,
        text,
        completed: done,
        fakeLog: await fakeLog().catch(() => null),
        lastJobSnapshots: jobSnapshots.slice(-5),
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

/**
 * Start a fake and wait for its own "listening on" line, so the first probe
 * cannot race the server's bind. An EADDRINUSE exit is reported with the
 * fake's stderr, which names the port and why it has to be that one.
 */
function startFake(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, script)], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    fakes.push(child);
    let out = "";
    const ready = () => out.includes("listening on");
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
      const line = out.split("\n").find((text) => text.includes("listening on"));
      if (ready() && line) resolve(line.trim());
    });
    child.stderr.on("data", (chunk) => (out += String(chunk)));
    child.on("exit", (code) =>
      reject(new Error(`${script} exited with ${code} before it listened:\n${out.trim()}`)),
    );
    setTimeout(
      () => reject(new Error(`${script} never reported listening:\n${out.trim()}`)),
      15_000,
    );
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

/** What the fake rung 1 has answered, in order. */
async function fakeLog() {
  return readJson(`http://127.0.0.1:${PORT_FAKE_DEEPSEEK}/__log`);
}

async function setDeepSeekMode(patch) {
  const res = await fetch(`http://127.0.0.1:${PORT_FAKE_DEEPSEEK}/__mode`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    throw new Error(
      `fake-deepseek POST /__mode failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
    );
  }
  return res.json();
}

/**
 * The state this walk cannot arrange for itself, checked loudly: every one of
 * these turns the run into a proof of something else (or of nothing).
 */
function preconditions() {
  const problems = [];
  const declared = (process.env.TOWNREPORTER_DEEPSEEK_BASE_URL || "").replace(/\/$/, "");
  if (declared !== DEEPSEEK_BASE) {
    problems.push(
      `TOWNREPORTER_DEEPSEEK_BASE_URL must be ${DEEPSEEK_BASE} (the fake this walk starts); ` +
        `got ${JSON.stringify(process.env.TOWNREPORTER_DEEPSEEK_BASE_URL ?? null)}. ` +
        `Without it DeepSeek is not enabled.`,
    );
  }
  if (process.env.LLM_BASE_URL) {
    problems.push(
      "LLM_BASE_URL is set: a configured gateway makes Automatic pin 'configured' and skip its " +
        "ladder entirely (ai.ts customGateway), so this walk would prove nothing.",
    );
  }
  if (process.env.FAKE_CODEX_VALID_DRAFT !== "1") {
    problems.push(
      "FAKE_CODEX_VALID_DRAFT=1 is required: the walk reads the draft the fake Codex CLI writes " +
        "with it (scripts/fakes/fake-codex-cli.mjs).",
    );
  }
  if (process.env.FAKE_CODEX_SIGNED_IN !== "1") {
    problems.push("FAKE_CODEX_SIGNED_IN=1 is required, or Codex is not ready and nothing hops.");
  }
  if (process.env.ANTHROPIC_API_KEY) {
    problems.push("ANTHROPIC_API_KEY is set: Claude would be ready, and draft 1 needs it not ready.");
  }
  const cli = (process.env.CLAUDE_CLI_PATH || "").trim().replace(/\\/g, "/");
  const wantedCli = WITH_CLAUDE_CLI ? RELAY_CLI : NO_CLAUDE_CLI;
  if (!cli.endsWith(wantedCli)) {
    problems.push(
      `the app must be started with CLAUDE_CLI_PATH=${wantedCli} ` +
        `(FAILOVER_WITH_CLAUDE_CLI=${WITH_CLAUDE_CLI ? "1" : "unset"}); got ` +
        `${JSON.stringify(process.env.CLAUDE_CLI_PATH ?? null)}. Any other CLI could make the ` +
        `first rung ready, or walk a different road than this mode asserts.`,
    );
  }
  if (WITH_CLAUDE_CLI && process.env.TOWNREPORTER_CLAUDE_CODE === "0") {
    problems.push("TOWNREPORTER_CLAUDE_CODE=0 takes DeepSeek off the CLI road run (2) proves.");
  }
  for (const off of ["TOWNREPORTER_DEEPSEEK", "TOWNREPORTER_QWEN", "TOWNREPORTER_CODEX"]) {
    if (process.env[off] === "0") problems.push(`${off}=0 switches that rung off.`);
  }
  if (problems.length) throw new Error(`preconditions:\n  ${problems.join("\n  ")}`);
}

/**
 * The local model's server. In CI there is none, so the fake is started. The
 * walk expects Automatic never to need it. On a machine that already runs LM
 * Studio, refuse if that rung could really run: a regressed order would then
 * call the owner's loaded model for real.
 */
async function ensureLocalServer() {
  const live = await readJson(`${LMSTUDIO_BASE}/models`);
  if (live) {
    if (PINNED_MODEL) {
      const ids = (live.data ?? [])
        .map((entry) => entry?.id)
        .filter((id) => typeof id === "string");
      if (ids.includes(PINNED_MODEL)) {
        throw new Error(
          `a server is already on ${LMSTUDIO_BASE} and has ${PINNED_MODEL}, so the local rung could be ` +
            `tried for real. Run this walk with TOWNREPORTER_QWEN_MODEL=<a model that server does ` +
            `not have>. (CI has no local server and starts ` +
            `scripts/fakes/fake-lmstudio-endpoint.mjs on ${LMSTUDIO_PORT} instead.)`,
        );
      }
      return (
        `kept the server already on ${LMSTUDIO_BASE}; it does not have the pinned ` +
        `${PINNED_MODEL} (no fake started)`
      );
    }
    /*
      Unpinned. Two ways a real server can still spoil the proof, and both are
      about load state rather than the model list -- `/models` answers with
      everything on disk, which is exactly what the rung stopped caring about.
    */
    const native = await readJson(`${LMSTUDIO_BASE}/api/v0/models`);
    const entries = Array.isArray(native?.data) ? native.data : [];
    const loaded = entries
      .filter((m) => m?.state === "loaded" && m?.type !== "embeddings")
      .map((m) => String(m?.id ?? ""))
      .filter(Boolean);
    if (loaded.length) {
      throw new Error(
        `a server is already on ${LMSTUDIO_BASE} with ${loaded.join(", ")} LOADED, so the local rung is ` +
          `runnable and a regressed order would write with it for real. Either unload it, or run this walk with TOWNREPORTER_QWEN_MODEL=<a model ` +
          `that server does not have> to pin the rung and get its "not loaded" skip. (CI has no ` +
          `local server and starts scripts/fakes/fake-lmstudio-endpoint.mjs on ${LMSTUDIO_PORT}.)`,
      );
    }
    if (!entries.some((m) => typeof m?.state === "string")) {
      throw new Error(
        `a server is already on ${LMSTUDIO_BASE} but its /api/v0/models listing carries no load ` +
          `state this walk can read, so this walk cannot tell ` +
          `whether the local rung could run. Run it with TOWNREPORTER_QWEN_MODEL=<a model that server ` +
          `does not have> to pin the rung and get its "not loaded" skip instead.`,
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

async function main() {
  preconditions();
  console.log(`failover: ${base}`);

  // DeepSeek is UP for draft 1: if the order ever put it first again, it would
  // write the draft and the walk would say so.
  console.log(`  fake  ${await startFake("scripts/fakes/fake-deepseek-endpoint.mjs", {
    FAKE_DEEPSEEK_PORT: String(PORT_FAKE_DEEPSEEK),
    FAKE_DEEPSEEK_MODE: "ready",
    FAKE_DEEPSEEK_DELAY_MS: String(DEEPSEEK_DELAY_MS),
    /*
      D160: DeepSeek is pinned to the exact tag "deepseek-v4.1-flash:1214-cloud",
      and the desk refuses the rung unless that id is the one the endpoint
      lists (src/lib/news/ai.ts:559-570). The fake's own default is the older
      floating ":cloud" (scripts/fakes/fake-deepseek-endpoint.mjs:116), so
      without this line DeepSeek was down for every draft. The pin is the
      product's, so the fake serves it.
    */
    FAKE_DEEPSEEK_MODEL: PINNED_DEEPSEEK_MODEL,
  })}`);
  console.log(`  fake  ${await ensureLocalServer()}`);

  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(45_000);

  const consoleErrors = [];
  const note = (text) =>
    consoleErrors.push(`[after: ${done[done.length - 1] ?? "start"} | ${page.url()}] ${text}`);
  page.on("pageerror", (e) => note(String(e.message ?? e).slice(0, 200)));
  page.on("console", (m) => {
    if (m.type() === "error") note(m.text().slice(0, 200));
  });

  // Capture every getLead response as the page polls -- this is how the
  // desk itself learns the stage text and the provider a running/finished
  // draft is on, so it is also how this walk proves it.
  //
  // TanStack Start server functions do not answer with plain JSON: the body
  // is a seroval "cross-JSON" tree (the same format the app's own RPC client
  // decodes with `fromCrossJSON`, see
  // node_modules/@tanstack/start-client-core/dist/esm/client-rpc/serverFnFetcher.js).
  //
  // Which export a `/_serverFn/<token>` URL calls is NOT reliably readable
  // from the URL: the dev server's token is base64(JSON({file, export})),
  // but a built (production) TanStack Start server names the same route
  // with an opaque per-build hash instead (confirmed 2026-09-03 against a
  // real `npm run build` + `npm start` -- e.g.
  // `/_serverFn/3ae2ced499ba...dcdaa?payload=...`, no base64 JSON anywhere
  // in it), so decoding the token never yielded "getLead" there and every
  // response was skipped (this walk saw `stages: []` on the built server).
  // Identify getLead responses by decoded SHAPE instead, which is stable
  // across dev and prod: a desk_jobs row always carries both `stage` and
  // `model_choice` as strings (src/lib/news/jobs.ts's `latestJob` select
  // list), a pair no other server function's response happens to share.
  page.on("response", async (res) => {
    try {
      const url = res.url();
      if (!url.includes("_serverFn")) return;
      const ct = res.headers()["content-type"] || "";
      if (!ct.includes("application/json")) return;
      const raw = await res.json().catch(() => null);
      if (!raw) return;
      const decoded = fromCrossJSON(raw, {});
      const job = decoded?.result?.job;
      if (
        job &&
        typeof job === "object" &&
        typeof job.stage === "string" &&
        typeof job.model_choice === "string"
      ) {
        jobSnapshots.push({ at: Date.now(), job });
      }
    } catch {
      /* response body already consumed, or not decodable; not fatal */
    }
  });

  // --- create the desk's first (and only) editor -----------------------
  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /Create the desk|Editor sign-in/ }).waitFor();
  await page.getByLabel("Name").fill("Failover Editor");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await fillPendingSetupCodeIfPresent(page);
  await page.getByRole("button", { name: "Create editor account" }).click();
  await page.getByRole("link", { name: /^Queue\b/ }).waitFor({ timeout: 45_000 });
  await completeFirstRunSetup(page, base);
  step("first account owns the desk");

  // --- file a lead by hand, with no source URL ---------------------------
  // No URL means reportAndDraft's `take()` has nothing to fetch over the
  // network, so this walk never depends on a real page being reachable.
  // Unit BF3: the "File a lead yourself" button is off the Queue controls row
  // (the drawing files a lead from Today's "+ Add a lead"); /desk/queue#file-lead
  // still opens the same dialog.
  await page.goto(`${base}/desk/queue#file-lead`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Headline").fill(headline);
  await page.getByLabel("Why now").fill(why);
  await page.getByRole("button", { name: "File lead" }).click();
  await page.getByLabel("Story", { exact: true }).waitFor({ timeout: 30_000 });
  step("filed a lead by hand and landed on its story page");

  // --- leave the picker on Automatic, click Draft with AI ----------------
  // Not touching ModelPicker at all: its state defaults to "auto"
  // (Automatic), which is the whole point of this walk.
  await page.getByRole("button", { name: /^Draft with AI$/ }).click();
  // UI1a3: the working word is "Redrafting…" when the story already has a draft
  // body and "Drafting…" when it does not -- accept either.
  await page.getByRole("button", { name: /^(Re)?drafting…$/i }).waitFor({ timeout: 15_000 });
  step("clicked Draft with AI on Automatic, with the first rung (Claude) not ready");

  const first = await waitForDraft("the first draft", () => true);
  const firstReceipt = JSON.parse(first.job.result_json || "{}");
  assertReceipt(firstReceipt, {
    who: "draft 1 (Claude not ready at preflight)",
    requestedRuntime: "auto",
    actualRuntime: "codex-balanced",
  });
  if (first.job.model_choice !== "codex-balanced") {
    throw new Error(
      `draft 1 finished on model_choice ${JSON.stringify(first.job.model_choice)}, expected ` +
        `"codex-balanced": the ladder had to walk past a first rung that is not ready.`,
    );
  }
  if (first.job.failover_note) {
    throw new Error(
      `draft 1 carries a failover note (${JSON.stringify(first.job.failover_note)}) -- but nothing ` +
        `ran before it to fail over FROM. Claude was not ready before the job existed.`,
    );
  }
  step(
    'draft 1 is pinned to "codex-balanced" with no failover note (the ladder was walked at preflight)',
  );

  // --- the fake's own log: DeepSeek comes after Codex, so it was never asked
  const afterFirst = await fakeLog();
  const firstChats = afterFirst.requests.filter(
    (entry) => !["probe", "control"].includes(entry.class),
  );
  if (firstChats.length) {
    throw new Error(
      `draft 1 sent ${firstChats.length} chat call(s) to DeepSeek, which comes after Codex for a ` +
        `story: ${JSON.stringify(firstChats)}`,
    );
  }
  step("DeepSeek was up and was never asked to write draft 1");

  const sawPreflightStage = jobSnapshots.some((entry) =>
    /Switched to .+: .+/.test(String(entry.job.stage ?? "")),
  );
  step(
    sawPreflightStage
      ? "a transient switch stage was seen on the wire (informational)"
      : "no transient switch stage on the wire (informational -- preflight switches have none to catch)",
  );

  // --- draft 2: DeepSeek by hand: ready, misreads twice, then its quota ----
  await setDeepSeekMode({ mode: "quota", researchMode: "unreadable-json" });
  /*
    Unit BH5: unit BH2's decision 6 put the direction in front of the redraft --
    pressing Redraft on the pane now opens RedraftDialog, and the dialog's own
    "Start redraft" is what starts the run (the dialog arrives holding the
    direction already on the page, so the same draft is asked for). Two presses
    where there used to be one; every ladder assertion below is unchanged.
  */
  await page.getByRole("button", { name: /^Redraft$/ }).click();
  const startRedraft = page.getByRole("button", { name: "Start redraft", exact: true });
  await startRedraft.waitFor({ timeout: 30_000 });
  await page
    .getByRole("dialog", { name: "Redraft" })
    .getByLabel("Writing model")
    .selectOption("deepseek-flash");
  await startRedraft.click();
  const second = await waitForDraft("the second draft", (entry) => entry.job.id !== first.job.id);
  step("picked DeepSeek in the redraft dialog; it misreads its research answer twice and 429s on the write");

  const secondReceipt = JSON.parse(second.job.result_json || "{}");
  assertReceipt(secondReceipt, {
    who: "draft 2 (DeepSeek picked by hand, then failed mid-run)",
    requestedRuntime: "deepseek-flash",
    actualRuntime: "codex-balanced",
  });
  // ...and before the hop the SAME job's receipt named DeepSeek, because that is
  // what the desk had actually pinned and what it was really running on
  // (jobs.ts's `setJobModelRuntime` rewrites `actualRuntime` only when the hop
  // happens, leaving `requestedRuntime` as asked). Caught from the page's own
  // polling, so the fake's chat delay has to keep this state visible for longer
  // than the 2s poll.
  const pinned = jobSnapshots.find(
    (entry) =>
      entry.job.id === second.job.id &&
      JSON.parse(entry.job.result_json || "{}").actualRuntime === "deepseek-flash",
  );
  if (!pinned) {
    throw new Error(
      `draft 2's receipt never named DeepSeek while the job was on it; observed ` +
        JSON.stringify(
          jobSnapshots
            .filter((entry) => entry.job.id === second.job.id)
            .map((entry) => [
              entry.job.status,
              entry.job.model_choice,
              JSON.parse(entry.job.result_json || "{}").actualRuntime,
            ]),
        ),
    );
  }
  if (second.job.model_choice !== "codex-balanced") {
    throw new Error(
      `draft 2 finished on model_choice ${JSON.stringify(second.job.model_choice)}, expected ` +
        `"codex-balanced" after DeepSeek's 429.`,
    );
  }
  step(`draft 2's receipt named "deepseek-flash" while it ran, then the hop rewrote it to "codex-balanced"`);
  /*
    DeepSeek answered 429, so desk.ts keeps the provider's own words:
    "<label>: Provider says: ... (429) -> <next label>". Assert that the durable
    note survived to Done and names the model it left and the one it moved to,
    not the provider's sentence.
  */
  const durable = String(second.job.failover_note ?? "");
  /*
    Without a CLI the news skill writer cannot start; with one it runs and fails
    on the fake's 429. Either way its fallback sentence comes first and the hop
    sentence follows.
  */
  const notePrefixOk = WITH_CLAUDE_CLI
    ? durable.startsWith("The research writer could not finish (")
    : durable.startsWith(`${DEEPSEEK_LABEL}: `) ||
      durable.startsWith("The research writer could not finish (");
  if (!notePrefixOk || !durable.includes(`${DEEPSEEK_LABEL}: `) || !durable.endsWith(`-> ${CODEX_LABEL}`)) {
    throw new Error(
      `draft 2's failover_note read ${JSON.stringify(durable)}, expected it to carry ` +
        `${JSON.stringify(`${DEEPSEEK_LABEL}: `)} and end ${JSON.stringify(`-> ${CODEX_LABEL}`)} ` +
        `(either from the first rung or after the research writer's fallback sentence) -- ` +
        `the durable note did not survive to Done.`,
    );
  }
  // The writer's plain-words fallback (Unit B) is what reaches the saved note.
  if (durable.includes("npm i -g")) {
    throw new Error(
      `draft 2's failover_note read ${JSON.stringify(durable)}, expected the plain fallback ` +
        `sentence, not the CLI install instructions.`,
    );
  }
  step(`draft 2 hopped to ${CODEX_LABEL} with the durable note: "${durable}"`);

  // The unreadable case is asserted from the fake's own log, not from the
  // draft: report.ts's research pass explicitly does NOT end the run on an
  // unreadable reply -- it leaves `research` null and the draft continues --
  // so the only place two attempts at ONE memo are visible is the wire.
  const afterSecond = await fakeLog();
  const research = afterSecond.requests.filter((entry) => entry.class === "research");
  const quota = afterSecond.requests.filter(
    (entry) => entry.class === "write" && entry.status === 429,
  );
  /*
    RUN (2): both draft calls must arrive on the CLI road. The relay forwards
    `POST /v1/messages` (deepseek-relay.server.ts:58, 85); nothing on this
    draft should reach `/chat/completions` (the HTTP road run (1) proves), and
    there must be TWO write-shaped 429s rather than one: the news skill
    writer's agent run first (desk.ts:4320, class "write" because the
    assignment text carries no "Lead: " marker), then the four-pass writer's
    fallback write pass (report.ts:1825).
  */
  const draftCalls = afterSecond.requests.filter((entry) =>
    ["research", "write", "document", "scan", "correction"].includes(entry.class),
  );
  if (WITH_CLAUDE_CLI) {
    const offRoad = draftCalls.filter((entry) => !String(entry.path).endsWith("/v1/messages"));
    if (offRoad.length) {
      throw new Error(
        `run (2) is the CLI road, but ${offRoad.length} draft call(s) arrived off it: ` +
          `${JSON.stringify(offRoad)} -- expected every draft call on /v1/messages.`,
      );
    }
  }
  if (research.length !== 2 || research.some((entry) => entry.mode !== "unreadable-json")) {
    throw new Error(
      `expected exactly 2 unreadable research answers (the same model re-asked once by ` +
        `readableReplyOrRetry); got ${JSON.stringify(research)}`,
    );
  }
  // Run (1)'s check stays exactly as it was (at least one); run (2) is the one
  // that knows the count, because it can name both callers.
  if (WITH_CLAUDE_CLI ? quota.length !== 2 : !quota.length) {
    throw new Error(
      WITH_CLAUDE_CLI
        ? `expected exactly 2 write-shaped 429s on the CLI road (the skill writer's agent run, ` +
            `then the fallback write pass); got ${quota.length}: ${JSON.stringify(afterSecond.requests)}`
        : `DeepSeek never returned a 429 to the write pass: ${JSON.stringify(afterSecond.requests)}`,
    );
  }
  step(
    `DeepSeek answered the research pass twice with unreadable JSON (${research.length} calls) and ` +
      `${WITH_CLAUDE_CLI ? "the CLI road" : "the write pass"} with ${quota.length} quota failure(s)`,
  );

  // --- the landed draft is really there, on the page -----------------------
  const bodyText = await page.getByLabel("Story", { exact: true }).inputValue();
  if (bodyText.trim().length < 20) {
    throw new Error(`the draft body looks empty/too short: ${JSON.stringify(bodyText)}`);
  }
  if (!/ahead of it on the desk's ladder/.test(bodyText)) {
    throw new Error(
      `the landed body does not carry the fake Codex CLI's ladder text, so something other than ` +
        `Codex wrote it: ${JSON.stringify(bodyText.slice(0, 300))}`,
    );
  }
  step("the draft body on the page is Codex Sol 6.2 (balanced)'s ladder text");

  await browser.close();
  stopFakes();
  if (consoleErrors.length) {
    console.error(JSON.stringify({ ok: false, consoleErrors, completed: done }, null, 2));
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        completed: done,
        draftOne: { jobId: first.job.id, receipt: firstReceipt, modelChoice: first.job.model_choice },
        draftTwo: { jobId: second.job.id, receipt: secondReceipt, modelChoice: second.job.model_choice, failoverNote: second.job.failover_note },
        rungOneTraffic: afterSecond.requests,
        email,
        headline,
      },
      null,
      2,
    ),
  );
}

/**
 * The receipt every draft of this walk must carry: what was asked for, what
 * ran, no switch at commit time, and no `skippedRungs` key at all: neither
 * draft needs the local model, and model-runtime-receipt.ts omits the key when
 * no rung was skipped.
 */
function assertReceipt(receipt, { who, requestedRuntime, actualRuntime }) {
  if (receipt.requestedRuntime !== requestedRuntime) {
    throw new Error(
      `${who}: receipt requestedRuntime ${JSON.stringify(receipt.requestedRuntime)}, expected ` +
        `${JSON.stringify(requestedRuntime)}`,
    );
  }
  if (receipt.actualRuntime !== actualRuntime) {
    throw new Error(
      `${who}: receipt actualRuntime ${JSON.stringify(receipt.actualRuntime)}, expected ` +
        `${JSON.stringify(actualRuntime)}`,
    );
  }
  if (receipt.skippedRungs !== undefined) {
    throw new Error(
      `${who}: receipt skippedRungs ${JSON.stringify(receipt.skippedRungs)}, expected the key to ` +
        `be ABSENT -- the local model was never needed.`,
    );
  }
  if (receipt.preflightFailover !== null) {
    throw new Error(
      `${who}: receipt preflightFailover ${JSON.stringify(receipt.preflightFailover)}, expected null`,
    );
  }
}

/** Wait for a draft to land, or fail with what the desk last said. */
async function waitForDraft(label, matches) {
  const deadline = Date.now() + Number(process.env.FAILOVER_DEADLINE_MS || 150_000);
  while (Date.now() < deadline) {
    const failed = jobSnapshots.findLast(
      (entry) => entry.job.status === "failed" && matches(entry),
    );
    if (failed) {
      throw new Error(
        `${label} reached status "failed": ${JSON.stringify(failed.job.error ?? failed.job)}`,
      );
    }
    const finished = jobSnapshots.findLast(
      (entry) => entry.job.status === "completed" && matches(entry),
    );
    if (finished && (await page.getByRole("button", { name: /^Redraft$/ }).count())) {
      return finished;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(
    `${label} did not land within the deadline; observed statuses: ` +
      JSON.stringify(jobSnapshots.map((entry) => [entry.job.id, entry.job.status, entry.job.stage])),
  );
}

main().catch(dump);
