/**
 * `create table if not exists` is not atomic against a concurrent creator.
 * PostgreSQL can reject the loser with 23505, 42P07, or 42710; the helper
 * owns that retry, and unrelated SQLSTATEs must still fail immediately.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEnsureStateTable, type Sql } from "./db.ts";

function fakeSql(error: Error, failures = 1) {
  let calls = 0;
  const sql = (async () => {
    throw new Error("createEnsureStateTable should use sql.query()");
  }) as unknown as Sql;
  sql.query = async <T = Record<string, unknown>>(): Promise<T[]> => {
    calls += 1;
    if (calls <= failures) throw error;
    return [];
  };
  return { sql, calls: () => calls };
}

describe("createEnsureStateTable", () => {
  it("retries duplicate_object (42710) after a concurrent creator wins", async () => {
    const conflict = Object.assign(new Error('type "_schema_ensure_state" already exists'), { code: "42710" });
    const { sql, calls } = fakeSql(conflict);
    await createEnsureStateTable(sql);
    assert.equal(calls(), 2, "a 42710 from a concurrent creator must be retried");
  });

  it("does not retry an unrelated SQLSTATE", async () => {
    const failure = Object.assign(new Error("unrelated database failure"), { code: "XX000" });
    const { sql, calls } = fakeSql(failure);
    await assert.rejects(createEnsureStateTable(sql), (error) => error === failure);
    assert.equal(calls(), 1, "XX000 must fail on the first attempt");
  });
});
