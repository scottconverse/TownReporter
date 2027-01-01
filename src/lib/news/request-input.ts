import { z } from "zod";
// Type-only: `ModelEffort` is the registry's own list, so the enum below cannot
// drift from it without a compile error. Erased at runtime, so this file still
// imports nothing but zod.
import type { ModelEffort } from "./provider-registry.ts";
/*
  The to-do bound, imported rather than restated (0.6.67). `notes.ts` holds the
  writer's ceiling and this file holds the wire's; they disagreed by 200 and
  the disagreement was the bug -- the desk sends the stored list back whole on
  every save and publish, so one stored line over 200 characters made the
  round trip invalid and neither button worked again. `notes-todo-bound.test.ts`
  fails if these two ever drift apart again. This file still imports nothing but
  zod and `notes.ts`; `notes.ts` reaches only `write-story.ts`, which reaches
  only `schema.ts` and `desk-copy.ts`, so the graph stays acyclic.
*/
import { TODO_DETAIL_MAX, TODO_TEXT_MAX, clipTodoText } from "./notes.ts";
/* The four geography keys, owned by the paper's pills; this file only asks. */
import { cleanStoryArea } from "../story-area.ts";
import {
  MAX_ROUTINE_NOTICE_SOURCE_LIMIT,
  routineNoticeSourceLimit,
} from "./routine-notice-source-limit.ts";

/*
  Bounded input for the server functions this unit was scoped to: publish,
  sign-in/sign-up, paper settings, and provider/model connections.

  WHY A SEPARATE MODULE. Nine of those functions live in modules that open a
  database connection at import time, and two of those cannot be loaded by
  `node --experimental-strip-types` at all -- so a check written inline in a
  `.validator()` cannot be tested for what it does. `provider-settings-input.ts`
  set this pattern first, for the same reason and with the same comment; this
  file is that idea for the rest of the scoped surface. Nothing here imports
  anything but zod, so it loads anywhere.

  THREE RULES THIS MODULE KEEPS.

  1. Nothing here throws unless the caller it replaces already threw. The
     connection form rejected a malformed body with an Error and still does;
     `saveLocalModelFn` degraded an unparseable pick to the shipped default and
     still does. Turning a recoverable form mistake into a 500 is a worse
     editor experience than the hole it closes.

  2. The bounds are ceilings far above any real value, and the numbers are
     stated once in `LIMITS` so a refusal reads as "this is 40 times the
     longest address I have ever stored", not as a magic number.

  3. It does NOT decide authorisation. Every function here is a shape check;
     `requireEditor` / `assertOwner` still run after it, in the handler.

  ON TRUNCATION. Where the value is a display string the oversize case is cut
  to the ceiling, which is the house style for display strings (`slice(0, 80)`
  on beat entities, `slice(0, 8)` on supplied URLs). Where the value must stay
  well-formed to be usable -- a URL, an email address -- the oversize case
  becomes blank instead, because half a URL is worse than none: both fields
  already document blank as a real answer (paper-settings.ts:459-462), so this
  loses no meaning that the editor did not already have.
*/

/** Ceilings, stated once. Every one is far above the longest real value. */
export const LIMITS = {
  /** A registry key or a provider id (`claude`, `codex`, a local provider). */
  providerId: 64,
  /** A local model server's base URL. `http://127.0.0.1:1234/v1` is 25. */
  modelBaseUrl: 500,
  /** A model id in a local catalog. The longest in the registry is under 40. */
  modelId: 300,
  /** A saved connection's display name. `normalizeConnectionInput` allows 80. */
  connectionName: 120,
  /** An API key. `normalizeConnectionInput` allows 4096. */
  apiKey: 5_000,
  paperName: 120,
  paperCity: 120,
  paperState: 120,
  timezone: 64,
  tagline: 300,
  /** A URL the paper prints or fetches. */
  url: 500,
  email: 320,
  /** Unit CJ (0.6.80): "XXXX-XXXX-XXXX-XXXX" typed by hand, dashes optional. */
  setupCode: 40,
  watchlistEntries: 50,
  seedTitle: 200,
  channelOrKeywordEntries: 50,
  meetingKeywordEntries: 100,
  listItem: 200,
  meetingKeyword: 120,
  /**
   * WR1 fixes round 1: the newsroom's own list of elected officials and staff,
   * one name and title per line. A plain text block, not a list of entries --
   * a town's council, staff and board members run to a few dozen lines, and
   * 4,000 chars is generous room for them.
   */
  electedOfficials: 4_000,

  /*
    0.6.63, the full sweep. The first group was written against the column
    types until the schema was read: there are no bounded columns at all --
    599 `text` and 293 `integer` across migrations/, and not one `varchar`,
    `smallint` or length CHECK. So the boundary is the only bound there is,
    and each number below is taken from the tightest app-level limit already
    in the code, named beside it. Where the handler already refuses a size,
    the ceiling is that exact number, so the answer at the boundary does not
    move -- it just arrives before the work instead of after it.
  */
  /** An article slug. `views.ts:73` trims a view target to 300. */
  slug: 300,
  /** `desk.ts:348` `(topic || "council").slice(0, 40)`, `schema.ts` topic 40. */
  topic: 40,
  /** `public.ts:147` already slices the search box to 80; the UI caps 80 too. */
  searchQuery: 80,
  /** sources.kind / sources.tier are short keys ("council", "primary"). */
  sourceKind: 60,
  sourceTier: 40,
  /** `schema.ts:113` proposed_sources[].title max 200. */
  sourceTitle: 200,
  /** `schema.ts:114` proposed_sources[].why max 400. */
  sourceWhy: 400,
  /**
   * A paste of many "Title | URL" lines into the source box. `desk.ts:187`
   * splits it and inserts a row per line, so the ceiling is what bounds the
   * number of rows; 200,000 characters is a page of links.
   */
  bulkSourceText: 200_000,
  /** `schema.ts:17` headline max 180, `desk.ts:340` slice(0, 180). */
  leadHeadline: 180,
  /** `schema.ts:21` why max 800, `desk.ts:341` slice(0, 800). */
  leadWhy: 800,
  /** `desk.ts:348` topic slice(0, 40). */
  leadTopic: 40,
  /**
   * A draft headline and dek, hand-typed in the story editor. No store bounds
   * either, and the textareas have no `maxLength` -- so the ceiling is a
   * generous multiple (10x) of what the machine itself writes for the same
   * two fields, `coerce-draft.ts:60-61` (headline 240, dek 400). Anything an
   * editor could plausibly type passes; a 4 MB paste does not.
   */
  draftHeadline: 2_400,
  draftDek: 4_000,
  /**
   * The editor's pasted story text. This is the one size the product already
   * refuses: `model-request-commit.server.ts:635` rejects a text over
   * 20,000,000, and the two opinion textareas are `maxLength={20_000_000}`.
   * The same number here moves that refusal to the boundary.
   */
  storyText: 20_000_000,
  /** A draft body. `desk.ts:1661` cuts a supplied document at 2,000,000. */
  storyBody: 2_000_000,
  /** `desk.ts:1993` slice(0, 1000); the story UI `maxLength` is 1000. */
  storyDirection: 1000,
  /** `write-story.ts:11` `WRITE_STORY_SCRATCH_LIMIT = 8000`. */
  scratch: 8000,
  /** desk.ts:415 cuts the whole notes JSON at 8000, so one note is under it. */
  noteAdd: 8000,
  /** `desk.ts:2022` `data.query.trim().slice(0, 240)`. */
  pullQuery: 240,
  /** `scan-source-packs.server.ts:138` `name.trim().slice(0, 120)`. */
  packName: 120,
  /** `sections.server.ts:177` refuses `sourceIds.length > 200`. */
  packSources: 200,
  /**
   * A follow-up's "what". The manual create that first bound this string --
   * who 200, what 400, replyText 2000 -- was removed in 0.6.81 with the rest of
   * the manual workflow, and `followUpWho`/`followUpReply` went with it; this
   * ceiling stays because `aiFollowUpInput` has carried it since 0101.
   * `normalizeAiFollowUp` (follow-ups.ts) trims and cuts the same string at
   * 800, so this is the tighter of the two and the one a request is refused
   * against.
   */
  followUpWhat: 400,
  /** `follow-ups.ts:395` cuts one target at 500 characters. */
  aiFollowUpTarget: 500,
  /** `follow-ups.ts:400` cuts the saved model choice at 120. */
  aiFollowUpModel: 120,
  /**
   * A correction body. The form caps it at 2000 (`correction-form.tsx:71`)
   * and the server checked only a minimum, so there was no upper bound at all.
   */
  correctionBody: 2000,
  /**
   * One of the two lines an editor types to have a correction note written for
   * them ("what was wrong" / "what is right"). A line, not a paragraph: the
   * note the desk builds puts it inside a sentence, and 400 characters is
   * already a long sentence. `correction-wording.ts` reads this as
   * `CORRECTION_LINE_MAX`.
   */
  correctionLine: 400,
  /** `finding-evidence-review.ts:867` refuses a reason over 2000. */
  reviewNote: 2000,
  /** One index per transcript segment: a long meeting has a few hundred. */
  segmentIndexes: 5000,
  /** `claim.ts`'s reader claim link: an opaque marker, not a serialized row. */
  evidenceToken: 200,
  /**
   * The evidence token the *draft* editors send -- and this one is not a
   * marker. `draft-evidence.ts:45` `evidenceReviewToken` is
   * `JSON.stringify([...])` of the whole draft row, body included, and both
   * editors send back exactly what the loader handed them
   * (`desk.story.$leadId.tsx:530`, `opinion.ts:231`). Under it the desk
   * refuses its own token, and the editor's "I checked: keep this evidence"
   * dies as `too_big` -- which is what the story and corrections walks hit on
   * 2026-09-25 (a fixture token measured 7,947 chars against a 200 ceiling).
   * Size the same way as `storyText`: the body this token wraps, plus a
   * margin for the row's other text columns (`source_urls`,
   * `provenance_json`, `found_note`, `unanswered`, `research_json`), which are
   * serialized alongside it. The value is only ever compared for equality
   * (`draft-edit.server.ts:15`), never stored.
   */
  draftEvidenceToken: 24_000_000,
  /**
   * One tick box's finding id, `findingId` in `draft-audit.ts`:
   * `<paragraph>.<sentence>.<code>#<occurrence>`. The longest code in the
   * audit is under 30 characters and the numbers are small, so 64 is roughly
   * double the longest id an audit can produce.
   */
  styleFindingId: 64,
  /**
   * How many findings one "Fix these with the model" press may tick. The audit
   * reports at most one finding per sentence per code, and the repair sends
   * only the first `maxFindingsSent` (12) of them; 60 is the whole list for
   * any draft short enough to read. A bound is needed because the ids are a
   * client-supplied array and every one is looked up.
   */
  styleFindingIds: 60,
  /** A named outlet, e.g. "Longmont Leader". */
  outlet: 200,
  /** `legal-removal-store.ts:458` case ref regex allows exactly 120. */
  caseRef: 120,
  /** `legal-removal-store.ts:675` refuses an identifier over 200. */
  backupIdentifier: 200,
  /** `legal-removal-store.ts:37` refuses a selection over 200 rows. */
  caseRefList: 200,
  /**
   * Unit U11b: the editor's reason for taking down one captured excerpt
   * (`evidence-takedown.ts`'s `TAKEDOWN_REASON_MAX`, the same number). A
   * sentence or two about why a publisher asked, read back by the owner in the
   * desk and written into the audit row -- `auditWithSql` cuts `detail` at
   * 500, so a reason at this ceiling is stored whole rather than silently
   * truncated.
   */
  takedownReason: 400,
  /** A county name. */
  county: 80,
  /** `dark.ts:1848` cuts a pasted investigation subject at 14,000. */
  darkPaste: 200_000,
  /** A Reddit post's title and body. */
  redditTitle: 300,
  redditExcerpt: 4000,

  /*
    Unit BK, the editor's new dialogs. Two ceilings with no existing twin: the
    Hold dialog's note (a sentence or two for a person reading it back under
    Held) and the "new material" box on Add to story, which is a paste of its
    own and so is bounded like one rather than like the story it joins.
  */
  /** `kill-reasons.ts` HOLD_CHOICES; a hold note is a line, not a memo. */
  holdNote: 1000,
  /** The Add to story material box. A pasted record, not a whole story. */
  addToMaterial: 20_000,
  /**
   * The "Add a lead" box -- "Paste a URL, or describe what you heard".
   *
   * Not `storyText` (20 MB): this is one field on one dialog, and a ceiling
   * that big is a ceiling that only ever admits an abusive body. Not
   * `addToMaterial` either, even though the number is the same -- the two are
   * different fields on different dialogs, and sharing a constant would make
   * tightening one silently tighten the other.
   * `editor-dialog-actions.server.ts` trims to the same number before filing.
   */
  leadPaste: 20_000,
  /** `story-documents.server.ts:123` refuses more than 22 ids. */
  documentIds: 22,
  /** `sections.server.ts:154/170/173/175` and the key regex at :162 (40). */
  sectionCount: 100,
  sectionName: 80,
  sectionBrief: 3000,
  sectionInstructions: 6000,
  sectionKey: 40,
  /** `routine-notice-checks.server.ts:191` refuses a sourceUrl over 4000. */
  sourceUrl: 4000,
  /** An ops action id: one of six short constants. */
  opsActionId: 64,
  /** `views.ts:73` trims a view target to 300. */
  viewTarget: 300,
  /** `opinion.ts:376` refuses written editorial text over 400,000. */
  editorialBody: 400_000,
  /** A reporting-notes todo list. The whole note JSON is cut at 8000 (desk.ts:415). */
  noteList: 500,
  /** A removal fingerprint: a hash or a JSON digest, far under 200. */
  fingerprint: 200,
  /**
   * A pasted finished report. `import-stories.ts:131` states the same ceiling
   * as `IMPORT_LIMITS.text` and the paste box enforces it with `maxLength`,
   * so an editor meets the limit in the box rather than at the server.
   */
  importText: 400_000,
  /** `import-stories.ts` `IMPORT_LIMITS.stories` — cards in one paste. */
  importStories: 200,
  /** Links on one imported story. A report story cites a handful. */
  importLinks: 100,
  /** A reader-facing disclosure line the editor typed themselves. */
  disclosureOther: 400,
  /**
   * A published headline, edited on the story page or the Published page.
   *
   * The same ceiling as a hand-typed draft headline (`draftHeadline`), and for
   * a reason worth stating: `articles.headline` is copied from `drafts.headline`
   * with no clamp of its own (`desk.ts:2822`), so any headline the desk will
   * print is a headline the editor must be able to correct afterwards. A tighter
   * number here would make a printed story uneditable -- the same one-bound-one-
   * writer mistake that made Save and Publish refuse a stored 227-character
   * to-do. `headline-control.ts` reads this as `HEADLINE_MAX`.
   */
  headlineEdit: 2_400,
  /**
   * How many suggested sources one review press may decide at once.
   *
   * 0.6.70. The list this acts on held 175 rows on production when it was
   * measured, and its whole point is that 175 is too many to click through one
   * at a time -- so "Select all" has to be a real press and this has to clear
   * the number of rows a newsroom has actually accumulated. 500 is under three
   * times that and still one small JSON body; the press is a handful of column
   * writes either way.
   */
  suggestedBatch: 500,
  /**
   * How many (job, rank) rows the Models screen may save in one press.
   *
   * The screen holds ten jobs (`MODEL_JOB_KEYS`) and three ranks each, so 30 is
   * the whole set and 60 is that with every job doubled. The number exists so a
   * body that is not a set of assignments at all is refused at the boundary
   * rather than parsed; it is not a product limit anyone can reach, because the
   * screen has no way to send more rows than it draws.
   */
  modelAssignments: 60,

} as const;


