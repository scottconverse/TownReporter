import assert from "node:assert/strict";
import test from "node:test";
import { exportByFunctionName } from "./lib/built-db.mjs";

test("the built database client is found by name, whatever letter the bundler gave it", () => {
  function getSql() {}
  function getPglite() {}
  assert.equal(exportByFunctionName({ s: getPglite, c: getSql }, "getSql"), getSql);
  assert.equal(exportByFunctionName({ s: getSql, c: getPglite }, "getSql"), getSql);
  assert.throws(() => exportByFunctionName({ s: getPglite }, "getSql"), /no exported function named getSql/);
});
