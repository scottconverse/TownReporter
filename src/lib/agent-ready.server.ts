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
} from "./agent-policy.ts";
import { collapsePrintedDuplicates } from "./news/desk-copy.ts";
import { isLegallyRemovedSlug } from "./news/legal-gone.ts";
import { DEFAULT_NEWSROOM_ID } from "./news/membership.ts";
import { getPublicPaperConfig, isOnboarded } from "./news/paper-settings.ts";
import { loadPublishedArticle, publicArticleForReaders, withoutProvenance } from "./news/public.ts";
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

function siteOrigin(request: Request): string {
  const configured = process.env.PUBLIC_SITE_URL?.trim() || process.env.BETTER_AUTH_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || url.host;
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

function clientKey(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || "local";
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
  const origin = siteOrigin(request);
  const body = [
    `# ${paper.name}`,
    "",
    "> Self-hosted civic newsroom built on TownReporter (ForkCommons Agent-Ready Standard v1.0).",
    "",
    `Version: ${APP_VERSION}`,
    `Site: ${origin}`,
    "",
    "## Public Read-Only & Discovery",
    "- `/api/health` — non-privileged readiness JSON (`{ ok, status, version, onboarded, schema_current }`).",
    "- `/robots.txt` — crawler policy with `Content-Signal` (`ai-train=no` by default).",
    "- `/sitemap.xml` — public archive sitemap.",
    "- `/feed` — RSS 2.0 feed of recently published articles.",
    "- `/api/public/openapi.json` — OpenAPI 3.1 schema covering public/health routes only.",
    "- `/api/public/v1/articles` — list recently published reader-safe articles (rate-limited with `Retry-After`).",
    "- `/api/public/v1/articles/{slug}` — read a single published article (`410` if legally removed).",
    "- `/api/registry/v1/services` — search public community services directory.",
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
  let schemaCurrent = false;
  try {
    const sql = await getSql();
    await sql`select 1`;
    schemaCurrent = true;
    onboarded = await isOnboarded(DEFAULT_NEWSROOM_ID);
  } catch {
    schemaCurrent = false;
  }
  return jsonResponse(200, {
    ok: schemaCurrent,
    status: schemaCurrent ? "ok" : "degraded",
    version: APP_VERSION,
    onboarded,
    schema_current: schemaCurrent,
  });
}

export function publicOpenApiHandler(request: Request): Response {
  const origin = siteOrigin(request);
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
  const retryAfter = getLimiter().check(clientKey(request));
  if (retryAfter !== null) {
    return jsonResponse(
      429,
      { error: { code: "rate_limited", message: "Too many requests." } },
      { "retry-after": String(retryAfter) },
    );
  }

  const url = new URL(request.url);
  const prefix = "/api/public/v1/articles";
  const rest = url.pathname.slice(prefix.length).replace(/^\/+/, "");

  const onboarded = await isOnboarded(DEFAULT_NEWSROOM_ID);

  if (!rest) {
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
      const articles = collapsePrintedDuplicates(rows).map((r) => {
        const cleaned = cleanMissingFactNotes(r.headline, r.dek);
        return {
          slug: r.slug,
          headline: stripReaderYearNote(cleaned.headline) || cleaned.headline,
          dek: stripReaderYearNote(cleaned.dek),
          topic: r.topic ?? null,
          published_at: r.published_at,
          url: `${siteOrigin(request)}/articles/${encodeURIComponent(r.slug)}`,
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

  if (rest.includes("/")) {
    return jsonResponse(404, { error: { code: "not_found", message: "Endpoint not found." } });
  }

  const slug = decodeURIComponent(rest);
  if (await isLegallyRemovedSlug(slug)) {
    return jsonResponse(
      410,
      { error: { code: "legally_removed", message: "This article has been removed." } },
      { "x-robots-tag": "noindex" },
    );
  }
  if (!onboarded) {
    return jsonResponse(404, { error: { code: "not_found", message: "Article not found." } });
  }

  const article = await loadPublishedArticle(slug);
  if (!article) {
    return jsonResponse(404, { error: { code: "not_found", message: "Article not found." } });
  }
  const reader = await publicArticleForReaders(article);
  const safe = withoutProvenance(reader);
  return jsonResponse(
    200,
    {
      version: "1",
      article: {
        slug: safe.slug,
        headline: safe.headline,
        dek: safe.dek,
        body: safe.body,
        topic: safe.topic ?? null,
        published_at: safe.published_at,
        url: `${siteOrigin(request)}/articles/${encodeURIComponent(safe.slug)}`,
      },
    },
    { "cache-control": "public, max-age=60" },
  );
}
