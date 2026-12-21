# TownReporter — cold-start handoff (2026-12-20)

Written for a new development team, human or AI, that has never seen this
project. It assumes no other tool, memory or chat history. Everything a new
team needs is in this file, in this repository, and in the private records
repository `scottconverse/townreporter-tooling`.

The owner is Scott Converse (GitHub `scottconverse`). He decides scope.

---

## 1. Where things stand

| Item | State |
|---|---|
| Live site | https://townreporter.org, version **0.8.8**, commit `98e2ffb78bbf9fefe7663877132de9728f98e9d0`, deployed 2026-12-20 about 7:26 PM Mountain |
| `main` | `81c16daf`. This is 0.8.8 plus one small fix (PR 488: the 20-second job clock no longer waits for the boot "reattach" drain). CI is green. **Not deployed.** |
| Release page | GitHub release `v0.8.8` (zip + `.json` + `.sha256`) |
| Product site | GitHub Pages `docs/index.html`, https://scottconverse.github.io/TownReporter/ |
| Open bugs | See section 9. None stops the paper. |

The owner's view after 8 weeks: the last team kept finding small things,
fixing them and breaking other things. **Do not expand scope.** Fix only what
the owner asks for. Ship each fix along the full release path (section 6).

---

## 2. The host machine

One Windows 11 PC runs the live paper, the Dev server and the Test server. It
is also the owner's own workstation, so keep heavy jobs (full test suites,
builds) short or run them on CI.

### Folders (keep all of these)

