import type { SourceRow } from "./types.ts";
import { getSql, withTransaction, type Sql } from "../db.ts";
import { kindFromSourceUrl, tierFromKind } from "./desk-copy.ts";
import { DEFAULT_NEWSROOM_ID } from "./membership.ts";
import { getPaperConfig, getPaperPlace, isOnboarded } from "./paper-settings.ts";
import { parseHttpUrl, parseSourceLines } from "./source-lines.ts";
import { markRegistrySource } from "./registry/registry-sources.server.ts";
import { ensureRegistryDirectorySeed } from "./registry/directory-seed.server.ts";
import { storableText } from "./storable-text.ts";
import { assertHttpUrl, isNotAPageUrl, isSearchResultUrl, sourceIdentity } from "./url-guard.ts";
import { decodeHtmlEntities } from "./html-entities.ts";

/** Seed only the configured, onboarded newsroom that owns this editor action. */
export async function ensureNewsroomSources(userId: string, newsroomId = DEFAULT_NEWSROOM_ID) {
  if (!(await isOnboarded(newsroomId))) return;
  const config = await getPaperConfig(newsroomId);
  await withTransaction(async (sql) => {
    // Serialize seeding for this newsroom without requiring a new uniqueness
    // constraint that historical duplicate rows could not satisfy.
    const room = await sql<{ newsroom_id: number }>`
      select newsroom_id
      from paper_settings
      where newsroom_id=${newsroomId}
      for update
    `;
    if (!room.length) return;

    for (const source of config.seedSources)
      await sql`
        insert into sources(user_id,newsroom_id,url,title,kind,tier,status)
        select ${userId},${newsroomId},${source.url},${source.title},${source.kind},${source.tier},'accepted'
        where not exists (
          select 1
          from sources
          where newsroom_id=${newsroomId} and url=${source.url}
        )
        on conflict(user_id,newsroom_id,url) do nothing
      `;
  });
  // Spec 22: the registry backbone rides the same seeding path, so an
  // onboarded newsroom gets it whenever its sources are seeded.
  await ensureRegistryBackboneSources(userId, newsroomId);
  /*
    Part 5 (Scott, Nov 20 2026): the shipped Longmont directory file is loaded
    and published beside the backbone when it is present. The loader reads the
    file itself and returns without writing anything when it is absent, so this
    changes nothing until the data branch lands it. It is Longmont's list, so
    only a Longmont paper gets it.
  */
  if (isLongmontPlace(await backboneRegionPlace(newsroomId))) {
    await ensureRegistryDirectorySeed(await getSql(), newsroomId, userId);
  }
}

/**
 * The registry backbone (spec 22), in the same line format the "add sources"
 * box parses. Seeded as accepted sources and marked with the `directory`
 * registry role.
 *
 * Tier here is editorial, not incidental. The two government navigation pages
 * are official records (tier A under the existing kind rule); 211, Boulder
 * County Help and the OUR Center referral page are established secondary
 * directories (tier B). None of the five is a Reddit/forum/social page, so
 * none is seeded tier C.
 *
 * The sixth item in spec 22 -- the Longmont Community Foundation nonprofit
 * directory and its parser-compatible seed file -- is not in this repository,
 * so it is deliberately not invented here.
 *
 * The standards links and findhelp.org in spec 22 are references, not registry
 * sources, and are not seeded.
 */
const REGISTRY_BACKBONE_SOURCE_LINES = `
211 Colorado - https://www.211colorado.org/
Boulder County Family Resource Network - https://bouldercounty.gov/departments/human-services/navigation-resources/
BoulderCountyHelp.org - https://www.bouldercountyhelp.org/
City of Longmont Resource Navigation - https://longmontcolorado.gov/community-and-neighborhood-resources/community-relations/resource-navigation/
OUR Center Referral Program - https://www.ourcenter.org/referral-program/
`;

/**
 * Tier per host. `parseSourceLines` would file the three .org directories as
 * tier C (its kind rule only promotes official and news hosts), but a
 * maintained directory is established secondary evidence, not a tip.
 */
const REGISTRY_BACKBONE_TIER_BY_HOST: Record<string, "A" | "B"> = {
  "bouldercounty.gov": "A",
  "longmontcolorado.gov": "A",
  "www.211colorado.org": "B",
  "www.bouldercountyhelp.org": "B",
  "www.ourcenter.org": "B",
};

