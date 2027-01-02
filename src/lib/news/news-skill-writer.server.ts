/*
  Run the report-local-news skill on an ORDINARY news lead -- SERVER ONLY
  (`.server.ts`).

  THE SHAPE OF A RUN. The same folder-per-draft arrangement the meeting writer
  uses (`runMeetingSkillWriter`), under the same storage root but its own tree:

      <root>/news-runs/newsroom-<newsroomId>/job-<jobId>/
          SKILL.md          the agent's only instructions, copied in
          scripts/audit.py  the audit the skill tells it to run, copied in
          LEAD.md           the lead: headline, why, topic, sources, evidence, notes
          story.txt         what the agent writes: the story and the editor file
          audit-final.txt   the audit script's last run
          CHECK-FIRST.txt   the items the editor must check before publishing
          RUN-NOTES.md      which records were opened, what was missed

  THE DIFFERENCE FROM THE MEETING WRITER. There is no transcript and no packet:
  the lead is the whole assignment, and the agent is told to research it from
  public records itself (that is the assignment the blind test measured). And
  the body is returned EXACTLY as the skill wrote it -- no sources line is
  appended, because a reader of a news story must see nothing new (D234).

  THE FOLDER IS BUILT HERE AND NOT BY THE AGENT, for the same reason as the
  meeting run: everything the run depends on is placed before the agent starts,
  so a failure is always attributable.
*/
import { throwIfJobAborted } from "./job-abort.ts";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "../db.ts";
import {
  REPORT_LOCAL_NEWS_REQUIRED_FILES,
  resolveReportLocalNewsDir,
  readReportLocalNewsVersion,
} from "./report-local-news.server.ts";
import { automaticFailoverReason } from "./automatic-failover.ts";
import { claudeCodeAgentRun, isClaudeCliUnavailable } from "./ai-claude-code.server.ts";
import { EDITOR_FILE_MARKER, newsAssignmentPrompt, newsLeadFile, parseCheckFirst, parseSkillStory } from "./meeting-skill-writer.ts";
import { MEETING_SKILL_WRITER_TIMEOUT_MS, meetingRunRoot } from "./meeting-skill-writer.server.ts";
import type {
  MeetingSkillWriterFailure,
  MeetingSkillWriterRunner,
  MeetingSkillWriterSuccess,
} from "./meeting-skill-writer.server.ts";
import type { ModelEffort } from "./provider-registry.ts";

/** A file in the run folder, or "" when the agent did not write it. */
function readOptional(workDir: string, name: string): string {
  const path = join(workDir, name);
  if (!existsSync(path)) return "";
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Less time than this is not enough to finish a story. */
const FINISH_RUN_MIN_MS = 5 * 60_000;

/** Added to the assignment when a run ended before it wrote story.txt. */
const FINISH_LINES = [
  "## This job was started and not finished",
  "- An earlier run did part of this job in this same folder and ended before it wrote story.txt. Look at the files that are here first, and use the pages it already saved instead of fetching them again.",
  "- Finish the job now. Do not end your turn until story.txt, audit-final.txt, CHECK-FIRST.txt and RUN-NOTES.md are written.",
  "",
].join("\n");

/** Shown to the editor on a story taken from draft.txt: the run ended before its last checks. */
export const UNFINISHED_CHECKS_NOTE =
  "The writer's run ended after the story was written and before its last checks. Compare the names, numbers and dates with the sources before you publish.";

/** What a run that wrote no story said last, for whoever has to find out why. */
function keepLastWords(workDir: string, result: { ok: boolean; error?: string; lastText?: string }): void {
  try {
    appendFileSync(
      join(workDir, "LAST-WORDS.txt"),
      `${new Date().toISOString()} ok=${result.ok}${result.error ? ` error=${result.error}` : ""}\n${result.lastText ?? "(nothing)"}\n\n`,
      "utf8",
    );
  } catch {
    // A note for the operator must never end the draft.
  }
}

/** draft.txt, only when this run wrote it: the folder is named by job id, and an id can come back after a restore. */
function draftOfThisRun(workDir: string, before: number | null): string {
  return draftStamp(workDir) === before ? "" : readOptional(workDir, "draft.txt");
}

/** When draft.txt was last written, or null when there is none. */
function draftStamp(workDir: string): number | null {
  try {
    return statSync(join(workDir, "draft.txt")).mtimeMs;
  } catch {
    return null;
  }
}

/** The lead's own `source_urls` column, read the way the harness read it. */
function sourceUrlsFromColumn(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === "string") : [];
  } catch {
    return [];
  }
}

