import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getSql } from "../db.ts";
import type { DeskJob } from "./jobs.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import { DUP_CHECK_SYSTEM, SAME_STORY_SYSTEM } from "./dup-check.ts";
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

  const payloads: string[] = [];
  const headline =
    "Agenda preview: Council to consider Ursa Major Technologies economic incentive agreement on first reading Dec. 15";
  const grokChat = async (...args: unknown[]) => {
    if (args[0] === SAME_STORY_SYSTEM || args[0] === DUP_CHECK_SYSTEM) return { ok: true as const, text: "[]" };
    payloads.push(JSON.stringify(args));
    return {
      ok: true as const,
      text: JSON.stringify({
        editor_summary: "One upcoming agenda item.",
        leads: [
          {
            headline,
            why: "The council will consider a sales and use tax rebate of up to $1,200,000 on Dec. 15.",
            topic: "council",
            source_urls: [AGENDA],
            evidence: "9K. O-2027-01, A Bill For An Ordinance Approving An Economic Incentive Agreement",
            newsworthiness: 8,
            is_event: true,
            event: "The council will consider the incentive agreement on first reading on Dec. 15.",
            event_date: "2026-12-15",
          },
        ],
        proposed_sources: [],
      }),
    };
  };
  await scan(job!, {
    ingestUrl: async (url: string) =>
      url === PORTAL
        ? { text: "PrimeGov portal. Meeting date: 12/15/2026 City Council [Agenda].", titleHint: "Portal", extras: [AGENDA] }
        : { text: sampleAgenda(), titleHint: "Agenda", extras: [] },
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
  assert.equal(leads[0]!.headline, headline);
  assert.equal(leads[0]!.status, "new");
});