/** The five backbone directories, parsed through the watch-list line format. */
export function registryBackboneSources() {
  return parseSourceLines(REGISTRY_BACKBONE_SOURCE_LINES).map((source) => {
    let host = "";
    try {
      host = new URL(source.url).hostname;
    } catch {
      /* parseSourceLines already guarantees a valid URL */
    }
    const tier = REGISTRY_BACKBONE_TIER_BY_HOST[host];
    return tier ? { ...source, tier } : source;
  });
}

/** The place fields the backbone decision reads. */
export type BackbonePlace = {
  city?: string | null;
  state?: string | null;
  county?: string | null;
};

/**
 * Spec 22 lists the five backbone directories under Longmont / Boulder
 * County, so they belong to a paper in that place and nowhere else. This is
 * the one place that decides "that place": state Colorado (accepted as
 * "Colorado" or "CO"), and either the city Longmont or the county Boulder /
 * Boulder County. Everything is trimmed and case-insensitive, and a paper
 * that names no place gets no backbone.
 */
export function isBackboneRegion(place: BackbonePlace | null | undefined): boolean {
  const state = (place?.state ?? "").trim().toLowerCase();
  if (state !== "colorado" && state !== "co") return false;
  const city = (place?.city ?? "").trim().toLowerCase();
  const county = (place?.county ?? "").trim().toLowerCase();
  return city === "longmont" || county === "boulder" || county === "boulder county";
}

/** True only for a paper in Longmont, Colorado: the shipped directory's town. */
export function isLongmontPlace(place: BackbonePlace | null | undefined): boolean {
  const state = (place?.state ?? "").trim().toLowerCase();
  const city = (place?.city ?? "").trim().toLowerCase();
  return city === "longmont" && (state === "colorado" || state === "co");
}

/**
 * The paper's own place for the backbone check.
 *
 * The default newsroom is the shipped Longmont paper. Its live
 * `paper_settings` row has an empty city and state, and the app reads those
 * blanks as the shipped Longmont identity (`mergeRow`, and the note above
 * PAPER_NOT_SET_UP_SENTENCE in paper-settings.ts). So for that newsroom the
 * place is `getPaperPlace`, the same read its masthead uses.
 *
 * Any other newsroom gets the city and state straight from its own row. A
 * blank there is no place: `getPaperPlace` would fold it into Longmont and a
 * paper for another town would get Longmont's directories. The county has no
 * Longmont fallback (`getPaperPlace` reads it from `dark_settings`), so it
 * comes from there for every newsroom.
 */
async function backboneRegionPlace(newsroomId: number): Promise<BackbonePlace> {
  const place = await getPaperPlace(newsroomId);
  if (newsroomId === DEFAULT_NEWSROOM_ID) return place;
  const sql = await getSql();
  const [row] = await sql<{ city: string | null; state: string | null }>`
    select city, state from paper_settings where newsroom_id = ${newsroomId} limit 1
  `;
  return { city: row?.city ?? null, state: row?.state ?? null, county: place.county };
}

/**
 * Seed the spec 22 registry backbone for an onboarded newsroom.
 *
 * Idempotent newsroom-wide: before inserting, each backbone URL is looked up
 * by (newsroom_id, url) -- the same check `ensureNewsroomSources` uses -- so a
 * second editor in the same newsroom reuses the first editor's row instead of
 * creating a second accepted copy. The role insert is guarded by
 * (newsroom_id, source_id, registry_role), so a second run adds nothing.
 * Returns how many role rows this call created.
 *
 * It does not flip an existing source's status: if the editor already dropped
 * or re-titled one of these pages, that decision stands (rule 25).
 */
