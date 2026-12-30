/**
 * Server-side Agent-Ready handlers for TownReporter (Level 2 public read-only).
 * Never reads cookies or sessions; never exposes editor desk, drafts, internal
 * paths, owner ops diagnostics, or publish mutations.
 */

import { getSql } from "./db.ts";
import { APP_VERSION } from "./version.ts";
import {
  SlidingRateLimiter,
  buildPublicOpenApi,
  publicAgentsEnabled,
  publicRateLimitPerMinute,
  resolveClientKey,
  resolveSiteOrigin,
} from "./agent-policy.ts";
import { disclosureForReader } from "./news/ai-disclosure.ts";
import { collapsePrintedDuplicates } from "./news/desk-copy.ts";
import { isLegallyRemovedSlug } from "./news/legal-gone.ts";
import { DEFAULT_NEWSROOM_ID } from "./news/membership.ts";
import { getPublicPaperConfig, isOnboarded } from "./news/paper-settings.ts";
import { loadPublishedArticle, publicArticleForReaders } from "./news/public.ts";
import { cleanMissingFactNotes, stripReaderYearNote } from "./news/strip-draft.ts";

let sharedLimiter: SlidingRateLimiter | null = null;
let sharedLimiterValue = -1;

function getLimiter(): SlidingRateLimiter {
  const limit = publicRateLimitPerMinute();
  if (!sharedLimiter || sharedLimiterValue !== limit) {
    sharedLimiter = new SlidingRateLimiter(limit);
    sharedLimiterValue = limit;
  }
  return sharedLimiter;
}

function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export async function llmsTxtHandler(request: Request): Promise<Response> {
  const paper = await getPublicPaperConfig();
  const origin = resolveSiteOrigin(request);
  const body = [
    `# ${paper.name}`,
    "",
    "> Self-hosted civic newsroom built on TownReporter (ForkCommons Agent-Ready Standard v1.0).",
    "",
    `Version: ${APP_VERSION}`,
    `Site: ${origin}`,
    "",
    "## Public Read-Only & Discovery",
    "- `/health` — non-privileged readiness JSON (`{ ok, status, version, onboarded, db_reachable }`; returns `503` when DB is unreachable).",
    "- `/api/health` — alias of `/health`.",
    "- `/robots.txt` — crawler policy with `Content-Signal` (`ai-train=no` by default).",
    "- `/sitemap.xml` — public archive sitemap.",
    "- `/feed` — RSS 2.0 feed of recently published articles.",
    "- `/api/public/openapi.json` — OpenAPI 3.1 schema covering public/health routes only.",
    "- `/api/public/v1/articles` — list recently published reader-safe articles (rate-limited with `Retry-After`).",
    "- `/api/public/v1/articles/{slug}` — read a single published article with citations and provenance intact (`410` if legally removed).",
    "- `/api/registry/v1/services` — search public community services directory.",
    "- `/api/registry/v1/services/{id}` — get one public community service entry.",
    "- `/api/registry/v1/categories` — list public community service categories.",
    "",
    "## Human-Only Editorial Gate",
    "- The newsroom desk (`/desk`), story publication, corrections, legal removals, and settings require an authenticated human cookie session. Agent Bearer tokens are never accepted for Publish Desk operations.",
    "",
  ].join("\n");

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}

export async function publicHealthHandler(_request: Request): Promise<Response> {
  let onboarded = false;
  let dbReachable = false;
  try {
    const sql = await getSql();
    await sql`select 1`;
    dbReachable = true;
    onboarded = await isOnboarded(DEFAULT_NEWSROOM_ID);
  } catch {
    dbReachable = false;
  }
  return jsonResponse(dbReachable ? 200 : 503, {
    ok: dbReachable,
    status: dbReachable ? "ok" : "degraded",
    version: APP_VERSION,
    onboarded,
    db_reachable: dbReachable,
  });
}

export function publicOpenApiHandler(request: Request): Response {
  const origin = resolveSiteOrigin(request);
  return jsonResponse(200, buildPublicOpenApi(APP_VERSION, origin), {
    "cache-control": "public, max-age=300",
  });
}