export const overrideInput = z.array(z.string()).optional();
export const editorOverrideRequestInput = z.object({ override: overrideInput });

/*
  ---------------------------------------------------------------------------
  The model-use scope (provider/model connections)
  ---------------------------------------------------------------------------

  Moved here from provider-settings.ts:96-111, which kept it private -- so the
  allow-list that decides whether a scope is real could not be tested without
  loading the settings module and its database. `provider-settings.ts`
  re-exports both names, so every existing importer is unchanged.
*/

export const LOCAL_MODEL_SCOPES = ["story", "scan", "follow-up", "opinion", "dark", "ocr", "forced"] as const;

export type LocalModelScope = (typeof LOCAL_MODEL_SCOPES)[number];

const modelScopeSchema = z.enum(LOCAL_MODEL_SCOPES);

/**
 * An allow-list, not a length check: an unknown scope is `undefined`, which
 * every caller reads as "the paper-wide default".
 */
export function cleanModelScope(value: unknown): LocalModelScope | undefined {
  const parsed = modelScopeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/*
  ---------------------------------------------------------------------------
  Publish (desk.ts publishLead, opinion.ts publishEditorial)
  ---------------------------------------------------------------------------

  Both were `.validator((leadId: number) => leadId)`. That is a TypeScript
  annotation and nothing else: at runtime the body arrived as whatever JSON
  the client sent, and the only thing between it and `where id = $1` was the
  driver. The queries are parameterised, so this was never injection -- it was
  a declared type that nothing enforced, which is the kind of guarantee that
  reads as a check to everyone who has not looked.
*/

const publishId = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number.NaN),
  z.number().int().positive().max(2_147_483_647),
);

/** A row id, or `null` for anything that is not a positive 32-bit integer. */
export function cleanPublishId(raw: unknown): number | null {
  const parsed = publishId.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * A publish request: the lead, and the section the editor saw on the button.
 *
 * The section travels with the request because the button now reads "Publish in
 * <section>" and pressing it is the editor's confirmation of that section
 * (`desk.ts` `performPublish`). Two shapes are accepted, deliberately: the bare
 * id every existing caller sends, and `{leadId, topic}` from the desk. An
 * absent topic is not an error and cannot be -- it means "no section was shown
 * to me", which the gate treats as unconfirmed rather than as a blank yes. So
 * this never refuses a request the old shape allowed; it only carries more.
 *
 * The topic is clipped rather than refused for the same reason as the to-do
 * above: a request is not the place to discover that the section name is long.
 * A clipped section that does not match the draft's own is refused by the gate
 * with a plain sentence, which is the honest outcome.
 *
 * 0.6.71 adds `area`: the geography the publish step chose, for the paper's
 * pills. It is dropped rather than refused when it is not one of the four keys
 * -- absent means the home town, so a caller from before this release and a
 * select the editor never touched land in the same place, and neither is an
 * error. `cleanStoryArea` is the one place that decides what a key is.
 */
export function cleanPublishRequest(raw: unknown): {
  leadId: number | null;
  topic?: string;
  area?: string;
  acknowledgedWarningKeys?: string[];
  draftFields?: { headline: string; dek: string; body: string; topic: string };
} {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const o = raw as { leadId?: unknown; topic?: unknown; area?: unknown;
      acknowledgedWarningKeys?: unknown;
      draftFields?: unknown;
    };
    const leadId = cleanPublishId(o.leadId);
    const topic = typeof o.topic === "string" ? o.topic.trim().slice(0, LIMITS.topic) : "";
    const area = cleanStoryArea(o.area);
    /*
      `acknowledgedWarningKeys` is OPTIONAL and only present when the client
      actually sent it. An older client (or the bare id) sends no such field,
      and its cleaned request must keep EXACTLY the old shape -- adding an empty
      array would be an API drift the older callers and their tests never asked
      for. The server function defaults an absent field to "acknowledged
      nothing", so an old caller and a new caller-with-no-ticks mean the same
      thing without the shape changing.
    */
    const acknowledged = cleanAcknowledgedWarningKeys(o.acknowledgedWarningKeys);
    return {
      leadId,
      ...(topic ? { topic } : {}),
      ...(area ? { area } : {}),
      ...(o.acknowledgedWarningKeys === undefined ? {} : { acknowledgedWarningKeys: acknowledged }),
      ...(o.draftFields === undefined ? {} : { draftFields: draftEditInput.pick({ headline: true, dek: true, body: true, topic: true }).parse(o.draftFields) }),
    };
  }
  return { leadId: cleanPublishId(raw) };
}

/**
 * The warning keys an editor has acknowledged in the publish request (PR233).
 *
 * Preserve exact keys: clipping an outlet name would make its warning impossible
 * to acknowledge. Only the server's recomputed current keys grant an override.
 */
function cleanAcknowledgedWarningKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const key = value;
    if (!key.trim() || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/**
 * A published-headline edit. `headline` is clipped to the desk's own ceiling
 * and blanked when it is not text; the handler answers a plain sentence for a
 * blank, because "you left the headline empty" is a thing to say to a person,
 * not a 500 to show them.
 */
export const updateArticleHeadlineInput = z.object({
  /* `publishId` and `rowId` are the same bound; the former is already declared
     above the publish section and the latter further down the file. */
  articleId: publishId,
  headline: z.preprocess(
    (v) =>
      typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, LIMITS.headlineEdit) : "",
    z.string(),
  ),
});


export const changePublishedStoryInput = z.object({
  articleId: publishId,
  /** The summary the reader sees under the headline. Blank is a real answer. */
  dek: z.string().optional(),
  /** A section key this newsroom files under. */
  topic: z.string().max(LIMITS.topic).optional(),
  /** The printed story text, replaced wholesale. Blank is the core's refusal. */
  body: z.string().optional(),
  override: overrideInput,
});

/*
  ---------------------------------------------------------------------------
  A local model choice (provider-settings.ts saveLocalModelFn)
  ---------------------------------------------------------------------------

  The base URL and id were taken as-is when both were non-empty strings, with
  no ceiling: `saveLocalModel` writes them into newsroom_local_model_choices
  (provider-settings.ts:284-317) and that module has no length check anywhere.
  A bound is added, and the oversize case is refused rather than truncated --
  a truncated model server address is a different server.
*/

export type SaveLocalModelInput = {
  choice: { baseUrl: string; id: string } | null;
  scope: LocalModelScope | undefined;
  /** A scope was supplied and is not one of the five. */
  invalidScope: boolean;
  /** Both halves were supplied as text, and one is longer than a real one. */
  invalidInput: boolean;
};

export function cleanLocalModelInput(raw: unknown): SaveLocalModelInput {
  const v = (raw ?? {}) as { baseUrl?: unknown; id?: unknown; scope?: unknown };
  const scope = cleanModelScope(v.scope);
  const invalidScope = v.scope !== undefined && !scope;
  if (typeof v.baseUrl === "string" && typeof v.id === "string" && v.baseUrl && v.id) {
    const invalidInput =
      v.baseUrl.length > LIMITS.modelBaseUrl || v.id.length > LIMITS.modelId;
    return { choice: invalidInput ? null : { baseUrl: v.baseUrl, id: v.id }, scope, invalidScope, invalidInput };
  }
  // Unchanged: anything else is the existing "reset to the shipped default".
  return { choice: null, scope, invalidScope, invalidInput: false };
}