| Path | What it is |
|---|---|
| `C:\Users\scott\Desktop\Code\townreporter-web` | **The live app.** A git checkout of this repo on `main` at the live commit. Holds `.env` (secrets) and `ops\` (all run scripts). Do not edit files here by hand. Deploys update it. |
| `C:\Users\scott\scoop\persist\postgresql\data` | Live Postgres 18.6 data (port 5433, database `townreporter`). |
| `C:\TownReporter-backups` | Live backups. One `townreporter_YYYY-MM-DD_HHmm.sql` dump (about 6 GB). |
| `C:\Users\scott\Desktop\Code\townreporter-backups` | Backup scratch folder. Empty is normal. Do not delete the folder. |
| `C:\TownReporterData` | Small meeting-file folder (one old caption file). |
| `D:\TownReporter\meetings` | **Live meeting audio and transcripts (82 GB, 53,751 files).** D: is failing. See section 5. |
| `C:\Users\scott\Desktop\Code\townreporter-dev-run` | Dev server data (Postgres on 5548, app on 3100). |
| `C:\Users\scott\Desktop\Code\tr-dev-app` | Dev server app checkout (git worktree, detached at the commit under test). |
| `C:\Users\scott\Desktop\Code\townreporter-test` | Test server data and walk scripts (Postgres on 5547, app on 3400). |
| `C:\Users\scott\Desktop\Code\tr-test-app` | Test server app checkout. |
| `C:\Users\scott\Desktop\Code\townreporter-deepseek-oversight` | Release tools. It is its own private repo, `scottconverse/townreporter-deepseek-oversight`, shared with other projects. Holds `tools\dev-server.ps1`, `tools\test-server.ps1`, `tools\fast-pg.ps1`, `gates\` (deploy gate files), `deploy-kit\`, `briefs\`. |
| `C:\Users\scott\Desktop\Code\tr-fasttest-pg` | Fast throwaway Postgres for tests (port 5549), run by `tools\fast-pg.ps1`. |
| `C:\dev\TownReporter\` | Deploy staging root. The elevated helper only runs scripts under `C:\dev\`. Each deploy gets its own subfolder. Two files in `deploy-dec20-98e2ffb7\` stay until the live app restarts, because the app holds them open. |
| Findings list | The bug and decision log is `goals/TownReporter-OPEN-FINDINGS.md` in the private repo `scottconverse/townreporter-tooling`. It is no longer on this PC. Keep it up to date there. |

### Ports and processes

| Port | What |
|---|---|
| 3000 | Live app (Node 24, `node .output/server/index.mjs` via `ops\start-townreporter.ps1`) |
| 5433 | Live Postgres |
| 3100 / 5548 | Dev app / Dev Postgres |
| 3400 / 5547 | Test app / Test Postgres |
| 11434 | Ollama (local AI models used by the app) |

The public site reaches port 3000 through a tunnel (`TOWNREPORTER_TUNNEL=1`,
`ops\run-tunnel.ps1`). Tailscale runs as a Windows service.

Never stop a process by name (for example "kill all node"). The live app, Dev
and Test are all `node.exe` and `postgres.exe`. Stop only by the PID that the
owning script recorded, or with the scripts below.

### Scheduled tasks (Windows Task Scheduler)

| Task | Runs | Job |
|---|---|---|
| `TownReporter` | at boot and logon | `ops\start-townreporter.ps1` starts Postgres and the app |
| `TownReporter Tunnel` | at boot and logon | `ops\run-tunnel.ps1` |
| `TownReporter Watchdog` | every 5 min | `ops\watchdog.ps1`: health check, restart if down, nightly backup |
| `TownReporter Monitors` | every 5 min | `ops\cron-tick.ps1`: calls the app's scheduled jobs (scans, roundups) |
| `TownReporter Nightly Proof` | disabled | old nightly check |

The old tasks `TownReporter backup to 5070 Ti` and `TownReporter PG 128MB Nov21` were deleted on 2026-12-20.

All four live tasks run as user `scott` with logon type S4U (no window).

### The `.env` file

`C:\Users\scott\Desktop\Code\townreporter-web\.env`. Never print it, commit it
or copy it into a repo. Setting names (values not listed here):

`DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, BETTER_AUTH_TRUSTED_ORIGINS,
NEWSROOM_SETUP_TOKEN, CRON_SECRET, PORT=3000, HOST=127.0.0.1,
TOWNREPORTER_LEGACY_OPS, TOWNREPORTER_LEGACY_ROOT, TOWNREPORTER_PG_BIN,
TOWNREPORTER_PG_DATA, TOWNREPORTER_VOICE_FILE, VITE_TOWNREPORTER_EDITOR_EMAIL,
TOWNREPORTER_TUNNEL, REDLIB_INSTALL_ROOT, ALERT_NTFY_TOPIC, TEXTFLOWKIT_CLI_PATH,
TEXTFLOWKIT_MODEL, TOWNREPORTER_PYTHON, BACKUP_OFFSITE_DIR, TOWNREPORTER_QWEN_BASE_URL,
TOWNREPORTER_QWEN_MODEL, PROMOTE_GATE_DIR`

`.env.example` in this repo documents each one.

---

## 3. Daily running

The paper runs itself. Nobody needs to do anything daily.

Check health (read-only):

```powershell
powershell -NoProfile -File C:\Users\scott\Desktop\Code\townreporter-web\ops\status.ps1
```

Owner control panel: `ops\TownReporter Control.cmd` (Control page with
"Back up now", restart, status).

Restart the app only through `ops\restart-app.ps1` or `ops\request-restart.ps1`.
The watchdog restarts it by itself if it stops answering.

Logs live in `C:\Users\scott\Desktop\Code\townreporter-web\logs\` (for example `app.err.log`) and are rotated by
`ops\rotate-logs.ps1`.

Read-only database access for checks:

```powershell
C:\Users\scott\scoop\apps\postgresql\18.6-1\bin\psql.exe -h 127.0.0.1 -p 5433 -U postgres -d townreporter
```

Write to the live database only when the owner orders it.

---

## 4. Backups (owner's rule, 2026-12-20)

Owner's words: "the backup gets saved to the same drive that the town reporter
server is on, and it'll only save one copy of it. And if we lose it all, we
lose it all."

What is set now:
- The live `.env` has `BACKUP_OFFSITE_DIR=C:\TownReporter-backups`. This is a
  setting, not code. A person who installs TownReporter picks this folder.
- A backup is made by every deploy (`ops\promote.ps1`), by the watchdog's
  nightly run, and by the Control page's "Back up now" (`ops\backup.ps1`).
- One backup exists: `C:\TownReporter-backups\townreporter_2026-12-20_2011.sql`.
- The current code (`ops\lib-backup.ps1`) keeps the newest backup of each of
  the 3 newest days in that folder. So up to 3 files can build up. The owner
  said not to add code for this, so the rule is "one copy" in spirit and up to
  3 in practice. Do not change this without the owner.
- A deploy also keeps up to 3 "pre-rollout" database copies inside the live
  Postgres (`townreporter_prerollout_<stamp>`). These make a database undo
  possible: `ops\promote.ps1 -RollbackDatabase <name>`.
- 8 older dumps are on the second PC `blackwell-5070ti` in
  `~\TownReporter-backups`. Its copy task was deleted. Nothing reads them.

---

## 5. Drive D: is failing — the one open risk

The owner will remove drive D:. The live paper still uses D: for one thing:

- Meeting audio and transcripts. The in-app setting **Meeting capture
  settings → storage folder** (database table `meeting_capture_settings`,
  newsroom 1) is `D:\TownReporter\meetings`. New meeting audio was still being
  written there on 2026-12-20. The database stores full paths to these files
  (about 1,300 rows in `meeting_audio_captures`, `meeting_transcript_artifacts`,
  `meeting_audio_artifact_inventory`, `meeting_capture_records`,
  `meeting_artifact_storage_findings`).

Nothing else uses D: now. Old TownReporter backups and temp files on D: were
cleared on 2026-12-20 (see section 10).

Before D: is removed, someone must, with the owner's OK:
1. Copy `D:\TownReporter\meetings` to a folder on C: (about 82 GB; check free space first).
2. Change the storage folder on the Meeting capture settings page.
3. Rewrite the stored paths in the tables above to the new folder.
4. Check a few old meetings still play and show transcripts.

If this is not done, the paper keeps running, but old meeting audio and
transcripts stop opening, and new meeting capture fails until the setting is
changed.

---

## 6. How to ship a change (the release path — never skip a step)

1. **Branch + pull request.** All code goes on a branch and a PR. Nothing is
   edited on `main` by hand.
2. **CI** must pass on the PR. CI is GitHub Actions (`.github/workflows/ci.yml`,
   plus "Windows packaged installation"). Docs-only commits use `[skip ci]`.
3. **Merge** by fast-forward: `git push origin HEAD:main` from the PR branch
   after it is rebased on `main`. Wait for `main` CI to be green.
4. **Dev server** (port 3100): load the new commit and try the change.
   ```powershell
   powershell -NoProfile -File C:\Users\scott\Desktop\Code\townreporter-deepseek-oversight\tools\dev-server.ps1 refresh -Commit <full sha>
   ```
   Commands: `start | stop | status | refresh`. Refresh copies the newest
   backup from `C:\TownReporter-backups` into the Dev database.
5. **Test server** (port 3400): a throwaway copy of the live paper.
   ```powershell
   powershell -NoProfile -File C:\Users\scott\Desktop\Code\townreporter-deepseek-oversight\tools\test-server.ps1 refresh -Commit <full sha>
   ```
   Do the full walk with real clicks: open a draft, press **Publish**, check
   the bar and button words, the Published list, the public story page, and
   that Drafts no longer lists it. Press **Start** on a reporting run. The walk
   report must contain the lines `PUBLISH-WALK: PASS` and `START-WALK: PASS`.
   Walk scripts are in `C:\Users\scott\Desktop\Code\townreporter-test\`.
   The Test login file is `C:\Users\scott\Desktop\Code\townreporter-test\test-owner.private`;
   pass it to walk scripts by the `TEST_WALK_PASSWORD_FILE` environment
   variable. Never print it.
6. **Gate file.** `ops\promote.ps1` refuses to deploy unless this file exists:
   `C:\Users\scott\Desktop\Code\townreporter-deepseek-oversight\gates\<full sha>.json`
   ```json
   {
     "commit": "<full sha of origin/main>",
     "devServerRun": "what ran on :3100 and the result",
     "testServerCommit": "<same sha>",
     "publishWalkReport": "<path to the walk report>",
     "ci": "PASS",
     "announcedAt": "h:mm PM Mountain"
   }
   ```
   Past gate files are in that folder for examples.
7. **Deploy to production.** Tell the owner the time first.
   - Make a new folder `C:\dev\TownReporter\deploy-<date>-<short sha>`.
   - Copy `deploy-kit\deploy-production.ps1` (and `post-deploy-render-check.ps1`) into it.
   - Queue it with the elevated helper (it runs as administrator):
     ```powershell
     & (Join-Path $env:ProgramFiles 'ClaudeElevatedHelper\Invoke-ClaudeElevatedDevHelper.ps1') -Action RunTrustedPowerShellScript -ScriptPath C:\dev\TownReporter\deploy-<...>\deploy-production.ps1
     ```
     (The helper's name is historical; it is a plain local PowerShell
     queue. It stops any job after 1 hour.)
   - The script turns the watchdog off, runs `ops\promote.ps1 -WaitForJobs`
     (backup → build → migrate → restart → verify), then always restores
     `.env` and turns the watchdog back on. Results go to
     `deploy-result.json` and `promote-output.txt` in that folder.
   - Then run `post-deploy-render-check.ps1`. It must print `RENDER: PASS`.
   - Write one line in the findings list (tooling repo): what shipped, when, and the undo line.
8. **Undo.** Code: deploy the previous commit the same way. Database:
   `ops\promote.ps1 -RollbackDatabase townreporter_prerollout_<stamp>`
   (loses data written after that stamp).

To ship what is on `main` now (`81c16daf`): do steps 4 to 7 for that commit.

---

## 7. Working rules from the owner

- Do not add features, integrations or requirements without the owner's OK.
- After a fix, run only the tests for that fix and the changed files. Run the
  full suite once, at the end (a CI run counts).
- Check each test against the code before you trust it. Never weaken a test to
  make it pass.
- Git author and committer email: `scottconverse@users.noreply.github.com`.
  No `Co-Authored-By` or `Signed-off-by` lines.
- Never force-push. Never delete releases or tags. Never delete data unless the
  owner says so.
- Never read or print secrets (`.env`, `*.private*`, tokens).
- Keep the host quiet: no visible windows; heavy jobs go to CI.
- Plain, short reports: what changed, what was checked, what is not done.

---

## 8. Where to read more

| File | What |
|---|---|
| `README.md`, `SELF-HOSTING.md` | Product and install |
| `docs/manual.md`, `docs/editor.md`, `docs/setup.md`, `docs/windows-install.md`, `docs/staging.md` | User, setup and Dev/Test guides |
| `docs/releases/0.8.8.md` | Last release notes |
| `CHANGELOG.md` | All changes; `## Unreleased` holds PR 488 |
| `TODO.md` | Backlog |
| `HANDOFF-NEXT-AGENT.md` | Older handover notes and history |
| `ops/*.ps1` | Every run, backup and deploy script, each with a header comment |
| Private repo `scottconverse/townreporter-tooling` | Findings list, gate files, release tools, worker briefs and reports, walk reports, the owner's rule files. See its `README.md`. |
| Private repo `scottconverse/townreporter-deepseek-oversight` | The live copy of the release tools folder on the host (Dev/Test scripts, gates). |