export async function publicArticlesApiHandler(request: Request): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse(
      405,
      { error: { code: "method_not_allowed", message: "Only GET is supported." } },
      { allow: "GET" },
    );
  }
  if (!publicAgentsEnabled()) {
    return jsonResponse(403, {
      error: {
        code: "public_agents_disabled",
        message: "Public agent access is disabled by operator policy.",
      },
    });
  }
  const retryAfter = getLimiter().check(resolveClientKey(request));
  if (retryAfter !== null) {
    return jsonResponse(
      429,
      { error: { code: "rate_limited", message: "Too many requests." } },
      { "retry-after": String(retryAfter) },
    );
  }

  const url = new URL(request.url);
  const prefix = "/api/public/v1/articles";
  if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
    return jsonResponse(404, { error: { code: "not_found", message: "Endpoint not found." } });
  }
  const rest = url.pathname === prefix ? "" : url.pathname.slice(prefix.length + 1).replace(/^\/+/, "");

  if (rest.includes("/")) {
    return jsonResponse(404, { error: { code: "not_found", message: "Endpoint not found." } });
  }

  let slug = "";
  if (rest) {
    try {
      slug = decodeURIComponent(rest);
    } catch {
      return jsonResponse(400, {
        error: { code: "bad_path_encoding", message: "Invalid URL encoding in article slug." },
      });
    }
  }

  let onboarded = false;
  try {
    onboarded = await isOnboarded(DEFAULT_NEWSROOM_ID);
  } catch {
    return jsonResponse(503, {
      error: { code: "unavailable", message: "Published articles are temporarily unavailable." },
    });
  }

  if (!slug) {
    if (!onboarded) {
      return jsonResponse(200, { version: "1", count: 0, articles: [] });
    }
    try {
      const sql = await getSql();
      const rows = await sql<{
        id: number;
        slug: string;
        headline: string;
        dek: string;
        topic: string | null;
        published_at: string;
      }>`
        select id, slug, headline, dek, topic, published_at
        from articles
        where status = 'published' and newsroom_id = ${DEFAULT_NEWSROOM_ID}
        order by published_at desc
        limit 40
      `;
      const origin = resolveSiteOrigin(request);
      const articles = collapsePrintedDuplicates(rows).map((r) => {
        const cleaned = cleanMissingFactNotes(r.headline, r.dek);
        return {
          slug: r.slug,
          headline: stripReaderYearNote(cleaned.headline) || cleaned.headline,
          dek: stripReaderYearNote(cleaned.dek),
          topic: r.topic ?? null,
          published_at: r.published_at,
          url: `${origin}/articles/${encodeURIComponent(r.slug)}`,
        };
      });
      return jsonResponse(
        200,
        { version: "1", count: articles.length, articles },
        { "cache-control": "public, max-age=60" },
      );
    } catch {
      return jsonResponse(503, {
        error: { code: "unavailable", message: "Published articles are temporarily unavailable." },
      });
    }
  }

  let legallyRemoved = false;
  let article = null;
  try {
    legallyRemoved = await isLegallyRemovedSlug(slug);
    if (!legallyRemoved && onboarded) {
      article = await loadPublishedArticle(slug);
    }
  } catch {
    return jsonResponse(503, {
      error: { code: "unavailable", message: "Published articles are temporarily unavailable." },
    });
  }

  if (legallyRemoved) {
    return jsonResponse(
      410,
      { error: { code: "legally_removed", message: "This article has been removed." } },
      { "x-robots-tag": "noindex" },
    );
  }
  if (!onboarded || !article) {
    return jsonResponse(404, { error: { code: "not_found", message: "Article not found." } });
  }

  const reader = await publicArticleForReaders(article);
  const origin = resolveSiteOrigin(request);
  const disclosureText = disclosureForReader({ text: reader.disclosure_text });
  return jsonResponse(
    200,
    {
      version: "1",
      article: {
        slug: reader.slug,
        headline: reader.headline,
        dek: reader.dek,
        body: reader.body,
        topic: reader.topic ?? null,
        published_at: reader.published_at,
        url: `${origin}/articles/${encodeURIComponent(reader.slug)}`,
        provenance: reader.provenance,
        findings: reader.findings,
        ...(disclosureText ? { disclosure_text: disclosureText } : {}),
      },
    },
    { "cache-control": "public, max-age=60" },
  );
}
