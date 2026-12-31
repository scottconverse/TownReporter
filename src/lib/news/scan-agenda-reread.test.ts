import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getSql } from "../db.ts";
import type { DeskJob } from "./jobs.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import { DUP_CHECK_SYSTEM, SAME_STORY_SYSTEM } from "./dup-check.ts";
import { isRepeatQuestion } from "./repeat-check.ts";
import { localDayInTimeZone } from "./agenda-preview.ts";
import { parseScanSourceCoverage } from "./scan-source-coverage.ts";
import { sha256, sourceIdentity } from "./url-guard.ts";

/*
  Item 2 (scan reread): an unchanged agenda is shown again when no preview lead
  has been filed from it, but at most once per local day and never after the
  meeting date.

  Real `performScanWork` on PGlite. Both agenda sources are seeded with the
  same `last_hash` the fetch will compute, so every run here is a quiet read
  (the path that previously never showed the digest again). Each run also files
  one unrelated brief lead so the next scan is not in the global zero-lead
  full-reread path. The target item is thousands of characters down, so its
  presence in the model payload proves the AGENDA ITEMS digest was re-attached
  rather than the ordinary page head.

  `scan_runs.source_coverage` is the only new state -- no migration. The test
  moves the saved day back to simulate the next calendar day.
*/

await applyMigrationsToTestPglite();

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      specifier = new URL("../../" + specifier.slice(2), import.meta.url).href;
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") && !specifier.startsWith("file:")) throw error;
      const url = new URL(specifier, context.parentURL);
      for (const suffix of [".ts", ".tsx"]) {
        if (existsSync(fileURLToPath(url) + suffix)) return nextResolve(url.href + suffix, context);
      }
      throw error;
    }
  },
});

let scan: typeof import("./desk.ts").performScanWork;
before(async () => {
  scan = (await import("./desk.ts")).performScanWork;
});
after(() => hooks.deregister());

const ROOM = 9492;
const USER = "agenda-reread-owner";
const UPCOMING_AGENDA =
  "https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=711";
const PAST_AGENDA =
  "https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=710";
