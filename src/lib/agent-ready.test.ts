import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  MAX_RATE_LIMIT_KEYS,
  SlidingRateLimiter,
  buildPublicOpenApi,
  envFlag,
  publicRateLimitPerMinute,
  renderContentSignal,
  resolveClientKey,
  resolveSiteOrigin,
} from "./agent-policy.ts";
import { publicArticlesApiHandler, publicOpenApiHandler } from "./agent-ready.server.ts";

test("envFlag fails closed and warns on unrecognized values", () => {
  const warnings: string[] = [];
  const warn = (msg: string) => warnings.push(msg);
  assert.equal(envFlag("FLAG", true, { FLAG: "flase" }, warn), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /failing closed/i);
  assert.equal(envFlag("FLAG", false, { FLAG: "yes" }, warn), true);
  assert.equal(envFlag("FLAG", true, { FLAG: "0" }, warn), false);
  assert.equal(envFlag("FLAG", true, {}, warn), true);
});

test("renderContentSignal defaults to search=yes, ai-input=yes, ai-train=no", () => {
  assert.equal(renderContentSignal({}), "search=yes, ai-input=yes, ai-train=no");
  assert.equal(
    renderContentSignal({ TOWNREPORTER_AI_TRAINING_ALLOWED: "true" }),
    "search=yes, ai-input=yes, ai-train=yes",
  );
  assert.equal(
    renderContentSignal({ TOWNREPORTER_PUBLIC_AGENTS_ENABLED: "false" }),
    "search=no, ai-input=no, ai-train=no",
  );
});

test("publicRateLimitPerMinute clamps invalid values back to default", () => {
  const warnings: string[] = [];
  const warn = (msg: string) => warnings.push(msg);
  assert.equal(publicRateLimitPerMinute({}, warn), 60);
  assert.equal(publicRateLimitPerMinute({ TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE: "25" }, warn), 25);
  assert.equal(publicRateLimitPerMinute({ TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE: "0" }, warn), 60);
  assert.equal(publicRateLimitPerMinute({ TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE: "9999" }, warn), 60);
  assert.equal(warnings.length, 2);
});

test("SlidingRateLimiter enforces per-key window, Retry-After, and max-key cap", () => {
  const limiter = new SlidingRateLimiter(2);
  assert.equal(limiter.check("127.0.0.1", 1000), null);
  assert.equal(limiter.check("127.0.0.1", 2000), null);
  const retry = limiter.check("127.0.0.1", 3000);
  assert.ok(retry !== null && retry >= 1 && retry <= 60);
  assert.equal(limiter.check("127.0.0.2", 3000), null);
  assert.equal(limiter.check("127.0.0.1", 62000), null);

  const bounded = new SlidingRateLimiter(5);
  for (let i = 0; i < MAX_RATE_LIMIT_KEYS + 50; i++) {
    bounded.check(`ip-${i}`, 10_000);
  }
  assert.ok(bounded.size <= MAX_RATE_LIMIT_KEYS, `Expected <= ${MAX_RATE_LIMIT_KEYS}, got ${bounded.size}`);
});

test("resolveSiteOrigin and resolveClientKey ignore spoofed forwarded headers unless TRUST_PROXY is true", () => {
  const spoofReq = new Request("https://news.example.org/api/public/openapi.json", {
    headers: {
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "javascript",
      "x-forwarded-for": "1.2.3.4, 5.6.7.8",
    },
  });
  assert.equal(resolveSiteOrigin(spoofReq, {}), "https://news.example.org");
  assert.equal(resolveClientKey(spoofReq, {}), "direct");

  // With TOWNREPORTER_TRUST_PROXY=true, invalid proto falls back and valid host is used;
  // client key uses rightmost forwarded hop rather than attacker-prepended leftmost IP.
  assert.equal(
    resolveSiteOrigin(spoofReq, { TOWNREPORTER_TRUST_PROXY: "true" }),
    "https://evil.example",
  );
  assert.equal(
    resolveClientKey(spoofReq, { TOWNREPORTER_TRUST_PROXY: "true" }),
    "5.6.7.8",
  );

  // Explicit PUBLIC_SITE_URL wins over forwarded headers.
  assert.equal(
    resolveSiteOrigin(spoofReq, {
      PUBLIC_SITE_URL: "https://canonical.town/",
      TOWNREPORTER_TRUST_PROXY: "true",
    }),
    "https://canonical.town",
  );
});

test("buildPublicOpenApi exposes only public/health routes and zero desk/publish/auth routes", () => {
  const spec = buildPublicOpenApi("0.9.1", "https://paper.example");
  const paths = Object.keys((spec.paths ?? {}) as Record<string, unknown>);
  assert.ok(paths.includes("/health"));
  assert.ok(paths.includes("/api/health"));
  assert.ok(paths.includes("/api/public/v1/articles"));
  assert.ok(paths.includes("/api/public/v1/articles/{slug}"));
  assert.ok(paths.includes("/api/registry/v1/services"));
  assert.ok(paths.includes("/api/registry/v1/services/{id}"));
  assert.ok(paths.includes("/feed"));
  for (const p of paths) {
    assert.ok(!p.startsWith("/desk"), `desk route leaked: ${p}`);
    assert.ok(!p.startsWith("/api/auth"), `auth route leaked: ${p}`);
    assert.ok(!p.startsWith("/api/cron"), `cron route leaked: ${p}`);
    assert.ok(!p.includes("publish"), `publish route leaked: ${p}`);
  }
});