/**
 * One run of the writer on one news lead.
 *
 * `run` is the agent call, injected exactly as the meeting runner's is, so the
 * folder, the lead file, the prompt and the output parsing can all be tested
 * without a login, a network call or a 45-minute wait.
 */
export async function runNewsSkillWriter(input: {
  sql: Sql;
  newsroomId: number;
  jobId: number | string;
  lead: {
    id: number | string;
    headline: string;
    why: string | null;
    topic: string | null;
    sourceUrls: string | null;
    evidence: string | null;
    notesJson: string | null;
  };
  model: string;
  deepSeek?: { baseUrl: string; apiKey?: string };
  reasoningEffort?: ModelEffort | null;
  onStage?: (text: string) => void;
  /** True when the job was cancelled; asked before a second run starts. */
  shouldStop?: () => Promise<boolean>;
  run?: MeetingSkillWriterRunner;
  /** The job's research scope; "supplied" keeps the writer off the web (G25-LO-4). */
  researchScope?: string | null;
  /** Injected for tests: today's date as the desk would say it. */
  today?: string;
  env?: Record<string, string | undefined>;
}): Promise<MeetingSkillWriterSuccess | MeetingSkillWriterFailure> {
  const skill = resolveReportLocalNewsDir(input.env ?? process.env);
  if (!skill.complete) {
    return {
      ok: false,
      error: `The news writer's skill folder is missing: ${skill.missing.join(", ")}.`,
    };
  }

  /*
    The folder is built before the agent starts. A storage root the app cannot
    write to (a stale setting pointing at a file, a full disk, a permission
    change) used to throw out of this function, past the desk's fallback, which
    only answers a RETURNED failure. It returns one now.
  */
  let workDir: string;
  let skillVersion: string;
  const headline = String(input.lead.headline ?? "");
  const topic = String(input.lead.topic ?? "");
  try {
    const root = await meetingRunRoot(input.sql, input.newsroomId, input.env ?? process.env);
    workDir = join(root, "news-runs", `newsroom-${input.newsroomId}`, `job-${input.jobId}`);
    mkdirSync(join(workDir, "scripts"), { recursive: true });
    // Copied, never linked: the agent must not be able to edit the shipped copy.
    for (const file of REPORT_LOCAL_NEWS_REQUIRED_FILES) {
      copyFileSync(join(skill.dir, file), join(workDir, file));
    }
    skillVersion = readReportLocalNewsVersion(skill.dir);
    /*
      The assignment file is part of setting the folder up. A write that fails
      here (a leftover DIRECTORY named LEAD.md, a full disk, a permission
      change) used to throw past the desk's fallback, which only answers a
      RETURNED failure; the same returned sentence covers it now.
    */
    writeFileSync(
      join(workDir, "LEAD.md"),
      newsLeadFile({
        id: input.lead.id,
        headline,
        why: String(input.lead.why ?? ""),
        topic,
        sourceUrls: sourceUrlsFromColumn(input.lead.sourceUrls),
        evidence: String(input.lead.evidence ?? ""),
        notesJson: input.lead.notesJson,
      }),
      "utf8",
    );
  } catch (error) {
    return {
      ok: false,
      error: `The writer could not set up its folder: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const prompt = newsAssignmentPrompt({
    headline,
    topic,
    suppliedOnly: input.researchScope === "supplied",
    today: input.today ?? new Date().toLocaleDateString("en-US", {
      weekday: "long", year: "numeric", month: "short", day: "numeric", timeZone: "America/Denver",
    }),
  });

  const run = input.run ?? claudeCodeAgentRun;
  const draftBefore = draftStamp(workDir);
  const deadline = Date.now() + MEETING_SKILL_WRITER_TIMEOUT_MS;
  const start = (assignment: string) => run({
    workDir,
    prompt: assignment,
    model: input.model,
    deepSeek: input.deepSeek,
    reasoningEffort: input.reasoningEffort,
    timeoutMs: Math.max(1, deadline - Date.now()),
    onEvent: input.onStage,
  });
  let result;
  try {
    result = await start(prompt);
    /*
      Dec 29 2026: three live DeepSeek runs in a row ended their turn after the
      research and before the story, and nothing kept what they said last. The
      pages are already in the folder, so the same writer is sent back once to
      finish, inside the same 45 minutes. Its last words stay in the folder.
    */
    if (!readOptional(workDir, "story.txt").trim() && !result.timedOut && (result.lastText || !isClaudeCliUnavailable(result.error))) {
      keepLastWords(workDir, result);
      // No second run after a usage limit or a refused sign-in: it would only be refused again.
      const refused = !result.ok && ["quota", "auth"].includes(automaticFailoverReason(result.error) ?? "");
      // The editor may have cancelled while the first run was working.
      if (!refused && deadline - Date.now() >= FINISH_RUN_MIN_MS && !(await input.shouldStop?.())) {
        input.onStage?.("Finishing the story");
        const first = result;
        result = await start(`${prompt}\n${FINISH_LINES}`);
        if (!readOptional(workDir, "story.txt").trim()) keepLastWords(workDir, result);
        const toolExecutions = { ...first.toolExecutions };
        for (const [name, count] of Object.entries(result.toolExecutions ?? {})) {
          toolExecutions[name] = (toolExecutions[name] ?? 0) + count;
        }
        result = {
          ...result,
          durationMs: first.durationMs + result.durationMs,
          ...(Object.keys(toolExecutions).length ? { toolExecutions } : {}),
        };
      }
    }
  } catch (error) {
    throwIfJobAborted();
    return {
      ok: false,
      error: `The writer could not start: ${error instanceof Error ? error.message : String(error)}`,
      workDir,
    };
  }

  let storyText = readOptional(workDir, "story.txt");
  let fromDraft = false;
  if (!storyText.trim()) {
    /*
      Dec 29 2026 (live job 1378): the 45 minutes ended while the writer was
      still on its last checks. The whole story was in draft.txt, and the desk
      threw it away and saved an older, weaker one. The skill puts the full
      deliverable in draft.txt first, so one that carries the editor-file
      marker is complete and is used, as the meeting writer already does. The
      editor is told that the last checks are missing. Without the marker it
      may be a half-written pass, and is still no story.
    */
    const draftText = draftOfThisRun(workDir, draftBefore);
    if (draftText.split(/\r?\n/).some((line) => line.trim() === EDITOR_FILE_MARKER)) {
      storyText = draftText;
      fromDraft = true;
    }
  }
  if (!storyText.trim()) {
    return {
      ok: false,
      error: !result.ok
        ? result.error ?? "The writer failed."
        : "The writer finished without a story.",
      workDir,
    };
  }

  const story = parseSkillStory(storyText);
  if (!story.ok) return { ok: false, error: story.error, workDir };

  return {
    ok: true,
    headline: story.headline,
    dek: story.dek,
    // D234: the body is the skill's own text. No sources line is appended --
    // a news story's reader sees exactly what the 4-pass writer's reader sees.
    body: story.body,
    claims: story.claims,
    editorFile: story.claims ? `${story.editorFile}\n\n${story.claims}` : story.editorFile,
    checks: [
      ...(fromDraft ? [UNFINISHED_CHECKS_NOTE] : []),
      ...parseCheckFirst(readOptional(workDir, "CHECK-FIRST.txt")),
    ].slice(0, 3),
    skillVersion,
    workDir,
    durationMs: result.durationMs,
    runNotes: readOptional(workDir, "RUN-NOTES.md"),
    ...(result.toolExecutions ? { toolExecutions: result.toolExecutions } : {}),
  };
}
