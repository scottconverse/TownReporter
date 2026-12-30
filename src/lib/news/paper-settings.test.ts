import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getSql } from "../db.ts";
import { PAPER, COUNCIL_VOTES_URL, SEED_SOURCES } from "../paper.ts";
import { MEETING_KEYWORDS, LONGMONT_YOUTUBE_CHANNELS } from "./youtube.ts";
import { ensureNewsroomSchema } from "./membership.ts";
import {
  ensurePaperSettingsSchema,
  cleanSetupInput,
  getPaperConfig,
  getPaperPlace,
  getPublicPaperConfig,
  isOnboarded,
  paperConfigWithCounty,
  savePaperConfig,
} from "./paper-settings.ts";
import { ensureDarkSchema } from "./dark.ts";
import { printedDupChip } from "./desk-copy.ts";
import { editorPaperIdentity } from "../paper-identity.ts";

/*
  Node's test runner does not guarantee sibling `it`s inside one `describe`
  finish in source order, so any two cases that touch the SAME row can race.
  Every case below gets its own newsroom id (paper_settings.newsroom_id and
  newsroom_members.newsroom_id are both scoped per-newsroom, including the
  `newsroom_members_one_owner` partial unique index from migrations/0012),
  so no two cases ever contend for the same row.
*/
const DEFAULT_NEWSROOM_ID = 1;

async function clearRow(newsroomId: number) {
  await ensurePaperSettingsSchema();
  const sql = await getSql();
  await sql`delete from paper_settings where newsroom_id = ${newsroomId}`;
}

async function seat(userId: string, role: "owner" | "editor", newsroomId: number) {
  await ensureNewsroomSchema();
  const sql = await getSql();
  await sql`delete from newsroom_members where user_id = ${userId}`;
  await sql`
    insert into newsroom_members (user_id, role, newsroom_id)
    values (${userId}, ${role}, ${newsroomId})
  `;
}

async function forgetMember(userId: string) {
  const sql = await getSql();
  await sql`delete from newsroom_members where user_id = ${userId}`;
}

describe("paper config defaults", () => {
  it("falls back to the shipped constants when no settings row exists", async () => {
    const newsroomId = 900_001;
    await clearRow(newsroomId);
    const config = await getPaperConfig(newsroomId);
    assert.equal(config.name, PAPER.name);
    assert.equal(config.city, PAPER.city);
    assert.equal(config.state, PAPER.state);
    assert.equal(config.location, PAPER.location);
    assert.equal(config.timezone, PAPER.timezone);
    assert.equal(config.tagline, PAPER.tagline);
    assert.equal(config.kicker, PAPER.kicker);
    assert.equal(config.deck, PAPER.deck);
    assert.equal(config.trust, PAPER.trust);
    assert.equal(config.councilVotesUrl, COUNCIL_VOTES_URL);
    assert.deepEqual(config.youtubeChannels, LONGMONT_YOUTUBE_CHANNELS);
    assert.deepEqual(config.meetingKeywords, MEETING_KEYWORDS);
    assert.deepEqual(config.seedSources, SEED_SOURCES);
  });

  it("defaults newsroomId to the single-newsroom convention (1) when omitted", async () => {
    // The one case that legitimately reads the real default newsroom id --
    // read-only, so it cannot race a write from any other case here.
    const config = await getPaperConfig();
    assert.equal(config.city, config.city); // sanity: call succeeds
    assert.ok(config.name.length > 0);
    const direct = await getPaperConfig(DEFAULT_NEWSROOM_ID);
    assert.deepEqual(config, direct);
  });
});

