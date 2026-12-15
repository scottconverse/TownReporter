// guards: the Control page's last-scan row describes the newspaper's main
// daily pass, not the optional lighter midday pass that can run later the
// same local day (scan-slot2b).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';

// Requiring last-scan.cjs must export its SQL without running the CLI's main().
// Probe it in a child so a missing export/guard cannot call process.exit(0) and
// let this test file appear to pass without testing anything.
const lastScanPath = fileURLToPath(new URL('../ops/control/last-scan.cjs', import.meta.url));
const probe = spawnSync(
  process.execPath,
  [
    '-e',
    `const m=require(${JSON.stringify(lastScanPath)}); if (typeof m.LAST_SCAN_SQL !== 'string') { process.stderr.write('LAST_SCAN_SQL export missing'); process.exit(2); } process.stdout.write(m.LAST_SCAN_SQL);`,
  ],
  {encoding: 'utf8'},
);
assert.equal(probe.status, 0, probe.stderr || probe.stdout);
const LAST_SCAN_SQL = probe.stdout;
assert.match(LAST_SCAN_SQL, /policy_snapshot::text/, 'last-scan SQL must exclude the midday slot');

test('the Control page last-scan query skips a newer midday scan', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table scan_runs (
        id serial primary key, started_at timestamptz, finished_at timestamptz,
        sources_fetched integer, leads_created integer, sources_analyzed integer,
        model_batches_failed integer, summary text, error text,
        execution_origin text, model_snapshot text, policy_snapshot text
      );
      insert into scan_runs (started_at, finished_at, sources_fetched, leads_created, policy_snapshot) values
        ('2026-12-04T13:00:00Z','2026-12-04T14:30:00Z',350,12,'{"revision":1}'),
        ('2026-12-04T19:00:00Z','2026-12-04T19:15:00Z',40,1,'{"daily":true,"slot":"midday","revision":1}');
    `);
    const midday = await db.query(LAST_SCAN_SQL);
    assert.equal(midday.rows.length, 1);
    assert.equal(midday.rows[0].id, 1, 'the main daily run is the last scan, not the newer midday pass');
    assert.equal(midday.rows[0].sources_fetched, 350);

    // A manual run (no policy snapshot) is still "the last scan": the filter
    // removes only the midday slot, not the ordinary newest-run reader.
    await db.exec(`
      insert into scan_runs (started_at, finished_at, sources_fetched, leads_created, policy_snapshot) values
        ('2026-12-04T20:00:00Z','2026-12-04T20:10:00Z',5,1,null);
    `);
    const manual = await db.query(LAST_SCAN_SQL);
    assert.equal(manual.rows.length, 1);
    assert.equal(manual.rows[0].id, 3, 'a manual scan with no snapshot is still eligible');
  } finally {
    await db.close();
  }
});