export async function ensureRegistryBackboneSources(
  userId: string,
  newsroomId = DEFAULT_NEWSROOM_ID,
): Promise<number> {
  if (!(await isOnboarded(newsroomId))) return 0;
  /*
    Spec 22 lists these five under Longmont / Boulder County, and the app
    keeps Longmont data out of papers for other towns. The check stays here,
    not at the callers, so every seeding path gets it.
  */
  if (!isBackboneRegion(await backboneRegionPlace(newsroomId))) return 0;
  return withTransaction(async (sql) => {
    await sql`
      select newsroom_id
      from paper_settings
      where newsroom_id=${newsroomId}
      for update
    `;
    let added = 0;
    for (const source of registryBackboneSources()) {
      /*
        Look the URL up across the whole newsroom first, whatever user or
        status it carries. The (user_id, newsroom_id, url) key is per editor,
        so on its own it would let a second editor create a second accepted
        copy -- and would resurrect a source the first editor rejected. The
        paper_settings lock taken above serializes this read-then-write.
      */
      const [existing] = await sql<{ id: number }>`
        select id from sources
        where newsroom_id=${newsroomId} and url=${source.url}
        order by id
        limit 1
      `;
      let rowId: number | null = existing ? Number(existing.id) : null;
      if (rowId === null) {
        const inserted = await sql<{ id: number }>`
          insert into sources(user_id,newsroom_id,url,title,kind,tier,status)
          values(${userId},${newsroomId},${source.url},${source.title},${source.kind},${source.tier},'accepted')
          on conflict(user_id,newsroom_id,url) do nothing
          returning id
        `;
        if (inserted[0]) rowId = Number(inserted[0].id);
      }
      if (rowId === null) continue;
      const row = { id: rowId };
      const created = await markRegistrySource(sql, {
        newsroomId,
        sourceId: row.id,
        registryRole: "directory",
        directoryName: source.title,
      });
      if (created) added += 1;
    }
    return added;
  });
}

/** The name a first-time row falls back to when the editor typed no label. */
function hostFor(url: string): string {
  const parsed = parseHttpUrl(url);
  return parsed.ok ? parsed.host : url;
}

/**
 * Save an accepted source, keyed on the newsroom's URL.
 *
 * Both add boxes -- the Sources page's and the one inside a section -- send the
 * label the editor typed, and on the Sources page that field is optional. The
 * empty label is inert: it never becomes a title, and it never overwrites one.
 *
 * It used to. The caller supplied the host name for an empty label, so
 * re-adding a URL already on watch renamed the source to its own host --
 * "City Council packets" became "www.example-city-council.test" because the
 * editor left a field blank they were told was optional. Two rules replace
 * that: a label that was given still renames the row (today's Sources-page
 * behaviour, pinned in sections.test.ts), and an empty one leaves the existing
 * title alone. Only a row that has no title yet -- a first-time source -- takes
 * the host, because a source with no name at all is not usable in the watch
 * list or in the section panels.
 *
 * The `on conflict` branch repeats the rule rather than trusting the lookup
 * above it: that branch only runs on a race, which is exactly when the row
 * exists and its title must not be clobbered.
 */
export async function saveAcceptedNewsroomSource(input: {
  userId: string;
  newsroomId: number;
  url: string;
  title: string;
  kind: string;
  tier: string;
}): Promise<(SourceRow & { alreadyExisted: boolean }) | null> {
  if (isNotAPageUrl(input.url)) return null;
  const label = decodeHtmlEntities(input.title).trim();
  return withTransaction(async (sql) => {
    await sql`select id from newsrooms where id=${input.newsroomId} for update`;
    const identity = sourceIdentity(input.url);
    const matches = await sql<{ id: number; title: string; url: string }>`select id,title,url from sources where newsroom_id=${input.newsroomId} order by id`;
    const existing = matches.filter(row => identity && sourceIdentity(row.url) === identity);
    const rows = existing[0]
      ? await sql<SourceRow>`update sources set title=${label || existing[0].title},status='accepted' where id=${existing[0].id} and newsroom_id=${input.newsroomId} returning *`
      : await sql<SourceRow>`insert into sources(user_id,newsroom_id,url,title,kind,tier,status) values(${input.userId},${input.newsroomId},${input.url},${label || hostFor(input.url)},${input.kind},${input.tier},'accepted') on conflict(user_id,newsroom_id,url) do update set title=case when ${label}='' then sources.title else excluded.title end,status='accepted' returning *`;
    return rows[0] ? { ...rows[0], alreadyExisted: Boolean(existing[0]) } : null;
  });
}

/**
 * Who found a suggested source. See migrations/0097 for why this is text.
 *
 * `desk` is the source-health path (SH0-9): the desk, on the editor's press,
 * looked for another way into a site it cannot read. It is a fifth value on a
 * text column rather than a migration, exactly as 0097 intended -- but the
 * Sources screen's "Suggested by" filter has to name it, or the row reads "Not
 * recorded" and the editor cannot tell a health suggestion from an old one.
 */
export type ProposedBy = "scan" | "research" | "dark" | "editor" | "desk";