---

## 9. Known open items (none stops the paper)

- **PR 488 not deployed** (job-clock fix; small risk only if the paper restarts during a long scan).
- **Drive D: meeting files** (section 5).
- **TRIM-1:** an error page "Cannot read properties of undefined (reading 'trim')" appeared once on the Queue after killing leads in a row. Not reproduced. Cause unknown.
- **Unknown Ctrl+C:** on 2026-12-20 a Ctrl+C signal from an unknown source stopped three jobs that were started as hidden processes through `Invoke-CimMethod Win32_Process Create` (two Dev refreshes at 5:08 PM and 6:10 PM, one worker at 8:17 PM). Jobs started directly from a shell were not hit. Cause not found.
- **Release-note links:** relative `../../` links in the GitHub release text for v0.8.7 and v0.8.8 do not work on the release page.
- **DK-3/4** slow pages for a few minutes after some restarts; **DK-6/7/8** host disk stalls; **DK-9** the elevated helper's 1-hour limit; **K-1** Windows kernel memory grows over weeks (a restart clears it); **T-3** one flaky browser test; **T-7** `scripts/run-postgres-integration.mjs` exits 1 on the host even when all pass.
- The optional "click a day" events calendar was never built.

Details for each are in `TODO.md` and the findings list.

---

## 10. Cleanup done on 2026-12-20

- Removed old worktrees, scratch folders, old deploy folders, run logs, old
  Goals files and an old Dec 11 backup on C:, after their content was on
  GitHub (this repo, `townreporter-tooling` or `townreporter-deepseek-oversight`).
- Kept: the live app, live Postgres, `C:\TownReporter-backups`, Dev, Test,
  `tr-fasttest-pg`, the release tools and the gate files.
- Not touched: the worktree `C:\Users\scott\Documents\Codex\qr9\reporter`
  (branch `candidate/quorumrelay-dev11-local`, not on GitHub). It belongs to
  other work.
- Deleted the dead tasks `TownReporter PG 128MB Nov21` and
  `TownReporter backup to 5070 Ti`.
- D: cleanup: see the owner's note in the tooling repo `README.md`
  (some deletes on D: had to be run by the owner by hand).