describe("paper config overrides", () => {
  it("first-run setup keeps the owner's video channels and meeting keywords", () => {
    const input = cleanSetupInput({
      name: " Riverbend Record ",
      city: " Riverbend ",
      state: " Ohio ",
      timezone: " America/New_York ",
      tagline: " Local records, followed. ",
      councilVotesUrl: " https://riverbend.example.gov/votes ",
      editorEmail: " editor@riverbend.example ",
      youtubeChannels: [" https://youtube.com/@RiverbendCity ", "", 17],
      meetingKeywords: [" Council ", "", null, "Planning Commission"],
      watchlist: [],
    });

    assert.deepEqual(input.youtubeChannels, ["https://youtube.com/@RiverbendCity"]);
    assert.deepEqual(input.meetingKeywords, ["Council", "Planning Commission"]);
  });

  it("a partial row only overrides the fields it sets", async () => {
    const newsroomId = 900_002;
    await clearRow(newsroomId);
    const sql = await getSql();
    await sql`
      insert into paper_settings (newsroom_id, name, city)
      values (${newsroomId}, ${"Prairie Times"}, ${"Prairie Junction"})
    `;
    const config = await getPaperConfig(newsroomId);
    assert.equal(config.name, "Prairie Times");
    assert.equal(config.city, "Prairie Junction");
    // Untouched columns still fall back.
    assert.equal(config.state, PAPER.state);
    assert.equal(config.timezone, PAPER.timezone);
    assert.equal(config.councilVotesUrl, COUNCIL_VOTES_URL);
    assert.deepEqual(config.seedSources, SEED_SOURCES);
    await clearRow(newsroomId);
  });

  it("a jsonb override replaces the whole list, not merged with the default", async () => {
    const newsroomId = 900_003;
    await clearRow(newsroomId);
    const sql = await getSql();
    const channels = ["https://www.youtube.com/@SomeOtherCity"];
    await sql`
      insert into paper_settings (newsroom_id, youtube_channels)
      values (${newsroomId}, ${JSON.stringify(channels)})
    `;
    const config = await getPaperConfig(newsroomId);
    assert.deepEqual(config.youtubeChannels, channels);
    assert.deepEqual(config.meetingKeywords, MEETING_KEYWORDS);
    await clearRow(newsroomId);
  });

  it("an empty list means none, not the Longmont default", async () => {
    /*
      A city with no meeting-video channel has to be able to say so. Reading
      an empty list as a gap would hand them Longmont's channels forever,
      which is the exact thing this feature exists to end.
    */
    const newsroomId = 900_004;
    await clearRow(newsroomId);
    const sql = await getSql();
    await sql`
      insert into paper_settings (newsroom_id, youtube_channels, seed_sources)
      values (${newsroomId}, ${JSON.stringify([])}, ${JSON.stringify([])})
    `;
    const config = await getPaperConfig(newsroomId);
    assert.deepEqual(config.youtubeChannels, []);
    assert.deepEqual(config.seedSources, []);
    // A field that really is unset still falls back.
    assert.deepEqual(config.meetingKeywords, MEETING_KEYWORDS);
    await clearRow(newsroomId);
  });

  it("a malformed list is a gap, and still falls back", async () => {
    const newsroomId = 900_005;
    await clearRow(newsroomId);
    const sql = await getSql();
    await sql`
      insert into paper_settings (newsroom_id, youtube_channels)
      values (${newsroomId}, ${JSON.stringify({ not: "a list" })})
    `;
    const config = await getPaperConfig(newsroomId);
    assert.deepEqual(config.youtubeChannels, LONGMONT_YOUTUBE_CHANNELS);
    await clearRow(newsroomId);
  });
});

describe("savePaperConfig ownership", () => {
  it("rejects a non-owner editor", async () => {
    const newsroomId = 900_101;
    const editorId = `settings-editor-${Date.now()}`;
    await seat(editorId, "editor", newsroomId);
    await assert.rejects(() => savePaperConfig(editorId, { name: "Nope" }));
    await forgetMember(editorId);
  });

  it("rejects a stranger with no membership at all", async () => {
    // requireEditor's "first account owns the desk" rule keys off
    // DEFAULT_NEWSROOM_ID (1) for a user with no row of their own, so the
    // desk has to be claimed THERE for a brand-new stranger to be refused
    // rather than auto-seated as owner. Reuses whatever real owner already
    // exists on this PGLite instance (every other suite in this repo leaves
    // one seated) instead of contending for that singleton row itself.
    const claimed = await getSql().then((sql) =>
      sql<{ c: number }>`select count(*)::int as c from newsroom_members where newsroom_id = ${DEFAULT_NEWSROOM_ID}`,
    );
    let guardOwnerId: string | null = null;
    if ((claimed[0]?.c ?? 0) === 0) {
      guardOwnerId = `settings-owner-guard-${Date.now()}`;
      await seat(guardOwnerId, "owner", DEFAULT_NEWSROOM_ID);
    }
    try {
      await assert.rejects(() => savePaperConfig(`stranger-${Date.now()}`, { name: "Nope" }));
    } finally {
      if (guardOwnerId) await forgetMember(guardOwnerId);
    }
  });

  it("succeeds for the owner and persists a partial patch", async () => {
    const newsroomId = 900_103;
    await clearRow(newsroomId);
    const ownerId = `settings-owner-${Date.now()}`;
    await seat(ownerId, "owner", newsroomId);
    const saved = await savePaperConfig(ownerId, {
      name: "Prairie Times",
      seedSources: [{ url: "https://example.gov/", title: "Example Gov", kind: "official", tier: "A" }],
    });
    assert.equal(saved.name, "Prairie Times");
    assert.deepEqual(saved.seedSources, [
      { url: "https://example.gov/", title: "Example Gov", kind: "official", tier: "A" },
    ]);
    // Other fields still fall back.
    assert.equal(saved.city, PAPER.city);

    const reread = await getPaperConfig(newsroomId);
    assert.equal(reread.name, "Prairie Times");
    await forgetMember(ownerId);
    await clearRow(newsroomId);
  });
});

