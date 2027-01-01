# Staging: run the new build against real data

Before every promote, the new build gets run against a copy of REAL production
data and the changed screens get walked by a human. `ops\stage.ps1` in this
checkout is the one command that does that.

It never touches the live paper. It only ever restores into `townreporter_dev`
on `127.0.0.1:45433`, builds this checkout, and serves it on a local port
(default 3100). It refuses `-Port 3000` outright and asserts the target
database name before it drops anything. It cannot reach `townreporter` (the
live database) or port 3000 (the live paper) even by mistake in its own
argument list.

## Where staging sits: Dev, Test and production

A change passes through three places, in this order, and only then through
`ops\promote.ps1` (see [SELF-HOSTING.md](../SELF-HOSTING.md#updating-this-installation)):

| Tier | Port and database | What it is for |
| ---- | ----------------- | -------------- |
| **Dev** (this page) | 3100, `townreporter_dev` on Postgres 45433, restored from the newest backup by `ops\stage.ps1` | Walk the changed screens against a copy of real data. Never port 3000, never the live database. |
| **Test** | 3400, `townreporter_test_<yyyyMMdd_HHmmss>` on Postgres 40123, role `tr_test_admin` | A fuller throwaway server: complete walks including **Publish** all the way to the public page, and the [nightly proof](nightly-proof.md). `scripts/nightly-proof-config.mjs` accepts only this shape. The scripts in this repository do not create the Test server (unverified how it is built). |
| **Production** | 3000 behind the tunnel, `townreporter` on Postgres 5433 | The paper readers see. Nothing is built, migrated or tested here while it serves. |

The Windows package has none of these tiers; it is one local installation.

## The command

```
cd C:\Users\scott\Desktop\Code\townreporter-dev
powershell -ExecutionPolicy Bypass -File ops\stage.ps1
```

That:

1. Refuses if this checkout has uncommitted tracked changes (pass `-AllowDirty`
   to override).
2. Picks the newest backup in `..\townreporter-backups` or the offsite folder
   (`BACKUP_OFFSITE_DIR`, default `D:\TownReporter-backups`; the live
   paper uses `C:\TownReporter-backups`), or the one named by `-Backup <path>`; prints its
   name, size and folder, and refuses anything under 1 MB.
3. Terminates connections to `townreporter_dev`, drops and recreates it, and
   restores the dump into it with `psql`. Prints the story count so you can see
   real data landed.
4. Upserts a staging owner sign-in into `townreporter_dev` via
   `scripts\stage-editor.mjs` (skip with `-StageEditor:$false`). See
   "Signing in on staging" below.
5. Runs `npm run build` (skip with `-NoBuild` to reuse the existing `.output`).
   The build's own `db:migrate` step runs against `townreporter_dev` here --
   this is the point: any migration meets real production data in staging
   first, never for the first time on the live paper. Prints which migrations
   were applied.
6. Starts the built server on `-Port` (default 3100), verifies `/` answers 200,
   the page's own entry script asset serves 200, and the served version asset
   names the version in `package.json`. Records the server's PID to
   `ops\.stage.pid`.

When it finishes it prints:

```
STAGING UP: http://127.0.0.1:3100/desk -- walk the changed screens, then run ops\stage.ps1 -Stop
staging sign-in:  staging@townreporter.test / staging-walk-2026
(exists only in townreporter_dev -- gone on the next restore; see docs\staging.md)
```

## Signing in on staging

The backup restored into `townreporter_dev` is a copy of REAL production
data, and that includes the real owner's account -- but not their password,
which nobody except the operator knows. Without a second account, nobody
else can open the staged desk at all.

`ops\stage.ps1` fixes that automatically (unless run with
`-StageEditor:$false`): right after the restore, it runs
`node scripts\stage-editor.mjs` against `townreporter_dev`, which upserts a
second, disposable owner account:

```
email:    staging@townreporter.test
password: staging-walk-2026
```

By default, that account becomes newsroom 1's `owner`, giving access to
owner-only screens and controls, including Writing models sign-in, Paper
setup, and Invite an editor. In **one transaction**, the restored owner row
becomes `editor` before staging becomes `owner`, respecting the unique
partial index that permits only one owner per newsroom. A failure rolls
back both the role transfer and the account changes. Other newsrooms are
untouched.

Pass `-StageOwner:$false` to `ops\stage.ps1` to keep the previous behavior:
staging is an `editor`, and other membership roles are left alone. After a
fresh restore, this keeps the real owner as owner. It does not transfer
ownership back if staging already took it on a previous run. Pass
`-StageEditor:$false` to skip the staging account step entirely.

**These credentials exist ONLY inside `townreporter_dev`.** They are written
directly into that database's own `user` / `account` / `newsroom_members`
tables -- there is no copy anywhere else, not in this repo, not in
production. The next time `ops\stage.ps1` restores a fresh backup, the whole
database (including this account) is dropped and recreated from that backup,
so the staging sign-in is gone until the script's staging-account step runs
again, which it does by default on every restore.

You can also (re-)run only the account step against the existing staging copy,
without restoring data or rebuilding/restarting the server:

```
$env:DATABASE_URL = "postgres://postgres@127.0.0.1:45433/townreporter_dev"
node scripts\stage-editor.mjs
```

Append `--editor` to the Node command to assign staging the editor role instead.

It refuses to run against any database whose name is not exactly
`townreporter_dev`, including `townreporter`, the live paper's database.
The CLI rejects URL query overrides, and the writing function independently
checks the connected database's actual name before any writes. It is
idempotent: running it again updates the password in place, never creates a
duplicate account, and leaves exactly one owner in newsroom 1 (staging).

The focused behavior tests use a fresh UTF8 Postgres cluster under `%TEMP%`,
Scoop's `postgresql\current\bin` binaries, and only port 5550. They check
the live-database refusal using a fake config, ownership on two successive
runs, the editor opt-out, and transaction rollback. Run them from this checkout:

```powershell
$env:TOWNREPORTER_STAGE_OWNER_POSTGRES_TEST = '1'
try { node --test scripts\stage-editor.test.mjs }
finally { Remove-Item Env:TOWNREPORTER_STAGE_OWNER_POSTGRES_TEST }
```

## Walk the changed screens

"Walk the changed screens" means: open `http://127.0.0.1:3100/desk` (sign in --
this is a full copy of production, so your production account exists here
too), and click through every screen this change touches, the same way
`docs/manual.md` or a release walkthrough would. Not just the front page
answering 200 -- the actual editor flows: the queue, drafts, publishing,
sources, whatever the diff touches, with real articles, drafts and leads
in front of you instead of an empty database. If a screen depends on data
shape (a migration, a new column, a changed query), this is where that shows
up before it reaches the live paper.

## Other commands

```
powershell -ExecutionPolicy Bypass -File ops\stage.ps1 -Status
powershell -ExecutionPolicy Bypass -File ops\stage.ps1 -Stop
```

`-Status` reports whether staging is up, which version it is serving, and
which backup it was restored from (from `ops\.stage.json`).

`-Stop` tree-kills only the PID recorded in `ops\.stage.pid` -- never by image
name -- removes the pid file, removes the machine-wide pointer described below,
and confirms the port is free.

## After a reboot: the test copy comes back on its own

**After a reboot the watchdog brings back the test copy you last staged.**

It can, because staging writes down where it happened. When `ops\stage.ps1`
brings a copy up it also writes one small file, machine-wide, outside the
checkout:

```
%LOCALAPPDATA%\TownReporter\staged-copy.json
```

That file names the checkout it staged, the port it is on, the commit and
version it is running, the database it restored into, and when. `ops\stage.ps1
-Stop` removes it -- no copy, no pointer.

This matters because the copy on 3100 is never staged from the live checkout
(the rule is that a build never happens in production), while the watchdog and
the Control page always run from the live checkout. So they cannot find the
copy by looking at home. Instead:

- `ops\start-stage.ps1` with no arguments starts the copy the pointer names,
  and so does the **Start the test copy** button on the Control page.
- The watchdog, which already runs every five minutes, does the same when 3100
  is not answering and the paper on 3000 is healthy. It runs the
  already-staged build only: it never restores a backup, so test data is not
  wiped by a reboot.

The pointer is not trusted on sight -- it is a text file anyone can edit, and a
server gets started from it. Before anything is started the path must be an
absolute path under `C:\Users\scott\Desktop\Code\`, a TownReporter checkout, not
the live checkout itself when that checkout is the paper on 3000, and it must
have an `ops\.stage.json` that agrees with the pointer on port and commit and a
`.output\server\index.mjs` build of its own. A pointer that fails any of those
starts nothing and says the plain reason once. No pointer at all is silence --
the ordinary state of a machine that has never staged anything.

## What it never does

- Never touches port 3000 or the `townreporter` database. Those are the live
  paper; `ops\stage.ps1` only ever knows about `townreporter_dev` and
  whatever `-Port` you give it (never 3000).
- Never commits, pushes, or tags anything.
- Never stops a process by image name -- only the specific PID it started,
  recorded in `ops\.stage.pid`.
