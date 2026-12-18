import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OPS = join(ROOT, "ops");
const onWindows = process.platform === "win32";
const windowsOnly = { skip: !onWindows ? "the release gate check is Windows PowerShell" : false };

/*
  The release gate that ops/promote.ps1 runs in preflight: when the install's
  .env sets PROMOTE_GATE_DIR, Test-PromoteReleaseGate (ops/lib-promote.ps1)
  refuses a rollout unless that folder holds a complete gate file for the exact
  commit being promoted. Every case here builds a real throwaway gate folder
  and runs the real PowerShell function against it.
*/

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function psLiteral(path) {
  return `'${path.replace(/'/g, "''")}'`;
}

/** A throwaway gate folder and walk report, torn down by the caller. */
function makeGate() {
  const root = mkdtempSync(join(tmpdir(), "promote-gate-"));
  const gateDir = join(root, "gate");
  mkdirSync(gateDir, { recursive: true });
  return { root, gateDir };
}

/** A walk report that passes both Publish and Start. */
function writePassingReport(dir, name = "publish-walk.md") {
  const file = join(dir, name);
  writeFileSync(file, "# Publish walk report\n\nPUBLISH-WALK: PASS\nSTART-WALK: PASS\n", "utf8");
  return file;
}

/** Write <gateDir>\<commit>.json; overrides replace fields, null fields are dropped. */
function writeGate(gateDir, overrides = {}) {
  const report = overrides.publishWalkReport !== undefined ? overrides.publishWalkReport : writePassingReport(gateDir);
  const gate = {
    commit: COMMIT,
    devServerRun: "2026-12-17T10:00:00Z dev 3100",
    testServerCommit: COMMIT,
    publishWalkReport: report,
    ci: "PASS",
    announcedAt: "2026-12-17T11:00:00Z",
    ...overrides,
  };
  for (const key of Object.keys(gate)) {
    if (gate[key] === null) delete gate[key];
  }
  const file = join(gateDir, `${overrides.commitFile ?? COMMIT}.json`);
  writeFileSync(file, JSON.stringify(gate), "utf8");
  return file;
}

/** Run the real Test-PromoteReleaseGate and return its answer as an object. */
function checkGate(gateDir, commit = COMMIT) {
  const lib = join(OPS, "lib-promote.ps1");
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `. ${psLiteral(lib)}`,
    `$r = Test-PromoteReleaseGate -GateDir ${psLiteral(gateDir)} -Commit ${psLiteral(commit)}`,
    "$r | ConvertTo-Json -Compress",
  ].join("; ");
  const out = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const line = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  assert.ok(line && line.startsWith("{"), `the gate check printed no JSON answer: ${JSON.stringify(out)}`);
  return JSON.parse(line);
}

function withGate(fn) {
  const gate = makeGate();
  try {
    return fn(gate);
  } finally {
    rmSync(gate.root, { recursive: true, force: true });
  }
}

test("no gate file is refused and names the missing file", windowsOnly, () => {
  withGate(({ gateDir }) => {
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.equal(result.Override, false);
    assert.match(result.Message, /no gate file for /);
  });
});

test("a gate file that is not valid JSON is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeFileSync(join(gateDir, `${COMMIT}.json`), "{ this is not json", "utf8");
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /not valid JSON/);
  });
});

test("a gate file whose commit is another commit is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { commit: "f".repeat(40) });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /commit is not /);
  });
});

test("a gate file whose Test server ran a different commit is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { testServerCommit: "e".repeat(40) });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /Test server ran a different commit/);
  });
});

test("a gate file whose ci is not PASS is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { ci: "FAIL" });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /ci is not PASS/);
  });
});

test("a gate file with no devServerRun is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { devServerRun: "" });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /has no devServerRun/);
  });
});

test("a gate file with no announcedAt is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { announcedAt: "" });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /has no announcedAt/);
  });
});

test("a gate file with no publishWalkReport is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir, { publishWalkReport: "" });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /has no publishWalkReport/);
  });
});

test("a gate file whose walk report file is missing is refused", windowsOnly, () => {
  withGate(({ gateDir, root }) => {
    writeGate(gateDir, { publishWalkReport: join(root, "gone.md") });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /walk report is missing/);
  });
});

test("a walk report without a PUBLISH-WALK line is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    const report = join(gateDir, "no-line.md");
    writeFileSync(report, "# Publish walk report\n\nAll pages loaded.\n", "utf8");
    writeGate(gateDir, { publishWalkReport: report });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /PUBLISH-WALK: PASS/);
  });
});

test("a walk report with only PUBLISH-WALK: FAIL is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    const report = join(gateDir, "failed.md");
    writeFileSync(report, "# Publish walk report\n\nPUBLISH-WALK: FAIL\n", "utf8");
    writeGate(gateDir, { publishWalkReport: report });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /PUBLISH-WALK: PASS/);
  });
});

test("a complete gate file passes", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeGate(gateDir);
    const result = checkGate(gateDir);
    assert.deepEqual(result, { Ok: true, Override: false, Message: "" });
  });
});

test("a walk report without START-WALK: PASS is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    const report = join(gateDir, "publish-only.md");
    writeFileSync(report, "# Publish walk report\n\nPUBLISH-WALK: PASS\n", "utf8");
    writeGate(gateDir, { publishWalkReport: report });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /START-WALK: PASS/);
  });
});

test("a walk report with START-WALK: FAIL is refused", windowsOnly, () => {
  withGate(({ gateDir }) => {
    const report = join(gateDir, "start-failed.md");
    writeFileSync(report, "# Publish walk report\n\nPUBLISH-WALK: PASS\nSTART-WALK: FAIL\n", "utf8");
    writeGate(gateDir, { publishWalkReport: report });
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.match(result.Message, /START-WALK: PASS/);
  });
});

test("an override file with a reason passes and returns the reason", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeFileSync(join(gateDir, `${COMMIT}.override.txt`), "  hotfix, walk booked for tomorrow  \r\n", "utf8");
    const result = checkGate(gateDir);
    assert.equal(result.Ok, true);
    assert.equal(result.Override, true);
    assert.equal(result.Message, "hotfix, walk booked for tomorrow");
  });
});

test("an empty override file does not override", windowsOnly, () => {
  withGate(({ gateDir }) => {
    writeFileSync(join(gateDir, `${COMMIT}.override.txt`), "   \r\n", "utf8");
    const result = checkGate(gateDir);
    assert.equal(result.Ok, false);
    assert.equal(result.Override, false);
    assert.match(result.Message, /no gate file for /);
  });
});