/**
 * How a replacement was found (migration 0117). Four different claims, kept
 * apart because the editor judges them differently: a feed the page declares
 * about itself, a line the publisher put in `robots.txt`, the address a page
 * says it has moved to, and the address a page says is canonical.
 */
export type ProposedVia = "feed" | "sitemap" | "moved" | "canonical";

/** The model's reason, capped the way the scan schema caps it (schema.ts). */
const REASON_MAX = 400;
/** A section key guess, capped so a runaway model reply cannot bloat a row. */
const SECTION_MAX = 120;

export async function insertProposedNewsroomSource(sql: Sql, input: {
  userId: string;
  newsroomId: number;
  url: string;
  title: string;
  reason?: string;
  proposedBy?: ProposedBy;
  scanRunId?: number | null;
  leadId?: number | null;
  section?: string | null;
  /*
    SH0-9: the source this suggestion would stand in for, and how it was
    found. Both optional and both defaulting to null, so every existing caller
    keeps the behaviour it had -- and so a suggestion that is NOT a replacement
    says so with a null rather than with a made-up id.
  */
  replacesSourceId?: number | null;
  via?: ProposedVia | null;
}): Promise<boolean> {
  // A suggestion has to name a page something could actually be fetched from.
  // The identity is the duplicate guard's unit, and a URL with no identity is
  // not one the guard could ever match -- so it is refused here rather than
  // inserted as a row nobody can review.
  const identity = sourceIdentity(input.url);
  if (!identity) return false;

  // A results page is not a page. This refusal lives here, at the one function
  // every suggestion goes through, rather than at each of the three callers:
  // the rule is the same for all of them, and a fourth caller cannot forget it.
  // `false` is the same answer as "already a source" -- nothing was proposed --
  // which is exactly what it means.
  if (isSearchResultUrl(input.url)) return false;
  // A Cloudflare email-protection or challenge endpoint is not a page the desk
  // can read, so it is not a source. Same answer as a search results page:
  // nothing was proposed. (Dec 5 full walk, #11.)
  if (isNotAPageUrl(input.url)) return false;

  // Serialize suggestions for this newsroom, the way seeding and accepting do.
  // The dedupe below is read-then-write, so two passes proposing the same page
  // at once would both see it missing without this lock. The social check reads
  // the watch list too, so it belongs on this side of the lock.
  await sql`select newsroom_id from paper_settings where newsroom_id=${input.newsroomId} for update`;

  /*
    A social profile is only a source for a paper that already watches social
    sources. `kindFromSourceUrl` is the one place in this codebase that decides
    what counts as one (Twitter/X, Facebook, Instagram, Nextdoor, Reddit) and
    what tier follows from it, so the rule is read from there rather than
    written out again here -- a second list is a second thing to keep in step.

    Why it is conditional: the Longmont edition ships with `@CityofLongmont` and
    `@LongmontPublicMedia` on the watch list, so a scan finding a city account
    is proposing exactly what the owner asked it to watch. A paper that watches
    no social sources has made the opposite choice, and a pass that read a
    Facebook group on its way to a story should not quietly put one on the list.

    "Watches" means accepted. A dropped social source is not a standing
    decision to watch social, and a suggestion already waiting is not one
    either -- only rows the owner has accepted count.
  */
  if (kindFromSourceUrl(input.url) === "social") {
    const [watched] = await sql<{ n: number }>`
      select count(*)::int n from sources
      where newsroom_id=${input.newsroomId} and kind='social' and status='accepted'
    `;
    if (!watched?.n) return false;
  }

  // The same page, however it was spelled, is not proposed again. ONE rule,
  // applied to the suggestion and to every row this newsroom already has --
  // accepted, dropped or already waiting. The URL column is not the unit of
  // "already a source"; `sourceIdentity` is, because `http://x/`, `https://x`
  // and `https://www.x/` are three distinct strings and one page.
  //
  // Read whole rather than narrowed in SQL on purpose: expressing this rule a
  // second time in SQL is how the two drift apart, and at a few hundred rows
  // per newsroom the read is not worth the risk of a second spelling.
  const existing = await sql<{ url: string }>`
    select url from sources where newsroom_id=${input.newsroomId}
  `;
  for (const row of existing) {
    if (sourceIdentity(row.url) === identity) return false;
  }

  /*
    THE DOOR FOR PROPOSED SOURCES.

    `title`, `reason` and `section` are the model's words about a page it read
    -- the scan's `proposed_sources`, the research pass's suggested pages, the
    Dark Desk's artifacts -- and this is the one function all three callers
    write through. A NUL in any one of them fails the statement the proposal is
    part of: for the scan that is the run's commit transaction, so one stray
    byte in one proposed page's title would take down every lead the run found.
    The guard lives here rather than beside each caller for the same reason
    `sourceIdentity` and the results-page refusal do: the rule is the same for
    all of them, and a fourth caller cannot forget it.

    `storableText`, not `postgresText`: this is the desk's suggestion, not the
    captured page. See storable-text.ts.
  */
  // Entities are decoded on the way in, so the wire and every other surface
  // print the page's name rather than "[email&#160;protected]" (walk #11).
  const title = storableText(decodeHtmlEntities(input.title));
  const reason = storableText(input.reason ?? "").trim().slice(0, REASON_MAX) || null;
  const by = input.proposedBy ?? null;
  const scanRunId = input.scanRunId ?? null;
  const leadId = input.leadId ?? null;
  const section = storableText(input.section ?? "").trim().slice(0, SECTION_MAX) || null;
  const replaces = Number.isFinite(input.replacesSourceId) ? Number(input.replacesSourceId) : null;
  const via = storableText(input.via ?? "").trim().slice(0, SECTION_MAX) || null;

  const kind = input.proposedBy === "editor" ? kindFromSourceUrl(input.url) : "discovered";
  const tier = input.proposedBy === "editor" ? tierFromKind(kind) : "unclassified";
  const rows = await sql<{ id: number }>`
    insert into sources(user_id,newsroom_id,url,title,kind,tier,status,proposed_reason,proposed_by,proposed_scan_run_id,proposed_lead_id,proposed_section,proposed_replaces_source_id,proposed_via)
    select ${input.userId},${input.newsroomId},${input.url},${title},${kind},${tier},'proposed',${reason},${by},${scanRunId},${leadId},${section},${replaces},${via}
    where not exists (select 1 from sources where newsroom_id=${input.newsroomId} and url=${input.url})
    on conflict(user_id,newsroom_id,url) do nothing
    returning id
  `;
  return rows.length === 1;
}