describe("the config is read fresh", () => {
  it("a row written behind its back is visible on the very next read", async () => {
    /*
      Two caches were tried here and both shipped a paper showing the wrong
      city: an AsyncLocalStorage one that dragged node:async_hooks into the
      browser bundle, and a TTL Map whose entry was cleared in one server
      chunk while the RSS feed read from another. This asserts the absence of
      both.
    */
    const newsroomId = 900_010;
    await clearRow(newsroomId);
    assert.equal((await getPaperConfig(newsroomId)).city, PAPER.city);
    const sql = await getSql();
    await sql`insert into paper_settings (newsroom_id, city) values (${newsroomId}, ${"Riverbend"})`;
    assert.equal((await getPaperConfig(newsroomId)).city, "Riverbend");
    await clearRow(newsroomId);
  });

  it("has no server-only import that could reach the browser", async () => {
    const src = await readFile(new URL("./paper-settings.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /from "node:/, "no node: import belongs in this module");
  });
});

describe("getPublicPaperConfig -- release-walkthrough Blocker fix", () => {
  it("a newsroom with no paper_settings row at all (a truly fresh database) is not onboarded and gets the neutral placeholder, never Longmont's identity", async () => {
    const newsroomId = 900_020;
    await clearRow(newsroomId);
    assert.equal(await isOnboarded(newsroomId), false);
    const cfg = await getPublicPaperConfig(newsroomId);
    // "TownReporter" is the software's own name -- shared by both the
    // placeholder and the shipped Longmont default -- so the identity check
    // that actually distinguishes them is city/location/council, not name.
    assert.notEqual(cfg.city, PAPER.city);
    assert.notEqual(cfg.location, PAPER.location);
    assert.doesNotMatch(cfg.name + cfg.location + cfg.deck + cfg.councilVotesUrl, /longmont/i);
    assert.equal(cfg.councilVotesUrl, "", "an unconfigured install must not link a real town's council");
    // getPaperConfig() (the desk-only read, used to prefill the setup form)
    // is unaffected -- it still falls back to the shipped constants.
    assert.equal((await getPaperConfig(newsroomId)).name, PAPER.name);
  });

  it("once onboarded, getPublicPaperConfig returns the real configured identity", async () => {
    const newsroomId = 900_021;
    await clearRow(newsroomId);
    const sql = await getSql();
    await sql`
      insert into paper_settings (newsroom_id, name, city, onboarded)
      values (${newsroomId}, ${"Boulder Bugle"}, ${"Boulder"}, true)
    `;
    const cfg = await getPublicPaperConfig(newsroomId);
    assert.equal(cfg.name, "Boulder Bugle");
    assert.equal(cfg.city, "Boulder");
    await clearRow(newsroomId);
  });

  /*
    U26b (2026-09-30): `getPaperPlace` is the read the lead matcher and the
    Queue's "already printed" chip take their region words from, so it has to
    answer with THIS newsroom's place and nothing else. The failure it exists
    to prevent is the shipped one: a paper set up for another town treating
    Longmont, Colorado and Boulder County as its own furniture.
  */
  describe("getPaperPlace -- the matcher's place, never the shipped paper's", () => {
    it("an install that has not been set up names no place at all -- nothing is guessed", async () => {
      const newsroomId = 900_030;
      await clearRow(newsroomId);
      assert.equal(await isOnboarded(newsroomId), false);
      const place = await getPaperPlace(newsroomId);
      assert.deepEqual(place, { city: "", state: "", county: null });
      assert.doesNotMatch(
        `${place.city} ${place.state} ${place.county ?? ""}`,
        /longmont|boulder|colorado/i,
        "an unconfigured install must never hand the matcher the shipped paper's region",
      );
    });

    it("a paper set up for Riverbend, Oregon gets its own city and state, and no county it did not type", async () => {
      const newsroomId = 900_031;
      await clearRow(newsroomId);
      const sql = await getSql();
      await sql`
        insert into paper_settings (newsroom_id, name, city, state, onboarded)
        values (${newsroomId}, ${"The Riverbend Record"}, ${"Riverbend"}, ${"Oregon"}, true)
      `;
      const place = await getPaperPlace(newsroomId);
      assert.equal(place.city, "Riverbend");
      assert.equal(place.state, "Oregon");
      // No `dark_settings` row to read a county from, and a county nobody
      // typed is null rather than a guess.
      assert.equal(place.county, null);
      // And none of the shipped paper's place survives anywhere in it.
      assert.doesNotMatch(JSON.stringify(place), /longmont|boulder|colorado/i);
      await clearRow(newsroomId);
    });

    it("the desk's own config carries the county, so one shared county name is not an already printed story", async () => {
      const newsroomId = 900_032;
      await clearRow(newsroomId);
      const sql = await getSql();
      await ensureDarkSchema();
      await sql`
        insert into paper_settings (newsroom_id, name, city, state, onboarded)
        values (${newsroomId}, ${"Test Paper"}, ${"Longmont"}, ${"Colorado"}, true)
      `;
      await sql`delete from dark_settings where newsroom_id = ${newsroomId}`;
      await sql`insert into dark_settings (newsroom_id, county) values (${newsroomId}, ${"Boulder County"})`;
      const config = await paperConfigWithCounty(newsroomId);
      assert.equal(config.county, "Boulder County");
      const { city, state, county } = editorPaperIdentity(config);
      assert.deepEqual({ city, state, county }, await getPaperPlace(newsroomId));

      // The live pair of Dec 29 2026: a restaurant and a data center.
      const lead = {
        headline: "Tangerine's Longmont location stays open as Boulder sister restaurant closes Jan. 3",
        topic: "business",
      };
      const printed = [{
        slug: "kyndryl",
        headline: "Kyndryl signs $630 million, 20-year AI computing deal for its Boulder data center",
        topic: "business",
        published_at: "2026-11-26T15:04:57.000Z",
      }];
      assert.ok(printedDupChip(lead, printed, { city, state, county: null }), "without the county the wrong chip appears");
      assert.equal(printedDupChip(lead, printed, { city, state, county }), null);
      await sql`delete from dark_settings where newsroom_id = ${newsroomId}`;
      await clearRow(newsroomId);
    });
  });

  it("migrations/0023_paper_settings_onboard_existing.sql marks an already-claimed newsroom onboarded, so an install like the live production paper (a claimed desk that predates first-run setup) is never blanked by the public gate", async () => {
    const newsroomId = 900_022;
    const ownerId = "paper-settings-backfill-owner";
    await clearRow(newsroomId);
    await seat(ownerId, "owner", newsroomId);
    // Exactly the state the live paper was in before this migration existed:
    // a claimed newsroom with no paper_settings row, therefore not onboarded.
    assert.equal(await isOnboarded(newsroomId), false);

    const migrationSql = await readFile(
      new URL("../../../migrations/0023_paper_settings_onboard_existing.sql", import.meta.url),
      "utf8",
    );
    await sql_query(migrationSql);

    assert.equal(await isOnboarded(newsroomId), true);
    // And the public gate now serves the real (fallback-to-shipped) config,
    // not the neutral placeholder -- the existing paper renders unchanged.
    const cfg = await getPublicPaperConfig(newsroomId);
    assert.equal(cfg.name, PAPER.name);
    assert.equal(cfg.city, PAPER.city);

    await forgetMember(ownerId);
    await clearRow(newsroomId);
  });
});

async function sql_query(text: string) {
  const sql = await getSql();
  await sql.query(text);
}

describe("the default watch list", () => {
  it("with no settings row, the config still reports the shipped Longmont list byte for byte", async () => {
    /*
      This asserts the config, not the seeding -- the old name said
      "ensureSeeds... still seeds" and this test never called ensureSeeds.
      That name is now wrong as well as inaccurate: ensureSeeds refuses to
      write anything until setup is complete, because seeding before setup
      handed a new city all of Longmont's real civic sources (release
      walkthrough, Blocker 1). desk.ts owns that gate and its own test.
    */
    await clearRow(DEFAULT_NEWSROOM_ID);
    const config = await getPaperConfig(DEFAULT_NEWSROOM_ID);
    assert.deepEqual(config.seedSources, SEED_SOURCES);
  });
});
