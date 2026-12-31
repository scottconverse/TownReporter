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
import { sampleAgenda } from "./agenda-preview.test.ts";

/*
  An upcoming council agenda can become a lead.

  The real `performScanWork` on the test PGlite, a fake model and a fake fetch.
  The watched source is a portal catalog that carries the agenda document as an
  extra. The agenda is a long document and the ordinance on first reading is
  thousands of characters down, past every cut the scan makes to a page. The
  scan used to show the model the opening of the agenda (calendar and
  ceremony), so nothing came of it. It now adds the substantive items read from
  the whole agenda, and a lead labelled "Agenda preview:" files like any other.
  Asserted on what the model was shown and on the lead that filed.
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


const ROOM = 9481;
const USER = "agenda-scan-owner";
const PORTAL = "https://sample.primegov.test/public/portal";
const AGENDA = "https://sample.primegov.test/Public/CompiledDocument?meetingTemplateId=1&compileOutputType=1";

function futureAgendaDate(daysAhead: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + daysAhead);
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

it("shows the model the deep agenda items and files an agenda-preview lead", async () => {
  const sql = await getSql();
  await sql`insert into newsrooms(id,name) values(${ROOM},'Agenda scan fixture')`;
  await sql`insert into newsroom_members(user_id,newsroom_id,role) values(${USER},${ROOM},'owner')`;
  await sql`insert into sources(user_id,newsroom_id,url,title,kind,tier,status)
    values(${USER},${ROOM},${PORTAL},'Sample City agendas','official','A','accepted')`;
  const [run] = await sql<{ id: number }>`
    insert into scan_runs(user_id,newsroom_id) values(${USER},${ROOM}) returning id`;
  const [job] = await sql<DeskJob>`
    insert into desk_jobs(user_id,newsroom_id,subject_id,kind,model_choice,model_choice_source,status,claim_token)
    values(${USER},${ROOM},${run!.id},'scan','grok','editor','running',${`agenda-${ROOM}`}) returning *`;

  // Keep the sample meeting in the future: item 2's past-meeting guard is
  // deliberately real-time, and a fixed Dec. 15, 2026 fixture would stop
  // exercising the agenda path the day after the live run.
  const upcomingDay = futureAgendaDate(10);
  const upcomingHuman = humanDate(upcomingDay);
  const agenda = sampleAgenda().replace("December 15, 2026", upcomingHuman);

  const payloads: string[] = [];
  // Deliberately omit the label: scan-reread item 1 must add it from the
  // AGENDA ITEMS digest actually carried by this source block.
  const modelHeadline =
    "Council to consider Ursa Major Technologies economic incentive agreement on first reading";
  const expectedHeadline = `Agenda preview: ${modelHeadline}`;
  const grokChat = async (...args: unknown[]) => {
    if ([SAME_STORY_SYSTEM, DUP_CHECK_SYSTEM].includes(String(args[0])) || isRepeatQuestion(String(args[0]))) return { ok: true as const, text: "[]" };
    payloads.push(JSON.stringify(args));
    return {
      ok: true as const,
      text: JSON.stringify({
        editor_summary: "One upcoming agenda item.",
        leads: [
          {
            headline: modelHeadline,
            why: `The council will consider a sales and use tax rebate of up to $1,200,000 on ${upcomingHuman}.`,
            topic: "council",
            source_urls: [AGENDA],
            evidence: "9K. O-2027-01, A Bill For An Ordinance Approving An Economic Incentive Agreement",
            newsworthiness: 8,
            is_event: true,
            event: `The council will consider the incentive agreement on first reading on ${upcomingHuman}.`,
            event_date: upcomingDay,
          },
        ],
        proposed_sources: [],
      }),
    };
  };
  await scan(job!, {
    ingestUrl: async (url: string) =>
      url === PORTAL
        ? { text: `PrimeGov portal. Meeting date: ${upcomingDay} City Council [Agenda].`, titleHint: "Portal", extras: [AGENDA] }
        : { text: agenda, titleHint: "Agenda", extras: [] },
    grokChat: grokChat as never,
    setJobStage: async () => {},
    setJobModelChoice: async () => {},
  });

  const shown = payloads.join("\n");
  assert.match(shown, /AGENDA ITEMS/);
  assert.match(shown, /O-2027-01/, "item 9K, deep in the agenda, reached the model");
  assert.match(shown, /Ursa Major Technologies/);

  const leads = await sql<{ headline: string; status: string }>`
    select headline,status from leads where scan_run_id=${run!.id}`;
  assert.equal(leads.length, 1, "the agenda-preview lead filed past the standing-page and no-event gates");
  assert.equal(
    leads[0]!.headline,
    expectedHeadline,
    "the missing label was added from the AGENDA ITEMS digest at filing",
  );
  assert.equal(leads[0]!.status, "new");
});