/*
  ---------------------------------------------------------------------------
  Provider logins (provider-login.ts)
  ---------------------------------------------------------------------------

  `startProviderLogin` and `testProvider` were `.validator((provider: string)
  => provider)`, and the two id calls `.validator((id: number) => id)` -- again
  annotations. The handlers do check (`isProviderId`, `Number.isInteger`), so
  nothing unsafe got through; this moves the check to the boundary where the
  other four areas have it, and gives it a ceiling.

  `cleanWriteProvider` returns `""` rather than throwing, because the handler
  already answers an unknown provider with "There is no such writing model."
  and that is a better answer than a 500. `cleanLoginId` returns `null`, which
  the handlers already return for a non-integer.
*/

const WRITE_PROVIDERS = ["claude", "codex"] as const;
export type WriteProvider = (typeof WRITE_PROVIDERS)[number];

const writeProvider = z.preprocess(
  (v) => (typeof v === "string" ? v : ""),
  z.enum(WRITE_PROVIDERS),
);

/** One of the two provider ids, or `""` for anything else including oversize. */
export function cleanWriteProvider(raw: unknown): WriteProvider | "" {
  if (typeof raw === "string" && raw.length > LIMITS.providerId) return "";
  const parsed = writeProvider.safeParse(raw);
  return parsed.success ? parsed.data : "";
}

const loginId = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number.NaN),
  z.number().int().nonnegative().max(2_147_483_647),
);

/** A login-token id, or `null` for anything that is not a non-negative integer. */
export function cleanLoginId(raw: unknown): number | null {
  const parsed = loginId.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/*
  ---------------------------------------------------------------------------
  Connections (custom-ai-settings.ts)
  ---------------------------------------------------------------------------

  These already threw, and they still do -- a malformed connection body was an
  Error before this file existed and the same Error comes out now, which is why
  `custom-ai-settings.test.ts` keeps passing.

  WHAT IS NEW is what the check returns and what it bounds. It used to return
  the raw object cast to the input type (`return v as ...`), so every key the
  client sent was carried through to the store; it now returns the six keys the
  type names, and nothing else. And the string ceilings are applied at the
  boundary.

  Honest note: the STORE already bounded these -- `normalizeConnectionInput`
  (custom-ai-connections.server.ts:26-47) refuses a name over 80, an API key
  over 4096 and a model id over 200. So this is not a hole being closed, it is
  the same decision made earlier: 4 MB of name was parsed, passed through
  `new URL` and only then refused.
*/

export type CleanConnectionInput = {
  name: string;
  baseUrl: string;
  id?: string;
  apiKey?: string;
  modelId?: string;
  removeApiKey?: boolean;
};

export function cleanConnectionInput(raw: unknown): CleanConnectionInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid connection request.");
  }
  const v = raw as Record<string, unknown>;
  for (const key of ["name", "baseUrl"] as const) {
    if (typeof v[key] !== "string") throw new Error(`${key} is required.`);
  }
  for (const key of ["id", "apiKey", "modelId"] as const) {
    if (v[key] !== undefined && typeof v[key] !== "string") throw new Error(`${key} must be text.`);
  }
  if (v.removeApiKey !== undefined && typeof v.removeApiKey !== "boolean") {
    throw new Error("removeApiKey must be true or false.");
  }
  const name = v.name as string;
  const baseUrl = v.baseUrl as string;
  if (name.length > LIMITS.connectionName) {
    throw new Error(`A connection name must be ${LIMITS.connectionName} characters or fewer.`);
  }
  if (baseUrl.length > LIMITS.modelBaseUrl) {
    throw new Error(`A base URL must be ${LIMITS.modelBaseUrl} characters or fewer.`);
  }
  for (const [key, max] of [["id", LIMITS.modelId], ["apiKey", LIMITS.apiKey], ["modelId", LIMITS.modelId]] as const) {
    const value = v[key] as string | undefined;
    if (value !== undefined && value.length > max) {
      throw new Error(`A connection ${key} must be ${max} characters or fewer.`);
    }
  }
  return {
    name,
    baseUrl,
    ...(v.id !== undefined ? { id: v.id as string } : {}),
    ...(v.apiKey !== undefined ? { apiKey: v.apiKey as string } : {}),
    ...(v.modelId !== undefined ? { modelId: v.modelId as string } : {}),
    ...(v.removeApiKey !== undefined ? { removeApiKey: v.removeApiKey as boolean } : {}),
  };
}

/** The connection id the enable / delete / discover / test calls send. */
export function cleanConnectionId(raw: unknown): { id: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid connection request.");
  }
  const id = (raw as { id?: unknown }).id;
  if (typeof id !== "string" || !id.trim()) throw new Error("Connection id is required.");
  const trimmed = id.trim();
  if (trimmed.length > LIMITS.modelId) {
    throw new Error(`A connection id must be ${LIMITS.modelId} characters or fewer.`);
  }
  return { id: trimmed };
}

/*
  ---------------------------------------------------------------------------
  The YouTube key box (src/components/youtube-key.tsx, 0.6.70)
  ---------------------------------------------------------------------------

  Three shapes: save a key, remove the saved key, test a key. The test call
  accepts a key so an editor can find out that a key works before committing
  it, which means this validator sees the key on its way through. It is not
  logged, not echoed back, and not stored by the test path -- but it is here,
  so the ceiling is the same one the custom-connection box uses for the same
  kind of value.
*/

export type CleanYoutubeKeyInput = { apiKey: string };

export function cleanYoutubeKeyInput(raw: unknown): CleanYoutubeKeyInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid YouTube key request.");
  }
  const apiKey = (raw as { apiKey?: unknown }).apiKey;
  if (typeof apiKey !== "string") throw new Error("A YouTube key must be text.");
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error("Paste the key first.");
  if (trimmed.length > LIMITS.apiKey) {
    throw new Error(`A YouTube key must be ${LIMITS.apiKey} characters or fewer.`);
  }
  return { apiKey: trimmed };
}

/** The YouTube key box's Test call: an optional key, tested where it stands. */
export function cleanYoutubeKeyTestInput(raw: unknown): { apiKey?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid YouTube key request.");
  }
  const apiKey = (raw as { apiKey?: unknown }).apiKey;
  if (apiKey === undefined || apiKey === null || apiKey === "") return {};
  if (typeof apiKey !== "string") throw new Error("A YouTube key must be text.");
  const trimmed = apiKey.trim();
  if (trimmed.length > LIMITS.apiKey) {
    throw new Error(`A YouTube key must be ${LIMITS.apiKey} characters or fewer.`);
  }
  return trimmed ? { apiKey: trimmed } : {};
}

export function cleanConnectionEnabled(raw: unknown): { id: string; enabled: boolean } {
  const enabled =
    raw && typeof raw === "object" ? (raw as { enabled?: unknown }).enabled : undefined;
  if (typeof enabled !== "boolean") throw new Error("Enabled must be true or false.");
  return { ...cleanConnectionId(raw), enabled };
}

/*
  ---------------------------------------------------------------------------
  The sign-in / sign-up route (src/routes/api/auth/$.ts)
  ---------------------------------------------------------------------------

  There is no app-owned sign-in or sign-up server function: Better Auth owns
  those routes. The only app code on that path is the route handler, which
  clones the request and parses its JSON to read `email` before deciding
  whether the desk is closed. It parsed the body first and asked questions
  afterwards, so a sign-up POST of any size was deserialised in full.

  The handler cannot be imported by a plain node test -- it reaches
  `@/lib/auth/server`, which `--experimental-strip-types` rejects because it
  pulls in `pg` and server-only Better Auth internals -- so the cap and its
  predicate live here, where that decision can be stated and tested.

  256 KB is roughly a thousand times the largest real auth body (a sign-up is
  a name, an address and a password, a few hundred bytes). It is generous on
  purpose: the goal is that the size is bounded at all, not that the limit is
  tight, because a limit set too close to a real request breaks sign-in.
*/

export const MAX_AUTH_BODY_BYTES = 256 * 1024;

/**
 * True when the request declares a body larger than the cap. An absent or
 * unparseable `Content-Length` (a chunked upload) is NOT treated as large --
 * the body cannot be measured from the header, and better-auth applies its own
 * limit downstream. Refusing on an unmeasurable header would break a legitimate
 * flow for no gain.
 */
export function authBodyTooLarge(contentLength: string | null): boolean {
  if (contentLength === null || contentLength === "") return false;
  const bytes = Number(contentLength);
  return Number.isFinite(bytes) && bytes > MAX_AUTH_BODY_BYTES;
}

/*
  ---------------------------------------------------------------------------
  0.6.63: the full sweep -- the rest of the surface
  ---------------------------------------------------------------------------

  Unit K (0.6.62) did this for publish, auth, paper settings and connections.
  This is every other server function in `src/` that carried a `.validator()`
  whose only runtime work was a TypeScript annotation: `(id: number) => id`,
  `(input: {...}) => input`, `(v) => String(v ?? "")`. 83 of them, in 15 files.
  A `.validator()` in TanStack Start is a runtime boundary -- its return value
  is what the handler receives as `data` -- so `(input: T) => input` is a shape
  check that does not check anything. Nothing here was ever injection (every
  query is parameterised); what was missing was the bound, so a 4 MB headline
  or a `"abc"` where an id belongs travelled as far as the driver.

  THE BOUNDS. There are no bounded columns to copy: across `migrations/` there
  are 599 `text` and 293 `integer` columns and not one `varchar`, `smallint` or
  length CHECK, so every string column takes any length and every id column is
  a 4-byte integer. Each ceiling below therefore comes from the tightest limit
  the app already applies -- a store's refusal, a UI `maxLength`, a `slice()` --
  and the comment beside it names that signal. Where a handler already refused
  a size, the ceiling is that exact number, so the answer at the boundary does
  not move; it arrives before the work instead of after it.

  WHAT IS NOT HERE. Hand checks stay hand checks (`dark.ts` artifactOcrRequest,
  `desk.ts` listScans, `dark.ts` saveDarkDials, `opinion.ts` opinionModelChoice,
  `public.ts:147`'s slice, and the two meeting settings normalisers): they do
  real work -- clamping, allow-listing, a fallback -- that a schema would have
  to reimplement and then keep in step. `story-document-api.ts:5` still takes a
  raw `FormData`: its handler already refuses a missing file and a part over
  4 MB, and a `z.instanceof(FormData)` cannot be checked without exercising the
  upload route.

  STRICT OR FORGIVING. Most of these functions do not throw today -- they reach
  a store or a query and fail, or answer a friendly refusal. So a thrown
  ZodError is only used where the row was a scalar id or a string that could
  not produce a working answer anyway: refusing an id that is not an integer
  at the boundary is the same observable outcome as the query erroring, one
  round trip earlier and with a clearer message. Where a function answers
  friendly text (`claim.ts`'s `String(v ?? "")`, `legalRemovalCaseId`,
  `opsAction`), the schema degrades the same way instead of throwing. And the
  six rows whose checks live in the module they delegate to (`draft-batch.ts`,
  `routine-notice-checks.ts`, `routine-notice-policy.ts`,
  `routine-notice-automation.ts`) cannot throw at all: their stores answer
  "Choose between one and five leads." where a 500 would be worse, so those use
  `cleanOrRaw`.
*/

/* --- the pieces every group shares --------------------------------------- */

/** A row id. Every `id` column here is a 4-byte integer. */
export const rowId = z.number().int().positive().max(2_147_483_647);

/**
 * A row id taken from a URL segment, or `null` when the segment is not one.
 *
 * `/evidence/not-a-number` used to reach `getPublicEvidence` as `NaN`; the
 * validator threw and the reader got a 500 for what is simply a wrong address.
 * The route asks this first and answers `notFound()`, so a mistyped link is
 * the 404 it looks like. Digits only: `Number("")` is 0, `Number("12abc")` is
 * `NaN`, and `Number("1e3")` is 1000, none of which should resolve a row.
 */
