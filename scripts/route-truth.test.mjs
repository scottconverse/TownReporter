import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const ROOT = process.cwd();

const KNOWN_ROUTE_FILES = {
  "/api/health": "src/routes/api/health.ts",
  "/robots.txt": "src/routes/robots[.]txt.ts",
  "/sitemap.xml": "src/routes/sitemap[.]xml.ts",
  "/llms.txt": "src/routes/llms[.]txt.ts",
  "/feed": "src/routes/feed.ts",
  "/api/public/openapi.json": "src/routes/api/public/openapi[.]json.ts",
  "/api/public/v1/articles": "src/routes/api/public/v1/$.ts",
  "/api/public/v1/articles/{slug}": "src/routes/api/public/v1/$.ts",
  "/api/registry/v1/services": "src/routes/api/registry.v1.$.ts",
  "/api/registry/v1/services/{id}": "src/routes/api/registry.v1.$.ts",
  "/api/registry/v1/categories": "src/routes/api/registry.v1.$.ts",
  "/desk": "src/routes/desk.tsx",
};

function extractBacktickedRoutes(markdown) {
  return [...markdown.matchAll(/`(\/[A-Za-z0-9_./{}-]+)`/g)].map((m) => m[1]);
}

test("Route-Truth: static docs/llms.txt and runtime llms.txt reference existing routes", () => {
  const docsLlms = readFileSync(join(ROOT, "docs/llms.txt"), "utf8");
  const serverLlms = readFileSync(join(ROOT, "src/lib/agent-ready.server.ts"), "utf8");
  const manifest = JSON.parse(readFileSync(join(ROOT, "install-manifest.json"), "utf8"));

  const routes = new Set([
    ...extractBacktickedRoutes(docsLlms),
    ...extractBacktickedRoutes(serverLlms),
    ...manifest.health_endpoints,
    manifest.public_endpoints.robots_txt,
    manifest.public_endpoints.llms_txt,
    manifest.public_endpoints.openapi_public,
  ]);

  for (const route of routes) {
    const file = KNOWN_ROUTE_FILES[route];
    assert.ok(file, `Documented route missing from route-truth map: ${route}`);
    assert.ok(existsSync(join(ROOT, file)), `Route file missing on disk for ${route}: ${file}`);
  }
});

test("Manifest-vs-Tag Truth: install-manifest.json matches package.json version 0.9.1", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(ROOT, "install-manifest.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.agent_readiness_level, 1);
  assert.equal(manifest.unreleased_main_level, 2);
});