/** How many pages one pass may suggest. The scan's reply is capped at 12 too. */
const PASS_SUGGESTION_MAX = 12;

/**
 * The pages one research pass read, offered to the owner as suggestions.
 *
 * The three passes end differently -- the scan with a model reply listing what
 * it saw, the research pass with the documents it opened and the pages it cited,
 * the Dark Desk with the artifacts it read -- so each one hands this function
 * the pages it actually touched, in its own words. What they have in common is
 * everything below: the same cap, the same insert, the same duplicate guard,
 * the same refusal of a search-results page, and a `proposed_by` that says
 * which pass it was.
 *
 * Only pages the pass FETCHED or CITED belong here. A URL the pass merely
 * considered, or one it read out of a search result, is not evidence that the
 * page exists in the form the desk would fetch tomorrow -- and `insert` refuses
 * the results-page shapes anyway, so a caller that gets this wrong loses the
 * suggestion rather than writing a source nobody can use.
 *
 * Returns how many were newly proposed. A page already on the watch list, or
 * already waiting, is not an error and not a suggestion: it returns nothing and
 * the count is simply lower.
 */
export async function proposePassSources(sql: Sql, input: {
  userId: string;
  newsroomId: number;
  proposedBy: ProposedBy;
  leadId?: number | null;
  scanRunId?: number | null;
  section?: string | null;
  pages: { url: string; title?: string; reason?: string }[];
}): Promise<number> {
  let proposed = 0;
  const seen = new Set<string>();
  for (const page of input.pages) {
    if (proposed >= PASS_SUGGESTION_MAX) break;
    const identity = sourceIdentity(page.url);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    const url = assertHttpUrl(page.url).toString();
    const wrote = await insertProposedNewsroomSource(sql, {
      userId: input.userId,
      newsroomId: input.newsroomId,
      url,
      title: page.title?.trim().slice(0, 200) || new URL(url).hostname,
      reason: page.reason,
      proposedBy: input.proposedBy,
      scanRunId: input.scanRunId ?? null,
      leadId: input.leadId ?? null,
      section: input.section ?? null,
    });
    if (wrote) proposed += 1;
  }
  return proposed;
}