export function parseVersionId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Dynamic sources unit 8 (D169): the editor's one-click source move. */
export const sourceMoveInput = z.object({ id: rowId, to: z.enum(["accepted", "trial", "dormant"]) });
/** A revision or run counter: same column, but 0 is a real value. */
export const counter = z.number().int().nonnegative().max(2_147_483_647);
export const optionalId = rowId.optional();
export const nullableId = rowId.nullable();
/** A model choice: a registry key, a saved custom model id, or `auto`. */
export const modelChoiceText = z.string().max(LIMITS.modelId);
/** A short opaque id that arrives as text (a document id, a job key). */
export const idText = z.string().max(LIMITS.modelId);
/** The registry's `MODEL_EFFORTS`, the same names. */
export const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const satisfies readonly ModelEffort[];
export const modelEffortValue = z.enum(EFFORTS);
export const modelEffortOrNull = modelEffortValue.nullable();
/**
 * An effort the registry is allowed to reinterpret. `modelEffort(choice, v)`
 * already reads a value it does not know as "the model's own default", so junk
 * becomes `null` -- which that function reads the same way -- rather than a
 * 4 MB string travelling to the registry to be ignored there.
 */
export const modelEffortLoose = modelEffortValue.nullable().catch(null);

/**
 * "Suggest headlines": the lead, and the headline the editor is looking at.
 *
 * It sits HERE, below `modelChoiceText` and `modelEffortLoose`, and not up with
 * the other publish-era schemas where it was first written. `z.object({...})`
 * runs the moment this module loads, so a field list that names a `const`
 * declared further down the file is not a style question -- it throws
 * `Cannot access 'modelChoiceText' before initialization` at import, before any
 * dialog is drawn.
 *
 * Unit BK: the Headline dialog draws the model row the reference draws, so this
 * call takes the same optional pair as every other AI press in the desk
 * (`addLeadInput`, `findSourcesInput`, `weaveIntoStoryInput`). Both absent is
 * the old call exactly -- `performSuggestHeadlines` passes "auto" and the
 * desk's own resolution decides, which is what it did before the row existed.
 */
export const suggestHeadlinesInput = z.object({
  leadId: publishId,
  headline: z.preprocess(
    (v) =>
      typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, LIMITS.headlineEdit) : "",
    z.string(),
  )
    .optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.optional(),
});
export const researchScopeValue = z.enum(["public", "supplied"]);
export const EVIDENCE_DECISIONS = ["keep", "remove"] as const;

/**
 * For a row whose real check is downstream. `safeParse` and, on failure, the
 * value as it arrived: those stores hand-check and answer a friendly refusal
 * ("Choose between one and five leads.", "Routine notice check filters were
 * malformed.") where a thrown ZodError is a 500. The ceiling still applies --
 * each text leaf carries its own `.catch`, so an oversize string is cut to
 * something the downstream check already refuses instead of being carried.
 *
 * `T` is named by the caller rather than inferred from the schema: on the pass
 * path the parsed value is handed on, and on the fail path the raw value is,
 * and both have to be the shape the delegate already takes -- which is the
 * shape the `.validator()` annotation promised before this change. The schema
 * is what does the bounding; `T` is what the handler was already typed for.
 */
export function cleanOrRaw<T>(schema: z.ZodType): (raw: unknown) => T {
  return (raw: unknown) => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? (parsed.data as T) : (raw as T);
  };
}

/* --- claim.ts (5 rows) ---------------------------------------------------- */

/** `String(v ?? "")`: junk already became "", so an oversize token does too. */
export const claimToken = z.string().max(LIMITS.evidenceToken).catch("");

/**
 * "Publish anyway — I accept these claims are unreviewed" (unit U24b).
 *
 * `evidenceToken` is the REVIEW's own token -- `FindingEvidenceReview.evidenceToken`,
 * which the Checks pane holds and every judgment save already sends back. It
 * WRAPS the draft evidence token (it is that token plus each finding's
 * reference binding), so it is sized by the same generous ceiling and for the
 * same reason: a token the desk itself handed out must never come back as
 * `too_big`, which is the 2026-09-25 walk's own bug. Absent means a stale
 * client, and the server refuses an acceptance that carries no review to
 * compare against; it is `.default("")` rather than `.optional()` so the
 * refusal is a sentence about the review, not a schema dump.
 */
export const acceptUnreviewedClaimsInput = z.object({
  leadId: rowId,
  evidenceToken: z.string().max(LIMITS.draftEvidenceToken).default(""),
});
/**
 * Unit ZC: the zero-claims acknowledgement press. It carries the DRAFT identity
 * the editor's screen was holding (`evidenceReviewToken(draft)`, the page's
 * `data.evidenceToken`), not the resolved review's own token: the server
 * compares it against the locked current draft, so a stale tab cannot
 * acknowledge words it never saw.
 */
export const acknowledgeUncheckedInput = z.object({
  leadId: rowId,
  evidenceToken: z.string().max(LIMITS.draftEvidenceToken).default(""),
});
export const claimEmail = z.string().max(LIMITS.email).catch("");
/**
 * Unit CJ (0.6.80): the first-owner setup code, typed with or without
 * dashes. `setup-code.server.ts` normalizes and hashes it; this only bounds size
 * before it reaches that check, same shape as `claimToken` above.
 */
export const setupCodeInput = z.string().max(LIMITS.setupCode).catch("");
/** An owner recovery code, same bound rationale as `setupCodeInput`. */
export const recoveryCodeInput = z.string().max(LIMITS.setupCode).catch("");

/* --- desk.ts (29 rows) --------------------------------------------------- */

/** `desk.ts:167` addSource. */
export const addSourceInput = z.object({
  url: z.string().max(LIMITS.url),
  title: z.string().max(LIMITS.sourceTitle),
  kind: z.string().max(LIMITS.sourceKind),
  tier: z.string().max(LIMITS.sourceTier),
});

/** `desk.ts:187` addSourcesFromText: one row per line, so this is the row cap. */
export const bulkSourceInput = z.object({ text: z.string().max(LIMITS.bulkSourceText) });

/**
 * `desk.ts:220` setSourceStatus.
 *
 * `paused` is the drawn Pause/Resume on a watch-list row. It needs no
 * migration: `sources.status` is unconstrained text, and every reader that
 * means "the scanner may read this" already asks for `status = 'accepted'`
 * (daily-scan.ts, dark.ts, desk.ts's three pickers), so a paused row genuinely
 * stops being fetched. It is not a review decision -- `setSourceStatus` records
 * `reviewed_at` only for accepted and rejected -- it is the same row, held.
 */
export const sourceStatusValue = z.enum(["accepted", "rejected", "proposed", "paused"]);
export const sourceStatusInput = z.object({ id: rowId, status: sourceStatusValue });

/**
 * `desk.ts` reviewSuggestedSources: one press over one or more suggestions.
 *
 * The decision is a separate field from the status enum above on purpose. A
 * reviewer decides "accept" or "reject" and nothing else -- `proposed` is a
 * state a row is in, never a decision anyone takes here, and admitting it would
 * let a bulk press quietly un-review a batch. The section travels with an
 * accept, because the reviewer picks it on the row they are accepting
 * (preselected with the model's guess); it is clipped rather than refused, and
 * a key no section has is refused by the write with a plain sentence.
 *
 * The note is the reviewer's optional line -- "duplicate of the county page",
 * "paywalled" -- and is bounded at the same 2000 as every other review note in
 * the desk, never a paragraph. An empty note is "no note", the same as the
 * column's null.
 */
export const suggestedSourceReviewInput = z.object({
  ids: z.array(rowId).min(1).max(LIMITS.suggestedBatch),
  decision: z.enum(["accepted", "rejected"]),
  sectionKey: z.string().max(LIMITS.sectionKey).optional(),
  note: z.string().max(LIMITS.reviewNote).optional(),
});

/** `desk.ts:507` fileLead (`desk.ts:511-519` slice the same three fields). */
export const fileLeadInput = z.object({
  override: z.array(z.string()).optional(),
  headline: z.string().max(LIMITS.leadHeadline),
  why: z.string().max(LIMITS.leadWhy),
  topic: z.string().max(LIMITS.leadTopic),
  url: z.string().max(LIMITS.url).optional(),
  /**
   * Unit BW3: every page a filed story leans on, not only the first.
   *
   * `url` carried one link, which was all "Add a lead" ever had in its hand.
   * The drawn New story dialog's paste tab files a story that cites its pages
   * in its own text, and the one-story paste panel this replaces carried all of
   * them (`paste-one-story.ts:171` extracts every markdown link, `keep: true`).
   * What the reader gets is the DRAFT's `source_urls` (`publishLead`,
   * `desk.ts:3659`), so a paste citing three pages and sending one would print
   * one. Same cap as a report's own link list, which arrives from a paste of
   * the same size.
   */
  urls: z.array(z.string().max(LIMITS.url)).max(LIMITS.importLinks).optional(),
  /**
   * Who wrote the story, when the screen that filed it knows.
   *
   * The published page preserves this editor-chosen line. Other stories derive
   * their public AI line from the saved authoring receipts; a story an editor
   * pasted in whole is not that line's story, so the paste tab says which one
   * it is and `fileLead` carries it. Absent -- every other caller -- writes
   * nothing.
   */
  /* "person" is the choice this form used to offer; a saved form or an old
     client may still send it. It means no line now, so it reads as
     "outside-ai" rather than failing the request (Scott, Nov 4 2026). */
  disclosureKey: z
    .enum(["outside-ai", "person", "other"])
    .optional()
    .transform((key) => (key === "person" ? ("outside-ai" as const) : key)),
  disclosureOther: z.string().max(LIMITS.disclosureOther).optional(),
  /**
   * The body is a story an editor pasted, not prose a model wrote beside the
   * records it gathered.
   *
   * `drafts.research_json.importedText` is how the desk tells the two apart
   * (`draft-evidence.ts:36`), and the evidence-review gate is built for the
   * second kind: a draft whose body changes after its evidence was gathered has
   * to be re-reviewed before it prints -- which, over a pasted story, asks the
   * editor to compare their own words against claims nothing ever extracted.
   * The import path marks its cards this way (`import-stories.server.ts:432`),
   * and the one-story paste panel filed through it, so a story pasted into the
   * drawn New story dialog has to carry the same mark or the gate stops an
   * editor fixing a typo in it. Absent -- every other caller -- writes nothing.
   */
  importedText: z.boolean().optional(),
  /**
   * How the lead entered the desk, when the screen that filed it knows.
   *
   * Unit BW5: the one-story paste panel filed through the import path, which
   * wrote `origin = 'import'` (`import-stories.server.ts:402`), and the Queue
   * draws its Imported mark off that one word (`desk-leads.tsx:516`). The drawn
   * New story dialog's paste tab files the same act through `fileLead`, so it
   * sends the same word. `'import'` is the only value the column's own comment
   * defines (`0091_import_provenance.sql`), so it is the only one accepted here
   * -- not a free string that could put a word on the row the desk cannot mean.
   * Absent -- every other caller -- records no origin, which is the scanner
   * lead's own answer (null = not recorded).
   */
  origin: z.literal("import").optional(),
});

/**
 * `desk.ts` findPasteDuplicate: the headline about to be filed, and the lead
 * the press just filed (left out of the comparison, so a paste is never its own
 * duplicate).
 */
export const pasteDuplicateInput = z.object({
  headline: z.string().max(LIMITS.leadHeadline),
  excludeLeadId: rowId.optional(),
});

/** `desk.ts:586` saveScanSourcePackFn (`sections.server.ts:177` refuses > 200). */
export const packSaveInput = z.object({
  name: z.string().max(LIMITS.packName),
  sourceIds: z.array(rowId).max(LIMITS.packSources),
  packId: rowId.optional(),
});

