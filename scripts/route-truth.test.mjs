import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildPublicOpenApi } from "../src/lib/agent-policy.ts";

const ROOT = process.cwd();

function extractRegisteredRoutesFromRouteTree(source) {
  const routes = new Set();
  for (const match of source.matchAll(/fullPath:\s*'([^']+)'/g)) {
    routes.add(match[1]);
  }
  return routes;
}

function matchesRouteTree(route, registered) {
  if (registered.has(route)) return true;
  // Normalize OpenAPI params to TanStack splat/param routes.
  if (route.startsWith("/api/public/v1/")) return registered.has("/api/public/v1/$");
  if (route.startsWith("/api/registry/v1/")) return registered.has("/api/registry/v1/$");
  return false;
}

function extractBacktickedRoutes(markdown) {
  return [...markdown.matchAll(/`(\/[A-Za-z0-9_./{}-]+)`/g)].map((m) => m[1]);
}

test("Route-Truth: routeTree.gen.ts covers OpenAPI, llms.txt, manual.md, README.md, and manifest", () => {
  const routeTree = readFileSync(join(ROOT, "src/routeTree.gen.ts"), "utf8");
  const registered = extractRegisteredRoutesFromRouteTree(routeTree);
  assert.ok(registered.size > 0, "Failed to parse routes from src/routeTree.gen.ts");

  const docsLlms = readFileSync(join(ROOT, "docs/llms.txt"), "utf8");
  const serverLlms = readFileSync(join(ROOT, "src/lib/agent-ready.server.ts"), "utf8");
  const manual = readFileSync(join(ROOT, "docs/manual.md"), "utf8");
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const manifest = JSON.parse(readFileSync(join(ROOT, "install-manifest.json"), "utf8"));
  const openApiPaths = Object.keys(buildPublicOpenApi("0.9.1").paths);

  const routes = new Set([
    ...extractBacktickedRoutes(docsLlms),
    ...extractBacktickedRoutes(serverLlms),
    ...openApiPaths,
    ...manifest.health_endpoints,
    manifest.public_endpoints.robots_txt,
    manifest.public_endpoints.llms_txt,
    manifest.public_endpoints.openapi_public,
  ]);

  // Also ensure key Agent-Ready routes cited in README and manual exist in routeTree.
  for (const docText of [readme, manual]) {
    for (const r of extractBacktickedRoutes(docText)) {
      if (
        r.startsWith("/health") ||
        r.startsWith("/api/health") ||
        r.startsWith("/api/public/") ||
        r.startsWith("/api/registry/v1/")
      ) {
        routes.add(r);
      }
    }
  }

  for (const route of routes) {
    assert.ok(
      matchesRouteTree(route, registered),
      `Documented route missing from src/routeTree.gen.ts: ${route}`,
    );
  }
});

test("Manifest-vs-Tag Truth: install-manifest.json matches package.json version 0.9.1", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(ROOT, "install-manifest.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.agent_readiness_level, 0);
  assert.equal(manifest.unreleased_main_level, 2);
  assert.equal(manifest.platforms[0].install_kind, "source");
  assert.deepEqual(manifest.health_endpoints, ["/health", "/api/health"]);
});
