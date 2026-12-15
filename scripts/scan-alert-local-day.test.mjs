// guards: a UTC clock must not raise a missing-scan alarm before the paper's Mountain deadline.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('daily scan alerts compare the paper local clock and day at midnight and daylight saving boundaries',()=>{
 const script=`. ./ops/lib-alert.ps1
 $results = foreach ($day in @('2026-10-09','2026-11-01','2026-03-08')) {
  $state=@{Ok=$true;Scheduled=$true;LocalDay=$day;LocalClock='02:30';LocalTime='06:00';LastDay=([datetime]$day).AddDays(-1).ToString('yyyy-MM-dd');LastStatus='finished'}
  $early=Test-TownReporterScanAlert -State $state -Now ([datetime]"$day 08:30")
  $state.LocalClock='08:30'
  $late=Test-TownReporterScanAlert -State $state -Now ([datetime]"$day 14:30")
  @{early=$early.Due;late=$late.Active}
 }; ConvertTo-Json -Compress -InputObject @($results)`;
 const rows=JSON.parse(execFileSync('pwsh',['-NoProfile','-Command',script],{encoding:'utf8'}));assert.equal(rows.length,3);for(const row of rows)assert.deepEqual(row,{early:false,late:true});
});

// The live defect: paper_settings.timezone was empty, so the alert fell back to
// UTC while the scheduler fell back to PAPER.timezone (America/Denver). At
// 01:00 Mountain / 08:00 UTC the alert said today's scan was late, though the
// 06:00 Mountain scan had not even been due yet.
//
// This reads the real SELECT out of ops/lib-alert.ps1 and runs it on PGlite, so
// the zone rule under test is the shipped one, not a copy. It then feeds that
// row to the real Test-TownReporterScanAlert in PowerShell.
function scanStateSql(fixedInstant) {
  const source = readFileSync('ops/lib-alert.ps1', 'utf8');
  const match = source.match(/\$sql = @'\r?\n([\s\S]*?)\r?\n'@/);
  assert.ok(match, 'the scan-state SQL was not found in ops/lib-alert.ps1');
  const zoned = `timestamptz '${fixedInstant}'`;
  return match[1].replace(/\bnow\(\)/g, zoned);
}

async function readScanState({timezone, instant, lastStarted, lastFinished, localTime = '06:00', extraRuns = []}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create table paper_settings (newsroom_id integer primary key, timezone text);
      create table daily_scan_policies (newsroom_id integer primary key, enabled boolean, paused boolean, local_time text);
      create table scan_runs (id serial primary key, started_at timestamptz, finished_at timestamptz, error text, policy_snapshot text);
      insert into paper_settings values (1, ${timezone === null ? 'null' : `'${timezone}'`});
      insert into daily_scan_policies values (1, true, false, '${localTime}');
      insert into scan_runs (started_at, finished_at, error) values
        ('${lastStarted}', ${lastFinished ? `'${lastFinished}'` : 'null'}, null);
      ${extraRuns
        .map(
          (run) =>
            `insert into scan_runs (started_at, finished_at, error, policy_snapshot) values ('${run.startedAt}', ${
              run.finishedAt ? `'${run.finishedAt}'` : 'null'
            }, ${run.error ? `'${run.error}'` : 'null'}, ${
              run.policySnapshot ? `'${String(run.policySnapshot).replace(/'/g, "''")}'` : 'null'
            });`,
        )
        .join('\n      ')}
    `);
    const {rows} = await db.query(scanStateSql(instant));
    const [zone, localDay, localClock, scheduled, scheduledTime, lastId, lastDay, lastStatus, lastError] =
      String(rows[0][Object.keys(rows[0])[0]]).split('|');
    return {zone, localDay, localClock, scheduled: scheduled === '1', localTime: scheduledTime, lastId, lastDay, lastStatus, lastError};
  } finally {
    await db.close();
  }
}

function scanAlert(state) {
  const script = `. ./ops/lib-alert.ps1
 $state = ConvertFrom-Json '${JSON.stringify(state).replace(/'/g, "''")}'
 $r = Test-TownReporterScanAlert -State $state
 ConvertTo-Json -Compress -InputObject @{Active=$r.Active;Due=$r.Due;Detail=$r.Detail}`;
  return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', script], {encoding: 'utf8'}));
}

for (const timezone of ['', '   ', null]) {
  test(`an empty paper_settings.timezone falls back to the scheduler's zone, not UTC (${JSON.stringify(timezone)})`, async () => {
    // 2026-12-04T08:00:00Z is 01:00 in Mountain time (MST).
    const state = await readScanState({
      timezone,
      instant: '2026-12-04T08:00:00Z',
      lastStarted: '2026-12-03T13:00:00Z',
      lastFinished: '2026-12-03T13:30:00Z',
    });
    assert.equal(state.zone, 'America/Denver');
    assert.equal(state.localDay, '2026-12-04');
    assert.equal(state.localClock, '01:00');
    assert.equal(state.lastStatus, 'finished');
    assert.equal(state.lastDay, '2026-12-03');

    // 01:00 is before the 08:00 deadline, so nothing is due and no alert fires.
    const alert = scanAlert({
      Ok: true,
      Scheduled: state.scheduled,
      LocalDay: state.localDay,
      LocalClock: state.localClock,
      LocalTime: state.localTime,
      LastId: state.lastId,
      LastDay: state.lastDay,
      LastStatus: state.lastStatus,
      LastError: state.lastError,
    });
    assert.equal(alert.Due, false);
    assert.equal(alert.Active, null);
  });
}

test('at 08:00 Mountain with no scan today the alert fires', async () => {
  // 2026-12-04T15:00:00Z is 08:00 in Mountain time (MST). The alert is never
  // due before 08:00 local (the later of 08:00 and thirty minutes after the
  // configured scan time), so 08:00 is the earliest it can fire.
  const state = await readScanState({
    timezone: '',
    instant: '2026-12-04T15:00:00Z',
    lastStarted: '2026-12-03T13:00:00Z',
    lastFinished: '2026-12-03T13:30:00Z',
    localTime: '06:00',
  });
  assert.equal(state.zone, 'America/Denver');
  assert.equal(state.localClock, '08:00');

  const alert = scanAlert({
    Ok: true,
    Scheduled: state.scheduled,
    LocalDay: state.localDay,
    LocalClock: state.localClock,
    LocalTime: state.localTime,
    LastId: state.lastId,
    LastDay: state.lastDay,
    LastStatus: state.lastStatus,
    LastError: state.lastError,
  });
  assert.equal(alert.Due, true);
  assert.equal(alert.Active, true);
  assert.match(alert.Detail, /finished on 2026-12-03/);
});

test('a newer midday scan does not replace the main scan in the scan alert state', async () => {
  // The watchdog reads the newest scan_runs row. The optional midday pass runs
  // later the same local day and must not hide the main pass's status or day.
  const state = await readScanState({
    timezone: 'America/Denver',
    instant: '2026-12-04T15:00:00Z',
    lastStarted: '2026-12-04T13:00:00Z', // 06:00 Mountain: the main scan
    lastFinished: '2026-12-04T14:30:00Z',
    extraRuns: [
      {
        startedAt: '2026-12-04T19:00:00Z', // 12:00 Mountain: the midday scan, newer id
        finishedAt: '2026-12-04T19:15:00Z',
        policySnapshot: '{"daily":true,"slot":"midday"}',
      },
    ],
  });
  assert.equal(state.lastId, '1');
  assert.equal(state.lastDay, '2026-12-04');
  assert.equal(state.lastStatus, 'finished');
});