/** `desk.ts:603` renameScanSourcePackFn. */
export const packRenameInput = z.object({ packId: rowId, name: z.string().max(LIMITS.packName) });

/** `desk.ts:617` deleteScanSourcePackFn. */
export const packDeleteInput = z.object({ packId: rowId });

/** `desk.ts:625` runScan (`input ?? {}` -- a no-arg call is a real call). */
export const runScanInput = z.preprocess(
  (v) => (v === undefined || v === null ? {} : v),
  z.object({
    daily: z.boolean().optional(),
    override: z.array(z.string()).optional(),
    modelChoice: modelChoiceText.optional(),
    modelChoiceExplicit: z.boolean().optional(),
    modelEffort: modelEffortOrNull.optional(),
    sectionKey: z.string().max(LIMITS.sectionKey).optional(),
    customSourceIds: z.array(rowId).max(LIMITS.packSources).optional(),
    packId: rowId.optional(),
  }),
);

/** `desk.ts:1880` draftLead: a bare id, or the full four-field form. */
export const draftLeadInput = z.union([
  rowId,
  z.object({
    leadId: rowId,
    override: z.array(z.string()).optional(),
    modelChoice: modelChoiceText.optional(),
    modelChoiceExplicit: z.boolean().optional(),
    modelEffort: modelEffortOrNull.optional(),
    researchScope: researchScopeValue.optional(),
    meetingArtifactId: rowId.optional(),
  }),
]);

/** `desk.ts:1934` writeStoryFromInput (`story-documents.server.ts:123` caps 22). */
export const writeStoryInput = z.object({
  override: z.array(z.string()).optional(),
  text: z.string().max(LIMITS.storyText),
  documentIds: z.array(idText).max(LIMITS.documentIds).optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
  researchScope: researchScopeValue.optional(),
  sectionKey: z.string().max(LIMITS.sectionKey).optional(),
});

/**
 * A stored to-do line, clipped to the writer's own bound rather than refused.
 *
 * THE BUG THIS CLOSES (0.6.67). `t` was `z.string().max(LIMITS.listItem)` (200)
 * while `notes.ts` wrote lines up to 400, so a lead whose machine-written to-do
 * was 227 characters -- "Claim of absence: <sentence>", or a lead's own
 * unanswered question -- failed validation on the way back in. The desk sends
 * the stored list whole on every save, draft and publish (`desk.story.$leadId.tsx`),
 * so ONE long stored line disabled both buttons on a finished story, and the
 * editor was shown the raw zod array (`too_big`, maximum 200, path `todos,0,t`).
 *
 * The fix is normalisation, not a bigger number: `clipTodoText` shortens at a
 * word boundary to the one bound both sides now read (`notes.ts` `TODO_TEXT_MAX`),
 * so what the server stored is always something the server accepts back. The
 * shape checks around it are untouched -- a row with no `t`, a `done` that is
 * not a boolean, or a `src` outside the three known values is still refused --
 * and the list itself is still capped at `LIMITS.noteList`.
 */
const todoText = z.preprocess(
  (v) => clipTodoText(typeof v === "string" ? v : ""),
  // Clipped, then required: shortening is about length, and a row with no line
  // in it is still not a to-do. (The preprocess maps a missing or non-string
  // `t` to "" so the refusal is this one check, not two.) `notes.ts` drops
  // blank lines on the way out too, so no writer sends one.
  z.string().min(1).max(TODO_TEXT_MAX),
);
const todoDetail = z.preprocess(
  (v) => clipTodoText(typeof v === "string" ? v : "", TODO_DETAIL_MAX),
  z.string().max(TODO_DETAIL_MAX),
);
/*
  PULL1b: the moment a Pull wrote a to-do row's reason. A caller that sends
  nonsense here gets nothing back rather than a refusal -- the row's words are
  what matter, and an unreadable stamp is dropped by `notes.ts` anyway.
*/
const todoStamp = z.preprocess(
  (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined),
  z.string().max(40).optional(),
);

/**
 * A stored todo, read back and written whole: loose, because the list is the
 * editor's own notes and a key this file does not know must still round-trip
 * (`notes.ts` names the five that exist today).
 */
export const noteTodo = z.looseObject({
  t: todoText,
  done: z.boolean(),
  src: z.enum(["you", "machine", "gate"]),
  q: todoDetail.optional(),
  /** PULL1b: the moment a Pull wrote `q`, so it survives the editor's save. */
  triedAt: todoStamp.optional(),
  queries: z
    .array(z.looseObject({ query: todoDetail, hit: z.boolean() }))
    .max(50)
    .optional(),
});

/** `desk.ts:1959` saveReportingNotes (`desk.ts:415` cuts the JSON at 8000). */
export const reportingNotesInput = z.object({
  leadId: rowId,
  add: z.string().max(LIMITS.noteAdd).optional(),
  toggle: z.number().int().nonnegative().max(1_000).optional(),
  scratch: z.string().max(LIMITS.scratch).optional(),
  storyDirection: z.string().max(LIMITS.storyDirection).optional(),
  researchScope: researchScopeValue.optional(),
  todos: z.array(noteTodo).max(LIMITS.noteList).optional(),
  /**
   * D275: the Story page's writer pick, saved beside the note fields so it
   * survives a reload. Bounds match `parseNotes`' own: a choice id and a level
   * word, never a sentence.
   */
  modelPick: z
    .object({
      choice: z.string().min(1).max(200),
      effort: z.string().max(40).nullable(),
    })
    .optional(),
});

/** `desk.ts:2011` pullTodo. */
export const pullTodoInput = z.object({
  override: z.array(z.string()).optional(),
  leadId: rowId,
  query: z.string().max(LIMITS.pullQuery),
  index: z.number().int().nonnegative().max(1_000).optional(),
  /**
   * 0.6.74: a claim's Pull reads one exact page instead of searching. Anything
   * that is not an http(s) URL is dropped here rather than refused loudly --
   * `pullTodo` falls back to the search it has always run, and the page itself
   * is checked again by the desk's URL guard before it is fetched.
   */
  url: z.string().max(2_000).optional(),
});

/** `desk.ts:2065` listPullJobs. */
export const leadIdInput = z.object({ leadId: rowId });

/*
  WR1 phase 2 (the screens): the ledger panel's two writes and the rewrite.

  `ledgerItemStatusInput` is scoped by draft id, not lead id: the panel edits the
  ledger of the draft it is showing, and `saveLedgerItemStatus` matches that
  `(newsroom_id, draft_id, item_no)` exactly -- a draft from another newsroom
  updates no row and is refused. The enum is the three decisions an editor makes;
  `unread` is not one of them, because an editor does not decide that a window
  was never read. `reason` is optional here and required for `excluded` by the
  writer itself, so "excluded without a reason" is refused at the boundary that
  can say why.

  `claimReviewedInput` carries the whole mark: `reviewed: false` clears it.
*/
export const ledgerItemStatusInput = z.object({
  rowId: z.number().int().optional(),
  reporting: z.object({ packageId: rowId, requestId: rowId, storyId: z.string(), actionIndex: z.number().int().min(0), actionId: z.string(), actionSnapshot: z.string() }).optional(),
  draftId: rowId,
  itemNo: z.number().int().min(0).max(1_000_000),
  status: z.enum(["lead", "roundup", "excluded"]),
  reason: z.string().trim().max(2_000).optional(),
});

/** `desk.ts` markClaimReviewed (WR1 phase 2). */
export const claimReviewedInput = z.object({
  claimId: rowId,
  reviewed: z.boolean(),
});

/**
 * `desk.ts` rewriteFromLedger (WR1 phase 2): the same form the Draft button
 * posts, because it queues the same kind of draft job -- the difference
 * (`reuseLedger`) is a server-side decision, not something the screen picks.
 */
export const rewriteFromLedgerInput = z.object({
  override: z.array(z.string()).optional(),
  leadId: rowId,
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
  researchScope: researchScopeValue.optional(),
  meetingArtifactId: rowId.optional(),
});

/** `desk.ts:2117` / `desk.ts:2135` (stop, retry). */
export const jobIdInput = z.object({ jobId: rowId, override: z.array(z.string()).optional() });

export const sourceCheckInput = z.union([
  rowId.transform((sourceId) => ({ sourceId, override: undefined as string[] | undefined })),
  z.object({ sourceId: rowId, override: z.array(z.string()).optional() }),
]);

/*
  Editor-facing civic reporting (civic-reporting.ts). The one press behind
  "Report this meeting" / "Develop this lead" and a direct town/beat/date/issue
  assignment. These are SHAPE checks only: the handler still runs
  deskMiddleware (authenticated editor, newsroom scope) and the SAME model
  preflight the draft path uses (model-request-commit.server.ts).
*/
/**
  A reporting action is the press the editor made. The four direct assignments
  have no lead row yet (the runner creates the lead), so they carry no leadId.
*/
export const reportingActionValue = z.enum([
  "report-meeting",
  "develop-lead",
  "report-town",
  "report-beat",
  "report-date",
  "report-issue",
]);

/**
  One reporting assignment. `leadId` is required for the two lead-anchored
  actions and left absent for the four direct ones -- the server decides which
  by action, and a direct assignment with a lead id pasted in is not silently
  attached to an unrelated lead.
*/
export const startReportingInput = z.object({
  override: z.array(z.string()).optional(),
  action: reportingActionValue,
  leadId: rowId.optional(),
  /** The editor's own words: subject, direction, what to account for separately. */
  assignment: z.string().trim().max(4_000),
  /** Optional seed sources, one URL per line or space-separated. */
  seedUrls: z.string().max(20_000).optional(),
  /** Set only by a follow-up press: the run this one continues. */
  parentRequestId: rowId.optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
  researchScope: researchScopeValue.optional(),
});

/** `desk.ts` answerReportingFollowUp: a follow-up points at the run it continues. */
export const reportingFollowUpInput = z.object({
  override: z.array(z.string()).optional(),
  parentRequestId: rowId,
  /** The targeted work this follow-up asks for. */
  assignment: z.string().trim().max(4_000),
  seedUrls: z.string().max(20_000).optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
  researchScope: researchScopeValue.optional(),
});

/**
  The editor's dated, sourced correction-or-disposition, saved for a later
  relevant assignment. Scope and evidence are REQUIRED: an unattributed note
  is not a record, and this changes nothing about the model's own prompts.
*/
export const reportingObservationInput = z.object({
  requestId: rowId.optional(),
  leadId: rowId.optional(),
  kind: z.enum(["correction", "disposition", "source"]),
  /** What the editor is recording, in their own words. */
  text: z.string().trim().min(1).max(4_000),
  /** The dated, sourced justification: a URL or an honest offline reference. */
  evidence: z.string().trim().min(1).max(4_000),
});

/** `desk.ts` loadLeadReportingPackage (the story route's package read). */
export const leadReportingPackageInput = z.object({ leadId: rowId });

/** `desk.ts` cancelReportingRequest (stop a reporting run the editor started). */
export const reportingRequestIdInput = z.object({ requestId: rowId });

/**
  `desk.ts` listReportingObservations: the assignment scope for "records kept
  for the next assignment". All fields are optional at the boundary because a
  lead with no package yet still has a lead; the reader scopes by whatever is
  present and never falls back to a newsroom-wide read. The cap on seed URLs
  matches the writer's own cap so a pasted paragraph cannot widen the scope.
*/
export const reportingObservationsScopeInput = z.object({
  leadId: rowId.optional(),
  requestId: rowId.optional(),
  seedUrls: z.array(z.string().max(2_000)).max(30).optional(),
});

