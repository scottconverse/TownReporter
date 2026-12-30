/**
 * Pure (client-safe) Agent-Ready policy, Content-Signal, rate limiter, and
 * public-only OpenAPI 3.1 helpers for TownReporter.
 */

export const DEFAULT_PUBLIC_RATE_LIMIT = 60;
export const MAX_PUBLIC_RATE_LIMIT = 600;
export const MAX_RATE_LIMIT_KEYS = 4096;
const WINDOW_MS = 60_000;
const SAFE_HOST_RE = /^[A-Za-z0-9.-]+(?::\d{1,5})?$/;

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const FALSY = new Set(["0", "false", "no", "off"]);

export function envFlag(
  name: string,
  defaultValue: boolean,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
  warn: (message: string) => void = (msg) => console.warn(msg),
): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const norm = raw.trim().toLowerCase();
  if (TRUTHY.has(norm)) return true;
  if (FALSY.has(norm)) return false;
  warn(`[agent-ready] Unrecognized boolean value "${raw}" for ${name}; failing closed to false.`);
  return false;
}

export function publicAgentsEnabled(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): boolean {
  return envFlag("TOWNREPORTER_PUBLIC_AGENTS_ENABLED", true, env);
}

export function aiTrainingAllowed(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): boolean {
  return envFlag("TOWNREPORTER_AI_TRAINING_ALLOWED", false, env);
}

export function publicRateLimitPerMinute(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
  warn: (message: string) => void = (msg) => console.warn(msg),
): number {
  const raw = env.TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE?.trim();
  if (!raw) return DEFAULT_PUBLIC_RATE_LIMIT;
  if (/^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PUBLIC_RATE_LIMIT) {
      return parsed;
    }
  }
  warn(
    `[agent-ready] Invalid TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE "${raw}"; using default ${DEFAULT_PUBLIC_RATE_LIMIT}.`,
  );
  return DEFAULT_PUBLIC_RATE_LIMIT;
}

export function renderContentSignal(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  const pub = publicAgentsEnabled(env);
  const train = aiTrainingAllowed(env);
  return `search=${pub ? "yes" : "no"}, ai-input=${pub ? "yes" : "no"}, ai-train=${train ? "yes" : "no"}`;
}

export function resolveSiteOrigin(
  request: Request,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  const configured = env.PUBLIC_SITE_URL?.trim() || env.BETTER_AUTH_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const url = new URL(request.url);
  if (!envFlag("TOWNREPORTER_TRUST_PROXY", false, env)) {
    return url.origin;
  }
  const rawHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const rawProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto =
    rawProto === "http" || rawProto === "https"
      ? rawProto
      : url.protocol === "https:"
        ? "https"
        : "http";
  const host = rawHost && SAFE_HOST_RE.test(rawHost) ? rawHost : url.host;
  return `${proto}://${host}`;
}

export function resolveClientKey(
  request: Request,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  if (!envFlag("TOWNREPORTER_TRUST_PROXY", false, env)) {
    return "direct";
  }
  const fwd = request.headers.get("x-forwarded-for");
  if (!fwd) return "direct";
  const hops = fwd
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  return hops[hops.length - 1] ?? "direct";
}

export class SlidingRateLimiter {
  private readonly windows = new Map<string, number[]>();
  private readonly limit: number;
  private readonly maxKeys: number;

  constructor(
    limitPerMinute: number = DEFAULT_PUBLIC_RATE_LIMIT,
    maxKeys: number = MAX_RATE_LIMIT_KEYS,
  ) {
    this.limit = Math.max(1, Math.min(MAX_PUBLIC_RATE_LIMIT, Math.trunc(limitPerMinute)));
    this.maxKeys = Math.max(1, Math.trunc(maxKeys));
  }

  get size(): number {
    return this.windows.size;
  }

  /** Returns Retry-After seconds when rate-limited, or null when allowed. */
  check(key: string, nowMs: number = Date.now()): number | null {
    const cutoff = nowMs - WINDOW_MS;
    for (const [k, stamps] of this.windows.entries()) {
      const last = stamps[stamps.length - 1];
      if (last === undefined || last <= cutoff) {
        this.windows.delete(k);
      }
    }
    let active: number[];
    const existing = this.windows.get(key);
    if (existing !== undefined) {
      active = existing.filter((ts) => ts > cutoff);
    } else {
      while (this.windows.size >= this.maxKeys) {
        const oldestKey = this.windows.keys().next().value;
        if (oldestKey === undefined) break;
        this.windows.delete(oldestKey);
      }
      active = [];
    }
    if (active.length >= this.limit) {
      this.windows.delete(key);
      this.windows.set(key, active);
      const oldest = active[0] ?? nowMs;
      return Math.max(1, Math.ceil((oldest + WINDOW_MS - nowMs) / 1000));
    }
    active.push(nowMs);
    this.windows.delete(key);
    this.windows.set(key, active);
    return null;
  }
}

export function buildPublicOpenApi(version: string, origin?: string): Record<string, unknown> {
  const servers = origin ? [{ url: origin }] : [];
  return {
    openapi: "3.1.0",
    info: {
      title: "TownReporter Public API",
      version,
      description:
        "Unauthenticated read-only health, discovery, RSS, community registry, and published article endpoints. Editor desk, draft, legal-removal, auth, and publish routes are excluded and remain human-session only.",
    },
    ...(servers.length > 0 ? { servers } : {}),
    paths: {
      "/health": {
        get: {
          summary: "Public non-privileged service health check",
          responses: {
            "200": { description: "Database reachable; no internal paths or hostnames exposed." },
            "503": { description: "Database unreachable or service degraded." },
          },
        },
      },
      "/api/health": {
        get: {
          summary: "Public non-privileged service health check alias",
          responses: {
            "200": { description: "Database reachable; no internal paths or hostnames exposed." },
            "503": { description: "Database unreachable or service degraded." },
          },
        },
      },
      "/api/public/v1/articles": {
        get: {
          summary: "List recently published public articles",
          responses: {
            "200": { description: "JSON list of published reader-safe articles." },
            "403": { description: "Public agent access disabled by operator." },
            "429": { description: "Rate limit exceeded (includes Retry-After)." },
          },
        },
      },
      "/api/public/v1/articles/{slug}": {
        get: {
          summary: "Read a single published public article by slug",
          parameters: [
            { name: "slug", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Reader-safe published article JSON." },
            "403": { description: "Public agent access disabled by operator." },
            "404": { description: "Published article not found." },
            "410": { description: "Article removed for legal reasons." },
            "429": { description: "Rate limit exceeded (includes Retry-After)." },
          },
        },
      },
      "/api/registry/v1/services": {
        get: {
          summary: "Search public community services directory",
          responses: { "200": { description: "Paginated service listings." } },
        },
      },
      "/api/registry/v1/services/{id}": {
        get: {
          summary: "Get one public community service entry",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          responses: {
            "200": { description: "Community service JSON." },
            "404": { description: "Service not found." },
          },
        },
      },
      "/api/registry/v1/categories": {
        get: {
          summary: "List public community service categories",
          responses: { "200": { description: "Category list JSON." } },
        },
      },
      "/feed": {
        get: {
          summary: "RSS 2.0 feed of recently published articles",
          responses: { "200": { description: "RSS XML feed." } },
        },
      },
    },
  };
}
