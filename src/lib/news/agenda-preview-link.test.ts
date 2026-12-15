import { it } from "node:test";
import assert from "node:assert/strict";
import { getSql } from "../db.ts";
import { applyMigrationsToTestPglite } from "../test-support/pglite-migrations.ts";
import { fileMeetingLead } from "./meeting-lead.ts";

/*
  The story after the meeting replaces the preview before it.

  A scan files "Agenda preview: ..." leads from an upcoming agenda. When the
  meeting's transcript story is filed, the preview of the same item is held and
  linked to the story with the desk's own duplicate link. Untouched previews of
  other items stay open; a preview an editor already moved is left alone; the
  story itself is never held.
*/

await applyMigrationsToTestPglite();

const ROOM = 9471;
const USER = "agenda-link-owner";

it("links the preview of the same item to the transcript story and leaves the rest alone", async () => {
  const sql = await getSql();
  await sql`insert into newsrooms(id,name) values(${ROOM},'Agenda link fixture')`;
  await sql`insert into newsroom_members(user_id,newsroom_id,role) values(${USER},${ROOM},'owner')`;
  const add = async (headline: string, status = "new") => {
    const [row] = await sql<{ id: number }>`
      insert into leads(user_id,newsroom_id,headline,why,topic,source_urls,evidence,newsworthiness,status)
      values(${USER},${ROOM},${headline},'Will be considered.','council',
             ${JSON.stringify(["https://sample.primegov.test/agenda/1"])},'agenda item',7,${status})
      returning id`;
    return row!.id;
  };
  const preview = await add(
    "Agenda preview: Council to consider an economic incentive agreement with Ursa Major Technologies on Dec. 15",
  );
  const other = await add("Agenda preview: Council to consider new parking permit fees downtown on Dec. 15");
  const touched = await add(
    "Agenda preview: Council to consider the Ursa Major Technologies economic incentive agreement",
    "drafted",
  );
  const plain = await add("Council weighs economic incentive agreement with Ursa Major Technologies");

  const [artifact] = await sql<{ id: number }>`
    insert into meeting_transcript_artifacts(newsroom_id,video_id,storage_path,format,sha256,source_method,retention_mode)
    values(${ROOM},'vid-1215','fixture/vid-1215.json','json','sha-vid-1215','fixture','transcript-only')
    returning id`;
  const filed = await fileMeetingLead(sql, {
    newsroomId: ROOM,
    userId: USER,
    videoId: "vid-1215",
    title: "Sample City Council Regular Session",
    meetingDate: "2026-12-16",
    topic: "council",
    sourceUrls: ["https://www.youtube.com/watch?v=vid-1215"],
    items: [{ item: "9K", title: "Economic incentive agreement with Ursa Major Technologies" }],
    establishedVotes: 1,
    citations: [],
    artifactId: artifact!.id,
    votes: [
      {
        item: "9K",
        established: true,
        motion: "Approve the economic incentive agreement with Ursa Major Technologies on first reading",
        mover: null,
        seconder: null,
        tally: "6-1",
        result: "approved",
        source: null,
      },
    ],
  });
  assert.equal(filed.filed, true);
  const storyId = filed.filed ? filed.leadId : -1;

  const rows = await sql<{ id: number; status: string; possible_duplicate_of: number | null; dup_kind: string | null }>`
    select id,status,possible_duplicate_of,dup_kind from leads where newsroom_id=${ROOM}`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  assert.equal(byId.get(preview)!.status, "held", "the preview of the same item is held");
  assert.equal(Number(byId.get(preview)!.possible_duplicate_of), storyId, "and linked to the story");
  assert.equal(byId.get(preview)!.dup_kind, "possible");
  assert.equal(byId.get(other)!.status, "new", "a preview of another item stays open");
  assert.equal(byId.get(other)!.possible_duplicate_of, null);
  assert.equal(byId.get(touched)!.status, "drafted", "a preview an editor already worked is left alone");
  assert.equal(byId.get(plain)!.status, "new", "an ordinary lead (not a preview) is not touched here");
  assert.equal(byId.get(storyId)!.status, "new", "the story itself is never held");
  assert.equal(byId.get(storyId)!.possible_duplicate_of, null);
});