/** `desk.ts:2208` setLeadStatus. */
export const leadStatusInput = z.object({
  override: z.array(z.string()).optional(),
  id: rowId,
  status: z.enum(["held", "killed", "new"]),
  /** Unit AK item 4 (migration 0094): the reason a kill states, when the
   * editor's press stated one. Optional, so the Queue's plain Hold / Kill /
   * Back calls -- written before the column existed -- are unchanged and
   * still record a killed_at with no reason. */
  killReason: z.string().trim().max(500).optional(),
  /** The article or lead the reason points at, when it names one. */
  killReasonUrl: z.string().trim().max(2000).optional(),
});

/**
 * `desk.ts` restoreKilledLead -- the way back from a kill or a hold, and the ONE
 * path that may write `drafted`.
 *
 * `leadStatusInput` above has no `drafted` in it on purpose: a lead becomes
 * drafted through the desk's own drafting pass, and no screen picks that status
 * by hand. A kill's Undo is the exception, and only because it is putting a lead
 * back where it already was -- so it gets its own input rather than widening the
 * one every Hold and Kill goes through. The two conditions a schema cannot state
 * (the lead must be killed or held right now, and a lead going back to `drafted`
 * must still have its draft) are held by `restoreKilledLead` in `desk.ts`.
 *
 * `override` joined this input for the Hold's Undo (TIA-2, walk step TIA-2). A
 * held lead with a written draft is the ordinary case for a Hold, and putting it
 * back is a status change the published/drafted warnings speak to; the kill path
 * needs none because `restoreKilledLeadForEditor` writes no warning-gated path.
 * The keys the editor already approved on the Hold press are carried through, so
 * the Undo does not ask a second question about the same lead.
 */
export const leadStatusRestoreInput = z.object({
  override: z.array(z.string()).optional(),
  id: rowId,
  // Omitted = back to the status the lead held before its kill (DHC06).
  status: z.enum(["new", "held", "drafted"]).optional(),
  // Bring back (the Killed pile) keeps the kill record; an Undo leaves it off (release-h THT-14, DHI-2).
  keepRecord: z.boolean().optional(),
});

/**
 * `desk.ts` bulkKillLeads (feat-bulk-desk, Nov 16 2026): the Drafts screen's
 * "Kill N selected" press. One optional reason is written on every lead in the
 * list, exactly as the single kill writes the one it was given. `overrideById`
 * carries the warning keys the confirm dialog put the editor on notice for,
 * per lead; the server lets through only keys naming a warning it recomputes
 * for that exact lead.
 */
export const bulkKillLeadsInput = z.object({
  ids: z.array(rowId).min(1).max(500),
  killReason: z.string().trim().max(500).optional(),
  overrideById: z.record(z.string(), z.array(z.string())).optional(),
});

/** `desk.ts` undoBulkKillLeads: the same list, put back by the single Undo. */
export const bulkKillUndoInput = z.object({
  ids: z.array(rowId).min(1).max(500),
});

/** Unit AK item 5: the two Compare-view presses that are not a kill. */
export const leadDuplicateResolutionInput = z.object({
  override: z.array(z.string()).optional(),
  id: rowId,
  action: z.enum(["not-a-duplicate", "reopen-prior"]),
});

/**
 * `desk.ts` updateLead -- "Edit the lead" (design review note 2, 0.6.80).
 *
 * The drawn row's own subtitle is "Change the title, notes or section before
 * drafting" (`docs/design/handoff-2026-09-26/design/Desk Dialogs.dc.html:152`),
 * so the fields are exactly those three -- headline (title), why (notes) and
 * topic (section) -- the same three `fileLeadInput` already carries for a new
 * lead, at the same bounds. `urls` follows `fileLeadInput`'s own `urls` list
 * (BW3): a lead can carry more than one source link, and the same cap applies.
 * There is no `summary` field: leads have no summary column (that is
 * `drafts.dek`, a different row this dialog does not touch).
 */
export const editLeadInput = z.object({
  override: z.array(z.string()).optional(),
  id: rowId,
  headline: z.string().max(LIMITS.leadHeadline),
  why: z.string().max(LIMITS.leadWhy),
  topic: z.string().max(LIMITS.leadTopic),
  urls: z.array(z.string().max(LIMITS.url)).max(LIMITS.importLinks).optional(),
});

/**
 * `desk.ts` listFollowUps (`input ?? {}`).
 *
 * The `status` this used to take -- `open | answered | dropped`, the manual
 * vocabulary -- was removed in 0.6.81 (unit CU). It only ever named a manual
 * ask's state: the list is agent-only now (`performListFollowUps` filters on
 * `agent_kind is not null`), no caller passed one, and the Follow-ups screen
 * filters the rows it is given client-side (`matchesFollowUpFilter`, which is
 * the vocabulary an agent row actually has). A wire parameter whose legal
 * values are all in the retired vocabulary is the last piece of manual surface
 * a request could still speak.
 */
export const followUpsInput = z.preprocess(
  (v) => (v === undefined || v === null ? {} : v),
  z.object({
    limit: z.number().int().positive().max(1_000).optional(),
  }),
);

/*
  `followUpCreateInput`, `followUpReplyInput` and `idOnlyInput` were here until
  0.6.81 (unit CU) -- the create / record-reply / nudge / drop schemas of the
  manual workflow. `idOnlyInput` had exactly those two callers (nudge and
  drop), so it went with them; the other two had one each.
*/

/*
  Redesign phase 6: AI follow-ups (`follow-ups.ts:358-402`, migrations/0101).

  The two enums are written out rather than imported from the vocabulary in
  `follow-up-copy.ts`, which is the file's convention everywhere else and is
  what puts the legal values next to the columns they land in. They mirror
  `AGENT_KINDS` and `FOLLOW_UP_SCHEDULES` there, and the 0101 check constraints
  behind them; a value added in one place without the others is what
  `follow-up-migration.test.ts` fails on.
*/

/** `desk.ts:2791` createAiFollowUp and `desk.ts:2796` updateAiFollowUp. */
export const aiFollowUpInput = z.object({
  override: z.array(z.string()).optional(),
  leadId: nullableId.optional(),
  articleId: nullableId.optional(),
  investigationId: rowId.optional(),
  what: z.string().trim().min(1).max(LIMITS.followUpWhat),
  agentKind: z.enum(["recheck", "search", "agenda"]),
  schedule: z.enum(["2h", "6h", "12h", "daily", "weekly", "posting-days"]),
  /** `follow-ups.ts:389` takes at most 8, each cut at 500. */
  targets: z.array(z.string().max(LIMITS.aiFollowUpTarget)).max(8).optional(),
  modelChoice: z.string().max(LIMITS.aiFollowUpModel).optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
});

/** `desk.ts:2796` updateAiFollowUp. */
export const aiFollowUpUpdateInput = aiFollowUpInput.omit({ investigationId: true }).extend({ id: rowId });

/** `desk.ts:2831` followUpAction (`follow-up-copy.ts` `FollowUpAction`). */
export const followUpActionInput = z.object({
  override: z.array(z.string()).optional(),
  id: rowId,
  action: z.enum(["pause", "resume", "stop", "done", "run-now"]),
});

/** `desk.ts:2860` listFollowUpFindings (`input ?? {}`). */
export const followUpFindingsInput = z.preprocess(
  (v) => (v === undefined || v === null ? {} : v),
  z.object({ limit: z.number().int().positive().max(50).optional() }),
);


export const outletInput = z.object({ leadId: rowId, outlet: z.string(),
  override: overrideInput });

/** `desk.ts:2770` addCorrection (`correction-form.tsx:71` caps the body at 2000). */
export const correctionInput = z.object({
  articleSlug: z.string().max(LIMITS.slug).optional(),
  body: z.string().max(LIMITS.correctionBody),
  meetingReviewId: rowId.optional(),
  /*
    0.6.70: the second half of a correction. The editor may change the printed
    story text as well as publishing the note, and the two are one act. Absent
    means note-only, which is what every caller written before this release
    sends and what the desk still shows first.
  */
  alsoFixBody: z.boolean().optional(),

  storyBody: z.string().optional(),
  /** The warning keys an accepted retry carries back (`override.ts`). */
  override: overrideInput,
});

/**
 * The two lines an editor types to have a correction note written for them
 * (`desk.ts` `performSuggestCorrectionWording`). Both are required: a note
 * built from one of them reads finished and is wrong, which is worse than an
 * empty box. The ceiling is the correction line's own, so a pasted paragraph
 * is trimmed before it reaches a prompt rather than after.
 */
export const correctionWordingInput = z.object({
  articleSlug: z.string().max(LIMITS.slug),
  wasWrong: z.string().max(LIMITS.correctionLine),
  isRight: z.string().max(LIMITS.correctionLine),
  modelChoice: z.string().max(160).optional(),
  modelChoiceExplicit: z.boolean().optional(),
});

/**
 * A segment index into a transcript: a long meeting is a few hundred, and
 * `LIMITS.segmentIndexes` bounds the list.
 */
export const segmentIndex = z.number().int().nonnegative().max(1_000_000);

/** `desk.ts:2791` resolveMeetingArticleReview (`finding-evidence-review.ts:867`). */
export const meetingArticleReviewInput = z.object({
  reviewId: rowId,
  resolution: z.enum(["still-accurate", "correction-required"]),
  acceptedArtifactId: rowId,
  note: z.string().max(LIMITS.reviewNote),
  confirmedSegmentIndices: z.array(segmentIndex).max(LIMITS.segmentIndexes),
});

/** `desk.ts:2814` resolveDraftMeetingReview. */
export const draftMeetingReviewInput = z.object({
  leadId: rowId,
  draftId: rowId,
  evidenceToken: z.string().max(LIMITS.draftEvidenceToken),
  acceptedArtifactId: rowId,
  confirmedSegmentIndexes: z.array(segmentIndex).max(LIMITS.segmentIndexes),
  note: z.string().max(LIMITS.reviewNote),
  override: overrideInput,
});

/** `desk.ts:2893` getDraftHistoryItem. */
export const draftHistoryInput = z.object({ leadId: rowId, draftId: rowId });

/** `desk.ts:3094` deleteArticleBySlug. */
export const slugInput = z.string().max(LIMITS.slug);

/* --- dark.ts (12 rows) --------------------------------------------------- */

/**
 * `dark.ts:1376` is the one row that coerced: `Number(artifactId)`. `z.coerce`
 * keeps a digit-string working, which is the only reason that coercion was
 * there, and refuses "abc" the way `Number` never did.
 */
export const artifactIdInput = z.coerce.number().int().positive().max(2_147_483_647);

/**
 * `dark.ts:2039` runDarkDesk (`dark.ts:1848` cuts a paste at 14,000).
 *
 * Unit CY item 9: `modelEffort` joins `modelChoice`, because the Start-a-file
 * dialog now draws an Effort select beside the model and the first round is
 * where that pick is spent. It is `modelEffortLoose` -- the same nullable,
 * never-throwing field the other AI inputs use -- so a value the resolved
 * model does not offer is dropped rather than refused, and `executeDarkRun`
 * already accepts it (`dark.ts:1882` threads `opts.modelEffort` into
 * `reasoningEffort`).
 */
export const darkRunInput = z.object({ override: z.array(z.string()).optional(),
  paste: z.string().max(LIMITS.darkPaste),
  investigationId: rowId.optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.optional(),
});

/** `dark.ts:2067` openDarkInvestigation. */
export const darkOpenInput = z.object({ override: z.array(z.string()).optional(),
  paste: z.string().max(LIMITS.darkPaste),
  title: z.string().max(LIMITS.leadHeadline).optional(),
  ordinaryExplanation: z.string().max(1600).optional(),
  limitKey: z.enum(["quick", "standard", "deep"]).optional(),
  /*
    Unit BK: the dark-file dialog draws three Limits, and the dial is stored as
    `investigations.budget` in hops. Absent = the 5 the open path has always
    used, so every existing caller is unchanged.
  */
  budget: z.number().int().min(1).max(20).optional(),
});