const BRIEF_URL = "https://sample.primegov.test/brief";
const BRIEF_TEXT = "Sample City news brief: public works and council notes.";
const DIGEST_HEADER = /AGENDA ITEMS \(the substantive items of the meeting agenda/;

/*
  Every run files one distinct lead from the brief source. That keeps the
  previous scan at leads_created > 0, so the next scan is NOT in the global
  zero-lead "re-read every fetched source in full" path. Without this, the
  unchanged agenda's full text would be sent again and the test could not tell
  the AGENDA ITEMS digest re-show apart from an ordinary re-read.
*/
const BRIEF_LEADS = [
  {
    headline: "Sample City opens Northside fire station",
    why: "The city opened the Northside fire station on Tuesday.",
    topic: "infrastructure",
    evidence: "The Northside fire station opened Tuesday.",
    event: "Sample City opened its new Northside fire station.",
  },
  {
    headline: "Sample City raises Maple Park pool fees",
    why: "The council raised Maple Park pool fees for next summer.",
    topic: "budget",
    evidence: "The council raised Maple Park pool fees.",
    event: "The council raised Maple Park pool fees for next summer.",
  },
  {
    headline: "Sample City awards contract for Pine Street bridge repair",
    why: "The council awarded the Pine Street bridge repair contract.",
    topic: "infrastructure",
    evidence: "The council awarded the Pine Street bridge repair contract.",
    event: "The council awarded a contract to repair the Pine Street bridge.",
  },
  {
    headline: "Sample City approves downtown parking rules",
    why: "The council approved new downtown parking rules.",
    topic: "planning",
    evidence: "The council approved new downtown parking rules.",
    event: "The council approved new downtown parking rules.",
  },
  {
    headline: "Sample City hires new city attorney",
    why: "The council hired a new city attorney.",
    topic: "council",
    evidence: "The council hired a new city attorney.",
    event: "The council hired a new city attorney.",
  },
];

function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function humanDate(day: string): string {
  return new Date(`${day}T12:00:00.000Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function agendaText(day: string, marker: string): string {
  const filler = Array.from(
    { length: 60 },
    (_, i) =>
      `8${String.fromCharCode(65 + (i % 26))}. Approval of routine claims and warrant register for period ${i + 1}, ` +
      "to be accepted as presented by the finance department without discussion.",
  ).join("\n");
  return [
    "SAMPLE CITY COUNCIL",
    `REGULAR SESSION AGENDA - ${humanDate(day)} - 7:00 PM`,
    "1. Call to Order",
    "2. Roll Call",
    "3. Pledge of Allegiance",
    "4. Approval of the Agenda",
    "5. Approval of Minutes of the previous meeting",
    "6. Proclamations and Presentations",
    "7. Public Invited to Be Heard",
    filler,
    `9K. O-2027-01, A Bill For An Ordinance Approving an Economic Incentive Agreement for ${marker}`,
    "First reading. The agreement provides a sales and use tax rebate of up to $2,000,000 over ten years.",
    "10. Council Comments",
    "11. Adjournment",
  ].join("\n");
}

it("re-shows an unchanged upcoming agenda once per day and stops when a preview exists", async () => {
  const sql = await getSql();
  const today = localDayInTimeZone(new Date(), "America/Denver");
  const yesterday = shiftDay(today, -1);
  const upcomingDay = shiftDay(today, 5);
  const pastDay = shiftDay(today, -5);
  const upcomingText = agendaText(upcomingDay, "Northstar Reread");
  const pastText = agendaText(pastDay, "Pastime Reread");
  const upcomingKey = sourceIdentity(UPCOMING_AGENDA)!;
  const pastKey = sourceIdentity(PAST_AGENDA)!;

  await sql`insert into newsrooms(id,name) values(${ROOM},'Agenda reread fixture')`;
  await sql`insert into newsroom_members(user_id,newsroom_id,role) values(${USER},${ROOM},'owner')`;
  const [upcomingSource] = await sql<{ id: number }>`
    insert into sources(user_id,newsroom_id,url,title,kind,tier,status,last_hash)
    values (${USER},${ROOM},${UPCOMING_AGENDA},'Upcoming agenda','official','A','accepted',${await sha256(upcomingText)})
    returning id`;
  const [pastSource] = await sql<{ id: number }>`
    insert into sources(user_id,newsroom_id,url,title,kind,tier,status,last_hash)
    values (${USER},${ROOM},${PAST_AGENDA},'Past agenda','official','A','accepted',${await sha256(pastText)})
    returning id`;
  await sql`
    insert into sources(user_id,newsroom_id,url,title,kind,tier,status,last_hash)
    values (${USER},${ROOM},${BRIEF_URL},'Sample brief','page','C','accepted',${await sha256(BRIEF_TEXT)})`;

  const backdateShown = async (day: string) => {
    const rows = await sql<{ id: number; source_coverage: unknown }>`
      select id, source_coverage from scan_runs where newsroom_id=${ROOM}`;
    for (const row of rows) {
      const entries = parseScanSourceCoverage(row.source_coverage).map((entry) =>
        entry.agendaShown
          ? {
              ...entry,
              agendaShown: Object.fromEntries(
                Object.keys(entry.agendaShown).map((key) => [key, day]),
              ),
            }
          : entry,
      );
      await sql`update scan_runs set source_coverage=${JSON.stringify(entries)}::jsonb where id=${row.id}`;
    }
  };

  const coverageFor = async (runId: number) => {
    const [row] = await sql<{ source_coverage: unknown }>`
      select source_coverage from scan_runs where id=${runId}`;
    return parseScanSourceCoverage(row!.source_coverage);
  };

  let briefLeadIndex = 0;
  const run = async () => {
    const payloads: string[] = [];
    const briefLead = BRIEF_LEADS[briefLeadIndex++ % BRIEF_LEADS.length]!;
    const grokChat = async (...args: unknown[]) => {
      if ([SAME_STORY_SYSTEM, DUP_CHECK_SYSTEM].includes(String(args[0])) || isRepeatQuestion(String(args[0]))) {
        return { ok: true as const, text: "[]" };
      }
      payloads.push(String(args[1] ?? ""));
      return {
        ok: true as const,
        text: JSON.stringify({
          editor_summary: "One brief lead.",
          leads: [
            {
              ...briefLead,
              source_urls: [BRIEF_URL],
              newsworthiness: 6,
              is_event: true,
            },
          ],
          proposed_sources: [],
        }),
      };
    };
    const [scanRun] = await sql<{ id: number }>`
      insert into scan_runs(user_id,newsroom_id) values(${USER},${ROOM}) returning id`;
    const [job] = await sql<DeskJob>`
      insert into desk_jobs(user_id,newsroom_id,subject_id,kind,model_choice,model_choice_source,status,claim_token)
      values (${USER},${ROOM},${scanRun!.id},'scan','grok','editor','running',${`agenda-reread-${scanRun!.id}`})
      returning *`;
    await scan(job!, {
      ingestUrl: async (url: string) => {
        if (url === UPCOMING_AGENDA) return { text: upcomingText, titleHint: "Upcoming agenda", extras: [] };
        if (url === PAST_AGENDA) return { text: pastText, titleHint: "Past agenda", extras: [] };
        if (url === BRIEF_URL) return { text: BRIEF_TEXT, titleHint: "Sample brief", extras: [] };
        throw new Error(`unexpected fetch: ${url}`);
      },
      grokChat: grokChat as never,
      setJobStage: async () => {},
      setJobModelChoice: async () => {},
    });
    return { runId: scanRun!.id, payload: payloads.join("\n") };
  };

  // Never shown before, unchanged, upcoming: the digest rides again.
  const first = await run();
  const [firstRun] = await sql<{ leads_created: number }>`
    select leads_created from scan_runs where id=${first.runId}`;
  assert.ok(
    firstRun!.leads_created >= 1,
    "the brief lead keeps the next scan out of the global zero-lead reread path",
  );
  assert.match(first.payload, DIGEST_HEADER, "a never-shown upcoming digest is included");
  assert.match(first.payload, /Northstar Reread/, "the upcoming item rides in the digest");
  assert.doesNotMatch(first.payload, /Pastime Reread/, "a past-meeting digest is never included");
  const firstCoverage = await coverageFor(first.runId);
  assert.equal(
    firstCoverage.find((entry) => entry.sourceId === upcomingSource!.id)?.agendaShown?.[upcomingKey],
    today,
    "the shown day is stored inside the existing coverage JSON",
  );
  assert.equal(
    firstCoverage.find((entry) => entry.sourceId === pastSource!.id)?.agendaShown?.[pastKey],
    undefined,
  );

  // A changed past agenda is still past: the expanded read must not show it.
  await sql`update sources set last_hash = ${"stale-past-hash"} where id = ${pastSource!.id}`;
  const changedPast = await run();
  assert.doesNotMatch(changedPast.payload, DIGEST_HEADER);
  assert.doesNotMatch(
    changedPast.payload,
    /Pastime Reread/,
    "a changed past-meeting agenda is never shown even on an expanded read",
  );

  // Same local day: already shown, so do not repeat it.
  const second = await run();
  assert.doesNotMatch(second.payload, DIGEST_HEADER);
  assert.doesNotMatch(second.payload, /Northstar Reread/);

  // Next local day, still zero preview leads: show it once more.
  await backdateShown(yesterday);
  const third = await run();
  assert.match(third.payload, DIGEST_HEADER, "yesterday's zero-lead agenda is shown again");
  assert.match(third.payload, /Northstar Reread/, "the upcoming item rides in the digest again");
  assert.doesNotMatch(third.payload, /Pastime Reread/);

  // Once a preview lead exists for the agenda, it is no longer re-shown.
  await sql`
    insert into leads(user_id,newsroom_id,headline,why,topic,source_urls,evidence,newsworthiness,status)
    values (${USER},${ROOM},'Agenda preview: Council to consider Northstar Reread incentive',
            'The council votes on the incentive.', 'council', ${JSON.stringify([UPCOMING_AGENDA])},
            'agenda item', 7, 'new')`;
  await backdateShown(yesterday);
  const fourth = await run();
  assert.doesNotMatch(fourth.payload, DIGEST_HEADER);
  assert.doesNotMatch(fourth.payload, /Northstar Reread/, "an agenda with a preview lead is not re-shown");
  assert.doesNotMatch(fourth.payload, /Pastime Reread/);
});
