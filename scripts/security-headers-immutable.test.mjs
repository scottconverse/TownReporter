import test from "node:test";
import assert from "node:assert/strict";
import securityHeadersMiddleware from "../server/middleware/security-headers.ts";

/**
 * LV-1: the header middleware must never throw "TypeError: immutable".
 *
 * `Response.redirect()` and a response returned from `fetch` carry headers the
 * browser platform will not let anyone mutate. The middleware set its headers
 * directly on whatever Response it was handed, so any route that returned one
 * of those answered 500 instead of the page (15 of them in app.err.log).
 *
 * The first test is the route that actually broke. The second proves the
 * ordinary mutable path is unchanged, including the never-overwrite rule.
 */

function headerEvent(path = "/desk") {
  return {
    url: new URL(`http://paper.test${path}`),
    req: { method: "GET", headers: new Headers() },
  };
}

test("an immutable response is rebuilt with the security headers instead of throwing", async () => {
  const redirect = Response.redirect("http://example.test/", 302);

  // The premise: this response's headers really are immutable, so the old
  // middleware would throw on the very first set below.
  assert.throws(() => redirect.headers.set("X-Premise", "1"), /immutable/i);

  const out = await securityHeadersMiddleware(headerEvent("/desk"), async () => redirect);

  assert.ok(out instanceof Response, "the middleware must still return a Response");
  assert.equal(out.status, 302, "the redirect status must survive");
  assert.equal(out.headers.get("location"), "http://example.test/", "Location must survive");
  assert.equal(out.headers.get("x-frame-options"), "DENY");
  assert.equal(out.headers.get("x-content-type-options"), "nosniff");
  assert.equal(out.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.match(out.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
});

test("a mutable document response is passed through with its own headers kept", async () => {
  const res = new Response("<html></html>", {
    status: 200,
    headers: { "content-type": "text/html", "X-Frame-Options": "SAMEORIGIN" },
  });

  const out = await securityHeadersMiddleware(headerEvent("/desk"), async () => res);

  assert.equal(out, res, "a mutable Response must be the same object, as before");
  assert.equal(out.headers.get("x-frame-options"), "SAMEORIGIN", "never overwrite a route's own value");
  assert.equal(out.headers.get("x-content-type-options"), "nosniff");
  assert.equal(out.headers.get("cache-control"), "private, no-store");
});

test("the public paper revalidates and the desk is never stored", async () => {
  const html = () => new Response("<html></html>", { headers: { "content-type": "text/html" } });

  const paper = await securityHeadersMiddleware(headerEvent("/articles/one"), async () => html());
  assert.equal(paper.headers.get("cache-control"), "no-cache");

  const desk = await securityHeadersMiddleware(headerEvent("/desk/ops"), async () => html());
  assert.equal(desk.headers.get("cache-control"), "private, no-store");

  const feed = await securityHeadersMiddleware(headerEvent("/"), async () =>
    new Response("{}", { headers: { "content-type": "application/json" } }),
  );
  assert.equal(feed.headers.get("cache-control"), null, "a non-document gets no cache rule");
});