/** `dark.ts:2217` / `dark.ts:3617`: a bare id, or the step's dials. */
export const darkStepInput = z.union([
  rowId,
  z.object({ override: z.array(z.string()).optional(),
    id: rowId,
    modelChoice: modelChoiceText.optional(),
    modelChoiceExplicit: z.boolean().optional(),
    modelEffort: modelEffortLoose.optional(),
  }),
]);

/**
 * `dark.ts:2875` / `dark.ts:3014`: a bare id, or the queue's tip flag. The
 * store's handler reads `data.id` and `data.asTip`, so the bare id is folded
 * into the object here -- exactly the `typeof input === "number" ? { id: input }
 * : input` the two validators wrote by hand, kept because it is a shape the
 * app produces, not a cast.
 */
export const darkSignalInput = z.preprocess(
  (v) => (typeof v === "number" ? { id: v } : v),
  z.object({ override: z.array(z.string()).optional(), id: rowId, asTip: z.boolean().optional() }),
);

/** `dark.ts` retryDarkRound (retry only the failed round's owned job). */
export const darkRetryInput = z.object({ override: z.array(z.string()).optional(),
  jobId: rowId,
  nextModel: z.boolean().optional().default(false),
  modelChoice: modelChoiceText.optional(),
  modelEffort: modelEffortLoose.optional(),
  modelChoiceExplicit: z.boolean().optional(),
});

/** `dark.ts:3232` fileRedditTip (`fileRedditTipFor` reads these five). */
export const redditTipInput = z.object({
  url: z.string().max(LIMITS.url),
  title: z.string().max(LIMITS.redditTitle),
  excerpt: z.string().max(LIMITS.redditExcerpt).optional(),
  updated: z.string().max(80).optional(),
  author: z.string().max(200).optional(),
});

/** `dark.ts:3323` saveDarkCounty. */
export const darkCountyInput = z.object({ county: z.string().max(LIMITS.county) });

/* --- evidence.ts (4 rows) ------------------------------------------------ */

/** `evidence.ts:437` / `:441` and the pair inside `:445`. */
export const evidenceUrl = z.string().max(LIMITS.url);
export const evidenceCompareInput = z.object({
  url: evidenceUrl.optional(),
  a: rowId.optional(),
  b: rowId.optional(),
});

/* --- legal-removal.ts (5 rows) ------------------------------------------- */

/** `legal-removal-store.ts:37` refuses a selection over 200 rows per list. */
export const legalIdList = z.array(rowId).max(LIMITS.caseRefList);

export const legalSelectionInput = z.object({
  articleIds: legalIdList,
  draftIds: legalIdList,
  memoryIds: legalIdList,
  auditIds: legalIdList,
  trashIds: legalIdList,
  reviewedLegacy: z.boolean(),
  reviewedEvidence: z.boolean(),
});

/** `legal-removal.ts:33` confirmLegalRemoval (`legal-removal-store.ts:458` caseRef). */
export const legalRemovalInput = z.object({
  selection: legalSelectionInput,
  fingerprint: z.string().max(LIMITS.fingerprint),
  policy: z.enum(["retain", "destroy"]),
  caseRef: z.string().max(LIMITS.caseRef),
});

/** `legal-removal.ts:40` / `:44`: `String(id)` already degraded to "". */
export const legalCaseId = z.string().max(LIMITS.caseRef).catch("");

/** `legal-removal.ts:48` legalBackupAction (`:675` bounds the identifier). */
export const legalBackupInput = z.object({
  caseId: z.string().max(LIMITS.caseRef),
  identifier: z.string().max(LIMITS.backupIdentifier).optional(),
  confirmId: rowId.optional(),
});

/* --- evidence-takedown.ts (1 row) ---------------------------------------- */

/**
 * `evidence-takedown.ts`'s takeDownEvidenceCapture -- one capture, taken down
 * at a publisher's request.
 *
 * `versionId` is the capture's own row id, the same number a public
 * `/evidence/:id` address carries, so the desk sends the id it is already
 * looking at. `removeLink` is optional because the desk's box is unchecked by
 * default and absent must mean "keep the link": a request that forgot the
 * field may not silently strip the reader's way to the original.
 */
export const captureTakedownInput = z.object({
  versionId: rowId,
  reason: z.string().max(LIMITS.takedownReason),
  removeLink: z.boolean().optional(),

  override: overrideInput,
});

/* --- opinion.ts (4 rows) ------------------------------------------------- */


export const editorialStartInput = z.object({
  subject: z.string(),
  askedFor: z.string().optional(),
  articleSlug: z.string().max(LIMITS.slug).optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
  voiceMode: z.enum(["paper", "neutral"]).optional(),
  researchScope: z.enum(["public", "supplied"]).optional(),
  documentIds: z.array(idText).optional(),
  retryRequestId: rowId.optional(),
  /** The warning keys an accepted retry carries back (`override.ts`). */
  override: overrideInput,
});

/**
 * `opinion.ts:230` saveEditorialDraft. The body is the same editor text the
 * commit boundary already caps at 20,000,000, so a draft that could be created
 * can always be saved again.
 */
export const editorialDraftInput = z.object({
  draftId: rowId,
  headline: z.string().max(LIMITS.draftHeadline),
  dek: z.string().max(LIMITS.draftDek),
  body: z.string().max(LIMITS.storyText),
  topic: z.string().max(LIMITS.topic),
  evidenceDecision: z.enum(EVIDENCE_DECISIONS).optional(),
  evidenceToken: z.string().max(LIMITS.draftEvidenceToken).optional(),
});

/**
 * `desk.ts:2200` saveDraft: the same draft as `editorialDraftInput`, keyed by
 * the lead it belongs to rather than the draft id -- `draft-edit.server.ts:5`
 * names the field `leadId`, and the story editor saves through that path.
 */
export const draftEditInput = z.object({
  sourceAttachmentNote: z.string().max(1200).optional(),
  leadId: rowId,
  headline: z.string().max(LIMITS.draftHeadline),
  dek: z.string().max(LIMITS.draftDek),
  body: z.string().max(LIMITS.storyText),
  topic: z.string().max(LIMITS.topic),
  evidenceDecision: z.enum(EVIDENCE_DECISIONS).optional(),
  evidenceToken: z.string().max(LIMITS.draftEvidenceToken).optional(),
});

/**
 * "Fix these with the model": the text on screen, the ticked findings, plus the
 * dials for the one call it may make. The effort is the loose one -- the
 * registry is allowed to reinterpret it, and a value it will not take must not
 * refuse the press.
 *
 * `findingIds` carries IDS, never findings. The page ticks rows the audit
 * produced and sends back `findingId` strings; `draft-audit.server.ts` looks
 * each one up in its own audit of this same text and refuses an id it did not
 * produce. A message the client made up can therefore never reach the prompt.
 * `.min(1)` because a press that names nothing has nothing to send, and the
 * page disables the button on the same rule.
 */
export const draftStyleFixInput = draftEditInput
  .omit({ evidenceDecision: true, evidenceToken: true })
  .extend({
    modelChoice: modelChoiceText.optional(),
    modelChoiceExplicit: z.boolean().optional(),
    modelEffort: modelEffortLoose.optional(),
    findingIds: z
      .array(z.string().max(LIMITS.styleFindingId))
      .min(1)
      .max(LIMITS.styleFindingIds),
  });

/** `opinion.ts:370` fileWrittenEditorial (`opinion.ts:376` refuses over 400,000). */
export const editorialText = z.string().max(LIMITS.editorialBody);

/* --- public.ts, sections.ts, story-document-api.ts, trash.ts ------------- */

/** `public.ts:78` / `:116`. */
export const publicSlug = z.string().max(LIMITS.slug);
export const publicTopic = z.string().max(LIMITS.topic);

/** A stored section, written back whole: loose, for the same reason as `noteTodo`. */
export const sectionEntry = z.looseObject({
  key: z.string().max(LIMITS.sectionKey),
  name: z.string().max(LIMITS.sectionName),
  visible: z.boolean(),
  brief: z.string().max(LIMITS.sectionBrief),
  instructions: z.string().max(LIMITS.sectionInstructions),
  replacementKey: z.string().max(LIMITS.sectionKey).nullable(),
  sourceIds: z.array(rowId).max(LIMITS.packSources),
});

/** `sections.ts:39` saveSectionConfig (`sections.server.ts:154-177`). */
export const sectionConfigInput = z.object({
  revision: counter,
  sections: z.array(sectionEntry).max(LIMITS.sectionCount),
});

/** `story-document-api.ts:25` / `:44`. */
export const storyDocumentListInput = z.object({ leadId: rowId });
export const storyDocumentDownloadInput = z.object({
  id: idText,
  extracted: z.boolean().optional(),
});

/** `trash.ts:122` / `:179`: a row id, sent as the body itself. */
export const trashId = rowId;

/* --- the six delegated rows --------------------------------------------- */

/** `draft-batch.ts:112` startDraftBatch (`cleanDraftBatchInput` owns the answer). */
export const draftBatchStartInput = z.looseObject({
  override: z.array(z.string()).optional(),
  runtime: z.string().max(LIMITS.modelId).catch(""),
  items: z
    .array(z.looseObject({ leadId: rowId, researchScope: researchScopeValue.optional() }))
,
});

/** `draft-batch.ts:140` getDraftBatch. */
export const draftBatchGetInput = z.looseObject({ batchId: rowId.optional() });

/**
 * `draft-batch.ts` dismissDraftBatch (Unit BS). The batch id is required, and
 * its refusal is the editor's own sentence -- `dismissDraftBatchForAuthenticatedEditor`
 * checks `Number.isSafeInteger` itself and answers "Draft batch ID must be a
 * positive integer.", so the boundary only has to stop the unbounded value.
 */
export const draftBatchDismissInput = z.looseObject({ batchId: rowId });

/** `routine-notice-checks.ts:93` (`:191` refuses a sourceUrl over 4000). */
export const routineCheckRunInput = z.looseObject({
  sourceId: rowId.optional(),
  sourceUrl: z.string().max(LIMITS.sourceUrl).catch(""),
});

/** `routine-notice-checks.ts:107` getRoutineNoticeChecks (`cleanListInput`). */
export const routineChecksListInput = z.looseObject({
  sourceId: rowId.optional(),
  formatKey: z.string().max(40).optional(),
});

/** `routine-notice-checks.ts:124` getRoutineNoticeCapturedText. */
export const routineCaptureInput = z.looseObject({ checkId: rowId.optional() });

/** `routine-notice-policy.ts:384` saveRoutineNoticePolicy. */
export const routinePolicyInput = z.looseObject({
  expectedRevision: counter,
  paused: z.boolean(),
  approvals: z
    .array(z.looseObject({ sourceId: rowId, sourceUrl: z.string().max(LIMITS.sourceUrl).catch(""), formatKey: z.string().max(40) }))
    .max(LIMITS.caseRefList),
});

/**
 * `routine-notice-automation.ts:396` saveRoutineNoticeAutomation. The stored
 * record (`routine-notice-automation.ts:16-32`) is the editor's whole schedule
 * -- channels, sources, timezone, local time -- so this bounds the two shapes
 * that can grow without naming a channel or a source field, and stays loose so
 * nothing the store knows about is dropped on the way in.
 */
export const routineAutomationInput = z.looseObject({
  expectedRevision: counter,
  enabled: z.boolean(),
  timezone: z.string().max(LIMITS.timezone).catch(""),
  localTime: z.string().max(40).catch(""),
  sections: z.record(z.string().max(LIMITS.sectionKey), z.string().max(LIMITS.modelId)),
  sources: z
    .array(z.looseObject({}))
    .max(MAX_ROUTINE_NOTICE_SOURCE_LIMIT)
    .refine((sources) => sources.length <= routineNoticeSourceLimit()),
});

