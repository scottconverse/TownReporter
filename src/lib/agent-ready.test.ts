import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  SlidingRateLimiter,
  buildPublicOpenApi,
  envFlag,
  publicRateLimitPerMinute,
  renderContentSignal,
} from "./agent-policy.ts";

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

test("SlidingRateLimiter enforces per-key window and returns Retry-After", () => {
  const limiter = new SlidingRateLimiter(2);
  assert.equal(limiter.check("127.0.0.1", 1000), null);
  assert.equal(limiter.check("127.0.0.1", 2000), null);
  const retry = limiter.check("127.0.0.1", 3000);
  assert.ok(retry !== null && retry >= 1 && retry <= 60);
  // Another key is unaffected.
  assert.equal(limiter.check("127.0.0.2", 3000), null);
  // Window expiry resets allowance.
  assert.equal(limiter.check("127.0.0.1", 62000), null);
});

test("buildPublicOpenApi exposes only public/health routes and zero desk/publish/auth routes", () => {
  const spec = buildPublicOpenApi("0.9.1", "https://paper.example");
  const paths = Object.keys((spec.paths ?? {}) as Record<string, unknown>);
  assert.ok(paths.includes("/api/health"));
  assert.ok(paths.includes("/api/public/v1/articles"));
  assert.ok(paths.includes("/api/public/v1/articles/{slug}"));
  assert.ok(paths.includes("/api/registry/v1/services"));
  assert.ok(paths.includes("/feed"));
  for (const p of paths) {
    assert.ok(!p.startsWith("/desk"), `desk route leaked: ${p}`);
    assert.ok(!p.startsWith("/api/auth"), `auth route leaked: ${p}`);
    assert.ok(!p.startsWith("/api/cron"), `cron route leaked: ${p}`);
    assert.ok(!p.includes("publish"), `publish route leaked: ${p}`);
  }
});

test("Publish Desk auth remains cookie-session human-only (no Bearer acceptance)", () => {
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
  assert.match(robotsRoute, /Content-Signal:/);
});