test("publicArticlesApiHandler enforces 405, 403, 404 prefix check, 400 bad encoding, and ignores spoofed X-Forwarded-For", async () => {
  const prevEnabled = process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED;
  const prevLimit = process.env.TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE;
  const prevTrust = process.env.TOWNREPORTER_TRUST_PROXY;
  try {
    delete process.env.TOWNREPORTER_TRUST_PROXY;
    delete process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED;
    process.env.TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE = "10";

    const methodRes = await publicArticlesApiHandler(
      new Request("https://news.example.org/api/public/v1/articles", { method: "POST" }),
    );
    assert.equal(methodRes.status, 405);
    assert.equal(methodRes.headers.get("allow"), "GET");

    process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED = "false";
    const disabledRes = await publicArticlesApiHandler(
      new Request("https://news.example.org/api/public/v1/articles"),
    );
    assert.equal(disabledRes.status, 403);
    delete process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED;

    const badPrefix1 = await publicArticlesApiHandler(
      new Request("https://news.example.org/api/public/v1/foo"),
    );
    assert.equal(badPrefix1.status, 404);

    const badPrefix2 = await publicArticlesApiHandler(
      new Request("https://news.example.org/api/public/v1/articlesXYZ"),
    );
    assert.equal(badPrefix2.status, 404);

    const badEnc = await publicArticlesApiHandler(
      new Request("https://news.example.org/api/public/v1/articles/%E0%A4%A"),
    );
    assert.equal(badEnc.status, 400);
    const badEncBody = (await badEnc.json()) as { error: { code: string } };
    assert.equal(badEncBody.error.code, "bad_path_encoding");

    // Rotating spoofed X-Forwarded-For headers MUST still hit 429 because trust proxy is off.
    let hit429 = false;
    for (let i = 0; i < 15; i++) {
      const r = await publicArticlesApiHandler(
        new Request("https://news.example.org/api/public/v1/foo", {
          headers: { "x-forwarded-for": `203.0.113.${i}` },
        }),
      );
      if (r.status === 429) {
        assert.ok(r.headers.get("retry-after"));
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, "Spoofed X-Forwarded-For bypassed rate limiter");
  } finally {
    if (prevEnabled === undefined) delete process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED;
    else process.env.TOWNREPORTER_PUBLIC_AGENTS_ENABLED = prevEnabled;
    if (prevLimit === undefined) delete process.env.TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE;
    else process.env.TOWNREPORTER_PUBLIC_RATE_LIMIT_PER_MINUTE = prevLimit;
    if (prevTrust === undefined) delete process.env.TOWNREPORTER_TRUST_PROXY;
    else process.env.TOWNREPORTER_TRUST_PROXY = prevTrust;
  }
});

test("publicOpenApiHandler ignores spoofed forwarded host/proto by default", async () => {
  const prevTrust = process.env.TOWNREPORTER_TRUST_PROXY;
  const prevSite = process.env.PUBLIC_SITE_URL;
  const prevAuth = process.env.BETTER_AUTH_URL;
  try {
    delete process.env.TOWNREPORTER_TRUST_PROXY;
    delete process.env.PUBLIC_SITE_URL;
    delete process.env.BETTER_AUTH_URL;
    const res = publicOpenApiHandler(
      new Request("https://paper.local/api/public/openapi.json", {
        headers: {
          "x-forwarded-host": "attacker.example",
          "x-forwarded-proto": "http",
        },
      }),
    );
    const body = (await res.json()) as { servers?: Array<{ url: string }> };
    assert.equal(body.servers?.[0]?.url, "https://paper.local");
  } finally {
    if (prevTrust === undefined) delete process.env.TOWNREPORTER_TRUST_PROXY;
    else process.env.TOWNREPORTER_TRUST_PROXY = prevTrust;
    if (prevSite === undefined) delete process.env.PUBLIC_SITE_URL;
    else process.env.PUBLIC_SITE_URL = prevSite;
    if (prevAuth === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = prevAuth;
  }
});

test("publicHealthHandler returns 503 degraded when database is unavailable", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "-e",
      `import('./src/lib/agent-ready.server.ts').then(async (m) => {
        const res = await m.publicHealthHandler(new Request('https://paper.local/health'));
        const body = await res.json();
        console.log(JSON.stringify({ status: res.status, body }));
      });`,
    ],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: "postgres://invalid:invalid@127.0.0.1:1/nonexistent" },
      encoding: "utf8",
    },
  );
  const parsed = JSON.parse(out.trim()) as {
    status: number;
    body: { ok: boolean; status: string; db_reachable: boolean };
  };
  assert.equal(parsed.status, 503);
  assert.equal(parsed.body.ok, false);
  assert.equal(parsed.body.status, "degraded");
  assert.equal(parsed.body.db_reachable, false);
  assert.equal("schema_current" in parsed.body, false);
});

test("Publish Desk auth remains cookie-session human-only and robots.txt allows public routes first", () => {
  const root = process.cwd();
  const authMiddleware = readFileSync(join(root, "src/lib/auth/middleware.ts"), "utf8");
  const robotsRoute = readFileSync(join(root, "src/routes/robots[.]txt.ts"), "utf8");
  assert.match(authMiddleware, /assertSameSiteRequest/);
  assert.match(authMiddleware, /requireUserId/);
  assert.doesNotMatch(authMiddleware, /Authorization.*Bearer/i);
  assert.ok(
    robotsRoute.indexOf("Allow: /api/public/") < robotsRoute.indexOf("Disallow: /api/"),
    "Allow: /api/public/ must precede Disallow: /api/",
  );
  assert.ok(robotsRoute.includes("Allow: /health"));
  assert.match(robotsRoute, /Content-Signal:/);
  assert.match(robotsRoute, /resolveSiteOrigin/);
});
