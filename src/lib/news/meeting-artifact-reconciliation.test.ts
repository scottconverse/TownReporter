import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, mkdirSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import type { Sql } from "../db.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

test("reconciliation verifies rows and quarantines unowned files without deleting evidence", async () => {
  const { reconcileMeetingArtifactStorage } = await import("./meeting-artifact-reconciliation.ts");
  const root = mkdtempSync(join(tmpdir(), "townreporter-meeting-reconcile-"));
  try {
    const videoDir = join(root, "newsroom-7", "video-1");
    mkdirSync(videoDir, { recursive: true });
    const validPath = join(videoDir, `transcript-${hash("valid")}.vtt`);
    const optionalPath = join(videoDir, `transcript-${hash("optional")}.vtt`);
    const missingSidecarPath = join(videoDir, `transcript-${hash("sidecar-missing")}.vtt`);
    const mismatchPath = join(videoDir, `transcript-${hash("expected")}.vtt`);
    const missingPath = join(videoDir, `transcript-${hash("missing")}.vtt`);
    const orphanPath = join(videoDir, `transcript-${hash("orphan")}.vtt`);
    const tempPath = join(videoDir, `transcript-${hash("temp")}.vtt.tmp-crash`);
    writeFileSync(validPath, "valid");
    writeFileSync(optionalPath, "optional");
    writeFileSync(missingSidecarPath, "sidecar-missing");
    writeFileSync(mismatchPath, "different");
    writeFileSync(orphanPath, "orphan");
    writeFileSync(tempPath, "partial");

    const status = new Map<number, string>();
    const findings: Array<{ kind: string; originalPath: string; quarantinePath: string | null }> = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      if (/select storage_root/i.test(text)) return [{ storage_root: root }] as T[];
      if (/from meeting_transcript_artifacts/i.test(text) && /^\s*select/i.test(text)) {
        return [
          { id: 1, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: validPath, sha256: hash("valid"), info_path: null, info_sha256: null },
          { id: 2, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: missingPath, sha256: hash("missing"), info_path: null, info_sha256: null },
          { id: 3, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: mismatchPath, sha256: hash("expected"), info_path: null, info_sha256: null },
          { id: 4, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: validPath, sha256: hash("valid"), info_path: null, info_sha256: null },
          { id: 5, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: optionalPath, sha256: hash("optional"), info_path: null, info_sha256: null, info_missing_reason: "yt-dlp did not write an info sidecar for this capture" },
          { id: 6, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: missingSidecarPath, sha256: hash("sidecar-missing"), info_path: null, info_sha256: null, info_missing_reason: "info sidecar missing at storage time: C:/capture/info.json" },
        ] as T[];
      }
      if (/update meeting_transcript_artifacts/i.test(text)) {
        status.set(Number(params[0]), String(params[1]));
        return [] as T[];
      }
      if (/insert into meeting_artifact_storage_findings/i.test(text)) {
        findings.push({ kind: String(params[2]), originalPath: String(params[3]), quarantinePath: params[4] == null ? null : String(params[4]) });
        return [] as T[];
      }
      throw new Error(`unexpected query: ${text}`);
    };

    const result = await reconcileMeetingArtifactStorage(sql, 7, { orphanGraceMs: 0, now: () => new Date("2026-09-22T12:00:00Z") });

    assert.equal(status.get(1), "ambiguous-path");
    assert.equal(status.get(4), "ambiguous-path");
    assert.equal(status.get(2), "missing");
    assert.equal(status.get(3), "hash-mismatch");
    assert.equal(status.get(5), "valid", "reconciliation must keep an optional sidecar absence publishable");
    assert.equal(status.get(6), "sidecar-missing", "a sidecar that was expected but missing must stay blocked");
    assert.equal(result.valid, 1);
    assert.equal(result.missing, 2);
    assert.equal(result.mismatched, 1);
    assert.equal(result.ambiguous, 2);
    assert.equal(existsSync(orphanPath), false, "an unowned final file must leave the live artifact tree");
    assert.equal(existsSync(tempPath), false, "a stale interrupted temp file must leave the live artifact tree");
    const orphan = findings.find((finding) => finding.originalPath === orphanPath);
    const temporary = findings.find((finding) => finding.originalPath === tempPath);
    assert.ok(orphan?.quarantinePath && existsSync(orphan.quarantinePath));
    assert.ok(temporary?.quarantinePath && existsSync(temporary.quarantinePath));
    assert.equal(readFileSync(orphan!.quarantinePath!, "utf8"), "orphan");
    assert.equal(readFileSync(temporary!.quarantinePath!, "utf8"), "partial");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a recorded hash mismatch is not re-hashed or rewritten until the file changes", async () => {
  const { reconcileMeetingArtifactStorage } = await import("./meeting-artifact-reconciliation.ts");
  const root = mkdtempSync(join(tmpdir(), "townreporter-meeting-reconcile-mismatch-"));
  try {
    const videoDir = join(root, "newsroom-7", "video-1");
    mkdirSync(videoDir, { recursive: true });
    const mismatchPath = join(videoDir, `transcript-${hash("expected")}.vtt`);
    writeFileSync(mismatchPath, "different");
    const recordedCheck = "2026-10-20T15:58:34.000Z";
    const beforeCheck = new Date("2026-10-19T12:00:00.000Z");
    const afterCheck = new Date("2026-10-21T09:00:00.000Z");
    utimesSync(mismatchPath, beforeCheck, beforeCheck);

    const row = {
      id: 51, artifact_type: "transcript", is_legacy: false, newsroom_id: 7,
      storage_path: mismatchPath, sha256: hash("expected"), info_path: null, info_sha256: null,
      info_missing_reason: null, integrity_status: "hash-mismatch",
      integrity_detail: "Recorded transcript hash does not match the stored bytes.",
      integrity_checked_at: recordedCheck,
    };
    const updates: Array<{ id: number; checked: boolean }> = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      if (/select storage_root/i.test(text)) return [{ storage_root: root }] as T[];
      if (/from meeting_transcript_artifacts/i.test(text) && /^\s*select/i.test(text)) return [row] as T[];
      if (/update meeting_transcript_artifacts/i.test(text)) {
        updates.push({ id: Number(params[0]), checked: true });
        return [] as T[];
      }
      if (/insert into meeting_artifact_storage_findings/i.test(text)) return [] as T[];
      throw new Error(`unexpected query: ${text}`);
    };

    const first = await reconcileMeetingArtifactStorage(sql, 7, { orphanGraceMs: 0 });
    const second = await reconcileMeetingArtifactStorage(sql, 7, { orphanGraceMs: 0 });
    assert.equal(first.mismatched, 1, "the recorded mismatch is still reported");
    assert.equal(second.mismatched, 1);
    assert.deepEqual(updates, [], "an unchanged file must not be re-hashed or rewritten");

    utimesSync(mismatchPath, afterCheck, afterCheck);
    const third = await reconcileMeetingArtifactStorage(sql, 7, { orphanGraceMs: 0 });
    assert.equal(third.mismatched, 1);
    assert.deepEqual(updates, [{ id: 51, checked: true }], "a file touched after the check is checked again");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hashFile matches the old whole-file SHA-256 for empty, tiny, boundary, and large files", async () => {
  const { hashFile } = await import("./meeting-artifact-reconciliation.ts");
  const root = mkdtempSync(join(tmpdir(), "townreporter-meeting-hash-"));
  try {
    const oneMiB = Buffer.allocUnsafe(1024 * 1024);
    for (let offset = 0; offset < oneMiB.length; offset += 1) {
      oneMiB[offset] = (offset * 31 + 17) & 0xff;
    }
    const fixtures = [
      { name: "empty", bytes: Buffer.alloc(0) },
      { name: "one-byte", bytes: Buffer.from([0xa5]) },
      { name: "one-mib-plus-one", bytes: Buffer.concat([oneMiB, Buffer.from([0x7e])]) },
      { name: "sixty-four-mib", bytes: Buffer.concat(Array.from({ length: 64 }, () => oneMiB)) },
    ];
    for (const fixture of fixtures) {
      const path = join(root, `${fixture.name}.bin`);
      writeFileSync(path, fixture.bytes);
      const oldHash = createHash("sha256").update(readFileSync(path)).digest("hex");
      const streamedHash = await hashFile(path);
      assert.equal(streamedHash, oldHash, `${fixture.name} (${fixture.bytes.length} bytes) must hash identically`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the startup wrapper still reports missing files as missing and catches an unreadable file per newsroom", async () => {
  const { hashFile, reconcileConfiguredMeetingArtifactStorage } = await import("./meeting-artifact-reconciliation.ts");
  const root = mkdtempSync(join(tmpdir(), "townreporter-meeting-reconcile-errors-"));
  try {
    const unreadablePath = join(root, "newsroom-7", "unreadable.vtt");
    mkdirSync(unreadablePath, { recursive: true });
    const validDir = join(root, "newsroom-8");
    mkdirSync(validDir, { recursive: true });
    const validPath = join(validDir, "transcript-valid.vtt");
    const infoPath = join(validDir, "info-valid.json");
    writeFileSync(validPath, "valid transcript");
    writeFileSync(infoPath, '{"ok":true}');
    const missingPath = join(root, "newsroom-9", "transcript-missing.vtt");
    const rowsByRoom = new Map<number, Record<string, unknown>>([
      [7, { id: 71, artifact_type: "transcript", is_legacy: false, newsroom_id: 7, storage_path: unreadablePath, sha256: hash("unreadable"), info_path: null, info_sha256: null, info_missing_reason: null, integrity_status: null, integrity_detail: null, integrity_checked_at: null }],
      [8, { id: 82, artifact_type: "transcript", is_legacy: false, newsroom_id: 8, storage_path: validPath, sha256: hash("valid transcript"), info_path: infoPath, info_sha256: hash('{"ok":true}'), info_missing_reason: null, integrity_status: null, integrity_detail: null, integrity_checked_at: null }],
      [9, { id: 91, artifact_type: "transcript", is_legacy: false, newsroom_id: 9, storage_path: missingPath, sha256: hash("missing"), info_path: null, info_sha256: null, info_missing_reason: null, integrity_status: null, integrity_detail: null, integrity_checked_at: null }],
    ]);
    const updates: Array<{ id: number; status: string }> = [];
    const findingKinds: string[] = [];
    const sql = (async () => [] as never[]) as unknown as Sql;
    sql.query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      if (/select newsroom_id from meeting_capture_settings/i.test(text)) {
        return [7, 8, 9].map((newsroom_id) => ({ newsroom_id })) as T[];
      }
      if (/select storage_root from meeting_capture_settings/i.test(text)) return [{ storage_root: root }] as T[];
      if (/from meeting_transcript_artifacts/i.test(text) && /^\s*select/i.test(text)) {
        return [rowsByRoom.get(Number(params[0]))] as T[];
      }
      if (/update meeting_transcript_artifacts/i.test(text)) {
        updates.push({ id: Number(params[0]), status: String(params[1]) });
        return [] as T[];
      }
      if (/insert into meeting_artifact_storage_findings/i.test(text)) {
        findingKinds.push(String(params[2]));
        return [] as T[];
      }
      throw new Error(`unexpected query: ${text}`);
    };

    const result = await reconcileConfiguredMeetingArtifactStorage(sql);
    assert.equal(result.checked, 3);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0]!.newsroomId, 7);
    assert.match(result.failed[0]!.reason, /EISDIR|EPERM|EACCES|directory/i);
    assert.deepEqual(updates, [
      { id: 82, status: "valid" },
      { id: 91, status: "missing" },
    ], "the unreadable file stops only its newsroom; missing files still become missing status and later rows still run");
    assert.deepEqual(findingKinds, ["missing"]);
    await assert.rejects(hashFile(missingPath), (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hashFile's streamed read keeps the event loop responsive for a large meeting file", async () => {
  const { hashFile } = await import("./meeting-artifact-reconciliation.ts");
  const root = mkdtempSync(join(tmpdir(), "townreporter-meeting-hash-event-loop-"));
  try {
    const MiB = 1024 * 1024;
    // 512 MiB is above the 128 MiB minimum and makes the old whole-file hash's
    // best-of-3 stall exceed the 250 ms threshold on the measurement host.
    const fileMiB = 512;
    const path = join(root, "artifact-512MiB.bin");
    const block = Buffer.allocUnsafe(MiB);
    for (let offset = 0; offset < block.length; offset += 1) block[offset] = (offset * 31 + 17) & 0xff;
    const expectedHasher = createHash("sha256");
    const fd = openSync(path, "w");
    try {
      for (let i = 0; i < fileMiB; i += 1) {
        writeSync(fd, block);
        expectedHasher.update(block);
      }
    } finally {
      closeSync(fd);
    }
    const expected = expectedHasher.digest("hex");

    const measureRound = async () => {
      let lastTick: number | null = null;
      let longestGapMs = 0;
      let ticks = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        if (lastTick !== null) longestGapMs = Math.max(longestGapMs, now - lastTick);
        lastTick = now;
        ticks += 1;
      }, 5);
      try {
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        const digest = await hashFile(path);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        return { digest, longestGapMs, ticks };
      } finally {
        clearInterval(timer);
      }
    };

    const rounds = [];
    for (let round = 0; round < 3; round += 1) rounds.push(await measureRound());
    const bestGapMs = Math.min(...rounds.map((round) => round.longestGapMs));
    const gaps = rounds.map((round) => `${round.longestGapMs.toFixed(1)}ms`).join(", ");
    for (const round of rounds) assert.equal(round.digest, expected);
    assert.ok(rounds.every((round) => round.ticks >= 2), `5 ms timer must record a gap during every round; ticks=${rounds.map((round) => round.ticks).join(", ")}`);
    assert.ok(bestGapMs < 250, `streamed hash must keep event-loop gaps under 250 ms; best of 3 gaps: ${gaps}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