/* --- ops/dashboard.ts (1 row) ------------------------------------------- */

/** `ops/dashboard.ts:42`: `isOpsActionId` already answers "Unknown action." */
export const opsAction = z.string().max(LIMITS.opsActionId).catch("");

/* --- import-stories.server.ts (2) --------------------------------------- */

/**
 * `import-stories.server.ts` readImportStructure: the one structure-only model
 * call, made only when the deterministic reader found no headings. Bounded by
 * the same paste ceiling as the import itself.
 */
export const importStructureInput = z.object({
  text: z.string().max(LIMITS.importText),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortOrNull.optional(),
});

/**
 * One detected story, as the review screen sends it back.
 *
 * Loose, and every display string degrades rather than refusing: the editor is
 * looking at a form and a mistake in one card must not lose the other nine.
 * The fields that must stay exact to be usable -- `body`, `headline` -- are
 * still checked downstream, where the verbatim test is the real gate and a
 * failure is reported per story rather than as a wall.
 */
export const importStorySelection = z.looseObject({
  headline: z.string().max(LIMITS.draftHeadline).catch(""),
  /**
   * "story" files a lead and a draft; "idea" files a lead only. Anything the
   * client does not say is a story, which is what this box did before ideas.
   */
  kind: z.enum(["story", "idea"]).catch("story"),
  /** A section key, or empty for "Section not chosen — pick one". */
  section: z.string().max(LIMITS.sectionKey).catch(""),
  dek: z.string().max(LIMITS.draftDek).catch(""),
  body: z.string().max(LIMITS.storyBody).catch(""),
  /** Documents the report cited that have no URL, in the report's own words. */
  citations: z.array(z.string().max(LIMITS.sourceTitle)).max(LIMITS.importLinks).catch([]),
  links: z
    .array(
      z.looseObject({
        text: z.string().max(LIMITS.sourceTitle).catch(""),
        url: z.string().max(LIMITS.url).catch(""),
      }),
    )
    .max(LIMITS.importLinks)
    .catch([]),
  /** Editor notes. Never published. */
  score: z.string().max(40).catch(""),
  triage: z.string().max(40).catch(""),
  reporterNextStep: z.string().max(LIMITS.draftDek).catch(""),
  /**
   * The report's own filing label ("S1", "H1"), kept as provenance so the
   * editor can find the packet again. Never published.
   */
  storyId: z.string().max(12).catch(""),
  /**
   * The editorial readiness tier the report stated: 1 ready for edit, 2
   * developing, 3 potential, and 0 for a report that stated none. A v2.6 paste
   * always decides a card's kind and its tick from this, so an out-of-range
   * number is read as unstated rather than as some tier between them.
   */
  readiness: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).catch(0),
  /**
   * The editor notes the card carried: the tier's own qualifier, the claims
   * ledger with its statuses, the next check. Longer than a next step ever was
   * -- `import-stories.server.ts` stores these under the same
   * `editorialAssignment` and applies the same 4000 ceiling -- and never
   * published.
   */
  notes: z.string().max(4_000).catch(""),
  /** A "Hold" triage imports with a visible Hold flag. */
  hold: z.boolean().catch(false),
  /* "person" was the removed choice; an old client that still sends it gets
     the no-line choice, never a failed import (Scott, Nov 4 2026). */
  disclosureKey: z
    .enum(["outside-ai", "person", "other"])
    .catch("outside-ai")
    .transform((key) => (key === "person" ? ("outside-ai" as const) : key)),
  disclosureOther: z.string().max(LIMITS.disclosureOther).catch(""),
});

/** `import-stories.server.ts` importFinishedStories. Nothing here publishes. */
export const importStoriesInput = z.object({
  text: z.string().max(LIMITS.importText),
  /** The tool the report names, kept in the lead's provenance. */
  tool: z.string().max(LIMITS.sourceTitle).catch(""),
  /** Only the ticked cards arrive here; the server re-checks every one. */
  stories: z.array(importStorySelection).max(LIMITS.importStories),
  /**
   * Item 38: a card whose text is not word-for-word the report's is a warning
   * with an "Import anyway" answer, so the retry carries the key it was warned
   * with. The keys, not the prose; `override.ts` does the asking.
   */
  override: overrideInput,
});

/* --- model-assignments-settings.ts (1 row) ------------------------------- */

/**
 * `saveModelAssignmentsFn`: the whole set the Models screen is holding.
 *
 * The body IS the array -- the screen has one thing to say and wrapping it in
 * an object would be a shape with one key -- so a non-array is refused here
 * rather than reaching the store. `jobKey` is bounded text and not an enum on
 * purpose: the vocabulary is `MODEL_JOB_KEYS` in `model-assignments.ts`, and a
 * name written out here could drift from it. The store checks the key against
 * that list and answers a plain sentence for one it does not know, which is the
 * same division of labour the local-model rows above use.
 *
 * `effort` is the loose one. It is stored, not acted on: `modelEffort()` in the
 * registry already reads a level it does not know as "the model's own default",
 * and a level that is valid but wrong for the model behind the id is dropped to
 * that model's default at read time (`cleanJobEffort`). A 4 MB string, though,
 * is not a level at all, so it is read as null here instead of being carried.
 */
export const modelAssignmentRowsInput = z
  .array(
    z.object({
      jobKey: idText,
      rank: z.union([z.literal(0), z.literal(1), z.literal(2)]),
      providerId: modelChoiceText,
      effort: modelEffortLoose.optional(),
    }),
  )
  .max(LIMITS.modelAssignments);

/* --- editor-dialog-actions.ts (Unit BK, the editor's new dialogs) --------- */

/*
  Six schemas for the dialogs the redesign adds. Four of them reach a model
  (`findSources`, `weaveIntoStory`, `addLead` and `chooseHeadline`'s
  suggestions) or an existing desk action; the Hold dialog stores a reason and
  nothing else, and the kill pattern reads and never writes.

  The `choice` on Hold is an enum of the keys `kill-reasons.ts` defines, not the
  labels the design draws. A label is copy and copy changes; the stored value
  has to survive that. `"none"` is "Hold, no reason" -- a real press that stores
  that the editor chose not to say why, so a later reader can tell it from a
  dialog that was never opened.
*/

/** `editor-dialog-actions.ts` holdLead. */
export const holdLeadInput = z.object({
  override: z.array(z.string()).optional(),
  id: publishId,
  choice: z.enum(["record-or-date", "follow-up", "not-now", "none"]),
  note: z.string().optional(),
});

/**
 * `editor-dialog-actions.ts` sourceKillPattern and findSources.
 *
 * The pattern's input is one source row id: it reads leads, it never writes.
 * The find-sources scope is an enum because it selects one of three prompts,
 * and a free-text scope would reach a template that has no branch for it.
 */
export const sourceKillPatternInput = z.object({ sourceId: publishId });

/**
 * The two readers that moved a desk screen off `listLeads()` (PR 459).
 *
 * `leadSourceUrlsInput` is Today's "N new items filed" line: one scan run, and
 * only its own leads are counted. `sourceKillCountsInput` is the Sources
 * screen's kill-pattern gate: the watched rows it is about to draw, each an id
 * and the URL that row is matched by. Both read; neither writes.
 *
 * The array is capped at 2,000 watched rows. A newsroom's accepted list is a
 * couple hundred at the outside, and a request that names thousands is asking
 * this single-person desk to count kills for rows no screen holds.
 */
export const leadSourceUrlsInput = z.object({ runId: rowId });

export const sourceKillCountsInput = z.object({
  sources: z
    .array(z.object({ id: rowId, url: z.string().max(LIMITS.url) }))
    .max(2_000),
});

export const findSourcesInput = z.object({
  override: z.array(z.string()).optional(),
  topic: z.string(),
  scope: z.enum(["records", "organizations", "everything"]),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.nullable().optional(),
});

/**
 * "Find a replacement" (SH0-9): the source whose replacement the editor is
 * asking for, and the same optional model pick `findSourcesInput` carries.
 *
 * The TOPIC IS NOT AN INPUT, deliberately. What to search for is resolved on
 * the server from the source's beat (`beatsForSource`); a topic from the
 * client would be a second, unchecked way to describe the same source, and the
 * panel has no field to type one into.
 */
export const findReplacementInput = z.object({
  sourceId: publishId,
  /*
    The free tier's "Use this instead": a page the desk already showed the
    editor, which is filed for approval with no model call at all. Bounded the
    way the dialog's other free-text fields are, and `url` is checked for shape
    by the proposal door rather than here -- it is the same door every other
    suggestion goes through, and a second check would be a second rule.
  */
  url: z.string().max(LIMITS.url).optional(),
  title: z.string().max(LIMITS.headlineEdit).optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.nullable().optional(),
});

/**
 * `editor-dialog-actions.ts` weaveIntoStory (`story-documents.server.ts:123`
 * caps 22).
 *
 * `saveText` is the dialog's second press. The design's own foot line is
 * "You'll see exactly what changed before saving", so the first press computes
 * the new body and saves nothing; the editor reads the two versions and the
 * confirm sends back the exact bytes it was shown. Re-running the model on the
 * confirm would rewrite the prose after the editor approved it.
 *
 * `mode` is required rather than defaulted. Two of the three modes never reach a
 * model (`ADD_TO_MODES`' `ai: false`), and a default would silently turn a
 * request that forgot to say "paste in as-is" into a model call -- exactly the
 * thing an editor picking "No AI" was avoiding.
 */
export const weaveIntoStoryInput = z.object({
  leadId: publishId,
  mode: z.enum(["weave", "update", "as-is"]),
  material: z.string().max(LIMITS.addToMaterial),
  documentIds: z.array(idText).max(22).optional(),
  /** The reviewed body. Present only on the confirm press. */
  saveText: z.string().max(LIMITS.storyBody).optional(),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.nullable().optional(),
});

/**
 * `editor-dialog-actions.ts` addLead: the whole "Add a lead" dialog in one call.
 *
 * ONE SCHEMA, THREE ENDINGS. The design's "Then" is a choice on one dialog, not
 * three dialogs, so the branch is a field rather than three entry points -- and
 * it is required, because two of the three endings spend money and a default
 * would decide that for an editor who did not.
 *
 * `paste` carries the ceiling a pasted story carries (`LIMITS.storyText`): the
 * field is drawn as "Paste a URL, or describe what you heard", and a tip that
 * arrives as a whole forwarded article is the ordinary case, not an abuse.
 * `why` is optional in the design ("Optional note for the AI"), so it is
 * optional here -- a required field would be a form the owner did not draw.
 *
 * There is no `headline` and no `topic`. The design draws neither, so the
 * headline is derived from the paste by the same rule the Dark Desk open path
 * uses, and the section is the `council` default `fileLead` already applies.
 */
export const addLeadInput = z.object({
  override: z.array(z.string()).optional(),
  paste: z.string(),
  why: z.string().optional(),
  then: z.enum(["score", "draft", "as-is"]),
  modelChoice: modelChoiceText.optional(),
  modelChoiceExplicit: z.boolean().optional(),
  modelEffort: modelEffortLoose.nullable().optional(),
});

/**
 * `editor-dialog-actions.ts` chooseHeadline: the "Use this headline" press.
 *
 * The three suggestions come from the desk's existing `suggestHeadlines`, which
 * already takes `{leadId, headline}`; this is only the press that keeps one.
 */
export const chooseHeadlineInput = z.object({
  override: z.array(z.string()).optional(),
  id: publishId,
  headline: z.string(),
});
