# Changelog

Current software version: **0.9.1** (released 2026-12-29). Publication state is recorded by GitHub: [release v0.9.1](https://github.com/scottconverse/TownReporter/releases/tag/v0.9.1).

## Unreleased

- **Cancel lets go of the model.** Cancel marked a job as cancelled, but its request stayed open until the model had finished the whole answer, which could keep a local model busy for many minutes. Cancel now ends that job's open request or program within seconds, and so does a job that ends for any other reason. A cancelled run is not tried again on another model and gets no failure note.
- **Automatic now starts a story on Claude Sonnet, and uses the local model last.** A story draft tries Claude Sonnet, Codex Sol, Gemini Neon, Gemini Helium, DeepSeek, then the local model. The order comes from a blind check of six models on the same three stories. Scans, Dark Desk and meeting stories start on DeepSeek, then try Codex Sol, Gemini Neon, Gemini Helium, Claude Sonnet and the local model. Your backup model is now used last, because a local server often has other work and runs one job at a time. Picking **Local model** yourself still moves straight to the backup.
- **DeepSeek can have any number of sources, not two.** Set `TOWNREPORTER_DEEPSEEK_SOURCE_3_BASE_URL` and `_MODEL`, then `SOURCE_4`, and so on. When one has no credit, refuses or cannot be reached, the next one gets the same request. A source that answers only the OpenAI chat format, such as OpenCode Go, works with `_FORMAT=chat`.
- **"Run it on another model" fits its box.** In the narrow side column the model list was cut off and the text ran over the edge.
- **A story no longer tells readers what TownReporter did or did not find.** When a draft said that something was not confirmed or not published, and the desk could not check it, the desk put "TownReporter did not find that document among the documents it opened" into the story with a list of page titles. Now that sentence is taken out of the story. The writer's own words go to the editor's notes, and the editor still confirms the claim before Publish.
- **Search engines can tell which page is the real one, and what a story is.** The front page, About, How we report, Corrections, Get the app, the community resources list and each resource now name their own public address (`rel=canonical`); story pages already did. Each story also carries schema.org `NewsArticle` data: headline, summary, dates, section and the paper's name. Nothing changes on screen. Without `PUBLIC_SITE_URL` (or `BETTER_AUTH_URL`) no tag is written.
- **The model picker follows the newest models by itself.** Codex, Claude and Gemini names and the model each run uses come from the signed-in programs, so a newer model appears without a new release. A saved run that named an older model runs the newest of its family. Gemini is now **Neon** and **Helium**.
- **Gemini is back in Automatic and failover** (Gemini Neon, then Gemini Helium; the full order is above). A computer without `agy` passes the Gemini steps by. Opinion's order is unchanged.
- **Every thinking level each program offers**, including Codex `ultra` and `persistent` and Gemini `xhigh`.
- **Claude by sign-in only.** Set `TOWNREPORTER_CLAUDE_AUTH=oauth` and TownReporter never uses `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` for Claude; a signed-out Claude says to run `claude auth login`.
- **The same story no longer fills the Queue.** The repeat check gave the AI one long list and read one long answer. It saw only the newest 300 leads and 150 stories, a cut-off answer lost the result for the whole scan, and a weak word match canceled the AI's answer. Now each new lead is compared with its 12 nearest leads and printed stories of the last 60 days and of the same scan. The AI also sees the start of each printed story. It is asked twice, in two wordings. When the two answers differ, it gets the facts of both items and decides by the majority of three answers. A repeat goes to Held with the reason and is never deleted. When the AI gives no answer, the lead's row and the scan summary say that it was not checked. Every answer is kept with the scan. Migration 0171 adds one column to leads and one to scan runs.
- **Agent-Ready Standard v1.0 Level 2 support on `main` (`agent_readiness_level: 0` on published `v0.9.1`, `unreleased_main_level: 2` on `main`).** Added `GET /health` and `GET /api/health` (non-privileged readiness JSON returning `db_reachable` and HTTP `503` when DB is unreachable), `GET /llms.txt` and static `docs/llms.txt`, `GET /api/public/openapi.json` (public/health routes only), `GET /api/public/v1/articles` and `/api/public/v1/articles/{slug}` (published JSON with citations, takedown-marked provenance, findings, and corrections intact; honors `410` legal removals, `400` bad encoding, `404` unknown subpaths, and `429`/`Retry-After` rate limiting — shared 60/min bucket by default unless `TOWNREPORTER_TRUST_PROXY=true`), `Content-Signal` directives in `/robots.txt` (`ai-train=no` by default; fail-closed `TOWNREPORTER_PUBLIC_AGENTS_ENABLED`, `TOWNREPORTER_AI_TRAINING_ALLOWED`, and `TOWNREPORTER_TRUST_PROXY`), `install-manifest.json`, `.github/workflows/agent-manifest.yml` (with `npm ci`), `src/lib/agent-ready.test.ts`, and `scripts/route-truth.test.mjs`. Publish Desk remains strictly human cookie-session only. Updated `README.md`, `docs/manual.md`, and `docs/index.html`.
- **A shared county name no longer marks a lead as already printed.** The desk pages left out the county from Paper setup, so "Boulder" in two headlines counted as a match, and a restaurant lead was labeled as an already printed data center story. The Queue and Today now use the same city, state and county as the server.
- **A finished story is no longer thrown away when the time runs out.** The research writer puts the whole story in `draft.txt`, checks it, and then copies it to `story.txt`. A run that reached 45 minutes during those checks lost the story, and the desk saved a simpler one. The desk now uses the finished `draft.txt` and tells the editor that the last checks are missing.
- **Old articles are no longer filed as fresh news.** A scan opened a September 2 article in December and filed three leads from it, because nothing told it today's date or the article's. The scan now reads the date a page states, tells the model both dates, and holds a lead when all its dated pages are more than 45 days old and its event is not recent or still to come. A held lead says why on its Queue row, and the desk does not draft it by itself; Release and the Draft button still work. The simpler writer looks for newer facts when its source is more than 14 days old and puts a warning first in the editor's notes.

## 0.9.1 — 2026-12-29

A maintenance release after 0.9.0. The release guide is [docs/releases/0.9.1.md](docs/releases/0.9.1.md). There is no migration.

- **DeepSeek's second server answers for every DeepSeek call.** A call that did not go through the Claude Code program went to the first server only. On December 29 one such call got "usage limit" there while the second server was working, and the desk moved every waiting story to the next model. The call now goes to the second server too, once, with that server's own key.
- **A writer that stops before its story is sent back once.** Three DeepSeek runs ended after the research and before the story, and the desk used the simpler writer for them. The same writer now gets one more run in the same folder, inside the same 45 minutes. What it said last is kept in `LAST-WORDS.txt` in the run folder.
- **A writer that ends in an error says why.** The Claude Code program can report an error and still exit normally. The desk took that as a finished run with no story; it now shows the error.

## 0.9.0 — 2026-12-28

A maintenance release after 0.8.9: PR #492. The release guide is [docs/releases/0.9.0.md](docs/releases/0.9.0.md). There is no migration.

- **The backup model has its own research writer.** A story on the operator's backup model used the older four-pass writer, which copied long passages from the sources. It now gets a one-page task and two web tools (search, and read a page), with the model's own thinking left on. The skill DeepSeek and Claude use is too large for a small local model.
- **A copy check on the backup model's stories.** The desk compares the story with the pages the model read and sends each passage of eight or more matching words back to be reworded, up to twice. A rewording that changes a name, a number, a quotation or a "not" is not used. Anything left over is listed for the editor.
- **Stories can start on the backup model.** `TOWNREPORTER_STORY_FIRST=qwen-local` puts it first for Automatic story drafts, with DeepSeek second. Scans keep their order. Off by default.
- **DeepSeek can have a second server.** When the first has no credit or cannot be reached, the request goes to the one named in `TOWNREPORTER_DEEPSEEK_SECOND_BASE_URL` and `TOWNREPORTER_DEEPSEEK_SECOND_MODEL`. Off by default.
- **The duplicate check follows a scan that changed models.** It kept asking the model that had failed, so no lead was checked. It now uses the model the scan moved to, and gives a local model up to 10 minutes.

## 0.8.9 — 2026-12-23

A small maintenance release after 0.8.8, including PRs #488 and #489. The release guide is [docs/releases/0.8.9.md](docs/releases/0.8.9.md). There is no migration.

### Operations

- **The 20-second job clock opens when the boot grace ends, not when the reattach drain finishes.** In 0.8.8 the clock stayed shut until the start-up reattach drain returned, and that drain runs resumed jobs to the end, so after a restart in the middle of a long scan the clock could stay shut for the whole scan. Jobs that only the clock starts would then have waited. The first drain still waits for the schema warm-up and the 20-second grace (DK-2A follow-up, #488).
- **The Control page and the backup alerts name the real backup drive.** The card said "Copy on D:" whatever drive the backup folder was on. It now reads the drive from the folder ("Copy on C:"), and the sentences shown when nothing was deleted name the folder. The two backup alerts say "The second copy of the backups is failing" and "The backup drive is running out of room".

### Tests and documentation

- **The nightly browser walks for Kill anyway and Release run again.** Two walks found the built database client by a one-letter bundler alias, which had moved; they now find it by its function name. The Release walk expects the current words, "Could not release that lead."
- **SELF-HOSTING says where meeting files live and how to move them.** The live paper moved them from `D:` to `C:\TownReporter\meetings` on 2026-12-23.
- **The backup documents name the folder the live paper uses.** The README, SELF-HOSTING, the manual and the staging guide said backups live on `D:`; the live paper has used `C:\TownReporter-backups` since 2026-12-20. The built-in default is unchanged.

## 0.8.8 — 2026-12-20

This final planned release covers the changes on main after 0.8.7, including PRs #479, #484, #485 and #486. The release guide is [docs/releases/0.8.8.md](docs/releases/0.8.8.md). The number after a change is the pull request that made it. There is no migration. TownReporter 0.8.8 is the last planned release; the known open items are in [TODO.md](TODO.md).

### Desk

- **Release on a held lead restores it and announces only after the write.** Queue and Today Release use the restore path: a held lead with a saved draft returns to Drafted after the ordinary draft warning, and one without a draft returns to New. "Released." appears only after the write succeeds (W467-5, #479).
- **Open the file on a Dark Desk signal uses that signal's own question and tip.** Signal cards no longer share one generic question; each opens the dialog with its own question and tip (W467-1, #479).
- **Old procedural meeting headlines display as the meeting name.** Stored transcript-meeting headlines shaped like "meeting/date: item N ... procedural ..." display as just the meeting name on Today, the Queue, the Story page and other desk headline surfaces. Substantive and ordinary headlines are unchanged, and stored data is untouched (W467-3, #479).
- **Auto-draft skips a lead the AI duplicate check marked as already printed.** The 14+ rule now requires `dup_ai_printed_same is not true`; a lead marked true is skipped, while `false` or `null` still follows the normal 14+ rule (#485).

### Boot and PDF workers

- **The boot-time meeting-file check hashes files in a stream.** Transcript files and info sidecars are hashed with `createReadStream` instead of read whole during reconciliation, so large checks do not block the event loop; missing and unreadable handling is unchanged (DK-2, #484).
- **After a restart, the first job tick waits for the boot grace.** The fixed 8-second drain is removed. The first drain runs after the boot schema warm-up, a 20-second grace period and durable-job reattach; a reattach failure still releases it. Later drains remain every 20 seconds (DK-2A, #486).
- **The remaining PDF text readers run in the shared worker.** The PrimeGov vote reader and meeting-minutes page reader now use the off-thread worker (`src/lib/news/pdf-text.ts`), joining text ingest, meeting-agenda items and LibreOffice conversion PDFs. At most 4 parses run at once with a 60-second default timeout; a worker that cannot start falls back in-thread and logs once. The minutes reader reads at most 80 pages and gives the worker its 3-minute download budget. Retained-PDF OCR in Dark Desk remains the separate `ocr.ts` vision path (DK-2B, #486).

### Database, tests and release checks

- **Legal schema setup no longer races on concurrent first calls.** The legal schema setup reuses `createEnsureStateTable`; the concurrent-create retry handles SQLSTATE `23505`, `42P07` and `42710`, and the runtime-DDL allowlist is lowered to the legal schema's statements (T-4, #484).
- **Windows test paths and nightly browser walks are steadier.** The Windows test helpers handle `Path` versus `PATH` (T-2), the nightly daily-scan walks target the daily timezone line without matching the midday line (T-5), and the Start walk uses `batch-dialog-checks.mjs`, skips leads by ID, ignores alerts already open, and skips the Start steps on CI's fresh app with `START-WALK: SKIPPED` (T-6, #484).
- **The production release gate requires a complete walk report.** When `PROMOTE_GATE_DIR` is set, `ops/promote.ps1` requires the full 40-character commit's gate JSON with matching `commit` and `testServerCommit`, `ci: "PASS"`, nonempty `devServerRun`, `announcedAt` and `publishWalkReport`; the report must contain exact whole lines `PUBLISH-WALK: PASS` and `START-WALK: PASS`. The CI-only `START-WALK: SKIPPED` is rejected by production; `<commit>.override.txt` remains the documented emergency bypass when nonempty.
- **The test-environment guard runs on the main thread only** so inherited preloads in PDF worker threads are not refused in the Postgres test lane.

### Documentation

- **DeepSeek 1017 is retired in current docs and tests.** Current operator surfaces and the duplicate-check test outcome name `deepseek-v4.1-flash:1214-cloud`; historical 1017 records remain as history.
- Release docs, changelog and version surfaces name 0.8.8, and `TODO.md` and `HANDOFF-NEXT-AGENT.md` record the final release path and known backlog. The 0.8.7 release audit and post-deploy notes remain in the history.

## 0.8.7 — 2026-12-17

This release covers the changes on main after 0.8.6, including PRs #471, #472 and #473. The release guide is [docs/releases/0.8.7.md](docs/releases/0.8.7.md). The number after a change is the pull request that made it. There is no migration.

### Front page and geography

- **Statewide Colorado stories file under Colorado.** The publish-time classifier now recognizes the paper's own state by full name, AP abbreviation (`Colo.`) or dateline postal code (`..., CO`), plus a conservative list of Colorado statewide institutions: CDOT, the PUC and Public Utilities Commission, RTD, Xcel, the Colorado General Assembly, the state legislature, the Secretary of State and the Department of Local Affairs. The state check sits after the city and county and ahead of Nearby, so "Colorado Supreme Court to review Boulder camping bans" stands on Colorado while "Boulder raises San Lazaro loan offer" stays Nearby. A story naming another state in dateline form does not gain the state ground from an incidental Colorado mention, and a Nearby town followed by the paper's own state ("Louisville, Colo.") stays Nearby. Single-story publish, bulk publish and the publish screen share the rule. The idempotent backfill tagged 41 existing stories as Colorado and set two Longmont stories (42 and 644) to Longmont; routine roundups are skipped.
- **The weekend roundup link hides outside its Friday–Sunday window.** The home band no longer shows a month-old weekend edition as current; the check uses the newsroom's configured local date, not the server's UTC date. The story stays public at its URL (#471).

### Desk

- **Seven desk faults from the Dec 10 Test walk are fixed.** `/desk/memory` shows the Memory & corrections page again instead of redirecting to Published. A meeting lead no model scored says "Not scored" for the total and every part instead of drawing fallback 2s as a score, and its headline skips Public Hearing and Consent Agenda headers to name a substantive item. Old scans that failed because the Claude Code CLI was missing keep their history and carry a plain note that the cause was fixed in PR 464. A scan summary cut for length stops at a word boundary with an ellipsis instead of fusing a chopped word onto the next sentence; stored summaries cut before the fix show the ellipsis on display without rewriting the row. A source card's Kind/Tier legend wraps in full instead of clipping at "evidence le…". The Registry's published list and freshness tile count the same 202 published entries, and the Queue's Open count is the Open set as documented (New plus Drafted).
- **Pages answer at once after a restart, even with a scan still running.** The Dec 10 2026 restart opened the port at 07:38:21, but every page timed out until ~07:39:40 while seven resumed desk jobs — the daily scan plus six drafts — restarted from source 1 of 356. Two changes: PDF text extraction now runs in a worker thread (`src/lib/news/pdf-text.ts`, one shared helper for the ingest, meeting-agenda and LibreOffice readers) instead of blocking the Node event loop for the length of the parse, and durable jobs are reattached only after the schema warm-up plus a 20-second grace period, so the first page requests are served before resumed work starts. A worker that cannot start falls back to the old in-thread parse and logs once. What is reattached and the stale-reclaim rules are unchanged.
- **The morning scan survives a Claude Code update and walks the whole model list.** Claude Code's own updater replaced the npm program with a native install on Dec 7, 2026, and the running paper kept handing the deleted path to every scan call: Dec 8 and Dec 9 filed 0 leads while Codex was signed in the whole time. A memoized program path is now re-checked before use, and a spawn that finds the program gone forgets it and looks again. A DeepSeek call whose program is missing finishes on the Ollama HTTP road instead of failing, while a working Claude program still runs DeepSeek inside it. A scan now walks down its list — DeepSeek, Local model, Codex Sol 6.1 (balanced), Claude Sonnet for Automatic; the editor's saved fallbacks then Codex Sol and Claude Sonnet for a hand pick — until a model answers, and records each switch. The preflight and the call now take the same road: a program found at preflight is the one called, and a missing program sends the call down the HTTP road the preflight checked. "Claude Code CLI not found" is reported as unavailable, not as a lapsed sign-in.
- **Scans read new suggested pages on watched sites and preview upcoming agendas.** A suggestion on a held website is opened once in the owning source's next pass (recent never-read suggestions, capped at six per site, with the source's own politeness and refusal handling, named in its coverage note), and older unread same-site suggestions drain in bounded batches. A full upcoming council agenda is condensed to its substantive items so a first-reading ordinance can become an `Agenda preview:` lead; when the transcript story for the meeting is filed, the untouched preview of the same item is held and linked as a possible duplicate (#473).
- **The optional midday daily scan works.** A midday scan can run at the configured second slot, and abandoned unfinished runs older than 12 hours no longer block it; queued or running jobs are still caught by the job check.
- **Small desk display repairs.** Routine notice status lines wrap the actor email at narrow widths, and the legacy scan-not-found rows and mid-word summary markers above keep their history honest.

### Models

- **DeepSeek moves from 1017 to 1214.** The paper's DeepSeek rung, first-run cloud picks and meeting writer now name `deepseek-v4.1-flash:1214-cloud`; stored runs that recorded 1017 still resolve.
- **Optional operator-configured backup model behind DeepSeek 1214.** With `TOWNREPORTER_QWEN_BASE_URL` and `TOWNREPORTER_QWEN_MODEL` both set, the local rung is that server and model: ready when the server lists the model, not replaced by a desk's saved local pick, thinking off for Qwen, and first stop after DeepSeek on the Automatic, hand-pick and Opinion ladders and for single-call jobs. Unset, behaviour is unchanged. Dark verification hops to the backup only with a correct receipt; docs name the measured comparison.

### Operations and CI

- **Watchdog calls are bounded and its task limit is 30 minutes.** Every psql/pg_dump call the watchdog reaches sets `PGCONNECT_TIMEOUT=10`, and the two psql probes set `statement_timeout=45000` and `lock_timeout=10000`, so one call cannot block for about a minute. The Watchdog scheduled task gets its own 30-minute `ExecutionTimeLimit` instead of the shared two hours, so one wedged run cannot silence it for two hours.
- **The watchdog waits for the port to free before restarting the app** (DK-5), and **security headers never throw on an immutable response** (LV-1).
- **CI runs on every pull request.** Trigger-level paths filters no longer stop a docs-only pull request from reporting required checks; the workflows classify the diff inside the run and skip heavy jobs for docs-only changes (#472).

### Documentation

- Release docs, changelog and version surfaces name 0.8.7. The 0.8.6 release audit and post-deploy notes remain in the history.

## 0.8.6 — 2026-12-05

This release covers 2 changes after 0.8.5 (#459 and #460): 2 code changes. The release guide is [docs/releases/0.8.6.md](docs/releases/0.8.6.md). The number after a change is the pull request that made it.

### Desk

- **Five desk faults the Dec 5 full walk found are fixed.** Source inventory counts read "357 read by the scan" again, with the space back between the number and its label (#9). Scan history lines its headings up with their values and keeps each row's Open control on the same line: the coverage sentence moved inside the opened report and the last column has one fixed width (#10). The source intake refuses Cloudflare `/cdn-cgi/` email-protection and challenge URLs, which are not pages, and decodes HTML entities in a suggested title so a source is never named "[email&#160;protected]" (#11). A follow-up finding's summary is cut on a word boundary with an ellipsis instead of mid-word (#14). `/desk/setup` sends an already-set-up owner to the Server page's "Paper setup" card instead of to Today (#6, #460).
- **No desk screen loads every full lead any more.** Today, Sources, Import and the desk search each read only what they draw or count, so a desk of thousands of leads no longer trips the server function's output limit (16 MB per answer) anywhere. At 5000 leads the full lead list is 43.9 MB; Today's read is now 0.98 MB, the batch pool and the import check 0.93 MB, the desk search 3.8 MB, and the Sources kill-pattern gate a few counts instead of the leads. Today's lists, counts, search results and kill-pattern numbers are unchanged (#459).
- **"Draft the selected leads" works on a desk of thousands of leads.** The dialog's pool asked the server for every lead row, and 1836 leads of full rows exceeded the server function's output limit, so the dialog reported that the whole selection was gone and said "Start 0 stories". It now reads only the six fields the dialog uses — id, headline, section, status, score and date — about 370 KB for 2000 leads instead of 18.9 MB, with the suggested focus unchanged. If that read fails, the dialog says so, keeps the editor's selection, and Start still queues exactly the ticked leads (the server checks each one) (#459).
- **Meeting leads filed before 0.8.4 get their score and headline repaired at boot.** Transcript-story leads still in New or Held with a score of 0 (1765, 1801, 1390 and the rest) kept the procedural headline the old picker wrote. A one-time, idempotent boot task re-runs the same no-model score (never 0, council floor included) and the same headline picker over the chunks and votes already stored for the meeting. It never calls a model, never publishes and never touches a killed or published lead; a lead whose capture was not stored is re-scored only, and the boot log says how many.
- **Today's "In progress" and the Dark Desk count agree with their own screens.** In progress now draws only the stories /desk/drafts lists, so a published story (draft 861 → article 602) cannot reappear as "Draft saved" when another read on the page fails. The nav's Dark Desk badge is the "Signals to review" number the Dark Desk page and Today's card print, not the separate "Open files" pile that read 0 beside a card that said 5.
- **Today's right rail model controls fit the rail.** The scan picker stacks its label above its selects and fills the 340px rail instead of squeezing the model select to ~150px ("Automatic — Recommen…") and wrapping "Model for this scan" onto four lines at 1440 and 1280px.
- **The Dark Desk has the "Open the file" control the 0.8.4 notes promised.** Every Signals to review row now carries it beside Dismiss; it opens the file with that signal's own question filled in, exactly as the notes describe.
- **Kill then "Bring back" no longer leaves `killed_at` set.** A restored lead is not killed, so both Undo and Bring back clear the kill timestamp; Bring back still keeps the kill reason for the history line.

## 0.8.5 — 2026-12-05

This release covers 2 changes after 0.8.4 (#456 and #457): 1 code change and 1 documentation change. The release guide is [docs/releases/0.8.5.md](docs/releases/0.8.5.md). The number after a change is the pull request that made it.

### Desk

- **A council meeting's automatic draft picks its model in the built server.** The unattended clock runs in the built server's own module copy, where local discovery is never warmed by a page load. A rung of the Automatic ladder names its own endpoint, so resolving it no longer depends on that process-local flag: the readiness probe decides, as it does for the Draft button. The automatic path had refused with "AI is not available. No model is set up yet" on a machine whose Ollama was up (#457).

### Documentation

- **The live paper runs 0.8.4.** `SELF-HOSTING.md` and the release guides now say the live paper runs 0.8.4, deployed 2026-12-04 (#456).

## 0.8.4 — 2026-12-04

This release covers 8 changes after 0.8.3 (#447 to #454): 6 code changes and 2 documentation changes. The release guide is [docs/releases/0.8.4.md](docs/releases/0.8.4.md). The number after a change is the pull request that made it.

### Desk

- **Each "Signals to review" row on the Dark Desk can be dismissed.** A small quiet **Dismiss** button removes a signal the editor does not want, with a ten-second **Undo** in the toast. Nothing is deleted: a frontier item closes and keeps its prior status, and every other kind (an anomaly or Reddit tip, a monitor change, a lead, a dark signal, a promise) records a dismissal on its own row; a lead's status and draft are untouched. Dismissals are audited. Opening a signal now also fills the file's question, which is why "Open the file" used to do nothing; a refused open now prints its reason beside the button.
- **A captured meeting now files a lead with a real score, a real headline, and a draft of its own.** Transcript-story leads were filed at newsworthiness 0 with no score parts, so 34 of 40 were killed, and lead 1765 was titled "item 2 ROLL CALL - PLEDGE OF ALLEGIANCE". Every transcript-story lead now gets the scanner's four-part score from the lead-scoring model, and a City Council session is floored at impact 4 and immediacy 4 for seven days after the meeting; a model that cannot run still writes parts with the reason, never 0. The subject picker takes the first substantive item in agenda order ("4" before "4A", "10" after "9") and never procedural business -- call/called to order, roll call, pledge, minutes, inclusion statement, agenda approval or adjournment, in the word forms a packet prints; a meeting covering only procedural items is titled by its own name. A City Council meeting starts the same draft job "Start story" starts, unattended: it lands in Drafts and is never published. If that one press is refused -- "AI is not available", no model set up yet, a quota -- the story is not lost: the hourly unattended tick finds the lead again (filed or revised in the last three days, still new, no draft and no queued job) and makes up to three automatic attempts, recording each as a `meeting-auto-draft` audit. A killed or held lead is never drafted. Boards and commissions get the score and headline only.

### Operations

- **ops/install-tasks.ps1 registers the scheduled tasks at Normal priority** (#448). Windows gives a scheduled task priority 7 (BelowNormal) by default and the app and Postgres inherit it; on 2026-11-30 this slowed the live paper. The script now passes `-Priority 5`. Running tasks are not changed until the script is run again.
- **The daily-scan alert uses the scheduler's time zone** (#450). The alert asked "has today's scan run yet?" in whatever zone the paper's settings named, and fell back to UTC when they named none. At 08:00 UTC that was still 01:00 Mountain, so the alert fired at 1:00 AM before the scan was due. The alert now falls back to the paper's shipped zone, America/Denver, the same rule the scheduler uses. It no longer invents UTC.

### Documentation

- **Three documents name the version the live paper runs, and the changelog records a fix.** `SELF-HOSTING.md` and the 0.8.2 and 0.8.3 release guides now say the live paper runs 0.8.3, deployed 2026-12-01 (#447). The changelog also records the Normal-priority change for #448 (#449).

## 0.8.3 — 2026-12-01

This release covers 1 change after 0.8.2 (#445). The release guide is [docs/releases/0.8.3.md](docs/releases/0.8.3.md). The number after a change is the pull request that made it.

### Desk

- **The Dark Desk Reddit tip rows fit the narrow side panel.** The tip list sits inside a side panel about 270 px wide, even on a wide screen, so the rank, title, chip and **File as tip** button used to share one line and run past the edge. The rows now stack in that panel: the rank and the title are on the first line, the chip and the button drop below and stay left-aligned, and long words, URLs and author names wrap instead of widening the row. The row is laid out on its panel, not the window, so it holds at every width. CSS only (#445).

## 0.8.2 — 2026-12-01

This release covers 2 changes after 0.8.1 (#443 and #444): 1 code change and 1 documentation change. The release guide is [docs/releases/0.8.2.md](docs/releases/0.8.2.md). The number after a change is the pull request that made it.

### Desk

- **The Reddit check reads through the Arctic Shift archive.** Reddit closed anonymous RSS, `.json` and reader access in November 2026. The desk's subreddit check and the scheduled scan now read up to 100 recent posts from `arctic-shift.photon-reddit.com`, score them locally, and fetch comments for the three strongest threads. Requests go one at a time, at least eight seconds apart; a 422 gets one spaced retry and a 429 waits for `X-RateLimit-Reset` or stops. Removed and deleted posts and comments are dropped before scoring or filing. Every filed tip and the result panel say the post was read from the archive and may have changed or been deleted, and comment counts are never called complete. A single thread link is read through the archive too, and a redd.it short link is read by the id in its path, so no Reddit host is contacted. A removed, deleted or missing post returns no post and no comments rather than a title rebuilt from the link. The desk no longer calls reddit.com or Redlib in these paths (#444).

### Documentation

- **Three documents name the version the live paper runs.** `SELF-HOSTING.md` and the 0.8.0 and 0.8.1 release guides said the live paper runs 0.7.1. They now say it runs 0.8.1, deployed 2026-11-26 at about 6:08 PM Mountain (#443).

## 0.8.1 — 2026-11-26

This release covers 2 changes after 0.8.0 (#440 and #441): 1 code change and 1 documentation change. The release guide is [docs/releases/0.8.1.md](docs/releases/0.8.1.md). The number after a change is the pull request that made it.

### Desk

- **Every desk text box grows to fit its text.** A box now grows as text is typed, pasted or set by code, shrinks when text is removed, and never gets shorter than its `rows` height. At 70% of the window height it stops growing and scrolls inside; the drag corner stays. The story editor's headline, dek and body keep their own sizing. Browsers that cannot do it in CSS get one small fallback (#441).

### Documentation

- **The lead-score drawing is in the diagram tool and the lists.** `docs/diagrams/render.sh` now names all fourteen Mermaid blocks in the manual, so a render run no longer stops with a count error. The missing drawing, "How a lead gets its score", is added as a Mermaid source and an SVG, and the diagram lists in `README.md` and `docs/diagrams/README.md` name it (#440).

## 0.8.0 — 2026-11-25

This release covers 1 change after 0.7.1 (#438). The release guide is [docs/releases/0.8.0.md](docs/releases/0.8.0.md). The number after a change is the pull request that made it.

### Desk

- **The desk's registry and drafts controls look like controls.** The Registry section headers, the Registry category and language menu and the four freshness cards now draw a visible edge instead of a hairline rule, and the Drafts **Select all shown** label draws the same edge around its box, with a little padding (#438).
- **The Opinion page notice is a paragraph.** The line that says the paper's editorial voice has not been saved is now a paragraph, so its **Paper's editorial voice** link is read as prose. The words did not change (#438).
- **Four nightly browser tests match the app.** The 0.5.1 walk presses the bulk Kill confirm again; the scan desk walk no longer waits for a batch-size warning that was removed; the every-route walk opens a published registry entry instead of an unknown id that answers 404 on purpose; and the clickable guard found the missing edges fixed above. Two tests were stale, one used a made-up id, and one found a real app fault (#438).

## 0.7.1 — 2026-11-24

This release covers 18 changes after 0.7.0 (#420 to #437): 17 code changes (#420 to #435 and #437) and 1 documentation change (#436). The 0.7.0 release was #419, so it is not counted here. The release guide is [docs/releases/0.7.1.md](docs/releases/0.7.1.md). The number after a change is the pull request that made it.

### Community resources

- **The community registry grows and publishes by itself.** The daily scan pins every registry source. A registry source with no clean read in 7 days is treated as registry-relevant even when its page did not change, and a capture is kept. Links on a directory page become accepted registry sources when they stay on the directory's own site or an official domain; search results, redirectors and social media are refused. New sources are capped at 25 a day and 2,000 registry sources in all. A change that names no existing entity creates the organization, service or location row; an ambiguous name is never duplicated. A change whose cited registry source page was captured in the same run is applied and published through the same path an editor's publish uses, with an audit row naming the source and the scan. Crisis services are published too, with a `[Crisis]` audit row, and the desk lists them first. The scan prompt no longer says "never publish". `/desk/registry` has an **Auto-published** list, newest first, with the source URL and an **Unpublish** button. Setup imports and publishes the Longmont directory file when it is present, once. That file is only imported for a Longmont paper. The desk's entry cards show every field, and an empty field says "Not listed on the source page."; each proposal shows what kind of change it is, the old and new values, the page's own sentence and the source. Migration `0168_registry_change_quote.sql` adds the source page's own sentence to a change (#429).
- **The scheduled scan rechecks published registry entries.** Each night it reopens about a thirtieth of the published registry (cap 200), oldest recheck first; crisis services are due every 7 days and go first. It fetches the source page and compares its key facts through a model read. A changed entry is applied and published through the same autopublish path, with an audit row. A recheck never creates entities and never writes `resource_verifications`, `last_verified_at` or `last_verified_by`. A 404, 410 or DNS failure records one failure; a second gone recheck at least three days later unpublishes the entry and lists it under **Source gone**. A timeout or 500 changes nothing. `/registry/<id>` says "Last checked <date> — checked against <site>" when the robot's recheck is newer, and never calls a robot recheck "verified". The desk has a **Freshness** panel and a **Source gone** list. Migration `0167_registry_robot_rechecks.sql` adds `services.robot_checked_at`, `robot_check_result`, `robot_failures`, `robot_first_failure_at` and a `registry_rechecks` history table (#429).
- **The public Community resources page is redesigned for readers, and for phones.** `/registry` now uses the full page width. A row at the top gives **911**, **988** and **2-1-1** as call links. Each service is a card with its category, its name (a link to its own page), its organization, a short description, and the first phone, street address and hours it holds. A card with no phone shows no phone. **Call** dials the number. **Directions** opens a map, and shows only when the address starts with a street number. **All details, source and corrections** on each card opens everything the old page showed: each place with its own address, phone and hours, **About this service**, the check line, the editor's note, the **Source:** link and **Something wrong here?**. Categories are chips with a color for each group of needs. Typing in **Search** now finds results as you type, after a short pause, with no page reload and the cursor kept in the box. A moving bar and grey placeholder cards show while it searches. The form still works with no JavaScript, and **Next page** and **Previous page** are still plain links. On a phone the cards are one column, **Call** is a full-width button, and the category chips scroll sideways. The page uses the paper's own reader colors and type, in light and dark, and holds still for readers who ask for less motion. The page has no **Saved** list and no has-phone filters. No migration (#435).
- **The desk and the public page show a registry name once when the organization and the service have the same name, and the desk draws one Auto-published card for each service.** (#433)
- **The server build ships the Longmont directory file.** The build copies the file beside every built chunk that reads it, and fails if it cannot. Before this, a built server kept 15 registry entries instead of the 151 in the file. (#434)

### Desk

- **Queue: Kill, Hold and Delete untick the lead they move off the list.** Bulk Kill, bulk Hold, single-row Kill, Kill as duplicate and single-row Delete now drop the lead's tick. A lead the server refuses stays ticked. **Start N stories** still drafts every ticked lead, including those off screen (#420).
- **Nine desk findings from the Nov 19 walk.** `/desk/sources` and the scan coverage list measure "read today" by calendar days in the paper's Denver time zone. The **Beat memory** link opens its panel. An `hsds://` address in Registry Imports shows as plain text, not a dead link. **Today** is marked current only on `/desk`. A retry time in the past reads **No retry scheduled.** A **Not ready** draft appears in **Needs you**. **Publish all drafts** and **Publish N selected** open the existing confirmation that lists each headline and its warning. **Run scan now** opens a confirm naming the accepted-source count it will read and the model. Health **Errors in 24 h** counts failed desk jobs and follow-up checks that ended `could-not-check`, with a separate line for a model switch that still finished (#421).
- **Plain words and kept focus on the Queue and in confirm boxes.** A bulk Kill or Hold says how many leads failed, and Kill asks **Kill N leads?** first. A message that is not an editor sentence becomes **The server did not accept that. Try again.**, and the raw value goes to the console. When a confirm opens, focus moves to its safe button; when it closes or is cancelled, focus returns to the button that opened it. **S** asks before it starts a story (#422).
- **A lead cites the story's own page, not only a list page.** When a lead comes from a home or list page, filing adds the one article link on that page whose text plainly matches the headline, before the list URL. No clear match adds nothing. The scan prompt now asks the model to cite the story's own page. The **Source is a home or list page** chip shows only when no source URL is a story page. Old leads are not changed (#424).
- **The research tool is found under any Node, and Health warns when it is missing.** The lookup checks the Claude CLI inside a `nodejs*` folder under `%USERPROFILE%\scoop\persist` and beside an npm `claude.cmd` shim. A new Health row is red and says **Research tool not found on this computer. Drafts skip the research step.** when the CLI is missing and the research writer is on the drafting ladder; otherwise it shows the path found, or **Not used** (#425).
- **The Health research row fits its card.** The red **Research tool not found on this computer. Drafts skip the research step.** line on `/desk/ops` did not wrap and ran 75 px past the Health card at 1440 px. It now wraps inside the card. The layout walk found it when the version changed (#437).
- **Desk counts that look alike are labeled.** Notes now say that the Queue tabs overlap, that one story can match more than one lead, that Health counts every saved draft version, that Suggested counts links and not sites, what the source picks and fetch cap limit, and that arrivals cover the last 30 minutes. No count's meaning changed (#427).
- **The Redraft dialog no longer promises to keep the old draft.** It now says the new version replaces the story text, including edits to it, and the Keep card says **My headline**, because only a headline the editor wrote is kept. Words only (#428).
- **Capture with Firecrawl Local on a watched page.** An opt-in button beside **Check now** on each active watch in the Watched pages panel takes one capture through a local Firecrawl service at `127.0.0.1:18764`. It uses the same lease as a check, keeps the source URL, and does not move the watch baseline. A failed capture saves nothing. It runs only on the button; there is no cloud fallback (#430).
- **Send to Desk for Reddit posts.** A Chrome button reads the open Reddit tab and puts the posts in a review list on the Dark Desk. Nothing files until the editor ticks posts and presses File. It runs only on a toolbar click, uses `activeTab`, `scripting` and `storage`, and has no Reddit host permission. A block or login wall reports no posts (#431).

### Public pages and readers

- **An out-of-state story is not Nearby.** "Superior Court" no longer counts as the town of Superior, and a story from another state gets neither Nearby nor the county by default. The Queue and the story page show **This story may be about another state, not Colorado**. The warning never changes a status or refuses a publish. Stories already filed keep their area (#423).
- **Five public-page findings.** A geography pill is marked current only for its own filter, and a filtered front page names the selected area. The Explore menu labels wrap at phone width, and Escape closes the menu and returns focus to the toggle. Registry phone numbers are `tel:` links. An empty registry search shows **In a crisis: call or text 988. For local help: call 211.** with call links (#426).
- **A stored source with no title no longer breaks a story page.** A missing or non-string stored title gets the same site label as a bare cited URL. The story that showed **Something went wrong** shows its source cards again (#432).

## 0.7.0 — 2026-11-19

This release covers 21 changes after 0.6.92 (#398 to #418): 15 code changes (#398 to #412) and 6 documentation changes (#413 to #418). The release guide is [docs/releases/0.7.0.md](docs/releases/0.7.0.md). The number after a change is the pull request that made it.

### Community resources

- **Community resources Phase 4: public search, a page for each service, a correction link, a read-only JSON API, and a directory file download.** `/registry` has a **Search** box (service, organization, description and category names, up to 200 characters), **Category** and **Language** filters, and 25 services to a page with **Next page** and **Previous page**. Each service has its own page at `/registry/<id>` with the public details the entry holds. An unpublished or unknown id says **This service is not listed.** **Something wrong here?** opens **Corrections** with the entry's name, number and web address filled in. The reader presses **Open correction email** and sends the message from their own email app. The sitemap lists each published service. A read-only JSON API, version 1, serves `/api/registry/v1/services`, `/services/<id>` and `/categories` with no sign-in. Version 1 fields are only added. See [docs/navigator/registry-api.md](docs/navigator/registry-api.md). On `/desk/registry`, **Download directory file** saves one directory as the JSON file the import reads, without the rows an editor removed. It changes nothing in the registry. The backup and restore of the directory is written up in [docs/navigator/hsds-import.md](docs/navigator/hsds-import.md#back-up-and-restore-the-community-directory). No migration (#412).
- **Community resources Phase 3: review proposals, record verification, needs checking.** On `/desk/registry`, each waiting change in **Detected changes** has three buttons: **Accept and apply**, **Accept without applying** and **Reject**. Each one takes an optional note of up to 1000 characters. **Accept and apply** puts the proposed value on the entry. It refuses, and changes nothing, when the entry no longer holds the value the proposal was made against (stale). It also refuses when the proposal points at no live row (no target). **Accept without applying** records the decision and leaves the entry as it is. **Reject** leaves the entry as it is. A proposal that is already decided cannot be decided again, and the page says who decided it. Accepting never verifies an entry. In **All details for this entry**, the **Verification** section records a check. The editor chooses **How you checked**, writes **What you checked** and may add a source link. The check keeps a snapshot of the entry's key facts. **Changed since verified** lists the key facts that differ from that snapshot. **Needs checking** lists published entries that were never checked, were last checked more than 180 days ago, or have changed facts. Saving an entry and publishing it no longer stamp it as verified. An import does not stamp it either. Dates that saves and publishes set before Phase 3 are shown as legacy dates, not as checks. On `/registry`, a check reads `Verified <date> (by phone)`, with the way it was made. An entry with only a legacy date reads `Last updated <date>. Not verified yet.` An entry with neither reads `Not verified yet`. The basis is never public. Each accept, reject, verify, publish and take down writes one audit record. An import does not propose again a change that an editor already rejected or accepted. Two imports to one directory cannot run at once. This holds migration `0166_resource_review_verification.sql`: a new table `resource_verifications`, and nullable `review_note` and `applied_at` on `resource_changes`. It is additive. See [docs/navigator/hsds-import.md](docs/navigator/hsds-import.md#review-a-proposal) (#411).
- **Community resources Phase 2: import a directory file, edit every detail of an entry, remove and restore rows.** On `/desk/registry`, **Import a directory file** reads a JSON file in the HSDS bundle shape (8 MB at most). A file with a bad record is refused and the message names the record. **Preview** saves nothing and shows, for each kind of record, how many rows are **New**, **Unchanged**, **Changed, for review** and **Already waiting**. **Import** then adds the rows. An import never publishes, never overwrites a stored row (a difference becomes a pending proposal, and an identical pending proposal is not repeated), and does not treat a stated **unverified** status, or no status, as a change. The counts are stored with each import and shown in the Imports list. **All details** opens an editor for the service, the organization, its contacts, places, hours, who can use the service, required documents, languages and accessibility. It says when other entries share an organization or contact, saves only the fields you changed, and only **Save service details** stamps the service as verified. (Phase 3 changed this: no save stamps an entry as verified.) **Remove** marks a row removed after a question, and **Restore** in the **Removed** list brings it back. A removed row is not deleted: the public page skips it at once, **Publish** skips it, and an import does not bring it back. This holds migration `0165_resource_child_removed.sql`: nullable `removed_at` and `removed_by` on seven tables, additive. Review of proposals, a public search and a public feed are not built yet. (Phase 3 built review of proposals. The public search and feed are still not built.) See [docs/navigator/hsds-import.md](docs/navigator/hsds-import.md) (#410).
- **The public page keeps each location's phone and hours with its own address, and Publish covers the phones and hours a reader needs.** **Publish** now also publishes the schedules the service's location links point to, the organization's own phone, and the phones of the locations the service is linked to; another service's phone or schedule, a phone of a location the service is not linked to, and a schedule none of its links uses stay unpublished. `/registry` lists each place with its address, **Phone at this location:** and **Hours at this location:**, then, under **About this service**, **Phone for this service:**, **Hours for this service:** and **Main phone of** the organization. Before, an entry showed one address, one phone and the hours of every place joined under the first address. When the database cannot be read, the page now says the list could not be loaded and offers **Try again** (it used to say **No entries are published yet.**); an empty category and an empty registry have their own words (#409).

### Desk

- **Leads that score 14 or more are drafted automatically.** After a scan files or re-scores leads, the desk queues a draft for each lead that scores 14 or more, has no draft and has no draft job running. It uses the same path as the **Draft** button, with the model on Automatic. A lead whose draft the editor stopped is not drafted again. A refusal is written on the lead's notes. A failure on one lead does not stop the others or fail the scan (#400). (#405 and #406 changed which leads it takes.)
- **Select stories to draft, publish or kill in bulk.** The Queue's batch draft takes any number of ticked leads; the limit of five is gone. On Drafts, each row has a tick box, with **Select all shown**, **Publish N selected** and **Kill N selected**. A bulk kill takes one optional reason. After it, one line reads **Killed N stories. Undo**, and **Undo** puts every story back where it was. Running and failed drafts can be killed but are never published in the batch. The kill note is small and shows for 3 seconds (#401).
- **Publish all drafts also takes drafts that need you.** **Publish all drafts (N)** now shows when the desk holds only **Needs you** drafts with a finished body, for example **Not checked yet**. Running, failed and empty drafts never qualify (#399).
- **Publish is one press.** **Publish all drafts** and **Publish N selected** publish on one press, with no confirm box. The press accepts each soft warning, and each warning is still recorded on the story. A hard refusal (no headline, no body) still stops that story and names it in **Not published**. The button counts up, for example **Publishing 2 of 5…**. The Queue and Drafts numbers in the desk menu refresh every 15 seconds (every 5 seconds during a scan). The menu no longer loads every lead to count the Queue (#402).
- **The 14+ auto-draft rule drafts held leads too.** A lead that scores 14 or more is drafted when it is **held**, as well as when it is new. Drafting moves a held lead to drafted. Publish still refuses a lead that an editor has not un-held (#405).
- **The 14+ auto-draft skips repeats of stories that ran or were killed.** A lead that the scan linked as a possible repeat of a published or killed lead is not drafted. A lead linked to a lead that is still open (new, held or drafted) is still drafted. Known limit: a repeat that the scan did not link is not caught (#406).
- **Start N stories on the Queue drafts every ticked lead.** Before, **Start** drafted only the ticked leads still on screen, and dropped the others with no message. Now it drafts all of them. When some ticked leads are not on screen, the bar says how many, and that Start still drafts them. **Hold**, **Kill** and **Delete** still act only on the rows on screen (#407).
- **Drafts no longer lock the job list for a long time.** A draft job used to write its evidence chunks one row at a time while it held its job row locked. On Nov 18 one job held that lock for 24 minutes and slowed the site. Now the chunks are written after the job's lock is released, in batches of 200. A failed chunk write is logged and the draft goes on. The background vector fill now takes 2,000 rows per pass (was 20,000) (#408).

### Speed

- **The Queue loads faster.** The **≈ Printed** check compares every lead with every printed story. It now works out each headline's words and names once, not once for each pair. No rule changed (#398).
- **The meaning-search fill no longer reads the whole evidence table every minute.** Each pass reads the next window of rows by id, so new rows are still found. This made the desk and the nightly backup slow before (#403). (#408 made the window 2,000 rows.)

### Front page

- **Around the region.** When no area button is pressed, the front page shows a band **Around the region** below **Latest stories**. It holds the 6 newest published stories from outside the home town, each marked **Nearby**, **Boulder County** or **Colorado**. Opinion and routine roundups stay out of it (#404).

## 0.6.92 — 2026-11-15

This release covers 1 change after 0.6.91 (#395). The release guide is [docs/releases/0.6.92.md](docs/releases/0.6.92.md). The number after a change is the pull request that made it.

### Lead scores

- **The four score parts show on every desk screen, not only in a tooltip.** Today and the Queue print a line under the headline, for example **Immediacy 4 · Impact 3 · Conflict 1 · Novelty 2**. The story page shows **Score N/20**, the parts line and one reason per part; a part with an empty reason is left out. A lead filed before 0.6.91 shows only its total, and a lead that was never scored shows no score at all (it used to show **0/20**) (#395).

### Drafts

- **Publish all drafts.** Drafts has a **Publish all drafts (N)** button. It takes every draft whose row says **Your draft** or **Ready to check**, from the whole list, not only the rows on screen. Drafts that are running, failed, or waiting on you (a name to review, evidence to check, imported text) are left out. The button hides when nothing qualifies. It opens **Publish these stories?**, which lists each story with its section; **Publish N stories** prints each one in the section shown. Each story still goes through the story page's publish checks. The result lists **Published (N)** with a link to each story and **Not published (N)** with the reason; a story refused by a warning gets its own **Publish anyway**, and a hard refusal gets none. One request carries at most 25 stories; the desk sends a longer list in batches (#395).

## 0.6.91 — 2026-11-14

This release covers 1 change after 0.6.90 (#393). The release guide is [docs/releases/0.6.91.md](docs/releases/0.6.91.md). The number after a change is the pull request that made it.

### Lead scores

- **Lead scores come in four parts (method B).** The scan and **Research and score it** ask the model for four integer parts, 1 to 5 each, with one short reason each: immediacy (why now?), impact (who gets hit, how many, how much money?), conflict (is there a fight?) and novelty (new, or routine?). The desk adds them into the lead's newsworthiness (4 to 20), so the Queue sort, the warm (10) and hot (14) colors and every priority floor work as before. The parts are kept in `leads.score_parts`; migration `0164_lead_score_parts.sql` adds one nullable column and fills nothing, so older leads keep their single score. A reply without valid parts falls back to a plain 0-20 number. On a 20-lead test (3 runs per lead), one number moved 1.6 points between runs on average; the four parts moved 0.75 points (#393).
- **The Queue score tooltip shows the parts.** Hover a score: **Newsworthiness N/20**, then the four parts and their reasons when the lead has them (#393).
- **Research and score it uses the 0-20 scale.** It asked the model for 0-100 and could show a hand-filed lead as **56** (tooltip 56/20). It now asks for the Queue's scale and clamps to 0-20. The dialog's wording is unchanged: **Filed as lead N with a usefulness score of S.** (#393).

## 0.6.90 — 2026-11-13

This release covers 1 change after 0.6.89 (#391). The release guide is [docs/releases/0.6.90.md](docs/releases/0.6.90.md). The number after a change is the pull request that made it.

### Desk layout at large text

- **Large desk text at 1280 px, second pass.** On Dark Desk the file's model picker now sits below **Decide**, so all five Decide buttons are in the first screen (the last one ended at 1130 of 1000 px on the CI file, and now ends at 823). On the Queue, from 1280 to 1439 px, the filters go on their own line under the tabs, so long Section names no longer push **Sort** off the row (#391).

### Tests

- **The desk walk checks Decide at 1280 px Large.** CI now fails if Decide drops below the first screen or below the bounds and pair boxes (#391).

## 0.6.89 — 2026-11-13

This release covers the 2 changes after 0.6.88 (#387 and #388; #384 is not in it). The release guide is [docs/releases/0.6.89.md](docs/releases/0.6.89.md). The number after a change is the pull request that made it.

### Sources & scan

- **TownRecord evidence comes in as leads.** In **Sources & scan**, **Import reviewed TownRecord evidence** takes a TownRecord meeting export (a JSON file under 8 MiB). Each import becomes an unpublished lead in **New leads**, with its citations and capture records. Only an owner or editor can import. A retry of the same export changes nothing and keeps the editor's edits. Changed bytes under the same revision are refused. A new revision makes a separate lead. Nothing is published by itself, and the import makes no model calls. Migration `0163_townrecord_handoffs.sql` is additive (#388).

### Desk layout at large text

- **Large desk text fits at 1280 px.** Dark Desk keeps **Decide** in the first screen. The Queue keeps **Search** clear of the tabs and **Sort** at its width. The Sources rail stacks its model picker. Published Views and Corrections columns no longer overflow (#387).

### Tests

- **Nightly CI walks are green again.** The browser walks match the 16px desk text and the paste-box note, and wait for the quota sentence (#387).

## 0.6.88 — 2026-11-12

This release covers the 37 product and maintenance changes after 0.6.87 (#348 through #385, without #384). The release guide is [docs/releases/0.6.88.md](docs/releases/0.6.88.md). Changes are grouped by area; the number after a change is the pull request that made it.

### Reader pages and events

- **The calendar-feed (ICS) reader reads ordinary events, including repeating ones.** New ICS kind `event` uses the validated JSON-LD event shape. Repeating events support RRULE, RDATE, EXDATE, RECURRENCE-ID overrides and cancelled overrides. It expands into single dates for a window (default today + 7 days, Mountain time). Stable id is UID + date. Unsupported rule parts refuse that one event with `unsupported-recurrence`. Event feeds may be up to 4 MiB. `text/calendar` downloads are accepted. Time-zone formatters are cached: the Firehouse feed reads in ~1 s (was ~13 s) (#349).
- **Four event readers read WordPress The Events Calendar JSON, Squarespace events JSON, LibCal RSS and CivicPlus calendar RSS.** They use the same output shape as the ICS event reader and a 7-day window. One source limit setting `TOWNREPORTER_ROUTINE_SOURCE_LIMIT` has default 150 and range 1-500. It replaces the 12/13 caps. One failed source is skipped and named in `summary_json` and the progress text. All sources failing fails the run and names them (#350).
- **New table `routine_events` (migration 0159, additive) has one row per source, event and day.** A full read of a source removes only that source's missing events in the 7-day window. A skipped or partial read removes nothing. The same event on two sites prints as one line. Today in town: Longmont lines first, then a `## Nearby` part with `(Town)` on each line. Table events keep every source field, so cancelled or postponed events still go to review (#351).
- **A front-page events box sits near the top above the lead.** A week strip shows TODAY plus the next 6 days. Click a day: four columns MORNING, AFTERNOON, EVENING for Longmont, then NEARBY. Two lines per column, then **+ k more**. **All N events →**: today links to the published **Today in town** story when there is one. Other days open the full list inside the box. No new page. Phone: the strip scrolls sideways and the columns stack. No AI writes or changes event text (#352).
- **`data/event-sources/longmont-region.json` has 37 event feeds that worked on the dev server on Oct. 30, 2026.** It also has 6 skipped feeds and why. The seed step runs as a dry run first; `--apply` writes it. It can run more than once safely. It refuses over the source limit or without a routine automation row. No reader code changes. No AI event text (#353).
- **The events box meets the old-eyes rule on a phone.** `.eventweek-chip`, `.eventweek-dow` and column headings go 12px to 14px. `.eventweek-count` and `.eventweek-place` go 13px to 14px. `a.eventweek-title` gets `min-height: 44px`. Contrast is 12.12:1 light and 8.05:1 dark. No color change. New test fails on any `.eventweek` font-size under 14px or a title link under 44px (#354).
- **The Bulletin redesign changes every reader page.** It adds self-hosted fonts, reader colors `#ffffff` light and `#0f141c` dark, masthead, section nav, footer, dialogs, and reader text sizes 19 / 23. It changes the front page, story page, archive / Saved / section lists and standing pages. The editor's desk does not change (#357).
- **The Bulletin events data fixes are in.** A title links only to a real event page. **+ N more** opens the group. Doubles and junk titles are removed. Broken characters are fixed (UTF-8, then a Windows-1252 fallback). Each event shows its feed description (#357).
- **Bulletin removes or changes these screen words.** **This week** and **Around the region** leave. **Share the reporting.** becomes **Share the reporting**. The masthead **Search** label becomes the **Search stories** search form. The lead screen-reader label **Featured story** becomes **Top stories** (#357).
- **The Bulletin follow-up fix fits the nav and byline.** The section nav shows only links that fit (no sideways scroll at 1280). The place pills stay on one line. The byline dot never sits alone on a phone (#357).

### Phone app install

- **Readers can add TownReporter to their phone home screen from the browser.** No app store. 3 new icons from `public/favicon.svg`: 192, 512 and a maskable 512. The manifest lists the new icons. The 180 icon stays. `public/sw.js` caches nothing. It only answers page loads when the phone is offline, with a plain **You are offline.** page. `src/routes/__root.tsx` registers `/sw.js` after page load, not inside a frame. At PR time the install prompt in a real phone browser was not checked (#383).

### Community resources (registry)

- **Community Navigator Phase 1 is in.** Migration `0160_resource_registry.sql` adds HSDS 3.0 core tables plus `resource_sources`, `resource_changes`, `resource_queries` and `resource_imports`. It is additive only. Every registry row starts `published = false`. HSDS JSON import is idempotent and uses one transaction. `/desk/registry` is read-only. `/registry` is public and lists only published and active rows. The Longmont Community Foundation seed file named in §22 is not in the repo, so it is not seeded (#376).
- **Readers can find Community resources.** A **Community resources** link is in the top menu (desktop and mobile), and one line on the front page links to `/registry`. The footer link stays. 11 starter entries have their own source page and a "page read" date (Nov. 5, 2026). The editor loads them with a button on `/desk/registry`. Loading publishes nothing. A second load adds no rows. Each waiting entry has a **Publish** button. Publish sets the service, its organization, and its contacts, languages, schedules and locations to published (#378).
- **The editor can edit, add and take down Community resources entries.** Edit changes organization name, service name, category (with a list of existing categories), phone, description, source title and source URL. Save keeps a published entry published and stamps it as checked by the editor. Add puts the new entry on the waiting list. Take down moves a published entry back to the waiting list. Nothing is deleted. Each write is one transaction. No migration. No existing on-screen text removed or reworded (#379).

### Desk, Drafts and roundups

- **A same-day routine re-run updates the story list, dek and source links.** It posts one short note: "The list in this story was updated. N new items were added." The stored body hash moves with it. An editor-changed story is left alone for review. Correction timing rules did not change (#355).
- **The scan ModelPicker moves out of the page header.** It sits in its own row at the top of the page body, just before the Open/Held/Killed controls. The header keeps only **Run scan now**, **Add a lead** and **+ New story**. Queue CSS keeps the picker label and help at full ink, at least 14px, and lets long words wrap at 390 px (#356).
- **The Nov 2 bug list is fixed.** Weekend and deadline roundups get a real dek, day and time order, and named source links. The dates box drops a one-day headline when the dek covers many days. The writing-model ladder rows count 1, 2, 3. The OCR **no vision** message names Codex Sol 6.1. **Challenge this case** with no run and no brief findings warns, with an anyway press. After a kill, Undo takes the focus, and J/K/X/H triage keys still work. A slow schema warm-up gets a second 20 s window. The test seal refuses real claude/codex/gemini/agy starts in test processes. Each test gets a 5-minute limit. `promote.ps1` reloads its helper files after the fast-forward (#365).
- **The Drafts page keeps published rows in view after Publish.** The **Published. Open the story** line shows. J and U keys work on the focused Undo. Story 299's one-day dek row reads **Voters decide Ballot Issue 7A** (#366).
- **The roundup Open the story link has an underline.** Both such links in `src/routes/desk.drafts.tsx` use the desk's `inline-link` class (#367).
- **A backlog batch fixes scan leads, desk text and ops.** Same-run sightings against the same older lead fold into one lead. A warn chip shows when a lead's source is a home, list or feed page. **Our past stories** labels opinion pieces and lists them after the reporting. Desk text, kill strip and toast are 16px. **Published. Open the story** is 16px ink with AA contrast. Byline dot shows only when the date follows. Status chips have solid edges. Start-a-story status rail is wider. Sidebar leaves room above the Test server bar. A junk-titled source is titled by its host. A saved past-run error says **Past run** and its date. A silent CLI timeout says the model may be out of quota. Unit-test shard timeout is 20 to 30 minutes. `/desk/scans` redirects to `/desk/scan` and keeps the query (#370).
- **Disabled and gated buttons are solid, also inside dialog portals.** Desktop nav track is 230 to 280 px (961-1200 px: 206 to 248), so the run rail is about 252 px. Story side panel text is 16px. Source titles made of hex ids fall back to the site host. A **Done** press shows next to **Batch started** (#371).
- **A source card title drops a CDN file name.** It URL-decodes safely, drops a leading 16+ char hex id joined by `_` or `-`, and drops a document extension from such names. Junk falls back to the host. Long titles wrap inside the card. Story side panel labels, summaries, notes, `b`, `pre.meeting-notes-full` and selects/options reach 16px. Chips stay 14px (#372).
- **Desk body text, labels and buttons are 16px.** This raises desk-scoped rules in `src/desk-astra.css` and `src/styles.css` from 14-15px. It also adds desk-scoped `.desk-ltr .text-xs`, `.text-[11px]` and `.text-[12px]` overrides. Chips, `.sr-only`, reader pages, login screen and unused paper-preview CSS did not change (#373).
- **The "A person wrote this" line is removed.** The **A person** choice leaves the **Who wrote this** picker. The default is **An outside AI tool**, which prints no line. Saved "A person wrote this from public records; an editor reviewed it." lines are dropped on read. An old client that still sends `person` gets the no-line choice (#375).
- **Opinion pieces filed as drafts show on the Drafts page.** A new **Opinion pieces waiting** section lists finished, unpublished opinion drafts from `listEditorials`. Each has **Open in Opinion**. The filed message also shows inside the paste panel on Opinion. The draft-rows SQL, filter pills and Drafts nav count did not change (#377).
- **The editor can open and kill a waiting roundup on `/desk/drafts`.** **Open / Close** shows the dek, body with `StoryBody`, and sources under its row. **Kill** asks "Kill this roundup? It will not print." It sets status to `killed` and writes an `audit_events` row. Nothing is deleted. The worker does not recreate a killed roundup. Public readers filter `status='published'` (#380).
- **Roundup rows use a `roundup-row` grid: headline left, buttons right.** Opened text and the kill question span the full row. **Open / Close** has aria-label `Close: <headline>` when open. **Open the story** in `.published-line` is underlined. At 882px and below the row stacks in one column (#381).
- **An opened roundup breaks long source addresses so it fits a phone.** `.roundup-preview` uses `overflow-wrap: anywhere` inside roundup rows only. On Test :3400 the page width went 960 to 390 on a 390px screen (#382).

### Scan and leads

- **The scan reads news links first.** It skips links inside `<nav>`, `<aside>` and `role="navigation"`, and site `<header>`/`<footer>` blocks outside an `<article>`. Extras rank feeds, dated stories (newest first), documents, then other stories. The cap stays at 16. The scan opens 6 extras instead of 4. A changed source with extras gets 6,000 characters (was 2,800). A hand-started scan starts a model batch as soon as one batch is full. Only one batch runs at a time. Each batch's leads are filed at once. The scheduled 6:00 AM scan is unchanged (#358).
- **A printed story now carries its lead.** When the lead word rule rates a new item against a published lead, the pair check asks about that printed story. A finder ref whose sentence says distinct, separate, not the same or different event is omitted. The prompt also asks for null in that case (#359).
- **The scan coverage line warns when speech-to-text is missing.** It says: "speech-to-text NOT INSTALLED: N meetings with audio have no transcript". `speechCoverageNote()` is in `src/lib/news/textflowkit.ts`, and `desk.ts` uses it. 3 new tests pass 28/28 locally. The live tool was rebuilt separately as textflowkit 0.1.11 at the old path (#364).

### Models and Ollama

- **The watchdog can start Ollama when its shortcut has no arguments.** `Ollama.lnk` has an empty Arguments field. The fix adds `-ArgumentList` only when the shortcut has arguments. A new case in `scripts/ops-scripts.test.mjs` starts a no-argument shortcut and one with arguments (#369).
- **TownReporter looks after Ollama for every newsroom.** It finds a running Ollama on 11434 and uses it. A loud warning box on Today and Models (16px) has a **Check again** button when nothing answers. It never installs Ollama. Before each scan and AI job it can start its own copy on 11435, waits up to 60 s, and writes one desk line. It never blocks a job. It stops only the copy it started, by saved PID. Optional **Sign in to Ollama** in Connections runs `ollama signin` and shows the link. Real `ollama signin` behavior and real spawn on a machine without a running Ollama were not verified (#374).
- **The Claude Fable model is pinned to 5.2.** `provider-registry.ts` uses label **Claude Fable 5.2** and model `claude-fable-5-2`. Tests, browser scripts and docs that name the model are updated. Old gate reports keep their history. `claude -p --model claude-fable-5-2` answers "OK" with Claude Code 2.1.322 (#385).

### Operations and deploy

- **The production deploy wrapper no longer hangs.** `ops/deploy-production.ps1` now runs promote through `Start-Process` with output in `promote-output.txt` and `promote-errors.txt`. The wrapper waits for that one process by PID. The old wrapper waited for the output pipe to close, so the app that promote starts kept the pipe open and the helper killed the wrapper after 1 hour. A new `scripts/deploy-wrapper.test.mjs` covers the exit code, watchdog, `.env` restore, `deploy-result.json` and the child process. (#360).
- **`promote.ps1` reloads its helper files after the fast-forward.** A fix to them runs in the same deploy (#365).

### Tests and CI

- **CI test fixes.** Two CI checks on main were test bugs: `dark-failover-runtime.test.ts` now sets `TOWNREPORTER_CLAUDE_CODE` to "1" in its own scoped env, and the Dark Desk design check takes the file's status (#348). The design walk now expects Bulletin reader colors (#361). Two nightly walks read the Bulletin rows and card colors (#362). The flaky fb6 test now waits one tick; 40 of 40 runs pass (#368).
- **Fast release checks are in.** `scripts/test-server-publish-walk.mjs` presses Publish for real and checks the public page, Published list, Drafts and front page. It writes `PUBLISH-WALK: PASS/FAIL`. `scripts/test-changed.mjs` runs only tests that reach changed files. A scan replay test replays the Nov 1 run 107 repeat-check stage with real rows and recorded DeepSeek 1017 answers, no network. The replay covers the repeat-check stage only, not source reading (#363).

### Release check

- The #383 and #385 Test server walks passed with a real Publish. #383 went live on 2026-11-12 at 9:10 AM Mountain. #385 went live on 2026-11-12 at 11:19 AM Mountain (#383, #385). The live paper runs all 37 changes since 2026-11-12 at 11:19 AM Mountain (commit `ad4b6ad4`).

## 0.6.87 — 2026-10-29

This release covers the five product changes after 0.6.86 (#342 through #346). The release guide is [docs/releases/0.6.87.md](docs/releases/0.6.87.md). Changes are grouped by area; the number after a change is the pull request that made it.

### Dark Desk

- **The stuck box waits for 150 seconds of quiet.** Long research steps send real progress, so **This round looks stuck** does not appear while work continues (#342).
- **A model switch is clean.** When a round moves to DeepSeek after another model fails, DeepSeek gets its own thinking effort and time limit. The old 45-second limit no longer follows the switch (#342).
- **The round card tells the truth about a switch.** It shows **This round moved ...** and the waiting line names the new model. A model timeout says the model did not answer (#342).
- **Use selected model restarts on the picker's model.** It stops the round and starts a new one on that model. It also does this when the old round ends first (#342).
- **Challenge the case records the model that ran.** If no model ran, the card says **No model ran**. With nothing new to check, it finishes without a model call (#342, #343).
- **PDF reads use the file's model.** If that model cannot read pages, the reader uses the automatic order and says so on screen (#342).
- **Closed files explain the controls.** On a closed file, the Decide panel says **Keep investigating** is grey because: **This file is closed. To open it again, use Pull back under More file actions.** **Close: no finding** says **Already closed**, and no control was removed (#345).
- **Dark Desk controls fit a phone.** At 640 px wide or less, buttons, selects, toggles and button links are at least 44 px tall with text at least 14 px. The desktop layout did not change (#345).

### Desk

- **Send to Dark Desk opens the new file.** The desk screen opens the file made from the lead, not an older file (#344).
- **Job cards stay current.** Each card's **Now:** line shows the worker's own words for the step instead of sticking on **Working on the case file**. The open-file list line **Reading · N of M records** updates every 3 seconds while a file is being investigated (#346).
- **Retry on next model names the model.** The button shows the model it will use, for example **Retry on next model (DeepSeek v4.1 Flash 1017)**, and that model runs (#346).
- **Stop no longer adds a false restart note.** After the editor presses **Stop**, the card does not also say the app restarted (#346).

### Release check

- The Test server walk on 2026-10-29 passed with a real Publish. The live paper received all five changes on 2026-10-29 at 9:30 AM Mountain.

## 0.6.86 — 2026-10-28

This release covers the two product changes after 0.6.85 (#339 and #340). The release guide is [docs/releases/0.6.86.md](docs/releases/0.6.86.md). Changes are grouped by area; the number after a change is the pull request that made it.

### Desk

- **A killed lead stays in place with its own Undo.** After fast Kill from the row **Kill** button, the **X** key, Today's row **Kill**, or bulk **Kill**, the row stays where it was and shows **Killed.**, the lead's headline and **Undo**. The row stays about 10 seconds, then leaves the list. Undo brings the lead back at once, the same as the bottom strip's Undo (#339).
- **Bulk Kill keeps every row's Undo and the bottom strip.** Each killed row shows its own **Killed.** line with its own **Undo**. The **Lead killed.** strip and its **Undo** remain. Undo is at least 44 px tall on a phone, with no sideways scroll at 390 px (#339).
- **The full Kill paths remain.** More -> **Kill with a reason** and the story page's **Kill this lead** dialog are unchanged (#339).

### Dark Desk

- **A new round uses the model in the file's picker.** After **Stop**, the round ends as **Cancelled by the editor** and **Keep investigating** works again. The next round starts on the model shown in **Digging model for this file** (#340).
- **Retry uses the picker.** On a stopped round, **Retry** uses the model and thinking effort shown in the picker, not the stopped round's model. Its note names the queued model, for example **Retry queued on DeepSeek v4.1 Flash 1017.** **Retry on next model** is kept (#340).

### Release check

- The Test walks on 2026-10-28 passed: kill row, all kill doors, phone and Publish; Dark Desk Stop, Keep investigating, Retry after a model change, phone and Publish. The live paper received both changes on 2026-10-28.

## 0.6.85 — 2026-10-28

This release covers the one product change after 0.6.84 (#336) and the `ops/promote.ps1` log-writing fix (#335). The release guide is [docs/releases/0.6.85.md](docs/releases/0.6.85.md). Changes are grouped by area; the number after a change is the pull request that made it.

### Desk

- **The AI finds duplicate leads itself.** One extra model call per scan batch compares every new lead with recent desk leads (last 30 days, at most 300; killed leads included), printed stories (last 30 days, at most 150), and earlier leads of the same scan. It runs only where the word rule found nothing. If the call fails, the scan files leads as before (#336).
- **An AI duplicate never lands in Open.** A same-story lead with no new fact marks the old lead as **Came back** (resurfaced) and files nothing new; a lead killed as a duplicate stays killed. A same-story lead with a new fact is filed as **Held**, linked to the old lead as **Possible duplicate**. A match with an earlier lead of the same scan is merged into it, with source links joined. A match with a printed story is filed as **Held**, not Open (#336).
- **Fast Kill is a small Undo strip.** The row Kill button, X key and Today row Kill no longer show reason chips. They show one line, **Lead killed.**, with **Undo**, for 8 seconds. The strip does not move when the mouse is over it, so the close box is easy to click. On a phone it leaves a 16 px gap on each side (#336).
- **Bulk Kill does not ask why.** Ticking rows and pressing Kill kills at once and shows one strip, **Killed N leads.**, with **Undo** (#336).
- **The full Kill paths remain.** More menu -> **Kill with a reason** and the story page's **Kill this lead** still open the full **Kill this lead** dialog with quick fills, the editor's own words and a link. **Kill as duplicate** remains in the More menu (#336).

### Operations

- **Promote logging no longer crashes the verify step.** `ops/promote.ps1` no longer crashes while writing its log (finding G27-PR-1) (#335).

### Release check

- The Test walk on 2026-10-28 passed all 8 kill doors, phone, and Publish. The live paper received 0.6.85 on 2026-10-28.

## 0.6.84 — 2026-10-27

This release gathers the 124 pull requests merged after 0.6.83 (PRs 207 to 333). The release guide is [docs/releases/0.6.84.md](docs/releases/0.6.84.md). Changes are grouped by area; the number after a change is the pull request that made it.

The paper's default writing model is **DeepSeek v4.1 Flash 1017** (`deepseek-v4.1-flash:1017-cloud`). **Automatic** walks four models in this order: DeepSeek v4.1 Flash 1017, the **Local model** the computer has loaded, **Codex Sol 6.1 (balanced)**, then **Claude Sonnet 5.5**. Gemini is no longer on that ladder; it is still a model an editor can pick by name (#331).

### Desk

- **Today stops showing published work as "Ready to edit."** Today leaves out leads that already have a published story before it picks its unfinished-story cards, and a drafted or published lead can no longer be moved back to New or Held by a status change or a duplicate reopen (#211).
- **The Drafts page cannot crash on one bad row.** A row with no readiness verdict gets a safe label, a row that fails to draw is replaced by a plain Queue link, and Today uses the same chip and row handling (#248). Drafts and the navigation show the same draft count, and any successful desk action refreshes both together (#328). Pills show no count until the list has loaded (#328).
- **One readiness label.** Story, Drafts and Today use one saved readiness chip (#221). The chip follows the draft and its checks: no draft, or unresolved claims, is Not ready, including old stories (#222). A factual draft with no recorded claims says **Not checked yet** instead of Ready (#235).
- **A clearer story page.** Scores are named Lead score, Reporting score and Ready to print?. The current reporting package is first; older packages, imported notes and the prior angle sit under collapsed Earlier sections. A new story opens in the section of its lead, and off-topic follow-ups are closed with a reason (#213). The lead score readouts are gone from the story page, the filed draft opens from the package that made it, and a run that filed no draft says so (#221).
- **Evidence checks: the AI judges, the editor sees the exceptions.** Each claim is judged against its pinned passage in bounded batches; what the model cannot ground stays "needs a human". Exceptions open first, AI-supported claims collapse behind one line, and one button accepts the supported set (#224). A check that returns fewer claims no longer erases unresolved ones or turns a story to Ready (#229). The checker closes open facts against the whole transcript and shows the closest match for any that stay open (#214, #219, #222).
- **Accepting claims the AI could not confirm unlocks Publish.** The acceptance survives Save, reopen and a repeat reconcile, and real edits or a larger count still block (#233).
- **Kill, Hold and Undo work from every door.** A lead with a saved, unprinted draft can be killed or held from the Queue, Today, bulk actions, the story page and Compare; the warning offers **Kill anyway** or **Hold anyway** and keeps the draft (#246). Undo restores the status from before the kill, including the reason it replaced, and a bulk kill shows one Undo toast that restores all of it (#272, #274, #275, #290, #297, #304). Press **U** to undo the last kill or hold, even when the lead has left the Open list (#290, #293, #304). The Killed pile sorts by kill time (#274). Compare's **Same story — kill this one** runs the kill and offers Undo (#286).
- **A Dark Desk built to its design.** The left rail selects Open files, Signals to review, or Waiting on an AI follow-up. Each file shows its question, a plain explanation, and Scope, Depth and Limit. Activity is plain, timed lines from real events. Decisions are Keep investigating, Start an AI follow-up, Wait and watch, Send to the queue, or Close with no finding. **Challenge the case** runs as a job and saves its result beside the file. Contradictions come only from captured records. Stalled and failed rounds say so and offer Keep waiting or Retry. Migrations 0140 to 0143 (#215). Migration 0144 adds a default limit setting (quick, standard or deep) to Dark Desk settings. Page watches use their own **Model for page watches** picker, separate from the digging model (#285, #286).
- **Dialogs fit the window and cannot be lost.** Pressing a scroll bar, or dragging off a dialog, no longer closes it; header and footer stay visible and only the middle scrolls. Escape, X and Cancel still close (#223). Twelve more dialog and wording fixes followed (#307).
- **Readable screens.** Saved evidence cards show readable capture dates and passages, with technical IDs behind Details. Long invite links stay inside a phone-width layout. Meeting dates are told apart from video posting dates (#262). The Queue's bulk strip text is dark ink on the gold strip in both themes (#305). Large-text Queue filters wrap so Search cannot cover the pile buttons (#257).
- **The "Now:" line says what the writer is doing.** It keeps the writer's own step words and says "Waiting on <model>" only after 30 seconds without a new step (#315). A story waiting behind other work names the blocker, shows the wait, and offers **Run it on another model** (#252). A reporting request that failed shows the reason, the model and the time instead of "started" (#209).
- **Plain words and true counts.** Run summaries name the saved scope and the latest run, Stats CSV totals match the screen, and Today, header and Health counts agree (#255). Editors never read a raw host and port (#328). "No model is loaded on this computer." is always followed by the Models page's own next step (#328). **Last run** times read as "Sun, Oct. 25, 6:14 a.m." in the paper's time zone (#328). Statuses tell the truth about queued, running and failed jobs (#253, #258, #303).
- **Smaller fixes.** Ctrl+S or ⌘S is shown by platform; ChatGPT citation tokens are stripped from pasted editorials; an empty area says "No stories in this area yet." (#210). Owners can cancel pending editor invitations, set the paper's editorial voice on screen (or write with a clear warning and a neutral house voice), and download the original transcript intact (#257).

### Publishing

- **The app warns, it never blocks.** Publish policy warnings leave the Publish button on. The confirmation lists every current warning and reads **Publish anyway in <section>**; a clean draft keeps **Yes, print it in <section>** (#238). Published-story edits, corrections, evidence decisions and imports warn and let the editor proceed (#239). The same warn-and-proceed pattern covers lead lifecycle, paper setup, transcript choice, model stop and restart, hourly caps, source checks, daily and batch limits, follow-ups, Pull and one-run meeting capture (#241). Each override writes the editor, time, key and target to the audit trail. True impossibilities stay enforced (#242).
- **Unchecked stories.** A draft with no recorded claims can be cleared by running the evidence check or by pressing **I checked this story myself**; the acknowledgement records the draft fingerprint, editor and time, and editing invalidates it (#235).
- **Meeting stories publish when the saved recording file is gone** but the database copy of the transcript still verifies every citation; the Publish bar says so and an audit event is written (#232).
- **Public reader words.** The public paper carries no AI wording on stories; the About page is the one place the paper says how it works, and it is the owner's own text (#299, #302). How we report is a short page that promises only what the app does today (#306). A pasted Opinion piece stores no model body, so it is never described as machine-written (#278, #279). The Publish anyway words match everywhere they appear, and the section picker shows the opinion section as "Opinion (opinion pages)" (#291, #304).
- **The front page's "This week" box lists the newest stories** from the last seven days (at most five, the lead left out), and never prints empty (#269). A "Dates in this story" row takes its day from the title when the title names one (#311). Editor notes about missing facts stay out of reader headlines and deks (#261), and a story never says a source "does not specify the year" (#270). Meeting lead headlines carry a day, not a raw UTC time (#313).
- **Public sites that refuse automated reads.** When a public source answers 401, 403, a bot wall or a 429 without a usable wait, the scan tries one guarded Chromium read, then the page's RSS or Atom feed. It never submits forms or solves challenges (#234). Real RSS, Atom, RDF and JSON feeds are read, with up to 40,000 characters kept (#227).
- **Subscribed newsletters enter the archive and the scan.** Paper setup takes an encrypted IMAP mailbox credential with a plain-language connection test; Sources takes a sender allow-list. The mailbox is checked at most every 30 minutes, read-only; confirmation links wait for the editor under **Waiting for you**. Migration 0145 (#236).
- **Excel, PowerPoint and LibreOffice files are read** through headless LibreOffice, on **Add documents** and on links the desk fetches: .xlsx, .xls, .ods, .pptx, .ppt, .odp and .odt. A missing LibreOffice warns, offers Try again, and the Server page shows whether it was found (#325).

### Models

- **One shared model picker, with the full list, on every AI screen.** Every place an AI does work offers Automatic, every available model, and Local models with a second picker of every discovered local model, defaulting to the loaded one. The saved exact choice is the one the job runs (#208, #250). The pick stays after a reload (#317). The model saved under Models → Who does what is the model that runs (#263).
- **Automatic is DeepSeek v4.1 Flash 1017, Local model, Codex Sol 6.1 (balanced), Claude Sonnet 5.5.** Gemini 3.8 Flash and Gemini 3.1 Pro stay named picks on every surface but are never picked by Automatic or by a failover (#331). Opinion's Automatic is DeepSeek, then Codex Sol 6.1, then Claude Sonnet 5.5.
- **DeepSeek v4.1 Flash is pinned to the 1017 build** (`deepseek-v4.1-flash:1017-cloud`); saved picks of the floating tag move to it (migration 0152). It runs with thinking effort **none** unless an editor picks a level it offers (#267, #271, #330), has a 16,384-token output floor so a full story fits (#273, #295), and runs inside the Claude Code CLI unless `TOWNREPORTER_CLAUDE_CODE=0` sends it by HTTP (#330).
- **Gemini through the signed-in Gemini program** as named writing models, with plain readiness words and a 300-second ceiling for the Pro model (#244, #251). Ollama Cloud usage-limit replies show a visible warning with Ollama's words (#244).
- **The picker and the receipts tell the truth.** An unavailable explicit pick is refused before it is queued (#243). While a draft runs, the Writer bar reads "Writer: <model> · picked: <pick>" (#266); afterward "Last draft: <model>, <time>" names the model that wrote it (#277, #297). Every failover hop is kept in order (#243). A timeout after a 429 or usage-limit sign now reads as a quota problem (#330). Automatic's effort line names each model instead of one false "Medium" (#282).
- **Failover.** A model unloaded under a draft moves the ladder on instead of failing the draft (#308). An empty draft is a failed attempt, a repeated model is skipped for the rest of the run (#280), and a meeting draft never saves an empty body (#283).
- **Local model.** The owner sets it from Models → Connections → Local & self-hosted, with **Use this one** on each discovered model (#245). It shows the loaded model and never a cloud default (#289, #292). A DeepSeek pick never follows the Local model setting to another server (#308, #330). A Qwen 3.8 model loaded under a publisher folder name runs with thinking off (#288).
- **Models and Test connection.** Test connection shows the requested and the reported model id (#259). Hosted Ollama models are labelled as cloud services that may spend credits (#258).
- **A normal news lead is written by the report-local-news skill on DeepSeek v4.1 Flash and the Claude picks (Fable, Sonnet, Haiku, Frontier).** Every other pick keeps the four-pass writer. A meeting lead stays on the meeting path, also when its note names one agenda item; it never goes to the news writer. If the skill cannot finish, the same model writes the story the usual way, and the story page says so: "The research writer could not finish (…). The story is being written the usual way, on the same model." On a news draft the notes panel is headed **Writer's notes** and the Publish warning says **The writer asks you to check**; a meeting draft still says **The meeting writer**. Source copies the skill read are saved for the editor; a scanned page is saved as needing OCR. A DeepSeek pick no longer follows the **Local model** setting to another server (D240), and a local model that is unloaded during a draft now moves the draft to the next model instead of failing it. The officials list on paper setup no longer promises a name check that no writer does. A meeting draft now starts on a transcript that is aligned to the agenda when one is, instead of failing on an unaligned Whisper transcript. (#308, #309)
- **Supplied-only scope.** In Supplied scope the prompt tells the writer to use only the supplied material, with no web search or fetch (#330). Opinion drafting scope persists, and supplied-only writing turns outside research off (#264).
- **Draft lane.** Story drafts have their own lane and no longer wait behind a full-source scan (#252; migration 0146). Reporting passes carry explicit time budgets, so a long council meeting is not cut off at 45 seconds (#209).
- **Opinion.** The editorial writer holds the voice file and its research tools in one run again, and a DeepSeek editorial is researched before it is written, by the desk, under the same voice (see "Carried over" below).

### Meaning search

- **Find evidence on the Story page, desk only.** Under **Your source material**, **Find evidence** searches the paper's captured evidence by **Exact words** and by **Close in meaning** (MiniLM vectors, best five, no repeats of exact hits). Each row has **Open** and **Add to this story**; a killed or published lead gets a warning with **Add to this story anyway**. A coverage line says how many evidence pieces have a vector so far. The index fills in the background (3 minutes after boot, then 32 pieces a minute) and `TOWNREPORTER_MEANING_SEARCH=off` turns it off. Migration 0156 (#319, #320). The "Close in meaning" list shows only when the best score is at least 0.46 (#322); repeat searches are fast with two indexes (migration 0157, #329).
- **Our past stories close in meaning.** A third list in Find evidence shows published stories close in meaning to the one being worked on (headline, date, **Open story**). Files added with **Add documents** appear under "Close in meaning" marked "your file". The writer gets the five closest past stories as background only, with words telling it to add nothing from them. Unpublished or deleted stories drop out of the next search. If the model or table is unavailable, the exact-words list still works and the panel says "Search by meaning is not available now." Migration 0158. The public search box is not touched, and nothing is added to a story's text (#332).

### Routine editions

- **Today in town is laid out as a time-ordered list.** The dek reads "N events on <Town>'s public calendars today." One block per event in start-time order (time, name, place, then "Free" or "Sign up: <link>" only when the data has it). With six or more events the blocks sit under Morning, Afternoon and Evening in the paper's time zone, with no-start-time items first under All day. The source line is a named link. The "Dates in this story" box is not drawn on this edition (#326).
- **Every eligible routine notice gets a saved status** (deferred, in review or published). The cap of five defers instead of dropping, and deferred notices are planned first next run (#216).
- **Each automatic routine run says why items need review.** The run card shows "Why they need review:" with each item's name, a plain reason and its source, and dates read like "Oct 27, 2026 at 10:00 AM" (#323).
- The three automatic editions are **Today in town**, **This weekend** and **Deadlines approaching**. Ordinary stories still wait for an editor.

### Scan, sources and meetings

- **The daily scan reads the whole accepted pool**, never-read sources first, then the stalest, in batches inside a 90-minute budget; failing sources are skipped fast. The 8-fixed-plus-4-rotating setting is the priority order, not a cap. Each scan saves, per source, read, waiting or blocked with the reason, and the Scan page shows "Read N of M · waiting · blocked" (#217, #225; migrations 0130 to 0132). A usage limit no longer pauses the daily scan (migration 0151).
- **Sources are classified by host**: known news hosts news / B, event calendars and venues community / C, government official / A, unknown hosts unclassified. Re-adding a source never changes a stored kind or tier (#210, #222, #225, #256). A lead that rewords a printed or assigned story is flagged at filing (#225). Dynamic-source columns are in place (migrations 0153, 0154).
- **Calendar and index pages keep their lists**, with dated items first inside the 14,000-character window (#228, #231).
- **Meetings.** Audio is write-once and a hash mismatch offers **Capture again**; blocked YouTube captures retry slowly (#218; migrations 0133, 0134). A missing count stays unknown, never 0 (#218). The transcript engine is named explicitly: `TEXTFLOWKIT_ENGINE` defaults to `whistle` and the engine and model the tool reports are stored (#212). The reporter writes the votes and checks its own facts against the transcript (#214). A saved transcript with no agenda alignment is aligned again or the draft stops and names the aligned alternatives (#230). The transcript page says "Integrity: not checked" when the original file is missing, never "valid" (#287).

### Reliability

- **Promote reads the lockfile by full path**, so a run started from another folder still runs `npm ci` (#247, #296).
- **The watchdog never kills a start that is still starting** (600 seconds), and probes twice, 30 seconds apart, before any repair (#316, #318).
- Main CI repaired: pinned clocks, server boundaries, browser contracts (#226, #237, #327); the nightly proof runs against the Test server (#220); failover checks use plain words and CI runs them when their files change (#310).
- Several desk and queue regressions were fixed with tests that fail on the old code (#265, #281, #284, #293).

### Install and ops

- **Backups: three days, on D:, not C:.** A backup leaves C: only after its D: copy verifies; D: keeps the newest backup of each of the three newest days. If D: is missing, unwritable or low on space, the backup still runs and stays on C:, nothing is deleted, and the Control page and alerts say so (#324).
- Ops scripts, disk, speed and CI backlog (#329).
- Windows downloads for this release are `TownReporter-0.6.84-windows-x64.zip`, `.zip.json` and `.zip.sha256`, built by CI.

### Docs

- The landing page, README, manual, desk guides, setup guides, diagrams and release notes are brought up to 0.6.84. The screenshots are retaken from the running 0.6.84 code (see `docs/images/README.md`).

### Carried over from the 0.6.83 build

These entries were written while 0.6.83 was being prepared and stayed under Unreleased; the code is in the 0.6.83 build. They are recorded here so nothing is lost.

- **The editorial writer holds the voice file and its research tools in one run again.** The SEC-3 change had split the Opinion writer into a research pass that never saw the voice and a writing pass that held the voice with no tools. The voice file CONTAINS the research protocol — local record first, packet and tape rules, triangulation, the surprise hunt, the local source ledger — so the split produced a writer that could not do what the file told it to do. Claude and Codex editorials research and write in one run with the voice and the web tools, as they did before that change; Codex's writer asks for web search by name again. **This is an accepted risk, recorded in SECURITY.md:** a page the writer reads could in principle talk it into a fetch that leaks the style guide. The owner accepted that for a single-person newsroom over a writer that cannot follow its own protocol.
- **A DeepSeek editorial is researched before it is written, by the desk, under the same voice.** DeepSeek v4.1 Flash, **Local model** and saved API connections have no web search of their own, so the desk does the searching, opening and recording — and the model holds the full voice file while it plans those searches and reads what came back, not only while it writes. The desk reads the newsroom's own record first, in the protocol's order: the city's PrimeGov agendas, packets and minutes (PDFs, with OCR where a packet is scanned), the meeting transcripts this desk captured, and the pages it already holds. Research then runs until the protocol's stopping conditions are met — every load-bearing claim with two independent sources, at least two surprising facts with one from a local primary document — instead of stopping at a fixed six searches, with **Cancel** stopping it at any hop and a safety ceiling of 30 minutes and 80 pages (`EDITORIAL_RESEARCH_CEILING_MS`, `EDITORIAL_RESEARCH_PAGE_CEILING`). The writing call is still one call from the voice, and its material names each record's address with the number of searches run and pages read, or says the desk found nothing usable. One additive migration, **0114**, adds `capture_events.editorial_request_id`, so the pages an editorial was written from can be read back from the request that produced it.
- **Grok sign-in is removed, and the session cookie is renamed.** The desk signs in one way now: the email and password you set on it. Removed: the popup OAuth flow (`src/lib/auth/popup.server.ts` and its Vite middleware), the preview client and broker federation (`preview.ts`, `grok-federation.ts`), the gate-identity session bridge (`gate-identity.server.ts`, `gate-session.server.ts`), the Google/X buttons and their provider list (`providers.ts`), the `bearer()` plugin and every preview-bearer path in the client, and the `GROK_AUTH_*`, `GROK_PROJECT_ID`, `GROK_GATE_ORIGIN`, `GROK_CONNECTORS_URL`, `VITE_GROK_OAUTH` and `TOWNREPORTER_GROK_PREVIEW` variables. None of it was reachable on a self-hosted paper — every branch was behind an env var no installer sets — but the code shipped and one of its effects was user-visible: the session cookie was named after another product.
- **Every editor signs in once after updating.** The session cookie is now `__Host-tr-auth.session_token` (was `__Host-grok-auth.session_token`), and `session_data`, `account_data` and `dont_remember` are renamed with it. The browser simply stops sending the old name. A stale `__Host-grok-auth.*` cookie left in the jar is ignored rather than acted on — the request is merely unauthenticated and lands on `/login`, with no error and no redirect loop. Sign in again with the password you already have; nothing else about your account, articles or settings changes.
- **Grok (xAI) support was removed.** The SuperGrok sign-in connection is gone — its card on **Server → Writing models** and on the Models screen, its device-code login, its stored credential and its transport. `XAI_API_KEY` (and its `GROK_API_KEY` alias) is no longer read, so an install whose only writing model was that key now falls to the next rung of the ladder, which on a machine with nothing else configured is no provider at all. That is said out loud once at start-up: **"Grok (xAI) is no longer supported; XAI_API_KEY is ignored. Choose another model on the Models screen."** Anyone who wants an xAI endpoint can still add a generic OpenAI-compatible connection — that feature is unchanged and unrelated.
- **A stored Grok choice keeps loading — with one exception.** A newsroom, a `desk_jobs` row or a `model_assignments` row written by a build that still offered Grok keeps the string `grok-oauth`. Those load exactly as before and the desk normalises the retired id to **Automatic**, with the note "Grok (SuperGrok) has been removed from TownReporter, so this falls back to Automatic. Choose another model on the Models screen." Nothing throws and nothing silently switches to a provider you did not choose.
- **A stored draft batch is that exception, and it does not keep loading.** A batch queued by a build older than 0.6.63 recorded `grok-oauth` in its `runtime_snapshot` (and, before that, the SuperGrok OAuth transport with it). This build has no such transport, so the row cannot be started or resumed: pressing on it is refused with "Choose one named Codex, Claude, Local, or saved Custom AI model for this batch." That is deliberate — the alternative is running your leads on a model nobody chose. Nothing is deleted: the batch, its jobs and its drafts are all still there, and the leads can be put into a new batch with any model you have.
- **Two migrations, 0111 and 0112.** 0112 is a comment-only migration that leaves `xai_oauth_connections` in place: nothing reads it any more, and keeping it lets a failed promote put the previous build back without breaking its model picker. A newsroom that had signed in to SuperGrok loses that sign-in because the code is gone (the Models screen offered an explicit **Remove** button first); the table itself is dropped in the release after the rollout (docs/design/DEFERRED-MIGRATIONS.md). `custom_ai_connections` — where a saved API key lives — is untouched. 0111 adds `story_documents.reading_key`, the checkpoint key a redraft resumes the same reading assignment with. That column already existed on every installed paper: it was created at runtime by `ensureStoryDocuments` and by nothing else, so a database built only from `migrations/` did not have it and the first document upload had to repair it before the desk would serve. 0111 moves the DDL to where every other `story_documents` column lives. Nullable, so there is nothing to backfill — a document that has never been read has no checkpoint.
- **The server refuses to serve a database that is behind its migrations.** Until now nothing at runtime read the migration ledger back: a server started any way other than the installer or the ops script served whatever schema the database happened to have, and the gap surfaced later as a column-not-found error on an editor's save. Every request is now answered **503 "Service unavailable: the paper's database needs an update. The operator has been told what to run."** until the ledger is current, and the operator gets the file names and the command to apply them in the server log. It does not exit — the appliers already refuse to start on a failed migration, and a server that answers 503 is easier to diagnose from outside than one that vanished — and a database that was briefly unreachable at boot starts serving as soon as it is reachable again. The 503 body names no host, port, user or table.
- **The draft keeps what the model wrote, so an editor's changes can be measured.** Until now an editor's save overwrote the draft body in place, which meant the version the model produced was gone the moment the editor touched the story — and there was no way to see, after the fact, what the editor had changed or whether the drafts were getting better. One additive migration, **0119**, adds `drafts.model_body`, set once when a model writes the draft (the research write pass, the reconcile pass, the batch and desk paths) and never written by an editor's save. It mirrors `model_headline`, which already worked this way. Nullable with no default, so there is nothing to backfill and no rewrite of existing rows: a draft written before this release, or one no model wrote, simply has no `model_body`. Editing and publishing are unchanged.
- Past entries below that describe Grok or SuperGrok are history and are left as written.

### Migrations in this release

New migrations after the 0.6.83 tag: 0129 to 0134 (scoped local-model surfaces, daily-scan rotation, source scan preferences, scan source coverage, write-once meeting audio, YouTube retry), 0140 to 0144 (Dark Desk file fields, follow-up link, challenges, disposition, default limit), 0145 (editor daily-scan override, newsletter subscriptions, public read routes), 0146 to 0152 (draft lane, editorial voice mode and research scope, kill prior status and reason, quota unpause, DeepSeek 1017 pin), 0153 and 0154 (dynamic-source columns), 0155 (editor checks on drafts), and 0156 to 0158 (evidence vectors, exact-words index, story meaning vectors). All are additive.

## 0.6.83 — 2026-10-06

- **Assignment-scoped reporting packages.** A meeting or lead assignment files its research brief, coverage ledger, claim/source references, readiness and score beside the draft. Saved-document checks show the current retained-document result alongside the reporter's recorded claim status.
- **Corrections and follow-ups keep their scope.** Editors can save dated, sourced corrections, dispositions or source notes for the relevant assignment. A targeted follow-up starts a new run and keeps the existing draft, notes and checked states intact.
- **Meeting coverage uses an editor-visible action ledger.** The six existing WR1 commits add whole-meeting accounting, editor review and treatment, packet agenda grouping, vote counting, a single lead, meeting-specific procedure, plain labels, a second major-item section, and packet name/spelling fidelity.
- **Source discovery is reviewable.** The desk adds observed source inventory and source-selection signals while leaving replacement and acceptance decisions with the editor.
- Release boundaries and remaining evidence limits are recorded in [docs/releases/0.6.83.md](docs/releases/0.6.83.md).

## 0.6.82 — 2026-09-28

- Fixes from the 0.6.81 live walk: Tonight's edition rows print the names chip once; the Queue's "Looks already printed" chip wraps instead of widening the desk; "This week" keeps "St." with its name and never ends a name on "beginning"; source cards print their role in words ("Announcing source").

## 0.6.81 — 2026-09-28

- Every HTML page now tells every cache to revalidate, so a release cannot be outlived by the bytes it replaced. The front page's lead gap is closed and "This week" names each event once; a meeting story's transcript opens in full, with every timestamp a link into the video; the story workbench is the drawn screen; every reason Publish is off is listed with its own button; Dark Desk has an honest light theme; the Server screen is the drawn summary cards with each editor one door away; Today and its rail match the drawing at laptop widths; long lists render 25 at a time with Show 25 more and the Queue's selection bar; the article's "How we reported this" band is a band of the page and the front page's trust strip is gone; the first-owner setup code and recovery codes return, salted and transactional; the manual follow-up workflow is retired, open rows marked dropped with nothing deleted; the desk dialogs the drawing drew now have their press; and the "Keep reading" band's missing gutter and empty cells were fixed. Two additive migrations, 0106 and 0107. Full detail in [the release guide](docs/releases/0.6.81.md).

The packaged release note names `v0.6.81` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.80 — 2026-09-27

- The front page, desks and workbench, from nine design-review notes and worker findings. The header and grid share one measure at wide windows; the Opinion box always shows the newest opinion piece; an opinion piece publishes from its own row; the style check says why its button is off and trusts no client-sent finding; "Edit the lead" is back; every schema module warms up at boot; hand-named backups copy offsite and prune under a verified, age-gated rule; publishing refuses an empty dek, and every reader-facing dek falls back to the body's first sentence. One additive migration, 0105. Full detail in [the release guide](docs/releases/0.6.80.md).

The packaged release note names `v0.6.80` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.79 — 2026-09-27

- **The Queue's picked row is tinted, as the drawing tints it.** `docs/design/handoff-2026-09-26/design/Desk Screens.dc.html:284` builds the Queue row's whole style (`display:grid; …; padding:14px 0; border-bottom:1px solid var(--line)`) and appends `background:var(--panel)` only when the row is `selected`, so in the drawing the list is bare paper with rules and the one picked row is its only `--panel` block. The desk drew no picked state at all: the tick in the first column was the row's only sign it was in the bulk bar's set. `LeadRowView` now adds `picked` to `.lead-row` when that row's own selection box is ticked, and `.desk-ltr.astra .lead-list.roomy .lead-row.picked` is the tint. The color is not a one-line addition: the desk already paints every `.lead-row` `var(--surface)`, and `--surface` **is** the prototype's `--panel` here — the shell's own mapping is `--panel->--surface` and the values match (#f6f2e7 light, #27231f dark) — so painting `.picked` with `--panel` alone would have changed nothing on screen. What buys the tint is stepping the **unpicked** Queue row back to the page (`var(--bg)`), which is what the drawing's rows already are since they carry no fill; the picked row keeps the `--panel` block. Scoped to `.lead-list.roomy`, the Queue's own table, so Published, Scan, Drafts and Dark Desk rows keep the fill they had, and the killed row's `.dead` rule (opacity, which multiplies whatever is under it) still works. Measured on a built server in both themes, the picked fill is rgb(246,242,231) / rgb(39,35,31) against the page's rgb(255,253,247) / rgb(27,25,22); **every text color on that fill passes WCAG AA in both themes** — the weakest on the panel is the muted ink at 10.17:1 light and 8.05:1 dark, and control text on its own fill is 9.05:1 at the weakest. Nothing under 14px was added, and no unpicked row moved.
- **No migration.** `git diff origin/main...HEAD --stat -- migrations` shows no output — nothing under `migrations/` changed since the 0.6.78 merge base.

The packaged release note names `v0.6.79` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.78 — 2026-09-27

- **The front page, designer round 1** (units BX, BX2, BX3). "This week" now reads dates a document itself bears (`document_date`) in the forms an agenda, notice or filing actually carries, and, when a record's own date field is empty, reads the one date a story's own headline and dek name in their own words — never the story body. A date range or list ("Oct. 1-2", "Oct. 1 and 8") is read whole instead of cutting mid-expression, and a line that is only a place or a person is refused in favor of the story's own headline. "Around the region" and the Opinion block each hide, rather than leave a blank half, when there is nothing to show. No story anywhere on the reader's side prints the catch-all section tag "misc". When "This week" is absent the lead story's text now spans the full row instead of stopping at half width with blank space beside it.
- **Small corrections on the front page.** A grid cell's "1 read" now reads "1 min read"; the Opinion block's headline no longer repeats the word "OPINION"; **Latest stories** shows six stories plus an "All stories →" link instead of "Load more stories"; each latest-stories row's date prints once, in the meta line; a configured county now prints as configured instead of the word "County"; three promotional strips are removed from the front page (their content is still reachable from the top bar and footer); **"Useful around town"**'s two links move into the footer. At 390px the top bar fits in two rows instead of three, and the geography pills scroll sideways in one row instead of wrapping.
- **A CI fixture stopped reading the machine's own pointer.** `scripts/ci-stage-start.ps1` scenario 4 read the real machine's `%LOCALAPPDATA%\TownReporter\staged-copy.json` record instead of a fixture value, so it passed or failed depending on whether this machine had ever staged a copy. It now points `LOCALAPPDATA` at its own temp folder for the run and restores the real value afterward.
- **No migration.** `git diff origin/deepseek/redesign-mount-a..HEAD --stat -- migrations` shows no output — nothing under `migrations/` changed since the 0.6.77 merge base.

The packaged release note names `v0.6.78` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.77 — 2026-09-27

- **The redesign's dialogs reach Today, the Queue and the nav** (units BN, BN2). Today's **+ Add a lead** and **+ New story** now open the drawn dialogs in place instead of linking to the legacy form or navigating away; **Hold H** on a Today row and **Hold with a reason** on a Queue row both open **Hold this lead**; the Queue row's **More ▾** gains **Hold with a reason**, **Send to Dark Desk**, **Start an AI follow-up** and **Kill with a reason**; the left rail and the phone bar both carry their own **+ New story**; the Follow-ups rail on Today reads real findings instead of sitting empty; and a row's **More ▾** panel no longer clips at the bottom of a short list.
- **The drawn Kill dialog replaces the last plain status write** (unit BW). **Kill X** on a Today row, the **X** key, and the Queue row menu's **Kill with a reason** all open the same **Kill this lead** dialog — four quick reasons, a reason in your own words, a link — with the reason landing in the lead's existing `kill_reason`/`kill_reason_url` fields. This unit also merges the BN/BN2 mount work (built against an older tree) with everything 0.6.76 shipped, resolving three conflicting files as unions rather than picking a side.
- **No migration.** `git diff 45b8d3ed..HEAD --stat -- migrations` shows no output — nothing under `migrations/` changed since the 0.6.76 merge.

The packaged release note names `v0.6.77` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.76 — 2026-09-27

- **Redesign phase 2a: the desk shell, Today and the Queue** (PR #122). The left nav follows the drawn order with live counts and a pinned phone bar on narrow widths; **Today** opens on the four-step strip **Pick leads / Draft / Check / Publish**; the **Queue** keeps its **Open / Held / Killed / ≈ Printed / All** segments with the bulk strip moved to its own row, plus new dialogs for drafting the selected leads and filing a lead by hand. The batch panel's **Dismiss** button is now the plain outlined style instead of the yellow primary (audit finding BS-001).
- **Redesign phase 2b: the story workbench** (PR #124). One column in the drawn order, with a **Lead / Draft / Check / Publish** stepper derived from page state. **Redraft** now opens a dialog asking what should change and keeps the editor's own headline by default. A **Preview** dialog shows the story before publish, and the sticky publish bar lists **Saved / Evidence checked / Names reviewed / Preview viewed** with an inline print confirm. The legal-removal dialog is drawn as the design here too.
- **A legally removed story now says so on in-app navigation** (commits e6bca61f, 01a957eb). Reaching a removed slug by a link inside the paper, or by pressing **Back** to a story that was live when opened, now shows the same removal notice the story's own URL already gave as a 410, instead of the router's ordinary "not in this edition" panel — and no longer leaks the removed story's headline or summary into the page's share-card tags. New CI job, `legal-gone-nav`, walks this path in a browser.
- **No migration.** `git diff d5ff81bc..HEAD --stat -- migrations` shows no output — nothing under `migrations/` changed since the 0.6.75 merge.

The packaged release note names `v0.6.76` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.75 — 2026-09-27

- **The Queue's batch panel stops showing finished work as if it were still open.** Under "Draft selected", the panel loaded the newsroom's latest batch and drew every job in it forever — including stories the paper had already printed or that an editor had killed, each still carrying a **Redraft** button. Published and killed stories now drop out of the panel, the panel draws nothing once that leaves the batch empty, and a batch that is still running is shown exactly as before.
- **A finished batch can be put away.** A **Dismiss** button appears once every item in a batch is done, sets one nullable `dismissed_at` timestamp on the batch row, and the next batch an editor starts is a new row that shows normally.
- **One additive migration**, `0104_draft_batch_dismissed.sql`, adds the nullable `dismissed_at timestamptz` column to `draft_batches` and runs on start. `git diff 34d2d7ea..HEAD --stat -- migrations` shows only that file changed under `migrations/` since 0.6.74.
- **A new CI job, `batch-published-panel-e2e`**, drives the owner's own path — one desk, one Custom AI connection, two leads, one batch, one of the two stories printed — against a fake OpenAI-compatible provider and a fresh, DATABASE_URL-free database, and fails against 0.6.74 exactly where the owner did.

The packaged release note names `v0.6.75` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.74 — 2026-09-26

- **The desk's five main screens follow the redesign drawings** (phase 2c). **Opinion**, **Sources & scan**, **Published**, **Server & newsroom** and **Dark Desk** keep every action they had; what changed is the arrangement on top of it — the same panels, row shapes, filter chips and button family the rest of the desk already uses. **Opinion** draws two doors under the rule and a **Claims missing** chip with **Repair claims** on a piece whose appendix is not filled in. **Sources & scan** shows its four filters as chips with live counts over rows carrying the source, the town, its state and two row actions. **Published** shows the same four filters over the drawn columns. **Server & newsroom** keeps all twelve panels, laid out two-across with a jump strip. **Dark Desk** shows the drawn rail beside the open file and the drawn **Decide** panel; "Nothing here prints." is unchanged. **No migration, no new color, no new route, no action removed.**
- **The paper no longer waits behind a nightly backup.** An editor opening the leads page while `pg_dump` ran did not get an answer until the dump finished, because nearly every page's first database call ran `alter table ... add column if not exists` — the strongest lock there is — against a table `pg_dump` held a read lock on. The paper now records, per batch of statements and per database, that the batch has already run, and skips it after the first call in a process. Sixteen modules move to the new helper, `ensureSchemaOnce` (`src/lib/db.ts`); no statement's text or order changed. Proven by a test that holds the same lock `pg_dump` holds and calls the public read through it: it did not return in two seconds before this change, and returns at once after it.
- **The watchdog knows its own server.** It compared a path written with forward slashes against a Windows command line reported with backslashes, so it could never recognize its own stalled server and logged "not this app -- not touching it" instead of restarting it. It now asks the shared, slash-normalizing predicate the rest of the ops scripts already use.
- **A backup that fails cleans up after itself.** A dump that died part way used to leave its half-written file, renamed `.incomplete`, with the newest two kept "for inspection" and never read — and a database down at 2 AM could leave 300 MB of half-written dumps 288 times in one night. The backup library now logs the file's size and its last 2 KB as text before deleting it, and sweeps any leftover `*.sql.incomplete` from the folder a dump was just attempted in. A real backup or a hand-named safety copy is still never deleted.
- **Every sourced claim on the Reporting tab gets a readable link, Pull and Add to notes.** Each claim's source now shows the short site name as its link text, with the full address on hover. **Pull** reads that exact source page through the existing ingest guard — the same safety checks as any Pull, no new model call — and drops its text in the box under the story. **Add to notes** writes `<claim> — <url>` as one reporting-note line, once. New CI job `claim-sources-pull-0674` proves the path end to end against a fake provider.
- **Redraft now reads the editor's own reporting notes for an ordinary story.** Before this release, lines an editor added to the reporting notes never reached Redraft outside a meeting story. They now reach both prompts Redraft can take, labeled as leads to verify rather than evidence.
- **No migration.** `git diff 5629cc79..HEAD --stat -- migrations` shows nothing under `migrations/` changed since 0.6.73; the ledger stays at `0103_read_hourly.sql`. No model was called or loaded to build or check this release outside the one browser walk that exercises Pull against a fake provider.

The packaged release note names `v0.6.74` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.73 — 2026-09-26

- **A follow-up can now be an agent, not just an ask** (phase 6). Until now every follow-up was the same thing — who was asked, what they owe, when it is due — and the editor drove all of it. **Follow-ups** keeps those rows and adds a second kind beside them: **+ New AI follow-up** names a question and a method, and from then on the desk works it on a schedule and reports what it finds. **Re-check pages** watches the pages the editor names and says when one changes, on the page-watch engine the desk already had — the same capture, the same OCR, the same "unchanged / changed / refused" vocabulary — rather than a second crawler. **Search public records** runs the desk's own web search and has a model read the hits and decide whether any actually answers the question. **Watch for next agenda** watches a meeting body's portal and reports when a new agenda is posted, PrimeGov portals today, which is what the daily scan's meeting capture already reads.
- **"Nothing changed" and "could not check" are different cards.** An agent that got where it was going and found the page unchanged is **healthy** — "Checked · no change". An agent that could not read the page at all is **not**: "Could not check", the real reason on the card ("The page timed out.", "This build can only watch PrimeGov portals."), and a **Retry now** button. A follow-up that has been quietly failing for a week must not look like one that has been quietly working. The state is five values rather than a boolean "found something", and each card belongs to one of four filters — **Active**, **Found something**, **Could not check**, **Stopped** — with a 4px left border in the state's color, the method line ("Re-check pages · every 2 hours"), the question in the editor's own words, the latest result, the linked story and the next check.
- **A finding goes to the story's reporting notes, and it never publishes.** An agent that finds something writes one line into that story's **reporting notes**, through the same column and the same helpers the notes panel uses, and the card's **Review finding** button goes there. Nothing in the feature writes an article, a draft or a lead — there is no publish path out of it at all — and the screen says so in its first paragraph.
- **The nine editor dialogs the redesign draws are built, and no screen mounts them yet** (phase 4). **New story** in three tabs (write it with AI, write it myself, paste it in), **Add a lead**, **Add sources to watch** with a preview table showing what will be added before it adds it, **Add to this story** where the first press writes nothing and the second saves exactly the bytes the editor read, **Start a Dark Desk file**, **Hold this lead**, **Headline**, the **More ▾** lead-row menu, and the **kill pattern** under a source. Each is an exported component under `src/components/dialogs/`, and **nothing an editor can reach today changed** — the screens that mount them are other phases' work. Six server functions stand behind them — `addLead`, `holdLead`, `sourceKillPattern`, `findSources`, `weaveIntoStory`, `chooseHeadline` — each with a schema beside it and a `perform*` beside that, so the decisions are tested with a fake database and a **counting** model: that is how "the model is not asked again on the confirm press" is asserted rather than described, and how "the kill pattern writes nothing" is asserted as zero writes. `weaveIntoStory`'s mode is **required**, so a request that forgot to say "paste in as-is" cannot default into a model call. The kill pattern always prints **both** numbers — how many leads were killed from a source and how many of those were killed for a bad-source reason — because a source with nine kills and none of them its fault is a source to keep. **No migration** for any of this: the hold reason rides in the lead's existing notes rather than a new column.
- **A Stats screen that counts readers without naming one** (phase 7), at `/desk/stats`: a range control (Today / 7 days / 30 days / 12 months) with Export CSV beside it, then the live panel, the summary cells, the thirty-day chart, the story read-through table, the three bar panels, the hour-by-day heatmap with its one-line takeaway, and the trust signals, with **Section chosen by hand** and **Saved reports** untouched. **"Reading right now"** is computed in memory on the server over a rolling thirty-minute window and is never written with any key that could name a reader — so the window empties when the server restarts, and on a site with more than one server process each process sees only its own readers. **Visits** counts page loads whose referrer is not this paper's own host; an empty referrer counts as outside, and the page says so, because a link pasted into a text message looks the same as a bookmark. Arriving from one of our own story paths is **Read another story**, a recirculation and not a visit, and **Left without reading** is a load whose active reading time was under ten seconds. **There is no daily unique count anywhere**, because computing one would require exactly the identifier the rule forbids; **returning readers** is not measured, and the panel under **What we never collect** says so in those words. The location panel prints that **the paper does not look up where readers are** and offers nothing else — there is no GeoIP database and the IP is not read for any purpose.
- **The paper's section links stay on one line, and Dark mode joins the top bar.** The paper prints 21 sections and the row wrapped to three lines at 1280 on real data. It is now one line at every width, because the nav decides the cut by **measuring the links it has just rendered** rather than by a fixed count, so the row holds whatever the labels and the font do; what does not fit goes behind a 44px **More sections** disclosure that is keyboard reachable, reports `aria-expanded`, and returns focus to itself on close, and below 900px the nav is hidden and the existing "Explore the publication" menu carries the whole list, so the mobile path is unchanged. The article page wrapped its section links onto a second line under the logo; both rows now render the same nav, on the masthead row beside the wordmark. **Dark mode** joins Search, Saved and Editor's desk in the top bar as a one-press switch that flips the same reader preference the reading dialog's Light/Dark pair writes, says `aria-pressed`, and names the mode the press will give you. The same button fixed the reason the toggle did not repaint the **article** page: `refreshReader()` re-renders the appearance provider, which is the button's own ancestor, and that render reads the stored dark bit for itself, so a write queued inside the state updater had not happened yet and the provider re-read the old value; writing storage in the handler, before any state change is queued, makes the value the provider reads the value it just published. Measured on the built paper, the article page had stayed dark at all five widths and the front page had passed only by luck of an extra render.
- **Two additive migrations, and they run on start.** `0101_ai_follow_ups.sql` adds eight nullable columns to `follow_ups` — the agent kind, its targets, its schedule, its model pick, its last and next run, its last state and its finding — and `agent_kind` is null on every row written before it, so those rows keep rendering as **Manual asks** and the status check is *widened* to the union of the old and new vocabularies rather than rewritten. `0103_read_hourly.sql` creates two hourly aggregate tables, `read_hourly` and `trust_signals_hourly`, and neither has a column for an IP, a user agent, a cookie, a session or any id. **`0102` is not used.** Follow-up runs are **in-app jobs**, not a new service: a `follow-up` job in `desk_jobs`, reporting progress through the job card and honoring the editor's Stop, scheduled by the daily scan's existing pattern. Three rules are enforced in one place — follow-ups run one at a time, never alongside a running draft, and a `running` row whose worker died is put back after twenty minutes, twice the run's own hard cap, so a slow-but-alive run cannot be mistaken for a dead one — and a refusal is reported in words rather than silently doing nothing. **No new scheduled task, service, program, port or installer step.**

The packaged release note names `v0.6.73` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.72 — 2026-09-26

- **The paper and the desk are one product in dark mode, and the type is the design's own.** Dark mode was pure black behind pure white; it is now a warm near-black ground (`#1b1916`) with warm off-white text (`#e8e6e1`) and panels one step up (`#27231f`), and **the desk and the public paper use the same pair**, so moving between them no longer looks like two different products. Headlines and UI are Bricolage Grotesque (500/700/800) and body text is Literata (400/500/600 roman, 400 italic), both **self-hosted** — 14 `woff2` files served from this app, so no request to `fonts.googleapis.com` leaves it and the page renders in the intended faces on a machine with no internet. Fraunces and Source Serif 4 are gone from `public/fonts`.
- **"Checked, nothing changed" no longer looks like "could not check".** The desk had collapsed two state colors into one, so every attention state painted the same red as a failure. Amber and red are now distinct in **both** themes, and the three notices carry three shapes: **could not check / failed** is a 2px **dashed red** border, **attention** (held, expiring soon, needs review) a 2px **solid amber** border, and **checked, nothing changed** a 1px **solid green** border.
- **The front page and the article page are re-laid out to the handoff** (phases 0 and 1). Both were rebuilt over the routes and data that already existed — every route, read, provenance and correction feature is still there — and what changed is the layout, the type scale and the surfaces: a bled masthead row, a yellow-ruled lead at 800, a three-column section, a "This week" ink block, a six-cell story grid with section tags, an "Around the region" band, the opinion panel, a twelve-row river and an ink footer; and on the article page a breadcrumb + section tag + byline bar over three tracks — the sticky "In this article" jump list, the body with "How we reported this" as a source-card grid, and an aside carrying "Dates in this story". Corrections, the share panel and "Keep reading" keep their headings and anchors (`#story-corrections`, `#related`), so every existing link still lands. **A headline weight defect was fixed on the way**: the lead inherited `font-weight: 500`, a weight the scale does not use, and now reads 800; every headline the paper prints was then measured — 280 rows, all in Bricolage Grotesque, every one 700 or 800, no 500 anywhere.
- **The geography pills finally filter, on a new `area` tag carried by each printed story.** The pill row (Longmont · Nearby · Boulder County · Colorado) has been on the paper since the first build and has never been able to filter anything, because a printed story carried nothing that said which ground it stands on. `migrations/0098_story_area.sql` adds a nullable, newsroom-scoped `articles.area` plus a partial index over published stories — additive only, nothing existing is rewritten. **A story with no area counts as the home town (Longmont)**, which the owner ruled, and which keeps the Longmont pill honest for the stories already printed instead of inventing a value that claims a person chose it. The editor sets it at publish, with one select on the publish step that is already there. **No pill pressed is the whole paper**, and pressing one adds exactly one `aria-current` and an "Everywhere" link back.
- **"This week" and "Dates in this story" read one thing: the dated records of published stories only** — `document_date` in `articles.provenance_json`, both queries carrying `status = 'published'` and a newsroom scope. No meeting calendar and no unpublished lead can reach either panel. The front page asks for the next seven days on the paper's own calendar, swept over the newest 60 printed stories; the article page asks for every date the one story carries. Both stop at twelve rows. Usually the front-page panel is empty, and it says so in words rather than printing a calendar this schema does not have.
- **A desk job now shows what it is doing, and can be stopped** (phase 3). A job used to show a spinner and one overwritten sentence, with no bar, no list of what the job would do, no way to tell a slow model from a dead worker, and no way to stop a twenty-minute call. `migrations/0099_desk_job_progress.sql` adds nullable progress columns to `desk_jobs` — the ordered stage labels, the current index, a percentage, a one-line "now" step, a heartbeat separate from the reclaim window's `updated_at`, a cancel flag and the result's href — plus a partial index over running jobs; `stage` stays and stays the sentence an old row shows. One card renders all four states: **running** (chip row with the current chip marked, a determinate bar when the percentage is known and an indeterminate one when it is not, `Now:`, `Last activity m:ss ago`, Cancel), **stalled** (no heartbeat for 60 seconds — a stall is not a failure, so Keep waiting / Retry on next model / Cancel are all still offered), **done** (`Your draft is ready`, Open → the result the server chose) and **failed** (the provider's own reason, Retry, Retry on another model). **Cancel now reaches a call already in flight**: the same 12-second tick that says `Waiting on <model label> · 42s` asks whether the editor has asked to stop and abandons the wait, and the existing failover machinery is reused rather than duplicated. A row with no heartbeat is never called stalled — null is "no evidence", not "very quiet".
- **One screen answers "which model does what"** (phase 5): **Models**, at `/desk/models`, reachable from **Server settings** and the desk navigation, with two tabs. **Who does what** is one row per job — the daily scan & lead filing, lead scoring & duplicates, story drafting, the opinion, the evidence check, headline suggestions, Dark Desk research, AI follow-ups, document reading & OCR, and video & meeting transcripts — each carrying a **First choice** with an **effort** select beside it, then **Fallback 1** and **Fallback 2**, and a **live state** chip (✓ Ready, ! Slow, Sign-in expired, Not built yet). The desk tries the first choice, then the fallbacks, and records which one actually ran; **a content refusal is final and never falls back** — asking the next model the same question would be shopping for a different answer. **The effort list is the exact model's**: a level the model does not declare is never sent. A setting the desk can no longer use says so, in amber, on its row, rather than quietly running something else. **AI follow-ups** shows its row as "Not built yet" instead of a picker, because the desk has no follow-up runner yet — the row is the plan, not a setting. **Connections** is the tab that used to be "Writing models", now in three groups: **Frontier · API key**, **Subscription sign-ins (OAuth)**, and **Local & self-hosted**, with every existing action kept. **There is no Load button and no Pull button anywhere** — the desk reads what a server reports and never tells it to load a model into anyone's GPU.
- **`migrations/0100_model_assignments.sql`** holds at most three ranks per job per newsroom — rank 0 the first choice, 1 and 2 the fallbacks. It is **additive and optional**: a newsroom with no rows behaves exactly as the desk did before. The order a run resolves in is **an explicit per-run pick, then `model_assignments`, then the surface default and Automatic**, and effort is validated per exact model every time it is read. Nothing in the screen or the table names a model — every option comes from the provider registry and the newsroom's own `custom:<uuid>` connections — so a retired provider cannot be offered by a picker written before it was retired. **Grok is in no picker** at any rank.
- **0.6.71's local-model picker ships live in this release.** 0.6.71 was published but never put live, so the picker recorded in its guide — a model in memory reading `<id> · loaded`, **Use whatever is loaded** as an ordinary pick stored with a sentinel rather than a new column, and the desk stopping before the call rather than asking a server for a model that is not loaded — reaches the paper with this one.
- **Three additive migrations, and they run on start.** `0098_story_area.sql` adds the nullable `articles.area` and its published-stories index; `0099_desk_job_progress.sql` adds the nullable progress columns and the running-jobs index to `desk_jobs`; `0100_model_assignments.sql` creates the job-to-model assignment table. Every change is nullable, or creates a table that did not exist, or is a default that only adds a value, so everything that predates this release reads as it did. **No new scheduled task, service, program, port or installer step.** No model was called and no model was loaded, unloaded or pulled to build or check this release: the checks ran against fakes, fake catalogs and fake servers, a fake clock, and PGlite.

The packaged release note names `v0.6.72` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.71 — 2026-09-26

- **The local model list says what is loaded.** Choosing **Local model** listed every model on disk with nothing to say which were in memory, and the word "loaded" appeared only in an option's hover title — the load state was already known, because discovery has always read LM Studio's `/api/v0/models` and Ollama's `/api/ps`, and it simply never reached the list. A model in memory now reads `<id> · loaded`, with the id still first because that is the part an editor is choosing between, and inside each server group the loaded models sort ahead of the rest, by id within each group.
- **"Use whatever is loaded" is the first choice, and the new default.** It is the default when nothing has been stored and a local server reports a loaded non-embedding model; when nothing is loaded the default is unchanged — the preferred cloud model, else the catalog's own — and the help line says which model it is using and why. The help line under the select now answers the question in words for each of its states: loaded now, not loaded, no load state reported, a cloud model, which model **Use whatever is loaded** is pointing at, or which model a run would fall back to.
- **No migration: it is stored as an ordinary pick.** The choice is written to the model-choice table the picker already writes, as a sentinel with `*` in both halves of `base_url` and `model_id`. Those columns are plain `text not null` with no value constraint, the save validator accepts any two non-empty strings, and a real pick always carries a server address, so the sentinel cannot collide with one. No column, table or index is added, and everything a newsroom has already stored still reads as it did.
- **It resolves at call time, and the receipt names the model that ran.** The sentinel is resolved through the same function the Automatic rung already used — LM Studio before Ollama, in that order — so a model loaded after the picker rendered but before the run starts is picked up; the receipt then names the model that actually answered, `Local model (halo-brain-35b)`, as the rung does.
- **The desk never loads a model, and never substitutes one silently.** A hand-picked, non-cloud model on a server that reports load state, when that report says not loaded, stops before the call with *"`<id>` is not loaded in LM Studio. Load it there, or pick Use whatever is loaded."*, and **Use whatever is loaded** with nothing loaded stops with *"Local model: nothing is loaded in LM Studio or Ollama. Load a model there, or pick a model."* Each is the desk's own complete sentence and reaches the operator as the guidance line. A server that reports **no** load state — llama.cpp — behaves exactly as before, and an Ollama Cloud pick is never blocked. Moving someone's loaded model is the operator's decision and not the desk's.
- **What a reader sees.** Nothing. Every change here is on the Editor's Desk's model picker: the option text, which option is first, which is the default, the help line beneath it, and the sentence a run stops with. No reader-facing page, feed or published article changes, and no existing article's saved model setting is rewritten.
- **No migration, no new scheduled task, service or program.** The newest migration remains `0097_suggested_source_origin.sql`, which shipped with 0.6.70; nothing newer was added. No new background job, port or installer step. **No model was loaded, unloaded or called to build or check this release**: every check ran against fake catalogs and fake servers.

The packaged release note names `v0.6.71` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.70 — 2026-09-26

- **The correction box no longer starts empty.** Opening a correction shows two short lines above the note — **What was wrong** and **What is right** — and two buttons that fill the box from them. **Suggest wording** asks the story model, through the same Automatic provider ladder every other call site uses, for one note in the paper's voice built only from those two lines and the story it can see and forbidden to add a fact of its own; the answer is read back with the same care as a headline suggestion — a fenced block, a "Correction:" label, quotes, a lead-in sentence and anything after the first line come off, and a list of options, a fragment or a paragraph longer than the schema allows is refused rather than offered. **Use a plain note** writes *An earlier version of this story said … In fact, …* with no model and no network call, which is why it is a second button: one button cannot both leave the box untouched when the model is unreachable and fill it with no model at all. The note goes **into the box**, never onto the paper, until **Publish correction** is pressed, and every press says what happened, including *"The story model could not be reached just now, so no wording was suggested. Your box is exactly as you left it."* — with the box genuinely unchanged.
- **A correction can fix the story text, in the same transaction as its note.** **Also fix the story text** is a second checkbox, **off unless the editor turns it on**, so the default stays today's note-only behaviour. On, it opens the printed body in an editor already holding the story as it printed. One press of **Publish correction** then publishes the note, updates the body and writes the old body to the new append-only `article_body_history` table — with who, when and the correction that justified it — in **one transaction**, so the desk cannot reach a state where the text changed without its note or the note without the change it promises. The slug never moves, so no link breaks; a fix that is unchanged (including whitespace-only) or blank is refused in a sentence an editor can act on, and a refused press writes neither half — no note, no text change, no history row.
- **YouTube is read through Google's own service.** The desk scraped the channel tab HTML, read the public `videos.xml` feed and listed the channel with yt-dlp as a last resort; all three are unofficial, so the documented YouTube Data API v3 is now the first choice and those three become the fallback. **Server → YouTube** is a new settings panel with **Save key**, **Test** and **Remove**, the line *A key is saved.* or *No key.*, and *YouTube units used today: N of 10,000*; the key is encrypted with the helper the custom AI connections already use, under the installation's authentication secret, and is **write-only** — no screen can re-display it. `YOUTUBE_API_KEY` in the app environment overrides a saved key, and saving a new key clears any recorded quota refusal so last week's refusal cannot keep the desk on the feed.
- **Discovery costs at most three calls, one unit each, and never `search.list`.** A channel by id, handle or username; its newest 50 uploads from the uploads playlist; then the details for those videos — title, description, published, duration, and whether a video is upcoming, live, ended or an ordinary recording. Google's "Deleted video" and "Private video" placeholders are dropped. `search.list` costs 100 units a call against a 10,000-unit day and those three answer every question the desk asks. The key travels in the `x-goog-api-key` header, so it cannot appear in a printed request, a redirect chain, a log line, or the text of an error — including an error Google itself writes. Capture readiness asks the same service first and falls through to the player page and yt-dlp when Google says it does not know yet.
- **No key, a bad key, a dead network, a spent allowance — all fall back, and the receipt says which ran.** The channel tab, the public feed and the yt-dlp listing run unchanged, and the scan receipt and the meeting-capture coverage line say *Read YouTube with the official API.*, *… Read the public feed instead.* or *No YouTube key; read the public feed.*, so a thin listing is never left implying that Google answered. **Quota is terminal for the Pacific day**: a refusal is recorded against today's Pacific date and the desk answers from the feed without calling Google again that day, resetting when the day rolls over rather than on a timer. **Test** always asks Google even on a refused day, because a person pressing it is asking a direct question, and that call is counted like any other. Transcripts and media are unchanged — yt-dlp and the caption tools still fetch captions and audio, which the API cannot do for videos this desk does not own.
- **The scan, the research pass and the Dark Desk now record why they suggested a source, and who did.** One additive migration adds seven nullable columns to `sources` — the model's one sentence about what the page offers the paper, the suggester (**the scan**, **the research pass**, **the Dark Desk** or an editor), the scan run or lead it came from, the section the model guessed, and the review stamp and note — plus a partial index over waiting suggestions, which is the review list's own query. Every row that predates this release is empty in all seven, and the desk says so in words: *No reason was recorded when this was suggested*, and `not recorded` where the suggester is named. The scan's own reply now asks for a one-sentence reason and a section key, both optional, so a reply written before this release still parses as a suggestion with no reason and no guess; the guess is kept only when it names a section the run accepts, because the review screen preselects the picker with it.
- **One door for three passes, holding the rules each caller would otherwise have to remember.** The research pass and the Dark Desk filed no suggestions at all before this release; now all three go through one insert. **A page, not a URL string**: the same page written with `http://`, `https://` or `www.` is one page here, and a page this newsroom already has, at any status, is not proposed again. **A results page is not a page**: search engines and any host's search endpoint are refused, while a homepage or a section front is not, because an agenda index is exactly what the owner wants watched. **A social profile only for a paper that watches social sources**, read from the one place that decides what counts as a social source — and "watches" means **accepted**, so a dropped row is not a standing decision and a suggestion already waiting is not one either. **Nothing a pass did not read**: the research pass proposes what it opened and cited, and the Dark Desk proposes the pages it read while developing a file, capped at twelve, each with a reason naming the file.
- **A screen that can clear a backlog of 175.** The **Sources** page's third group is now **Suggested sources: N** — newest first, so the run that just finished is at the top. Each row carries the reason, the suggester and its lead, and the section guess, which starts the section picker. **Anyone / The scan / The research pass / The Dark Desk / Not recorded** filter the list. Per row: **Accept to \<section\>**, **Reject**, and an optional note saved with either. For a batch: **Select \<title\>** on each row or **Select all N**, then **Accept selected** or **Reject selected**, with one section picker for the batch. Every press reports itself — **Saving…**, then *Accepted 3 suggestions and filed them under Council*, or **Nothing was changed:** and why. A batch is **one transaction**: status, review stamp, note, section link and the section revision all commit together or not at all, so the screen can say nothing was changed and be telling the truth. A row sent back to waiting clears its review stamp rather than leaving a reviewed-at on a row waiting to be reviewed, and the section half stays **owner-only** — an editor who is not the owner sees the guess as a note rather than as a picker they cannot use.
- **A news draft is measured before it prints.** Code measures first, the model rewrites second, code measures again; a model never decides what counts as a fault. The checks are unnamed attribution, importance-only sentences, participle tails, dressed-up verbs, filler words, synonym cycling, paste artifacts, tracking parameters and URL redirects, paragraphs over the form's cap, sentence-length variation, a missing short-next-to-long beat, and six-word repeats, with thresholds held as named constants marked in the file as starting values rather than findings of fact. **Quoted text is never a finding** — quotations are the source's words, the audit reads past them, and a repair is refused if it alters one.
- **The repair is bounded and can be refused.** If anything needs fixing, **one** model call receives only the findings and returns the corrected body, and the audit runs again: at most **2** rounds. A repair is rejected and the previous text kept when it flattens the sentence rhythm or changes any quotation, number, name or URL, and it may not add facts. The story page shows a plain **Style check** list — *"3 things to fix:"*, each finding's location, its sentence and the words it came from — with review findings under a fold, reusing the existing panels and adding no layout. **Fix these with the model** runs one round on demand; nothing auto-publishes, the editor may ignore every finding, and the result is saved as an ordinary draft revision with the desk saying so. The findings and the before/after measurements are stored with the draft, a draft that still has findings gains the review reason `style-audit-open`, and **no migration was added** for this — `research_json` already exists. The audit judges whether a draft *reads*, not whether it is true; truthfulness is the evidence check's job, and Opinion pieces have their own path and were not touched.
- **What a reader sees.** Nothing new. A note-only correction is exactly what it was: the note on the article page and on `/corrections`. A correction that fixed the text shows the corrected story plus the same note, and the words the story used to carry are **not printed anywhere**, which is the choice 0.6.67 already made for headline history. A suggestion is a desk-only row — never fetched, never scanned, never published until an editor accepts it, and accepting it only puts the source on the watch list for the next scan.
- **Three additive migrations, no new scheduled task, service or program.** `0095_article_body_history.sql` creates the append-only table a corrected body is written to, with its article index. `0096_youtube_data_api.sql` creates `youtube_api_settings` — one row per newsroom holding the encrypted key and the Pacific day Google last refused for quota — and `youtube_api_usage`, units per newsroom per Pacific day. `0097_suggested_source_origin.sql` adds the seven nullable `sources` columns and the partial index over waiting suggestions. Every change is nullable or creates a table that did not exist; none has a default and none rewrites an existing row, so everything that predates this release reads as "not recorded" rather than as a decision nobody made. No new background job, port or installer step.

The packaged release note names `v0.6.70` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.69 — 2026-09-26

- **A story the scan finds twice is filed once.** Two findings in the same scan run that are the same story become one lead with both source URLs kept on it, instead of two leads — the case behind leads 207 and 212 on 2026-09-25, filed twice from the same headline and city page, one of them printed as article 73 while the other sat at NEW.
- **A finding that strongly matches a lead you killed is no longer dropped in silence.** If it carries a concrete fact the killed lead did not have — a date, a dollar amount or a number — it is filed in Held, labelled **"Developing: new facts on a story you killed"**, linked to the old lead and showing the old kill reason. A reworded why is **not** a new fact, because the scan rewords its own why nearly every time it re-finds a story; a killed lead whose concrete facts are unchanged is still folded into the old one, and the scan summary says so in those words. A strong match against a live lead behaves as before.
- **An index or section page is not a shared source.** A crime list, `/news/`, a `/category/…` page, a site root or an RSS feed has no article slug, so it no longer counts as "the same URL" when the scanner decides two findings are the same story — the case behind leads 218 and 209.
- **The Queue says what it means.** The NEW row no longer shows **≈ PRINTED**: it says **"Looks already printed: \<headline\>"**, links to the article, and offers a one-press **Kill as duplicate** that records the reason ("Duplicate of \<headline\>") and a link to the piece it was killed against, with saving, saved and failed each said on the page. The **Held** tab carries a count badge, so held work is not hidden behind a tab, and a killed lead that has come back shows **"Came back N times"**.
- **Compare is a comparison.** It opens a side-by-side view of both leads on the page you are already on — headline, why, sources, filed date, status and kill record for each — with three presses: **Not a duplicate — move to New**, **Same story — kill this one**, **Newer facts — reopen the old one**. A refused press says so in a sentence, in the editor's words rather than the server's, and reopening is offered only for a killed lead.
- **A killed lead still shows what it was.** Its page replaces *"This lead was killed. Nothing to draft."* with the lead itself — headline, why, sources, when it was filed — plus when and why it was killed and a **Reopen** button; after a reopen the record stays and says the kill was undone.
- **The hash check no longer needs a PowerShell module.** `ops/promote.ps1` and `installer/Install.ps1` checked a download with `Get-FileHash`, which is missing from a Windows PowerShell 5.1 session whose `PSModulePath` came from PowerShell 7 (measured 2026-09-26), so a promotion or an install stopped at the first hash. Both now hash with the same .NET SHA-256 code `ops/lib-backup.ps1` already used; the installer carries its own copy because it cannot dot-source `ops/`.
- **Hand-named backups get an off-disk copy too.** A safety copy named by hand — the kind made before touching anything risky — was never copied anywhere. Every other `*.sql` and `*.dump` in the local backup folder now goes to `<offsite>\other-safety-copies\` with the same discipline as the nightly series: written as `.partial`, verified by size and SHA-256, then renamed onto its real name; a file already there with the same hash is skipped, the keep-three local prune never counts them and never deletes them, and nothing on the second drive is deleted by any code path.
- **The test copy on 3100 comes back after a reboot.** `ops/stage.ps1` restores a backup over the test copy, so running it at boot would wipe test data; the new `ops/start-stage.ps1` is **start-only** — it starts the already-staged copy with the environment and database `stage.ps1` recorded, and does nothing and says so when nothing was ever staged. It is reached by hand, by a **Start the test copy** button on the Control page, and by the five-minute watchdog (no new scheduled task), starting only when 3100 is not answering **and** the paper on 3000 is healthy, at most once per 30 minutes, and checking the command line of whatever holds 3100 first — anything that is not ours is left alone. The 3100 card now says **down — the watchdog will start it**, **starting**, or **up, version X**, and the two other cards that assumed 3100 never runs were corrected.
- **The staged copy is found wherever it was staged.** The watchdog runs from the live checkout, which has no state file because a build never happens in production — so after a real reboot there was nothing on 3100 and nothing that would bring it back. `ops/stage.ps1` now writes `%LOCALAPPDATA%\TownReporter\staged-copy.json`, naming the checkout, port, commit, version, database and time of the copy it brought up (tmp file then rename, so a reader never sees half a file), and `ops\stage.ps1 -Stop` removes it. The watchdog, the button and the Control page's 3100 card follow that pointer through one gate in `ops\lib-stage.ps1`, and it is not trusted on sight: the path must be absolute, under `C:\Users\scott\Desktop\Code\`, a TownReporter checkout that is not the live paper on 3000, with an `ops\.stage.json` agreeing on port and commit plus a `.output\server\index.mjs` build and its own `ops\start-stage.ps1`. Any failure starts nothing and says the plain reason once; no pointer at all is silence.
- **"Local model" means whatever LM Studio has loaded.** The middle rung of the writing ladder was fixed to `halo/qwen3.6-35b-a3b`, so it skipped all day while another model was loaded, and asking for the named model would have paged a 35B in from disk. The rung now reads LM Studio's own load state — the native `/api/v0/models` listing, which says what is in memory rather than what is on disk — and runs the loaded chat model, never an embedding model; two loaded picks the lowest id so two calls in a row pick the same one, zero loaded skips the rung with "Local model skipped: nothing loaded in LM Studio", and the picker entry, the job receipt and the Control page's LM Studio card name what ran. `TOWNREPORTER_QWEN_MODEL` still pins the rung and is skipped unless LM Studio reports that model loaded. Nothing asks a local server for a model that is not loaded, and nothing loads or unloads one on the owner's behalf.
- **One additive migration.** `0094_lead_kill_record.sql` adds four nullable columns to `leads` (`kill_reason`, `kill_reason_url`, `killed_at`, `dup_kind`) and one index, none with a default, so a lead handled before this release reads as "not recorded" rather than as a decision nobody made. No new scheduled task, service or program.

The packaged release note names `v0.6.69` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.68 — 2026-09-26

- **A backup is its own job, not a side effect of a promotion.** Until this release the only `pg_dump` call in the tree was inside `ops\promote.ps1`, no scheduled task ran one, and the folder beside the app held 61 files and about 12.5 GB with nothing pruned and nothing on the second drive. `ops\lib-backup.ps1` now holds that one call, and three callers use it: the watchdog's nightly run, `ops\backup.ps1` (also the Control page's **Back up now** button), and `promote.ps1` itself, so a promotion and a nightly run cannot drift apart.
- **The nightly backup rides on the task the owner already has.** Once a night, after 2:00 AM local and when the newest backup is older than 20 hours, the five-minute watchdog takes one. It skips while an editor job is running rather than restarting under one; a lock file means two backups never run at once, a run may wait for one in flight, and a lock left by a killed run is taken over. No new scheduled task, service or program.
- **Nothing is deleted locally until every local file is proved to be on the second drive.** Every local backup not already verified on D: is copied — not just the newest, so the first run can move everything already there and a night that failed can be caught up. Each copy is written as `.partial`, hashed there, and renamed onto the real name only when size **and** SHA-256 match. Only then is the local folder pruned to the newest three. A missing drive, an unwritable one, a copy that fails its check, or a local file that is not a complete dump each stop the prune, say which file and why, and raise an alert; nothing is deleted from D: by any path, and a copy that would leave under 100 GB free is refused rather than filling the drive.
- **A truncated dump is not a backup.** A file counts only if it opened, closed, ended with the closing marker its opening marker promised, and passed a size floor. A dump that fails, or that fails that check, is moved aside under its own name rather than left wearing a backup's name.
- **The machine says when something is wrong.** `ops\lib-alert.ps1` watches six conditions — the desk down over 10 minutes, the public site down over 10 minutes, the daily scan failed or not run by 8:00 AM when scheduled, the last good backup over 30 hours old, the offsite copy failing, the second drive short of room — and records them in `logs\alerts.json`. Each fires once when it starts and once when it clears. Channels: the Control page's new **Attention** card, a Windows notification, and a phone push through ntfy that is **off until `ALERT_NTFY_TOPIC` is set in `.env`** and sends nothing anywhere before that.
- **The Control page gains three cards.** **Last backup** (the newest on this disk, 12-hour local time), **Copy on D:** (how many verified copies, when they were last checked, and the room left on the drive) and **Attention** (what is firing, or that nothing is). Both new facts are read from the reports the runs write rather than by enumerating a drive, so looking at the page does not disturb the machine — and no card is green when its probe did not answer, so a missing report reads as a note and never as OK.
- **The watchdog no longer calls a running task a failure.** Found by the 0.6.66 reboot test: Task Scheduler reports `LastTaskResult` `267009` (`SCHED_S_TASK_RUNNING`) while a task is still going, and the watchdog read it as a fault — declaring a start task failed while it was in the middle of Postgres recovery, and logging a repair that was not needed. `267009` is now read as still running: the watchdog says the start is still running and is waiting for the database, and logs no FAILED line inside the boot grace.

The packaged release note names `v0.6.68` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.67 — 2026-09-25

- **A long machine-written to-do no longer blocks Save or Publish.** The desk wrote to-dos longer than its own limit for reading them back (227 characters against 200), so saving a drafted story answered with raw validation JSON naming `todos,0,t`. Every path that writes a to-do now clips it to one shared bound at a word boundary and drops the dangling punctuation, the gate that reads to-dos reads that same bound, and the round trip of a to-do already stored is normalised on the server rather than refused — so an item written before this release is never the reason a save fails.
- **A notes failure never stops the printing.** Publishing saves the draft and the editor's notes separately; a failure in the notes is said in a plain sentence beside a story that is on the paper anyway, rather than blocking a valid draft.
- **No raw validation output reaches an editor.** The story page reads every field error through one shared formatter that names the field in words and says nothing was lost, replacing the exception's own message wherever it could print a validation dump.
- **The headline box looks like a box.** A visible edge that strengthens on hover and takes the accent colour while typing, with a small **Edit** hint, both palettes, AA contrast.
- **A redraft no longer silently replaces an edited headline.** The desk records the headline the model wrote separately from the one on the row, and who last decided — so a redraft keeps the editor's headline once the editor has changed it (or the row's headline already differs from the model's), and an editor who only rewrote the body leaves the headline to the model. Two buttons sit by the box: **Use the lead's headline** restores the scan's own line, and **Suggest headlines** asks the story model for three options that apply only when clicked.
- **A printed story can be re-headed, on its story page and on the Published page.** The write changes `articles.headline` only, so the slug and every link to the story keep working; the old headline, the account and the time are recorded in the additive `article_headline_history` table (migration `0093_editor_headline_control.sql`) and in the action log. The public page, front page and RSS read the new headline on their next render. No correction notice is published — the paper's correction rules never covered headlines.
- **Publishing names its section and confirms it in the same press.** The publish button reads **Publish in <Section name>** with a **change** link that focuses the chooser; the press records the section confirmation for the version being printed and then publishes. When the scanner placed no section, publish is disabled until the editor picks one, with the reason printed beside the button. The separate Confirm-section button and its reset warning are gone. The server still refuses a draft whose section nobody confirmed, and refuses a carried section that is not the draft's own rather than printing the wrong one.
- **A section chosen by hand is logged and counted.** Every publish whose section differs from the model's choice is recorded with the lead, both sections and the time, and the Stats page counts them under **Section chosen by hand**. A story whose model section was never recorded is not counted — an absent record is not evidence of a disagreement.

The packaged release note names `v0.6.67` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.66 — 2026-09-25

- **The paper comes back by itself after a reboot.** On 2026-09-25 the logon task ran at 20:01, wrote its own start line, and then stopped: no migration line, no app, and the public site served 502 until the task was run by hand. The cause was two lines in `ops/start-townreporter.ps1`: the script ran with `$ErrorActionPreference = "Stop"`, and a native command's stderr under `2>&1` arrives in Windows PowerShell 5.1 as a *terminating* error. At boot Postgres answers the TCP port before it accepts queries, `migrate` wrote "the database system is starting up" to stderr, and the logon start died on the first line of it. The old wait only checked the port — and a listening port is not a database.
- **The wait now asks Postgres a real query**, through `psql -tAc "select 1"` (or `pg_isready` where a cluster ships no client tools), retrying for up to three minutes with backoff instead of trusting an open socket. What Postgres says while it is not ready goes into `logs/townreporter.log` in plain words, written once per change rather than once per attempt, so a three-minute crash recovery is a handful of lines and not sixty copies of one.
- **Migrations can no longer be ended by anything a child process prints.** The command is unchanged — same script, same wrapper, same `2>&1` — but the redirection is now done by `cmd.exe`, with stdout and stderr pointed at files rather than piped into PowerShell. No PowerShell stream ever carries the child's stderr, whatever the preference in the calling script is, and the exit code still comes back. Every line of output and every exit code lands in the log, marked as stdout or stderr.
- **Migrations are retried three times, ten seconds apart**, each attempt named in the log. If the schema is still not current after the third, the log says so in plain words and **the start exits non-zero** instead of appearing to have succeeded — which is the signal the watchdog acts on.
- **The watchdog now gives a failed logon start its registered task back.** Answering what the watchdog did on 2026-09-25: when port 3000 was down it launched `ops/start-townreporter.ps1` as a detached process of its own, and *nothing read the logon task's result*. The task had already failed, the watchdog started the script itself, and the script's own failure was one more thing the watchdog could not see — so a task that dies at boot is retried by hand. It now checks the task's last result: after a three-minute boot grace, if the paper is down and `\TownReporter`'s last run ended non-zero, the watchdog runs *that registered task* — the same copy the logon ran, never a second one — after asserting the task still belongs to this install. Inside the grace it says so and leaves the start alone, because a task that is merely still starting is not a fault.
- **Redlib can now be installed somewhere a scheduled task can see.** Redlib installed from inside the app sandbox is redirected into `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\…`, so the logon task looked at the real path, found nothing, and reported "not installed here" while the reader was sitting on disk. The install root is now a setting: `REDLIB_INSTALL_ROOT` in the app's `.env`, with the environment variable winning over it and the old AppData path as the last resort. The skill's start script is handed the same root, and `ops/redlib-relocate.ps1 -To <dir>` copies an existing install out of AppData in one step, rewriting the absolute paths inside `install.json` and printing the `.env` line to add. It copies rather than moves, refuses to run while a live reader is reading, and never edits `.env` itself. When the reader is absent but a copy exists under a sandbox path, `status.ps1` and the Control page now say that instead of "not installed".
- **The proof does not need a reboot.** `scripts/ci-boot-recovery.ps1` runs the real `Wait-TownReporterDatabase` and `Invoke-TownReporterMigrate` against stub commands in a temp directory — a database that refuses queries twice and then answers, a migrate that fails twice on stderr and then succeeds, and both of them failing all the way through — and the old `2>&1` idiom once, to show it really does die. It touches no Postgres, no port 5433, and no running service.

## 0.6.65 — 2026-09-25

- **The terminal menu has a Control page.** The Desktop shortcut used to open a console with a numbered menu; it now opens a page on this computer, at `http://127.0.0.1:3095`, headed TownReporter Control. One large line reads **Everything is up** or **N things need attention**, and under it each check is one card with a plain verdict and, when something is wrong, the single button that fixes it. The paper, the tunnel, the database, the Reddit reader, Ollama, the last backup, the last scan and the test copy each get a card. The numbered menu is still there — the `.cmd` is the fallback when the page cannot start, and gained a seventh entry that opens the page.
- **The page is a read-only reader plus six fixed buttons.** It reports what `ops/status.ps1 -Json` says, and nothing about the page changes the paper until a button is pressed. The buttons are Check, Restart the paper, Restart the tunnel, Start everything, Stop everything, and Restart the Reddit reader — the same wording the menu uses, so the page and the console say the same thing about the same action. Output streams into the page while the action runs and the status refreshes when it finishes. Nothing on the page publishes, deletes or edits content, and no new scheduled task is created: the existing logon task and five-minute watchdog still do the automatic work.
- **Stop everything asks first.** The one action that takes the paper offline opens a dialog naming what it will stop, and does nothing at all if the operator cancels. The server refuses the same action without the confirm word, so the dialog is not the only thing standing in front of it.
- **The page only answers on loopback, and only to itself.** It binds `127.0.0.1`, refuses any Host header that is not this server, and every button press must carry a per-run token the page holds plus a matching Origin — a page open in another tab, or anything else on this machine, cannot press a button. Each action is a fixed absolute System32 executable with a fixed argument list, so nothing typed anywhere becomes a command. One action runs at a time; a second press is refused while the first is running. The page closes itself after an hour with no requests, so a shut tab does not leave a listener behind.
- **Dark by default, and readable.** The page paints dark on the first frame with a Light toggle that is remembered, every control is at least 44 pixels tall and every piece of text at least 16 pixels, and both palettes meet WCAG AA. A browser walk checks all of that, along with the stop-everything dialog and one button press against a stub runner, without touching the running paper.

The packaged release note names `v0.6.65` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.64 — 2026-09-25

- **The daily scan can be left on Automatic.** The scheduled ordinary scan on Server no longer has to name one provider before it can be saved: the picker offers **Automatic**, the same first option the Story and Scan pickers carry, and it walks the writing ladder already used for stories, scans and Dark Desk — DeepSeek v4.1 Flash, then Qwen 3.6 35B on this computer when it is loaded, then Codex Terra. A named choice is still available and is still tried first.
- **A stored choice is never rewritten.** A schedule saved before this release keeps the model, local model or saved Custom AI connection it names, and the stored row still reads what the owner saved. The owner switches it to Automatic by hand on Scan settings.
- **The run record names the model that ran.** Because a scheduled run stores the model it will use before its job is queued, Automatic is resolved to a ready model at that point, and the run keeps what was requested and what resolved — `Model: Automatic → DeepSeek v4.1 Flash` — with a switch note when the run had to move.
- **A scan that fetched no source text says so.** A run that built no analysis batches now reports that it fetched no source text and names the first source that failed, instead of blaming the writing pass for returning nothing.
- **Reddit sources are read as Reddit sources.** A subreddit added to a scan is read through its own `.rss` feed instead of being fetched as a page and found empty, so its recent posts arrive with headline, body, permalink, author and time. With the local Redlib reader installed and answering, up to three top comments of each discussion the desk picked are read too. Every source text is marked for what it is — residents own accounts, unverified, a lead and not a citation — every lead carries its own permalink, and one coverage line states what was actually retrieved (`Redlib read 3 selected discussions in full.`, `Redlib read 3 selected discussions; Reddit omitted some comments.`, or `Redlib did not answer; RSS excerpts were used.`). Comments are read only from the Redlib on the owner s own machine, on loopback; public instances are deliberately not used.
- **One press reads a long scanned packet to the end.** A scanned document longer than the twelve pages one vision call may handle used to stop at twelve with a red Retry to continue and start no draft, and because that stop aborted the job every document attached after it went unread. One press now keeps reading the same document batch after batch with the pages shown as they are read, then goes on to the documents after it, under a budget of 300 pages and 20 minutes per document and 600 pages and 60 minutes per redraft. A document that still cannot finish is not aborted: the draft is written from the pages that were read, the desk names it (`packet.pdf (7 of 13 pages read)`), and a Read the rest button resumes from what was kept.
- **Dark mode no longer flashes white.** The saved Light/Dark and Normal/Large choices are applied by a small script in the page head, before anything paints, and every dark palette reads the two attributes it stamps rather than deciding for itself, so a screen change, the Opening the desk screen, an error screen and a reload all paint dark on the first frame. The public paper s dark reading mode works the same way. A second defect in the same area — the Opening the desk screen painting black where the desk is dark green-grey, because a legacy letterpress rule beat the screen s own background rule — is repaired too, and a browser walk samples the colour of every frame to prove it.
- **The Control menu and the reboot path know about Redlib and Ollama.** `ops/status.ps1` prints whether the local Redlib reader and Ollama are up, and whether it matters — the paper serves either way — and the watchdog starts whichever is down while never stopping either one. The Control menu gains a sixth entry, Restart the Reddit reader, and starting the paper now brings the reader up with it and stopping it takes the reader down through its own pid file. No new scheduled task: the existing logon task and five-minute watchdog already reach both, and `TOWNREPORTER_REDLIB=0` and `TOWNREPORTER_OLLAMA=0` leave either alone.

The packaged release note names `v0.6.64` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.63 — 2026-09-25

- **Import finished stories.** Paste a report the outside tool wrote (a civic-scanner briefing, markdown, plain text, or a saved web page) and the desk reads it into one card per story with the headline, dek, brief and cited links separated out. Every body paragraph is checked against the pasted text before it is kept; a paragraph that was altered is refused rather than filed, and a report that cannot be split cleanly comes back as one flagged card holding every word of the paste. Ticking cards files them as leads; the unticked ones stay out.
- **Paste one story.** A second box on the Desk, for a single finished story rather than a report. It opens with the section the same chooser the write box uses would pick, or "Section not chosen — pick one" when the text names no section, instead of a section nobody chose.
- **Add a source inside a section.** A section page now takes a new source without leaving it: the row lands on the watch list the moment it is added, and the assignment to that section is applied when the editor confirms it.
- **Sticky save bar.** The draft's save and confirm controls stay in reach on a long story rather than scrolling away from the editor.
- **Outlet editor.** The owner's named-outlet list is editable on the Server page, with the three states (built-in list, the owner's own list, checks no outlet names) shown as they are stored, and the removal preview naming the story it would unblock.
- **Front-page river.** The reader's front page shows the paper's own stories in the order an editor sees them.
- **Section not chosen.** A section the chooser cannot place is now an explicit "Section not chosen — pick one" the editor must answer, rather than a guess filed as a decision. The chooser reads whole words and the newsroom's own section names.
- **Model order.** Stories, scans and Dark Desk run DeepSeek v4.1 Flash, then Qwen 3.6 35B on this computer when it is loaded, then Codex Terra. Opinion runs Codex Sol, then Claude Sonnet.
- **Textflowkit transcription.** Meeting audio is transcribed through textflowkit with the run's provenance recorded on the artifact, and imported leads carry where they came from.
- Bounded the input checks the import, paste and settings surfaces accept, so an oversized or malformed body is refused rather than stored.

The packaged release note names `v0.6.63` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.62 — 2026-09-24

- Every published article and the reporting page now carry the required statement of how the story was made. Template-assembled routine notices get their own sentence, chosen from the publication record, so a roundup no longer reads as person-reviewed AI writing.
- Made the section an explicit editor decision. The confirm action saves the draft first, publication is refused when the section or body has changed since that confirmation, and the decision is recorded with the draft's evidence review.
- `*italic*` and `_italic_` now render as italics in story bodies; bold, bullets and multiplication signs are unchanged.
- Refuses publication when a story names a news outlet that its Sources do not cover, and lets an editor clear one outlet at a time, recorded append-only in `0086_named_outlet_overrides.sql` and shown on the desk rather than on the public page.
- Fixed the development `/desk/ops` page, which crashed on fifteen `node:` builtins reached through its static import closure. The built-server smoke walk now asserts in the browser that the error boundary did not render; a 200 was never sufficient, because the crash shipped a 200.
- Spawned provider CLIs receive a named environment allow-list instead of a copy of the server environment, and the sign-in path that spawns both CLIs was rewired to match.
- The URL guard now blocks the IPv4 transition and translation ranges (`198.18.0.0/15`, `192.0.0.0/24`, `64:ff9b::/96`, `64:ff9b:1::/48`, `2002::/16`, `::ffff:0:0/96`).
- Grok federation is opt-in only: the committed preview client is reachable under `TOWNREPORTER_GROK_PREVIEW=1`, an explicit `GROK_AUTH_*` wins, and email sign-in is unaffected.
- Bounded the input checks on publish, authentication, paper settings and provider connections, including a content-length cap on auth bodies that returns 413.
- The first-owner claim is one locked transaction, and a desk whose owner index is not verified refuses rather than trusting the re-check alone.

The packaged release note names `v0.6.62` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.61 — 2026-09-22

- Fixed the Scan page so an already-open page replaces a running scan row with that same row's finished values instead of appearing stuck until reload.
- Completed the meeting transcript-to-draft path with persisted used citations, immutable transcript revisions, revision-aware publication holds, and editor review when a recording changes after publication.
- Added an editor story-direction control for drafts and redrafts. A named ordinance or resolution is anchored to the captured passage; a missing named measure refuses the draft rather than switching subjects. The default Ollama Cloud task choices use DeepSeek V4.1 Flash while other configured models remain selectable.
- Serialized meeting capture and publication on the same database fence and made missing or malformed meeting provenance fail closed.
- Added startup reconciliation for transcript files and database records, hardened reporting-agent tool boundaries, and made guarded HTTP fetching fail closed if its protected transport cannot initialize.
- Added accessible meeting evidence controls, current security and model documentation, packaged font notices, strict test typechecking, pinned CI actions, disposable PostgreSQL/browser gates, and an explicit frozen-history policy for legacy audit artifacts.

The packaged release note names `v0.6.61` and the expected asset files without embedding its own commit or ZIP hash. The JSON metadata and `.sha256` sidecar are the authorities for those values; GitHub is the authority for publication state.

## 0.6.60 — 2026-09-21

Released on GitHub as `v0.6.60` from merge commit `e97db885364a09db6914371e53a7c3a961cd9c23`, with the Windows installer ZIP and checksum sidecar. Production deployment and live-model results remain separate facts. A full per-change account with its evidence and limits is in the 0.6.60 release guide.

- Adds **meeting capture**: the paper watches the newsroom's configured city YouTube channels, captures captions first (`--skip-download --write-subs --write-auto-subs --write-info-json`), keeps the transcript as a local artifact with a SHA-256 and an `info.json` sidecar, and reads the result as which meeting, which agenda item, which timestamp and the verbatim words. Audio fallback exists for meetings with no caption track and records a mandatory trigger reason.
- Adds **agenda alignment and structured votes**: the transcript is split into agenda items, aligned to the packet when one is available, and votes are read from the structured record rather than inferred from prose. Eleven structured votes on real meetings all reported `not established`, because advisory boards and study sessions have no ordinance roll-call record; none was inferred. Sixteen meetings recorded a named alignment failure rather than inventing item boundaries.
- Adds **the capture controls**: a Server to Meeting capture panel with channels in priority order, storage root, retention mode and caps, plus manual run, stop, resume and force re-capture. Resuming a stopped capture no longer restarts from zero (migration 0077).
- Fixes a citation defect: `meeting_transcript_segments.item` is never written by any code path, so every citation returned `item: null` on all 47,592 rows. The item is now resolved at read time from `meeting_agenda_chunks`, the one table that knows segment membership.
- Fixes a silent stop: `tickDailyScans` skipped in silence when the account that configured the daily scan was no longer the newsroom owner, while every neighbouring check pauses the policy with an actionable reason. It now pauses with a reason naming the fix.
- Fixes a lost-citation defect: the revision writer discarded a draft's transcript citations after parsing the same list to decide which claims the revision affected, so the publish guard would have been checking an empty list while the draft still quoted the transcript.
- Runs meeting capture inside the existing bounded-batch scan with truthful coverage accounting, including a meetings line in the scan report.

## Unreleased

- **Stats counts a place and a day's readers, and keeps no reader** (unit U17b, owner decision 2026-09-30). The reading beacon counts two more signals, both on a page load, neither storing or logging anything that identifies a person. A **city and a country** are read from Cloudflare's own `cf-ipcity` / `cf-ipcountry` headers, validated by rejection (a control character, an over-long value or anything not shaped like a place name stores nothing at all), counted by the **day** in the new `location_daily` table (migration 0109), and printed on **Where readers are** only once at least **25** visits have been counted in that place within the selected range -- everything under the threshold is folded into **Other places**, so no row can be a statement about one reader. Latitude, longitude, region, postal code and timezone are not read at all, and a request carrying no location header writes no row, which is what a self-host that is not behind Cloudflare gets. A **daily visitor count** tells two readers apart for one day with an HMAC held only in process memory, whose 32-byte secret salt is minted at first use, rotated at day rollover and destroyed on restart: the digest is never written to a table, a file or a log line, so a database alone cannot re-derive a handle from an address and yesterday's handle cannot be joined to today's. Only the integer is stored, in `visitor_daily`, and the panel prints it as an **estimate that can be wrong in both directions** -- a restart, or a busy day that evicts the oldest values, can count the same reader twice, while one shared address reads as one reader; there is still no "returning readers" figure and no cross-day identifier. `location_daily` is pruned at twelve months -- the longest range the Stats screen offers -- by the existing hourly unattended tick; every other stats table is unchanged and nothing else is deleted. **Both public beacons are now bounded**: a 2 KB body cap enforced by counting bytes as they arrive, and one process-wide token bucket with **no key of any kind** (a per-IP limiter would need the very identifier this page exists to avoid). Over either bound still answers 204 and writes nothing. The `/about` page now carries a reader-facing statement of exactly what is counted and kept, which the redesign asked for and which had never been written. `readBeaconHandler`'s header contract changed from "reads none" to a five-name allowlist -- `cf-ipcity`, `cf-ipcountry`, `cf-connecting-ip`, `x-forwarded-for`, `user-agent` -- pinned by a `Headers` that records every `get()`, so a sixth name fails the suite. Test evidence: the sentinel test sends a known address, agent, referrer query and cookie to both endpoints and searches every stats table, `audit_events`, a temp data root and the whole captured console output for all four; three mutations were run to prove the tests bite (persisting a handle fails B7, reading `cf-iplatitude` fails the allowlist test, removing the body cap fails E16). `scripts/stats-privacy-e2e.mjs` was extended for the two new tables but **was not run** here -- it needs a built server and Chromium. `cf-ipcity` is emitted only when the Cloudflare zone has the "Add visitor location headers" Managed Transform enabled; without it the panel shows country only, and that is a production dashboard setting that was not changed. No provider was contacted and no model was called.
- **Stats privacy-audit follow-ups** (unit U17c). Three fixes to the unit above. **A small place no longer sits in the database.** The 25-visit threshold used to live only on the screen, so a finished day's `(day, 'SmallTown', visits = 1)` row stayed in `location_daily` for twelve months and went out in every `pg_dump` -- read beside `read_hourly` for the same day, one reader's visit. The hourly check now folds every row of a **finished** day (`day < current_date`) under 25 visits into that day's per-country row whose city is the empty string, summing the visits and deleting the small rows, in one statement so the sum and the delete cannot come apart; today's rows are left alone until the day closes, and the screen's own threshold still applies immediately. The folded row is never drawn as a place, whatever its size -- a hundred towns with two readers each would otherwise print a bar with no name on it -- and an empty city cannot be sent by a request, because the validator refuses it, so only the fold can create one. **The location headers are believed only over loopback.** `cf-ipcity` and `cf-ipcountry` are Cloudflare's headers, but nothing makes the names unforgeable: a client connecting straight to the server (the LAN case `SELF-HOSTING.md` records) could set them itself and write a place of its choosing into a row an editor reads. They are now read only when the request's transport peer is loopback, which is where the tunnel daemon connects from and nowhere else does -- checked with h3's `getRequestIP()` called with no options, so it reads the socket and never `x-forwarded-for`; when the peer address is unavailable the location is simply absent. Every header read now goes through one helper that consults `BEACON_HEADER_ALLOWLIST` at runtime, so the five names have one home and a sixth is refused before the `Headers` object is touched. **The visitor figure is described honestly.** It said it "under-counts"; a restart or a busy day's eviction lets a reader who was already counted be counted again, which is an over-count, while one shared address is an under-count. Code comments, the Stats panel, `/about`, the manual and `docs/stats-reports.md` now say it can be wrong either way and why; `/about` also says plainly that the city and country are derived by **Cloudflare from the reader's IP address**, that only a daily count per place is kept and never the address, and that the address is used for one moment inside a one-way code that changes every day. Docstrings and docs now state the beacon bounds by number: 20 writes a second sustained, burst 400, and a 2 KB body cap. Test evidence: real-Postgres tests for the fold (a finished day's 1-visit row is folded into its country's other-row while a 30-visit row is untouched, a second run changes nothing, today's small rows are untouched) and for the peer gate (loopback peer plus headers writes a row, non-loopback peer writes none and leaves every other counter alone), both with a mutation proving the test fails when the guard is removed. `npm run lint`, `npm run typecheck` and `npm run typecheck:test` pass, and the real-Postgres schema parity still passes.
- Fixes the Windows promotion guard so it recognizes this checkout's actual backslash `.output\server\index.mjs` command line while still refusing an unrelated Node process. The focused regression executes both cases. This fixes a defect observed during the v0.6.51 promotion; it does not assert a production promotion of this candidate.

## 0.6.54 — 2026-09-18

This section records the current source version. It does not assert a Git tag, GitHub release, packaged Windows installer, production deployment, or live-model result.

- Adds a **Custom sources** scan scope: search accepted sources by name/URL, filter by kind/tier, select any number with a live count, and run a scan against exactly that set. Unselected, proposed, rejected, and unavailable sources are never fetched; the selected accepted IDs are persisted into the run snapshot before fetching.
- Adds **saved source packs**: named, reusable sets of accepted sources with create/run/edit/rename/delete. A pack scan resolves the pack's CURRENT accepted membership at run time and never edits section configuration. New tables scan_source_packs and scan_source_pack_members (migration 0066).
- Makes **coverage reporting truthful**: every run records selected, attempted, fetched, failed, analyzed, and model-batch counts plus the failed-source set (migration 0065). A zero-lead success, a provider failure, and a partial run now render differently, and the editor can see which sources failed.
- Replaces the single 48,000-character analysis pass — which silently dropped every source past the budget — with **bounded per-batch model calls**. A 100-source scan is no longer truncated; a failed batch does not discard the successful batches' leads; leads are de-duplicated across batches with per-lead source attribution preserved. Resume-from-checkpoint is not included.
- Adds **real offset paging** for scan history with a true total: the panel shows "Showing latest N of M" and a Show more control that appends older pages and disappears when exhausted. This fixes a defect where the old growing-window request could never reach past row 50.
- Adds **section source counts and manual bulk assignment** (Assign all accepted / Clear section / Copy from other sections) with a visible warning when a section has zero accepted sources. No automatic assignment.
## 0.6.53 — 2026-09-18

This section records the current source version. It does not assert a Git tag, GitHub release, packaged Windows installer, production deployment, or live-model result.

- Narrows the desk-flows browser 404 exception so it applies only to the deliberate nonexistent error-page route; unrelated missing resources still fail the walkthrough (PR #69).
- Repairs release-record coherence: the v0.6.52 in-repo release note, TODO cross-references, and the GitHub release body now agree that v0.6.52 is published, and the repository docs no longer contradict that state.
- Replaces the routine-notice policy bootstrap's session-level pg_advisory_lock/pg_advisory_unlock pair with a transaction-scoped pg_advisory_xact_lock, eliminating the pooled-connection lock leak that could exhaust the pool and hang the server (PR #70).
- Reattaches durable job rows on server startup: queued jobs become claimable, running extraction jobs resume from their persisted page/stage/batch checkpoint, and stale rows from a dead process are adopted or requeued honestly rather than remaining stranded (PR #71).
- Adds the restart-durability proof to the PostgreSQL integration CI job.

## 0.6.51 — 2026-09-16

This section records the source release. It does not assert a GitHub publication, production deployment, fresh packaged-install result, or live-model result.

- Adds per-runtime effort selection. Codex and Claude expose only the effort levels their respective runtime accepts; the selected value is saved with the request and unsupported values are rejected rather than silently remapped.
- A named runtime or Automatic remains the editor's first, recorded selection. For technical unavailability, authentication, quota, timeout, network, or no-output failures, the worker retries only the unfinished call on the next ready runtime and records the requested and actual model and effort. Completed searches, reads, and document chunks are not replayed. A provider content refusal remains terminal and never turns into a draft or a fallback call. Unattended ladders use Codex first and Claude Sonnet last; Opus runs only when an editor explicitly selects it.
- Makes the owner Daily scan settings editable: local run time, named runtime, supported effort, source limit from 1 through 12, and the accepted sources to scan. Daily scans still file leads only. The settings describe fallback and refusal behavior before a schedule is enabled.
- Makes Gemini connection saving actionable by supplying the normal Gemini model default and validating the required key/model state before a connection can appear ready in the picker. Migration 0061 preserves the encrypted key on an existing Google OpenAI-compatible connection and fills `gemini-2.5-flash` only when its model was blank. Saved connection state refreshes after add, update, enable, or delete.
- Opens the SuperGrok device sign-in popup synchronously from the button gesture, redirects that popup after the device URL is available, and leaves a visible page-link fallback if the browser blocks the popup. Completing device authorization still requires the editor's xAI account.
- Adds **Redraft** for a completed Queue batch so an editor can select a different available cloud or saved connection and create a new reviewable draft. A batch neither publishes nor turns a refusal into a successful draft.
- Changes the Server work-queue reading to distinguish current queued/running work and the latest terminal status of each workflow kind from retained failed-job history. Retained failures remain visible as history rather than permanently making an idle queue read as failed.
- Splits document limits honestly. Direct Story and Opinion uploads retain extracted document text through all readable PDF pages, subject to the 20-million-character document limit. Generic captures and Dark Desk image-PDF OCR use a 12-page per-call boundary; **Read entire PDF** checkpoints each batch and resumes only unread pages after interruption or a whole-click budget pause. Page-only vision fallback handles scans that have no usable text layer.
- Repairs the released Windows packaged-install failure that followed a Node child relation into `csrss` and attempted to stop it. Shutdown now excludes protected system processes, verifies creation-time identities and parent-to-child ordering, and terminates through a verified process handle. If the app root has already crashed, detached provider/browser children may remain because their ownership cannot be proved safely without a persistent supervisor.

## 0.6.50 — 2026-09-16

- Recognizes Ollama models whose IDs end in `:cloud` as hosted Ollama Cloud inference routed through the local Ollama service instead of describing the model itself as locally loaded.
- Reads and displays Ollama's reported context window and capabilities. `deepseek-v4.1-flash:cloud` now appears as **Ollama Cloud · 1M context · thinking off · vision** when those capabilities are reported by the running service.
- Treats DeepSeek V4 as a reasoning model for Story drafting and sends `reasoning_effort: none` by default, preventing hidden reasoning from consuming the complete 2,200-token Story output budget. An explicit `LLM_REASONING_EFFORT` setting still overrides the default.
- Verified through a live five-stage Story pipeline using `deepseek-v4.1-flash:cloud`, plus independent provider metadata and response checks, 44 focused regressions, type checking and a separate-agent review.

## 0.6.49 — 2026-09-15

- Restores Dark Desk as a lead-development system: it follows unnamed actors, beneficiaries, organizations, money and missing records; keeps investigative and benign explanations live together; preserves thin and deferred trails; and prevents low-yield stop rules from closing high-value open work.
- Adds selectable Dark Desk provider/model controls, bounded model/search/document/time budgets, live usage and stage reporting, checkpointed synthesis recovery, controlled frontier growth and evidence-based stopping.
- Adds local Redlib enrichment to Dark Desk Reddit checks while keeping the RSS path available.
- Makes each reporting-item Pull a durable background job with saved partial documents, live stages and counters, a whole-run deadline, Stop and Continue controls, and recovery after reload. Pull remains mechanical and uses no writing-model tokens.
- Keeps Story model controls reachable during editing and redrafting and shows the durable provider switch while work continues.
- Changes unattended cloud routing to use Codex first and Claude Sonnet only as the final fallback: Story, Scan and Dark Desk use Terra then Sonnet; Opinion uses Sol then Sonnet. Opus is available only when an editor selects it.
- Makes Codex Astra, Sol, Terra and Luna and Claude Fable, Opus, Sonnet and Haiku exact per-run choices. Explicit picks do not fall back, and content refusals remain terminal.
- Extends Automatic recovery to quota, unavailable, authentication, timeout and network failures. Uploaded documents remain saved and are reread by the provider that takes over.
- Expands batch drafting and Daily Scan to all eight named cloud models, discovered Local models and encrypted Custom AI connections such as Gemini. Each run pins one explicit runtime and never falls back; a batch never publishes.
- Keeps document and image OCR on the model selected for the Story, Dark Desk, scheduled Scan or batch run, including saved Custom AI/Gemini connections.
- Connects TownReporter directly to a SuperGrok subscription through xAI device-code OAuth, stores the refreshable newsroom credential encrypted, and exposes the returned Grok models in the same shared editor model picker.
- Adds newsroom-managed OpenAI-compatible connections for Gemini and other services, including encrypted API-key storage, model discovery, connection tests, clear duplicate-name guidance and immediate picker updates after save, enable or delete.

## 0.6.48 — 2026-09-14

- Connects the Story workspace's explicit Local model choice to the newsroom's discovered or saved OpenAI-compatible model, so LM Studio can be selected without requiring a duplicate process-level model setting. The evidence check now shows persistent queued/running progress and a saved before-and-after result.
- Checks names against retained written evidence before the final draft is saved. Exact official-record spelling with compatible role, organization and locality can correct unquoted text; ambiguous, transcript-only, OCR-only or unsupported names remain visibly unresolved.
- Repairs a missing claims-and-sources ledger only when a bounded model pass can bind an exact draft passage to an exact passage in a saved public capture. Unopened URLs, invented excerpts and unrelated captures are rejected; an incomplete repair preserves the story and marks it for review.
- Records the writer checkpoint and final checked draft separately. Completed jobs say `Done` only when citation, evidence and name checks are complete; otherwise they say `Draft saved — review required` while keeping the draft editable.
- Removes short dangling model footnote markers from generated story text without changing Markdown links, bracketed years or numeric ranges.
- Verified with a real LM Studio `halo-brain-35b` Story run against an official Longmont budget PDF, an independent Sol review, the production build, and the complete safe regression suite: 1,933 tests, 1,888 passed, 45 environment-dependent skips and zero failures.

## 0.6.47 — 2026-09-13

- Adds a persistent, labeled Editor’s desk button to the public header. It remains visible beside Explore the publication on phones and opens the existing authenticated desk or sign-in flow.
- Keeps the footer newsroom links and the desk’s Public news page return path. No editorial data, article addresses or newsroom behavior changed.

## 0.6.46 — 2026-09-13

- Implements the approved Astra public-reader design: front page, configured sections, complete paginated archive and search, saved stories, article reading, source records, About, reporting standards and corrections.
- Adds browser-local bookmarks, three reading sizes, persistent light/dark appearance, story-link and attribution copying, RSS controls and responsive navigation. Existing article addresses, published evidence and editor sign-in remain available.
- Adds a correction form with story prefill and retained text. TownReporter prepares email to townreporter@gmail.com; readers review and send through their email app. It does not claim server-side delivery.
- Fixes public evidence links whose published citation retains a trailing slash while retrieval stored a canonical URL. Corrections are scoped to the publication's newsroom.
- Updates the reader guide and current documentation surfaces. Deployment and verification are recorded separately.

## 0.6.45 — 2026-09-13

- Corrected the remaining `.env.example` comment that incorrectly described Opinion as Claude-only. The template now documents Sol as the default, Automatic as Claude then Sol, and native instruction-file integration for both subscription writers.
- Runtime behavior is unchanged from 0.6.44; application version and current acquisition links identify this corrected package.

## 0.6.44 — 2026-09-13

- Codex Opinion now loads the complete configured voice through its native instruction-file setting, matching Claude's file-based integration. The writing pass retains native web and local tools, and receives the assignment separately.
- Opinion defaults to Codex Sol; Automatic tries Claude Opus, then Sol. Saved material can be restored after failure, and the final provider failure takes precedence over an earlier quota error.
- Claims-and-sources omissions retain a usable draft with an explicit review warning and publication block. Name verification uses opened written evidence and applies supported corrections; unresolved names remain visible.
- Packages all editor desk, document intake, OCR, URL, evidence-check and navigation changes from 0.6.36–0.6.43 into a Windows release.
- Reconciles download links, current manuals, operator guidance and the documentation website. Dated acceptance and deployment records remain historical evidence.

## 0.6.43 — 2026-09-12

- Opinion uses the same multi-document uploader, extraction, OCR and section-by-section reader as Write a story. Full pasted material is retained separately from the compact request title, and failed requests can restore their material.
- Automatic Opinion tries Claude then Codex Terra on failure; explicit provider choices stay selected. Quota details and writing progress appear on the request. A provider refusal remains a failed request, never a publishable draft.
- Name checks can use authoritative written documents as well as saved public records, apply supported corrections, and show exact private evidence passages. Transcript and OCR spellings require written confirmation.
- Document-based stories retain verified private claim passages and locators through drafting and evidence checks.
- Restored readable desk labels and consistent Large text scaling across the editor interface.

## 0.6.42 — 2026-09-12

- Check draft against evidence now reads retained uploaded documents as well as saved web captures. Document-only stories can be checked without public URLs, with private document hashes and exact character references retained for the checked version.
- Long packets are checked section by section; only verbatim passages verified against the retained text reach the final edit. Incomplete reading or invalid passages preserve the existing draft instead of reporting success.
- Changes to attached files, their extracted text or the draft while a check runs prevent a stale result from replacing the editor's work. OCR and transcript name spellings remain subject to written-source verification.

## 0.6.41 — 2026-09-12

- Removed silent Queue, Published and Opinion archive limits so older work remains available and searchable. Desk search now includes saved opinion pieces; headline links on the Desk open the actual article, and Beat memory links scroll to its section.
- Restoring a published article also restores its lead's published status and refreshes related desk lists.
- A provider refusal after filing now shows a link to the saved story and clears the already-saved composer input, preventing accidental duplicate filing on retry.
- Legal removal previews handle captured document text containing escaped null characters while preserving related URLs. Clarified the editor invitation's description of owner-only functions.
- Dark Desk offers PDF page reading only for retained PDFs, starts at page 1, labels unverified-tip handoffs explicitly, and wraps long investigation titles on phones. Opening newsroom search now focuses its input.
- JSON and plain-text document responses no longer launch an unnecessary browser just because their host serves JavaScript-heavy pages.

## 0.6.40 — 2026-09-12

- Fixed the desk’s return link disappearing below 960px. A labeled Public news page button now remains visible on desktop, narrow panels and phones, with a clear border and hover state.
- The top-left TownReporter logo and the newspaper name in the breadcrumb now link to the public news page. The separate Desk navigation item continues to open the editor desk.

## 0.6.39 — 2026-09-12

- Implemented the approved Astra editor design across Desk, Sources, Scan, Queue, Published, Opinion, Server and Stats, with matching Dark Desk and story workspaces. The public newspaper retains its existing appearance.
- Added a persistent sidebar, New story entry point, keyboard newsroom search, light/dark appearance, accessible mobile navigation and the existing Normal/Large text preference.
- Recent drafts precede the document composer. The composer keeps full document uploads, OCR, pasted text and URL intake, separate instructions, research scope and every writing model choice.
- The story workspace presents a reading-sized writing surface beside Checks, Sources and Reporting tabs. Save, preview, redraft and publish actions retain existing evidence and draft-concurrency behavior; inspector tabs preserve their state.
- Sources has On watch, Proposed and Dropped tabs. Server settings are organized into nine named panels, retaining provider connections, schedules, routine notice permissions, identity, sections, health/actions/logs, trash recovery and editor access.

## 0.6.38 — 2026-09-12

- Drafting now checks people’s name spellings against opened written sources after the final rewrite, saving source passages and capture references. Unsupported identities remain marked for editor review; transcript/OCR text cannot certify its own spellings.
- The story editor displays Names and spellings above the draft, with visible unresolved names and expandable source receipts. Edits mark earlier checks out of date. Saved-evidence reconciliation also records a name check using its retained captures.
- Restored the 14px minimum informational font size in the new document intake and recent-draft panels.

## 0.6.37 — 2026-09-12

- The Desk has a prominent Add documents button with hover and keyboard focus, a file drop area, upload progress, and individually removable saved documents. Source text and story instructions have separate fields.
- Running stories have an Open your story banner; Your recent drafts shows persistent links and current status. The story editor shows drafting progress at the top.
- The composer, queue, and monitoring panels have clearer spacing and boundaries, with responsive layouts and light/dark theme support.

## 0.6.36 — 2026-09-12

- Write a story accepts up to 20 documents of 100 MB each using multipart transfers. Markdown/text, Word DOC/DOCX, PDF, images and subtitle files are retained privately with full extracted text.
- Long pasted sources are retained as documents instead of silently clipped. Documents are read in sections, and their evidence reaches research, writing and final editing. PDF/image OCR and website/PDF/YouTube URL intake feed the same workflow.
- The story page shows document reading progress and original/extracted-text downloads. Unsupported types, incomplete uploads and extraction errors are visible. Extracted text above 20 million characters must be split into volumes.


- Scanning retains separately attributed excerpts from fetched attachments
  even when a long parent page would previously crowd them out. The existing
  excerpt limits remain, and document excerpts are marked as partial reads.

- Dark Desk adds an opt-in responsive research method: the selected model can
  search, read, follow a captured link, or finish after seeing the previous
  action's results. Editors set the decision limit in How hard to dig; batch
  research remains the default. Live reporting acceptance remains outstanding.

- Dark Desk can ask its selected model which sources to read after successful
  search results arrive, retaining the existing read limits and evidence captures.
  A failed source-choice call falls back to the ordinary queue with a notice.

- Keep exact street and project identifiers in bounded document excerpts, so
  generic passages do not crowd out the relevant record before the model reads it.

- Editor desk chrome uses the signed-in editor's newsroom identity instead
  of the public paper's city. Public reader identity is unchanged.

- Reddit checks automatically file only dated tips from the past 30 days.
  Older and undated candidates remain visible and manually fileable. Result
  cards show the available date and author, and manual filing retains them.

- Drafting a lead filed from a page watch reuses the exact captured text and
  source reference, including scanned-PDF OCR. Later failed fetches no longer
  replace that material; retained capture dates and partial-reading limits
  remain in reporting notes.

- Read routine-event category pages up to 1 MiB, matching the existing library
  category allowance; individual structured-data and traversal limits remain.

- Preserve original PrimeGov public API response bytes for meeting-notice
  checks instead of substituting the portal's summarized catalog.

- Allow the supported public Longmont fall-leaf bulletin to serve as its own
  waste-notice attribution, so owners can save its routine-edition settings.

- Routine edition copy uses readable dates and event titles instead of raw
  timestamp strings and HTML entities. Date-only deadlines keep their stated day.

- Registration notice checks can read the explicit youth basketball deadline
  from Longmont's Fall 2026 sports PDF, retaining page references and the original
  PDF when saved and reopened. Source approval and activation remain separate.

- Preserve citation-bearing Dark Desk connection/support bullets beyond the old
  240-character limit, and save complete brief JSON instead of cutting it mid-field.

- Dark Desk brief instructions explicitly check numeric comparisons across
  records and avoid treating table row order as rank or agreeing sources as
  contradictory. This is model guidance, not an automatic factual verifier.

- Library-calendar checks recognize the City's dotted a.m./p.m. time notation,
  while still refusing entries whose visible and structured times disagree.

- Scans include recent published coverage alongside beat memory, helping avoid
  refiling old stories while retaining genuinely new developments.
- Update the compatible transitive js-yaml dependency to 4.3.2.

- Reporting and saved-draft evidence checks explicitly preserve planned,
  future and conditional status rather than turning it into a current fact.
  This strengthens model instructions; editor source review remains necessary.

- Longmont's front-page navigation includes **Utility Bill Analyzer** beside
  **City council votes**, opening Shakeel Dalal's analyzer page in a new tab.

## 0.6.35 beta — 10 September 2026 (published and deployed)

- Operator documentation now describes named custom AI API connections,
  explicit model selection and fallback boundaries, Stats report retention,
  queue/evidence recovery, and the shipped PDF page-reader and Dark Desk
  handoff limits. Deployment does not establish full real-world PDF reporting
  or investigative acceptance.
- Stats counts exactly seven or thirty calendar dates including today, and describes its existing anonymous home/story page-load counts without implying unique visitors or completed reads.
- Newly generated reporting follow-ups merge whitespace and final-period duplicates while preserving the first wording, distinct questions, amounts, human tasks and historical records.

- Dark Desk stops a failed planner's empty fallback before spending the whole hop budget. If no provider performs research and synthesis also fails, the job is marked failed; ordinary Automatic failover and successful searches with zero results remain available. Historical failed runs are not rewritten.
- Draft reconciliation reserves bounded source context for the assigned story so a large secondary document cannot take every evidence slot. New discoveries remain in the shared packet; this is evidence coverage, not a factual-accuracy guarantee.
- The story workbench adds **Check draft against evidence**. After the editor saves any changes and chooses a model, the check evaluates that exact saved version against its captured evidence without restarting discovery or initial writing. A completed check saves a new draft version and retains the original; incomplete checks, failures and edits made while the job runs remain explicit. This feature shipped in 0.6.35 and is deployed; it remains model-assisted review, not independent fact verification.
- New array-valued review warnings remain separate readable items instead of collapsing into comma-joined text. Historical prose is retained unchanged.
- Batch results identify the draft saved by that batch separately from the current story workbench. The built server's duplicated job modules share one process-local concurrency counter; this is not a cross-process scheduler guarantee.
- Native Codex reporting can opt into `TOWNREPORTER_CODEX_REASONING_EFFORT=high` per application process while the unset default retains native inheritance. Batch reporting now forwards the calculated existing time budget and shows its reporting, writing and evidence-check stages without changing native capabilities.
- Unreleased DEV OCR work now renders actual PDF pages in numeric order before vision transcription, replacing raw embedded-image discovery for newly ingested scans. New page-aware OCR records distinguish complete from incomplete reads; old extracted-image OCR labels and their unordered-citation warning remain unchanged. The bounded pass attempts up to 12 pages, rejects rendered images over 2 MiB, and cooperatively stops starting new render/OCR work after 10 minutes. The native built-runtime renderer is smoke-proven with mock transcription. One source-path Codex/Terra ingestion run read 11 of 44 scanned-council-packet pages in 367 seconds; pages 1 and 3 were visually checked. Page 10 failed, pages 13–44 were not attempted, and the receipt correctly remains partial; that ingestion run did not prove full-packet or packet-quality acceptance. Separately, one bounded built-UI retained-PDF read completed for real page 13 of 44 and preserved the 16,254,338-byte original and its hash; the main table rows and key dates matched, but color-only RAG status was omitted and one verb differed. Full-packet, table-perfect and broader packet-quality acceptance remain unestablished.
- Scan deduplication prefers a strong existing match over an earlier possible match, preventing row order from hiding an exact repeat of a killed lead. Ambiguous rewrites still require review; this does not resolve every recurring-story case.
- Possible repeats of killed leads start in Held with their comparison link preserved, rather than returning as NEW. They remain available for genuine developments; nothing is automatically deleted or killed.
- Ordinary drafts reuse the bounded editing pass to reconcile claims against URL-labeled source evidence; skipped or failed reconciliation retains the draft with a review warning. Organization-name matching no longer inserts citations, and explicit empty editor citations remain empty. This is model-assisted review, not independent fact verification.
- Draft persistence preserves explicitly cited dashboards and watched primary pages instead of applying discovery exclusions. New report-backed drafts mark their citation lists explicit so publication cannot refill an empty list from lead seeds; legacy/manual inheritance remains compatible.
- The ordinary test environment keeps explicit empty database/live-evaluation overrides so TanStack/Vite cannot reload checkout credentials from `.env` after startup. Routine-check tests assert PGLite before fixture writes.
- News listing extraction falls back when reader mode selects only listing/signup controls and preserves semantic main/article content roots carrying header-spacing CSS classes. The scanner now uses this body extractor before its text cap; accepted plain-text/unlabelled-text responses remain readable and site notices remain separate.
- Write a story offers the newspaper's existing configured reporting sections before drafting; omitted selection retains the previous text-based suggestion.
- Explicit opening Write-box assignments retain their requested subject and short form through research, redrafting and editing. Overlong results receive one shortening attempt, then remain available with an honest warning rather than being discarded. This is request preservation, not a factual-accuracy guarantee.
- Daily scans resolve the same effective newsroom timezone as the owner UI, including legacy absent/null settings. An invalid timezone pauses only that newsroom rather than preventing later newsroom scans.
- Claim evidence review uses capture storage's canonical URL identity, so a trailing slash does not hide an existing exact captured record. Foreign newsroom and different-document checks remain in place.
- Windows installer readiness timeouts wait a bounded second after terminating their owned probe before disposing redirected logs.
- Routine-notice integration tests use the same Vite-transformed, migrated database module as the server under test rather than mixing separate Node/Vite fixture instances.

## 0.6.34 beta

- Dark Desk evidence packing now selects relevant captured records across the complete captured inventory before the shared selection code builds separately bounded inputs for stage-one signal synthesis and the final brief. When an applicable complete stored PDF page fits the existing budget, it is retained in source order; otherwise selection keeps a contiguous neighborhood around the matching passage. Persisted page context is used without adding duplicate generated fragments. Final-brief instructions require claims to stay paired with the correct record instead of borrowing details from an adjacent record. These safeguards address truncation and attribution failure modes; they do not guarantee model accuracy.
- Existing model-input caps remain 28,000 characters for stage-one signal synthesis and 22,000 for the final brief; the separate four-gate calls are unchanged. The release receipt records the applicable runtime proof and its limits; this change alone does not claim an investigation outcome or retrieval-quality pass.

## 0.6.33 beta

- Packaged installations now pass Codex CLI's documented `--skip-git-repo-check` option, allowing the native Codex runtime to start from an extracted installation directory that is not a Git checkout.
- Release receipts distinguish native launch, application, and investigation verification. This compatibility fix does not establish that the historical replay or reporting-quality targets passed.

## 0.6.32 beta

- The private evidence pane presents one available captured version once when artifact and capture-event references point to the same readable record, while still naming each distinct reference.
- Returned-claim totals now use singular wording when exactly one claim was returned.
- Editor-selected captured records are labeled separately from records cited by the draft, including unavailable and unreadable states.
- Current beta headings link the release label directly instead of repeating a separate beta-tag link.

## 0.6.31 beta

- Owners can explicitly activate paused-by-default automatic routine editions from up to 12 approved structured sources. Deterministic logistics-only templates cover all six approved families and publish Today, Friday-weekend, or new/changed seven-day deadline roundups through ordinary articles, public source links, and visible corrections. Empty or unchanged editions are skipped; conflicts, risky language, stale authority/evidence, edited articles, and unsupported calendar features remain for review. Private feed addresses and captured text are not attached to public articles.
- The Queue keeps the full lead set while offering an optional focus on up to 3–5 existing eligible leads. Suggestions balance existing scores and section variety; the editor keeps final selection and reviews evidence before drafting.
- The beta scope continues the owner-approved six structured resident formats: library notices, parks and recreation notices, verified community and arts events, routine registration deadlines, waste and recycling schedules, and public-meeting logistics. Sources and formats require explicit owner opt-in; unsupported or ambiguous inputs remain unavailable or are refused explicitly.
- Claim-level/manual corroboration and routine-automation/roundup work are included in the beta scope. Ordinary reporting remains human-reviewed and published; the six owner-approved routine formats use deterministic source, eligibility, freshness, conflict, review-history and idempotency checks before automatic publication. Routine automation runs daily rather than continuously watching sources, and an approved source change can be corrected by a same-day rerun.
- The Windows installation and local newsroom workflow build on the published 0.6.30 base. This beta does not claim Halo deployment or a performance guarantee; the 60-minute and 3–5-useful-item targets require measured acceptance on the tested environment.

## 0.6.30 — 2026-09-07

- Newspaper section changes now require an unsaved review before saving. The review shows navigation, reporting guidance and accepted-source changes; returning to edit or a refused save preserves the draft.

- Routine notice permissions let an owner prepare, pause and audit exact source-and-format pairs. They do not enable automatic publication. Invalid saved pairs stay inactive through pause until the owner explicitly revokes them or explicitly replaces a changed source address.

- Pure structural contracts cover the six approved routine-notice families without claiming truth, authority, eligibility or publication readiness. Bounded adapters can read saved PrimeGov meeting data and Schema.org Event JSON-LD for library, parks and community-arts logistics; unsupported or ambiguous input is refused explicitly. These adapters do not fetch, store, schedule, draft or publish notices.

- Owners can manually fetch and check approved library, parks/recreation and community/arts sources for Schema.org Event data. Structural results and exact captured HTML stay private and bound to the checked source; they remain unverified and create no monitor, lead, draft, article or publication. The other three approved formats report that their check adapters are unavailable.

- The Queue can start an editor-selected batch of up to five eligible leads
  with one explicit Local model, Claude Code, Codex Terra, or Codex Sol
  runtime. Batch admission is all-or-nothing; once queued, each lead retains
  its own status and workbench link. Automatic, gateway, and API fallback are
  excluded. Batch drafting never publishes a story.

## 0.6.29 — 2026-09-07

- Draft reporting keeps the originating newsroom's paper identity, captures and provenance. Public captured records, histories and comparisons stay within the public edition; sharing a source URL does not expose another newsroom's evidence. Mismatched capture/version references are excluded. Historical records are not reassigned or rewritten.

- Saving story edits refreshes finding-review controls without a page reload. Judgments stay disabled during a replacement draft or a pending evidence decision. The workbench follows the actual draft job through completion and lost-response recovery instead of mistaking a recently saved old draft for its replacement.

- Completed jobs keep their successful status if redundant completion bookkeeping or a late worker error occurs. Ordinary running jobs still report success or failure, and replaced claims remain protected.

- The story workbench can review recorded findings against private captured text, distinguish missing/mismatched/newer records, and save explicit editor judgments. Stale draft/evidence views refuse saves; failed reloads retain unsaved judgments. Malformed historical structured findings are disclosed as unreadable. This is not exhaustive claim coverage, independent fact-checking or automatic publication permission.

- Multi-source drafting preserves complete structured provenance, findings and unanswered questions through saving and publication. Raw character truncation no longer corrupts their JSON. Previously damaged records are not guessed or rewritten.

- Background drafting refuses final saves after its job claim or editor permission is lost. Draft, lead status/notes, audit and job completion now commit together; audit failure rolls the whole save back. A waiting recovery worker cannot reclaim an already committed draft job.

- Owners can configure a disabled-by-default daily scan of up to 12 accepted sources, using one selected local model or existing Claude/Codex subscription. Daily reservations and result writes are fenced against duplicate work, stale settings and lost permission; Server shows pause/resume and links to scan history and the review queue. This files leads only and does not draft or publish.

## 0.6.28 — 2026-09-07

- Reddit pacing measures elapsed time with a monotonic clock and records the interval after transport setup. Clock adjustments and variable request setup cannot shorten the required eight-second gap; requests remain serialized and 429 cooldowns are preserved.

- Corrections can attach only to published articles in the editor's newsroom. An unavailable selected article is refused without writing a correction or audit event, instead of attaching to another newsroom or silently saving an unattached note.

## 0.6.27 — 2026-09-07

- Windows installation package with pinned prerequisite downloads, private persistent PostgreSQL, editor onboarding, provider configuration, and installation-owned start/stop/health controls. Mac/Linux source setup remains available. Installation timing and provider assumptions are recorded with release verification; no universal under-an-hour or public-hosting claim is made.
- Startup verifies the source and compiled artifact identity and waits for the correct HTTP server. Stale output, an occupied port, or another installation's process cannot be treated as a successful start.
- Server maintenance is gated by installation ownership. Machine-specific legacy tasks are no longer generic startup or repair instructions; operators must configure their legacy installation explicitly before using those paths.
- Story drafting can use only supplied material instead of starting public research. Unsupported provider/tool combinations fail visibly rather than silently searching. Public evidence must be reviewed when an edited body no longer has a current evidence review; private historical evidence is retained.
- Manual page watches treat same-origin trailing-slash redirects as normal captures while preserving the redirect trail. Meaningful destination changes and blocked/private destinations remain distinct outcomes. An unchanged capture no longer creates a false Changed card on the desk.
- Dark Desk uses the configured town for investigation planning and jurisdiction scope; Reddit checks use an accepted subreddit source, with an explicit unavailable state when none is unambiguous.
- README, Windows guide, manuals, setup and landing page describe the packaged installation and the limits of its verification. GitHub publication is not deployment on Halo.

## 0.6.26 — 2026-09-07

- Published has a separate owner-only legal-removal workflow: preview connected and historical records, choose twelve-calendar-month retention or explicit destruction, then follow the result to an audited case. Retained text is access-controlled, not encrypted; expired text cannot be opened. Destruction never inserts a retained payload.
- Destruction refuses known shared captured/search copies; retained removal can proceed with that evidence review pending. Both policies refuse cross-newsroom foreign-key references. Article URL variants, late filing and restoration are guarded. Matching watches pause and sources leave scanning; evidence remains available for the required operator review. External backup attestations never claim independently verified erasure.
- Retention cleanup runs independently before unrelated scheduled watch work. Expiry failures remain explicit; no production database, backup or filesystem cleanup is implied.
- How hard to dig saves an investigative lookback or date range and verification limit. Defaults are 90 inclusive UTC calendar days and six signals. Each round keeps one immutable settings snapshot across research and failover. Date operators are search hints, not proof of source dates or completeness.
- Verification reports the full eligible denominator, attempted/verified/unverified/failed counts, and signals deferred by the round limit. Failed preference reads never silently become defaults; all four verification gates remain required.
- Migrations 0047–0048, current manuals, README, landing page, TODO and handoff are reconciled. Dated design proposals are marked as historical and point to current decisions. GitHub source publication and Halo promotion remain separate.

## 0.6.25 — 2026-09-07

- The owner can add, name, order, hide and retire newspaper sections from Paper setup. Preview and Cancel do not save; retirement explicitly reassigns existing records while preserving story URLs and old section links. Stale edits are refused without losing input.
- Section scans retain the chosen brief, instructions and accepted-source assignments from enqueue time. Late filing follows retired aliases; newsroom boundaries and Opinion/About remain protected.
- Dark Desk can watch a page without a dig, with daily checks, an OCR model choice, dated capture history and comparison with the last readable record. Failed, blocked, moved and unsupported responses remain distinct from unchanged text. Pause and Stop preserve history.
- A readable watched capture can be attached to an investigation or become an explicitly unverified lead in a chosen section. Destination links and stored-copy downloads remain available; repeated actions are idempotent and removed targets are disclosed.
- Migrations0045–0046 are additive. Runtime readiness refuses missing filing guards, snapshots or watch history objects instead of claiming successful setup. Existing disabled automatic monitors explicitly become active daily watches when converted by the editor.
- Manuals, setup, landing page, TODO, current handoff and version fields describe these workflows. GitHub publication does not imply promotion on Halo; legal removal and investigative settings remain separate development work.
## 0.6.24 — 2026-09-07

Corrective release following the remote takeover review. A repository release
does not establish what is deployed on Halo; the last operator receipt remains
separately attributed in SELF-HOSTING.md.

- **Verification failures remain failures.** Unavailable and failed adversarial searches leave a signal unverified. Verification receives returned evidence and signal context instead of only query counts and top links. Queue handoff preserves speculative status and uncertainty.
- **Investigative records stay with their newsroom.** Capture versions, extracted chunks, entities, baselines, prior dead ends and model evidence references use the investigation's newsroom. Model-supplied record IDs cannot select another newsroom's evidence. Historical incorrectly scoped records are not reassigned by guesswork; review or re-ingest them before relying on their provenance.
- Migration 0044 adds newsroom-aware uniqueness for entity aliases and matches. The same editor can retain the same names in two newsrooms; existing rows and evidence remain intact.
- **First-run setup survives concurrent desk requests.** A request that discovers the same user's newly created owner record no longer denies that owner or incorrectly skips setup. Different users remain denied; desk ownership status is read coherently.
- **The search trail is usable.** Returned sources have links, failed searches have plain-language labels, and oversized or unsupported documents show a deliberate refusal instead of a misleading HTTP 200 failure.
- **Guarded HTTP fetches are bounded.** The shared HTTP reader checks declared and streamed length (5,000,000 bytes for web/text/feed/JSON; 25,000,000 for PDF), refuses unsupported explicit content types, and discards redirect/error bodies. These caps do not cover Chromium network resources or direct provider transports.
- **OCR describes extracted images honestly.** Images are supplied to the selected vision provider. The extractor does not establish PDF page order, so new OCR chunks identify extracted images instead of inventing page numbers. The desk says “N of M extracted images · PDF page order not established.” Supported JPEG/PNG images remain limited to 12, 2 MiB each and the existing total time budget; unsupported scans stay unread. Older stored OCR page labels require re-ingest or operator review if used as citations.
- **Documentation is reconciled.** One current takeover handoff and canonical TODO replace contradictory queues, gate/posture definitions, local-model and deployment claims. Dated operator receipts are preserved. Fable remains the design foundation. The five live investigative runs have an explicit acceptance exercise and remain pending a Halo-local operator.
- PDF parsing receives its own byte copy so a parser that consumes the input cannot leave OCR an empty buffer. Regex extraction also leaves page references unknown, and image-only extraction no longer stores an invented PDF page count.
- **Tests survive a new day.** Follow-up component tests use the real due-date functions and an explicit fixture clock; advancing the clock proves that a due-today item becomes overdue. Version checks now also cover both lockfile version fields, the landing page and the repository-version statement in deployment notes.

## 0.6.23 — 2026-09-06
The investigative desk goes back to the owner's own doctrine, and the paper can read what it captures.
- **The Dark Desk runs in two stages again.** A speculative pass whose signals are capped at half confidence in code, then a verification pass that must answer four questions before anything may be called verified: did we try to disprove it, do the "independent" sources trace back to one origin, what context is missing, and is this signal about AI or journalism itself (which never finalizes). The application runs four adversarial searches per signal — the ordinary explanation, the official record, the local press, the counter-case — across at least three source tiers, and logs every query, tier and outcome where the editor can read them. Searches carry at least three phrasings and are scoped to the city and county. The five story shapes are back to the original three. A newsworthiness gate asks whether anyone's life changes, whether it is new, and whether a record exists; a no to all three keeps the item as something to watch, not a lead. None of this stops the digging: an unanswered gate leaves a signal unverified and the investigation continues, which is the non-gating rule this desk has always had. Doctrine in `docs/dark-desk.md`; migration 0043.
- **Reddit looks for the whole town.** Eight rotating searches — government, infrastructure, business and work, schools and families, housing, health and safety, community groups, arts and venues — three per check, plus the newest posts. The scoring now recognises a change with a record behind it: a shop closing after fourteen years, a landlord selling a building, a school boundary moving, layoffs, a pantry losing its funding. A named place or street adds weight. Small talk is only penalised when nothing is actually changing. The near-misses are listed with a one-click "File as tip", so the editor can see what almost made it.
- **Scanned PDFs are read.** A PDF with no text layer is now transcribed by the model you picked — the Anthropic API, Codex, Claude Code with a single scoped file read, or a local model that can see images — up to twelve pages, and the capture says "Read by OCR · <model> · N of M pages" wherever a document's source is shown. When it cannot be read, the reason is in words, not a status.
- **Local models: one recommended path.** Install Ollama, pull a model, start the paper. LM Studio and llama.cpp's own server are found the same way, with no configuration. Models that can read images are marked "· vision" in the picker and on the Server page.
- **Small things.** The image prompt and the fact sheet on the Opinion desk each have a Copy button. Paper setup takes a county, which the Dark Desk uses when it searches.

## 0.6.22 — 2026-09-06
Direction A, stage 2: the story page.
- **The story page matches the redesign's proportions.** A 380px left column carries the lead, its status chip, the sources and the Reporting notes; the draft and its work bar sit on the right. Below 1024px the page is one column, lead first. Long source URLs wrap instead of widening the column. Measured: no horizontal scroll at 390 or 762; the guard test now covers the story grid.
- **Headlines in the lead column scale with Large text** (they were a fixed 21px).
- **The local model row** under the Writing model picker reads as a plain second row, not a boxed frame.

## 0.6.21 — 2026-09-06
The redesigned Command Center, stage 1 of direction A. Chosen by an outside design audit over a full alternative; built on the desk's own system (newsroom words, black dark mode, scores and Hold/Kill, rust on cream), taking from the alternative only more air in the queue and a Follow-ups list.
- **The queue is the lead column.** "Needs you" is a slim strip under the nav; the composer sits at the top of the main column; the queue follows with room to breathe — headline, why, meta and actions on their own lines, chips top-right, nothing hidden. Dark Desk, Follow-ups and The wire move to a right rail.
- **Follow-ups.** A new object for the people the editor has asked and what they owe: who, for what, due when, with "Overdue N days" stated in words. Record a reply (it lands in the story's reporting notes), Nudge, or Drop. Add one from a story's "People who still need to respond". Rail block on the desk plus a full list at `/desk/follow-ups`. Migration 0042, newsroom-scoped, guarded by the scoped-inserts test.
- **The wire fits the rail.** Last scan on one line with the note behind "Read the scan note"; source health on one line; the first five proposed sources with Accept/Drop and "N more · Review them in Sources"; Beat memory one line per entity. Nothing removed — the full lists live on their own pages.
- **A real narrow layout.** Two columns at 1180 and above, a narrower rail to 900, one column below with Follow-ups above Dark Desk; the nav wraps instead of forcing a horizontal scroll. Measured: no horizontal scroll at 1440, 1280, 1024, 900, 762 or 390; every small button at least 40px on narrow screens. A static test guards the rules.
- The composer spans the column; the model picker's select is wide enough to read and its help runs full width.

## 0.6.20 — 2026-09-05
Desk readability release. Five defects against rules the owner had already written, found by an outside design audit; each is now guarded by a test.
- **Nothing informational under 14px.** Chips, kickers, field labels, nav items and segmented controls move from 13px to 14px; the Server and Stats pages drop their smaller utility sizes. A new test (`scripts/desk-min-font.test.mjs`) fails the build if any desk rule resolves below 14px at Normal.
- **Large text reaches the text that matters.** Page titles, section titles, lead headlines, Dark Desk document titles and the full-document reading pane, and the Server/Stats figures now scale with the Normal/Large control. Before, only the small print grew.
- **One button family.** The undefined `btn invert` style is gone (it rendered as a plain outline beside a solid button meant to match it); the model-picker label's `--muted` typo is fixed; every desk button has a real minimum height (44px, small 36px) and the two input families now match.
- **Destructive buttons look destructive.** Kill, "Yes, delete" and the other confirm-step actions carry the warn colour on the border and fill, not only the text, and are no longer the same shape as Cancel. Contrast checked in both themes (8.1:1 light, 11.5:1 dark).
- **Held and set-aside leads have chips.** HELD, SET ASIDE, CLOSED and EXHAUSTED each render their own labelled chip instead of falling through to an unstyled default.

## 0.6.19 — 2026-09-05
Four owner-reported problems from one day of real use, all fixed with tests.
- **Stories can no longer claim something does not exist without looking.** A draft said "no city survey page was obtained" while the city's page was one search away. Now: the writing models are told they have no tools and must never mention searching, fetching, permissions or "unavailable"; the paper searches the city's own site for every document the research memo asks for and puts the top hit in evidence before writing; site banners and alerts on official pages are kept as evidence; and a claims-of-absence gate reads the finished draft — any sentence saying something was not found triggers a city-site search, a one-time redraft if the document turns up, or an honest rewrite ("did not find X among the documents it opened") plus a required editor check on the story page. Publish is refused by the server, not just the button, until every claim is ticked. The incident's exact sentences are regression fixtures.
- **Local models work out of the box.** TownReporter now finds LM Studio (port 1234) and Ollama (port 11434) on its own machine, lists every model in a second dropdown under "Local model" in every picker (grouped by server, marked "loaded" and "thinking off"), defaults to whatever is loaded, and remembers the choice per newsroom (migration 0041). "Thinking" models such as gemma4 and qwen3 get thinking turned off so the draft comes back as text instead of an empty reply. Config lines `LLM_BASE_URL`, `LLM_MODEL`, `LLM_REASONING_EFFORT` and `TOWNREPORTER_LOCAL_DISCOVERY=0` remain as overrides. A provider that is not set up is disabled in the picker and says so. One specific message replaces the two stacked ones when a model is not configured.
- **Dark mode is black on white.** The desk's dark palette is now a black background with white text; every colour pair passes WCAG AA in both themes. The Notice box follows the theme automatically (it used to ignore dark mode, which made error text unreadable). Three leftover brown surfaces were fixed with it.
- **Check r/longmont shows its work.** A visible "Reading r/longmont" panel with an elapsed timer replaces a silent minute, then a result panel lists what was read, every top-scored post with its civic score, the near misses below the line, which feeds answered, and a "File as tip" button for anything the word test missed.

## 0.6.18 — 2026-09-05
Bug-fix release. Every item below is live-tested or covered by regression tests.
- **Interrupted drafts recover honestly.** If the app restarts while a draft is running (for example during a release), the story page now shows one calm state — "The app restarted while this draft was running. It is recovering automatically — about 2 minutes. Nothing was lost." — with a "Recovering…" button, instead of a disabled "Drafting…" beside a "click Draft again" warning. The draft is re-run automatically about two minutes later.
- **Releases refuse to interrupt an editor.** `ops/promote.ps1` now checks for running or queued desk jobs before it stops the app, and refuses with a list of them. `-WaitForJobs` polls up to 15 minutes until they clear; `-Force` proceeds with a warning.
- **Dark Desk monitors carry the real newsroom.** Watched sources and the anomalies they raise now record the newsroom that created them instead of the default, closing a gap left in 0.6.11. Guarded by the newsroom-scoped-inserts test and new proof tests.
- **The ≈ PRINTED chip says which story.** On the Queue, a lead that looks like something already published now shows "matches: <the published headline> · published <date>" with a link to that story, so the editor can judge the duplicate in one click.
- **"Non-profit" everywhere.** The About page now says non-profit newsroom, and a forward migration (0040) updates the seeded welcome article so fresh installs match the live wording. Subject-matter uses of "civic" (civic reporting, civic pages) are unchanged.
- **Reddit listings fetch reliably.** Subreddit front/new/top/hot pages, subreddit and site searches, and user pages now fetch through their real `.rss` feeds (parsed like thread feeds) instead of old.reddit HTML; old.reddit is used only for pages with no feed. All reddit requests still go through the single serialized pacer from 0.6.17.
- Operator cleanup on production (not code): 17 historical duplicate leads left in the Dark Desk pile were retired.

## 0.6.17 — 2026-09-05
- **Reddit requests are now serialized through one shared queue.** Strictly
  one request in flight at a time, at least 8 seconds apart, shared by the
  r/longmont tip scan and Dark Desk digs. This fixes a defect (TR-001, found
  by independent review) where two callers waiting on the same pacing gap
  could wake together and fire in parallel, breaking the pacing promise and
  inviting HTTP 429 rate-limits. See the regression test
  `src/lib/news/reddit-pacing.test.ts`.
- **redd.it short links now resolve** to the full thread so they route
  through the reliable `.rss` path instead of failing to expand.
- No other behavior changed.

## 0.6.16 — 2026-09-04
- **Dark Desk "Send to the queue" now confirms clearly.** It worked before
  but gave no visible confirmation and no link, so an owner clicked it four
  times thinking it was a no-op. It now shows a persistent banner — "On the
  working queue as a story lead" with a link straight to the lead — and the
  button itself becomes a done state ("On the queue · Open →") instead of
  staying clickable. Sending a lead that is already queued now says "Already
  on the queue" and links to it instead of looking identical to a fresh send.
  Sending shows "Sending…", and a failed send shows a visible error instead
  of nothing.
- **Every other Dark Desk action now gives visible feedback.** "Set aside"
  and "Pull back" show a pending state and a visible error on failure
  (previously silent); "Follow this lead" disables and relabels itself while
  it opens the new file; checking r/longmont no longer paints a quiet night
  (nothing new to file) in the same red styling as an actual failure to
  reach Reddit.

## 0.6.15 — 2026-09-03
- **Dark Desk plumbing fix — it actually gathers evidence now.** The
  investigation now runs the model without a broken locked-toolbox: the
  model proposes searches and URLs and the app fetches them, so the leads
  pile no longer fills up with the model's own tool-refusal notes instead
  of evidence.
- **Captures now extract the real article, not the site's nav menu.**
- **Leads dedupe, and dead ends stop resurfacing forever.** The same page
  no longer appears in the pile many times over, and a dig that already
  ruled a lead out stays ruled out (migrations 0038 and 0039, applied
  automatically).
- **Reddit is fetched the reliable way.** RSS feeds, paced, so reddit tips
  actually capture instead of silently failing.
- **The Dark Desk page is honest about what it saw.** It now shows how many
  captures were readable vs blocked, warns when a dig is being blocked,
  grades findings by the evidence behind them, and no longer builds
  analysis out of failed captures.
- **The masthead deck and trust line now say "non-profit."** Matches what's
  already live on production; ships with this release.

## 0.6.14 — 2026-09-03
- **The desk has a Stats tab.** Read-only, editor-only, newsroom-scoped: total
  site views, published stories ranked by views, and site views over the
  last 7 and 30 days. New "Stats" nav item right after "Server".
- **Views are counted, but never at the cost of the page that shows them.**
  Counting is fully decoupled from page render: a client beacon
  (`navigator.sendBeacon`, falling back to a non-blocking `fetch` with
  `keepalive`) pings `/api/view` AFTER the page has already loaded. The
  endpoint validates the target (only `site` or a real published story
  counts -- nothing else can mint a bucket), swallows every error, and
  always answers 204 fast. Render itself does zero extra database work for
  this.
- **Raw counts, not uniques.** No cookies, no fingerprinting, no IP or
  user-agent stored -- just a daily count per (newsroom, target) in the new
  `page_views` table (migrations/0037_page_views.sql).

## 0.6.13 — 2026-09-03
- **Opinion editorials with a Local model now actually use that model.** A
  bug in the model-resolution path silently fell back to Claude whenever an
  Opinion editorial was drafted with a Local pick selected, so the byline
  said Local while Claude wrote the piece. Fixed, and a "local" pick can no
  longer fall through to the paid OpenAI cloud at all -- it now requires an
  explicit local endpoint (`LLM_BASE_URL` or an equivalent per-model base
  URL) to resolve, and fails closed instead of silently billing OpenAI when
  one isn't configured.
- **The Automatic timeout fail-over now has real regression tests.** The
  switch-reason wording shown on a draft (why Automatic moved off a model)
  is now single-sourced instead of duplicated at each call site, and the
  failover CI walk no longer relies on a timing race to trigger the
  timeout -- it forces the condition deterministically.
- **The Dark Desk investigation now actually records its newsroom.**
  `investigations`, `anomalies`, `artifacts`, and `artifact_blobs` writes
  from a Dark Desk run were previously claimed as newsroom-scoped (0.6.11)
  but the investigation row itself and its anomaly/artifact children were
  not; they now thread the real newsroom id through like the rest of the
  0.6.11 list.
- **Test/ops tooling no longer defaults to production resources -- the root
  cause of the 3 September outage.** The parity test no longer points at
  the live database by default, and the smoke check no longer probes the
  live port by default; both now require an explicit opt-in to touch
  anything beyond the dev/test instance.
- **The public paper page no longer white-screens on an identity-load
  hiccup.** If the newsroom identity fetch fails, the page now falls back to
  defaults and still renders instead of showing a blank screen. The promote
  step now verifies real page content after a promote, not just an HTTP 200
  -- an HTTP 200 with a dead client is exactly what caused the outage.
- **Smaller:** hardened the sign-in-cancel kill test (0.6.12) against a
  second edge case, and added a doc-reference guard so `SECURITY.md` can't
  silently drift from the files it points at.
- **Known follow-up:** `source_monitors` is not yet newsroom-scoped, so
  `runDueMonitors` anomalies still land on the default newsroom. That is a
  separate future change, not covered by this release.

## 0.6.12 — 2026-09-03
- **Cancelling a stale sign-in can no longer `taskkill` an unrelated process
  (GauntletGate ENG-06).** `cancelProviderLogin` and the sign-in expiry timer
  used to fall back to a PID read straight out of the `provider_logins` row
  when this process had no live handle for it. After a restart (the shipped
  restart-app ops button), an `awaiting_user` row still names a PID this
  server no longer owns -- and Windows recycles PIDs, so Stop or the 10/15
  minute expiry could `taskkill /T /F` whatever now holds that number, plus
  its children. `expire`/`cancelProviderLogin`/`pollProviderLogin` now kill
  only a child this process actually started (`live.get(id)`); the DB `pid`
  column is never used as a kill target again. A new one-time startup sweep
  retires any row left `starting`/`awaiting_user` from a previous process to
  `expired` on the next boot, without ever spawning `taskkill`. The in-flight
  Stop/expire path is unchanged for a login this process really is running.
- **The Scan and Sources desk screens now have CI browser coverage
  (GauntletGate TES-01).** Two model-free Playwright walks --
  `scripts/scan-desk-e2e.mjs` and `scripts/sources-desk-e2e.mjs` -- each boot
  the built server with a fake, already-signed-in CLI and assert on the real
  screen: Scan's previous-scans zero state and Run-scan button (never
  clicked, so no real scan runs), and Sources' add/drop/restore flow, with a
  reload after every write to prove each change is stored, not just held in
  React state. Wired into `ci.yml` as their own jobs, the same shape as
  `dark-picker`/`provider-signin`.

## 0.6.11 — 2026-09-03
- **Data-integrity hardening: every newsroom-scoped write now records its
  newsroom.** GauntletGate ENG-04 found 26+ insert sites into
  newsroom-scoped tables (`leads`, `drafts`, `snapshots`, `sources`,
  `dark_runs`, `dark_signals`, `dark_promises`, `investigations`,
  `anomalies`, `beat_memory`, `corrections`, `articles`, `artifacts`,
  `artifact_blobs`) that omitted `newsroom_id`. They worked only because the
  column defaults to 1 and everything hard-codes the default newsroom; the
  first editor in a second newsroom would have had their leads, drafts, and
  Dark Desk rounds silently land in newsroom 1 and vanish from their own
  reads. Every one of those sites now threads the caller's actual newsroom
  id through, guarded by a source-grep test
  (`scripts/newsroom-scoped-inserts.test.mjs`) and proven by a real
  second-newsroom round-trip test
  (`src/lib/news/newsroom-scoped-write.proof.test.ts`). The `default 1` stays
  on every column for this release; dropping it is a possible future
  hardening step once every scoped table (not just this release's list) is
  confirmed clean.
- **The Dark Desk rebuild path and the migration/ensure lists now agree.**
  `DARK_SCHEMA_STATEMENTS` (the schema `ensureDarkSchema()` recreates after a
  database is rebuilt underneath a live process) was missing `newsroom_id` on
  `dark_runs`, `dark_signals`, and `dark_promises` -- after a rebuild, every
  Dark Desk query 500'd, because every one of them filters on that column
  (GauntletGate ENG-02). Fixed, and `dark-schema-rebuild.test.ts` now asserts
  the actual post-rebuild column set (not just that the table exists) plus a
  real `select ... where newsroom_id = 1` smoke query.
- **Migration/ensure drift, closed in both directions.** `newsroom_id` was
  missing from the runtime `ensure*` definitions of `artifact_blobs`,
  `artifact_chunks`, `audit_events`, `dark_promises`, `dark_runs`,
  `dark_signals`, and `desk_rate` (present in migrations, absent at runtime);
  `desk_jobs.claim_token` and `dark_signals.investigation_id` existed only in
  the runtime ensure lists with no migration at all (a database built from
  migrations alone would lack them); and a new schema-parity test found two
  more ensure-only tables with no migration whatsoever, `dark_settings` and
  `investigation_briefs`/`editorial_extras`. All closed: new migrations
  0033-0036, and a capstone parity test
  (`src/lib/news/schema-parity.test.ts`) that builds one database from
  `migrations/*.sql` alone and one from the runtime `ensure*` functions
  alone and fails the build if any table's column set disagrees, with a
  small documented allowlist for the handful of tables that are genuinely
  migrations-only by design.
- Groundwork for multiple newsrooms and reader/user accounts -- none of this
  release turns multi-newsroom on; it makes the schema safe for the day it
  is.

## 0.6.10 — 2026-09-03
- **A local model is a pickable writing model on every surface.** The
  provider registry gains a `local-model` entry, labeled "Local model" --
  llama.cpp, LM Studio, or any other OpenAI-compatible server. It reuses the
  exact env wiring `docs/local-models.md` already documented for the
  `configured` gateway (`LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`) rather
  than inventing a second, split configuration, and it resolves to the same
  OpenAI-compatible transport `ai.ts` already routed `kind: "local"`
  through -- no transport change was needed. It shows up in the Story, Scan,
  Opinion, and Dark Desk pickers with its own generous, editable timeouts
  (`KIND_BUDGETS.local`, ten minutes a call by default), and preflight hits
  its `/models` endpoint the same way the configured gateway's does.
- **Opinion now offers the local model too.** Codex stays excluded from
  Opinion (its model declines to write editorials that take a position);
  the local model carries no such refusal, so "anywhere an AI acts, the
  editor can pick the model" now applies to Opinion as well.
- **Automatic's ladder is unchanged.** The local entry has no `ladderRank`,
  so Automatic still tries Claude Opus then Codex Terra on its own; when
  `LLM_BASE_URL` is set, the pre-existing `configured` gateway pin already
  makes Automatic use the same server, so no ladder change was needed.
- Set `TOWNREPORTER_LOCAL=0` to take the named pick out of every picker
  without touching the unnamed `configured`-gateway path.

## 0.6.9 — 2026-09-03
- **Removed the "reader privacy" positioning.** A "reader privacy / zero
  trackers / does not sell its readers" narrative had accreted across the
  landing page, README, manual, and code comments; it was never a stated
  goal of the product. Removed the badge, the FAQ entry, the manual section,
  and the editorializing code comments that framed self-hosted fonts and a
  browser smoke check as a privacy pitch.
- **Kept the check, dropped the language.** The CI check that proves the
  public front page loads nothing from outside is unchanged and still runs
  in CI — it is useful hygiene and keeps the page fast. It is now named and
  described in plain terms: `checkPublicPageIsSelfContained()`, no privacy
  framing. The factual "what leaves this machine" disclosure in the docs is
  unchanged.

## 0.6.8 — 2026-09-03
- **The desk now shows why a draft switched writing models.** The
  provider-switch reason `failOverAndRetry` computes lived only in the job's
  transient `stage` column, which "Done" overwrites once the job finishes --
  so an editor looking at a finished draft could no longer see why it had
  moved off the model they picked. `desk_jobs` now carries a durable
  `failover_note`, written once at the moment a Story draft switches
  providers, and the story view shows it as a quiet "Model note: …" line
  once the draft has a body.
- **The Automatic picker's help copy now says it moves on a timeout too.**
  0.6.7 taught Automatic to fail over on a timeout as well as a lapsed
  sign-in, but the picker's own help sentence still only mentioned the
  sign-in case. It now reads "If the first one's login has lapsed or it does
  not respond in time, the draft moves to the next."

## 0.6.7 — 2026-09-03
- **Automatic now fails over on a timeout, not only a sign-in lapse.** A
  production draft on Automatic died with `Claude Code request timed out
  after 150s, 0 bytes out` while both CLIs were signed in, and the desk
  never tried Codex — `failOverAndRetry`'s decision only moved on a provider
  auth lapse and explicitly excluded timeouts. `planAutomaticFailover` now
  also plans a move to the next ladder rung when the error is a timeout or a
  zero-output response, on a job Automatic chose, with a later rung that
  probes ready. The switch is still a single hop, the same as an auth lapse,
  and an editor's explicit model choice is still never touched. The job
  stage now reads "…timed out" for this case, so it is not confused with a
  lapsed sign-in; the existing sign-in-lapsed wording is unchanged.

## 0.6.6 — 2026-09-03
- **CI browser walks run against the built server (what production runs), ending
  the cold-Vite-dev-server flakiness.** On the 2-core CI runner, `npm run dev`
  served the module graph as hundreds of per-file requests and hydrated slowly,
  intermittently stalling or throwing dev-only `useContext` errors during
  navigation. Every browser-walk job now builds and runs `npm start`
  (`.output/server/index.mjs`) the same way `smoke-built` already proved stable,
  instead of `npm run dev`. The documented-dev-path walk still exercises
  `npm run dev` on purpose — it proves the README's own quick start, not just
  a page render.
- **The failover walk now runs clean on the built server.** Moving CI's browser
  walks to `npm start` (above) exposed two more issues in the same walk: its
  server-fn response interceptor only matched Vite's dev-only URL shape, so it
  saw nothing on a build; once fixed, the instant fake Codex CLI overwrote the
  transient "Switched to Codex Terra" stage before any poll could observe it.
  The fake now honors `FAKE_CODEX_DELAY_MS` (mirroring the existing
  `FAKE_CLAUDE_DELAY_MS`), set in the failover CI job, so the real switch stage
  is observable. The walk's assertion is unchanged.

## 0.6.5 — 2026-09-02
- **First-run no longer bounces a slow machine to a blank setup form.** Two timeout
  guesses treated a still-loading page as "signed out" and redirected /desk/setup ->
  /login -> /desk -> /desk/setup, landing on an empty form; the CI first-run stall
  seen on several browser walks was this loop, not a flake. The fallback now reveals a
  Sign in link instead of navigating, and the desk waits for the real session answer.

- **"Write a story" — one box, one click, like Opinion already has.** Until
  now the only way from a URL, a pasted packet or a bare idea to a draft was
  Queue's four-field **File a lead yourself** form (Headline, Why now,
  Topic, one Source URL), followed by a second trip to the story page to
  paste the same text again as Reporting notes. **Write a story**, a new
  section at the top of the desk landing page, is the same shape as
  Opinion's box: paste a link, text, or an idea into one textarea, pick a
  model with the shared `ModelPicker`, click **Write**. The parser
  (`src/lib/news/write-story.ts`) pulls every http(s) URL out as a source
  (capped at 8), takes the first line as the headline when it reads like one
  (else the first sentence, else "Story from &lt;host&gt;&lt;path&gt;" when the
  paste was nothing but a link), and keeps the whole pasted text, verbatim,
  as the lead's Reporting-notes scratch (capped at 8,000 chars) so the draft
  reads it as evidence. Filing and drafting go through the same server-side
  commit boundary Story already uses
  (`writeStoryForAuthenticatedEditor` in `model-request-commit.server.ts`,
  wrapping `commitStoryDraftForAuthenticatedEditor`), so a provider that
  is not signed in or not installed refuses cleanly, structured, before
  anything is spent — same guided copy and `ProviderSignInButton` Opinion
  shows. A successful click lands the editor on `/desk/story/<leadId>`,
  which already knows how to show a running draft. Ctrl+Enter submits.
- **The queue no longer buries what you just filed.** listLeads' ORDER BY
  (`src/lib/news/desk.ts`) ranked purely by minute-truncated recency, then
  newsworthiness, then id -- so a lead filed by hand (`fileLead` or the new
  Write a story box, both scoring 0) sank below any scan lead filed in the
  same minute, however low that scan lead's own score. An operator who
  just pasted a link watched it land at the bottom of the queue instead
  of the top. Every scan-filed lead carries that scan's `scan_run_id`;
  nothing filed by hand or promoted from Dark Desk ever does, so the fix
  is `order by (scan_run_id is null) desc, ...`: hand-filed leads now sort
  as one group ahead of every scan batch, newest first, and scan leads
  keep exactly the minute/newsworthiness/id ordering they always had among
  themselves. Covered by `src/lib/news/lead-queue-order.test.ts`.
- `docs/editor.md` gets a short "Write a story from a link or your own
  notes" section describing the new fast path; `docs/manual.md`'s
  Scan/Draft/Opinion model-routing table gets a **Write a story** row.
- **Dark Desk "Start digging" could not run once its system prompt grew past
  ~8,000 characters (Critical, live crash — dark_jobs id 49, investigation
  3).** `grokChat`'s claude-code branch (`src/lib/news/ai.ts`) always handed
  the model's `system` string to `claudeCodeChat` as a plain field, which
  `claudeCodeChat` (`src/lib/news/ai-claude-code.server.ts`) put on the
  command line as `--system-prompt` unless the caller separately passed
  `systemPromptFile`. Story's editorial-voice draft avoided this because
  `editorial.server.ts` calls `claudeCodeChat` directly with
  `systemPromptFile` set; every `grokChat` caller — Dark Desk's
  `synthesizeSignals` and `buildBrief` (`dark.ts`), `grokPlanner`
  (`investigate.ts`), and any future one — had no such path and relied on
  `assertNotAnArgument`'s 8,000-character refusal to keep from leaking a long
  prompt onto every other process on the machine, which is correct behaviour
  from the guard but meant the call could simply never complete. Fixed at the
  one choke point instead of in each caller: `claudeCodeChat` now promotes an
  inline `system` string over the safe argv length to a private temp file
  (`--system-prompt-file`) automatically, deleting the temp file when the
  call settles, and only falls back to `assertNotAnArgument`'s hard refusal
  if that promotion path is ever bypassed. A caller-supplied `systemPromptFile`
  (Story's voice) is unaffected. Proven with a new `ai-claude-code.test.ts`
  suite driving the real `claudeCodeChat` against an extended
  `fake-claude-cli.mjs` (now echoes which flag it received and the prompt
  length it read) with a 33,000-character system prompt — asserts the file
  route is used and the call does not throw — plus coverage that a short
  prompt still goes inline and that an explicit `systemPromptFile` still
  wins over `system`.

## 0.6.4 — 2026-09-02

- **QA-1 round 3: the matcher stopped making a binary discard-or-not decision
  (Critical).** Round 2's fix still let the matcher merge different agenda
  items whenever their headlines were close enough in wording alone — a
  round-3 adversarial set found 6 such false merges (e.g. "Boulder County
  commissioners hold closed-door executive session on jail expansion" merged
  into the same lead about "...staff pay raises") and 1 real duplicate the
  matcher missed. Lexical overlap alone cannot tell "same story reworded"
  apart from "same agenda template, different item," so a match is no longer
  all-or-nothing: `matchStrength()` (`src/lib/news/lead-match.ts`) scores
  every match `findMatchingLead` already flags as "strong" (>= 0.85
  content-token Jaccard, no unexplained token differences, and a shared
  source URL or near-identical wording with nothing to compare a URL
  against) or "possible" (real overlap, not that strong). A strong match
  still stamps the existing lead "seen again," exactly as before. A possible
  match is now filed as its own new lead — never silently discarded or
  merged — with a new `possible_duplicate_of` column (migration `0031`)
  pointing at the lead it resembles, and a dotted **MAYBE SAME AS #N** chip
  on the row (`desk-leads.tsx`) linking straight to it so the editor decides.
  All 6 round-3 false merges, the 7 round-2 negatives, and 16 total negative
  pairs across both rounds now score "possible" or null, never "strong." The
  scan summary sentence (`desk-copy.ts`'s `resurfacedSummarySentence`) now
  reports all three outcomes — stamped as seen again, filed and marked
  maybe-same, filed as new — instead of only the stamp count. Documented in
  `docs/editor.md`'s "Killed — seen again" section, now "seen again, and
  maybe same as."

- **The ops dashboard's owner gate is now enforced on the server, not just
  hidden in React (ENG-01, Critical).** `getOpsHealth` and `runOpsAction`
  (`src/lib/ops/dashboard.ts`) carried only `deskMiddleware` — signed-in and a
  newsroom member, owner OR editor — with the owner check living solely in
  `src/routes/desk.ops.tsx`'s `isOwner` hiding the panel. An invited editor
  could call either server function directly and reach host disk/port/service
  reporting and the six-command ops allowlist (including restarting the app
  and the tunnel). `assertOwner` — lifted out of `provider-login.ts` into
  `src/lib/news/desk-auth.ts`, which `provider-login.ts` now re-exports so its
  own imports and tests are unchanged — is the first line of both handlers.
  `getOpsHealth` is owner-only (it reports host state); editors keep the rest
  of the Server page. Proven with a real invited-editor session against a
  live built server in `two-editors.e2e.test.ts`, plus unit/static coverage
  in `src/lib/ops/dashboard.test.ts`.
- **The scan lead-matcher no longer merges two different agenda items that
  happen to share a date and a dollar figure (QA-1, Critical).** The anchor
  match path (`src/lib/news/lead-match.ts`) fired on a shared source URL plus
  two shared anchors alone, which let "Council votes on $250,000 library roof
  repair contract at Sept. 10 meeting" silently merge into an unrelated
  "Council approves $250,000 park irrigation contract at Sept. 10 meeting" —
  a realistic collision on any PrimeGov-style portal page listing several
  agenda items. The anchor path now also requires at least one shared content
  word (>= 4 letters, not generic civic furniture like "council"/"meeting"/
  "contract" — see `CONTENT_STOPLIST`); the real same-story match this path
  exists for ("executive"/"sessions" reworded across a shared URL) still
  fires. When a scan run does stamp a lead instead of filing a new one, the
  run's summary sentence now names the discarded candidate's headline (`—
  e.g. '…'`), so a merge — right or wrong — is reviewable, never silent
  (`src/lib/news/lead-filing.ts`, `desk-copy.ts`'s `resurfacedSummarySentence`).
  Documented in `docs/editor.md`'s "Killed — seen again" section.
- **QA-1 round 2: the headline-overlap match paths merged different agenda
  items too, not just the anchor path (Critical).** Round 1 gated the anchor
  path on a shared content word but left `lead-match.ts`'s two headline-Jaccard
  paths scoring overlap over every surviving word, civic furniture included —
  "Council approves $180,000 police overtime contract at Sept. 12 meeting"
  cleared 0.6 Jaccard against "...fire truck contract..." on
  council/approves/contract/sept/meeting alone. 7 of 13 adversarial pairs
  merged this way. All three match paths now score overlap over content
  tokens only (furniture and a shared proper noun stripped, plurals folded)
  and every path requires a real shared content word, not just a date, an
  amount, or boilerplate. Re-verified against all 13 adversarial pairs plus 2
  new positives (plural/singular content noun, a typo case): 0 false merges,
  0 missed duplicates.
- **A malformed provider time-budget request is now refused, not treated as a
  Reset (QA-2, Major).** `saveProviderTimeFn` (`src/lib/news/provider-settings.ts`)
  collapsed `NaN`, `Infinity`, and non-numeric `callSeconds` values into the
  same `null` the Reset button sends, silently wiping an owner's stored
  override back to the shipped default with a response that read like
  success. `cleanProviderTimeInput` now distinguishes an explicitly-omitted/
  `null` field (a real Reset) from a present-but-not-finite one (`invalid`),
  and `saveProviderTime` refuses the latter with the same error shape as an
  out-of-range number.
- **Doc fixes.** `.env.example`'s Opinion comment described a Codex-first
  ladder that was decided against on 2026-09-02 and does not exist in code;
  it now says "Opinion is Claude only (Codex declines editorials)", matching
  README/setup/editor/manual/SELF-HOSTING (TEC-01). `docs/manual.md`'s
  opening "Documentation scope" note called the per-run model picker and the
  native Codex path an "unreleased candidate" four minor releases after both
  shipped and were promoted to production; the paragraph is removed (TEC-02).

## 0.6.3 — 2026-09-02

- **Ops port checks now know the difference between IPv4 and IPv6.** During
  the 0.6.2 promote, an unrelated dev server held `[::1]:3000` (IPv6 only)
  while TownReporter binds `127.0.0.1:3000` (IPv4); the ops scripts' port
  checks had no address filter, saw a listener either way, and concluded the
  paper was already up — it never started, and the site served 502 for about
  25 minutes until someone started it by hand. `ops/lib-port.ps1` now exposes
  `Test-TownReporterPort` / `Get-TownReporterPortOwner`, which only count a
  listener on an address this app can actually bind to (127.0.0.1, 0.0.0.0,
  or the `.env` `HOST` value); every port check across the start script, the
  watchdog, restart-app, promote, status and stage now goes through it, and
  every health probe uses `127.0.0.1` instead of `localhost` (which can
  resolve to `::1`).

## 0.6.2 — 2026-09-02

- **One provider registry.** What a writing model IS — its label, its model
  identifier, the environment variable that overrides it, its off switch, how
  long it may take, which pickers offer it — lived in four files that had to
  agree with each other by hand: the picker list, `explicitProvider` and
  `providerBudget` in `ai.ts`, the Automatic ladder, and the scan's own
  timeout floor. Adding a provider meant editing all of them, and Dark Desk,
  which never got a picker at all, is what happens when one gets missed. All
  of it now comes from `PROVIDER_REGISTRY`
  (`src/lib/news/provider-registry.ts`); every list in the desk is derived
  from it. Nothing an editor sees changed: the same four choices, in the same
  order, with the same budgets and the same Automatic ladder.
- **Editors can change how long a model may take.** The Server page's Writing
  models panel gains **Time per call** for each model: a number of seconds,
  the shipped default beside it, and a Reset. Saved per paper. The shipped
  numbers are unchanged; this exists because a model running on the operator's
  own machine can take four minutes to read a long pack, and the 150-second
  ceiling would call that a failure every time. Between 10 seconds and 60
  minutes, refused rather than silently clamped.
- **Dark Desk gets a model picker.** It was the one place an AI did something
  here with no choice at all — the planner, the synthesis and the brief each
  called the model with no provider named, so a round ran on whatever the
  machine happened to prefer while the desk's documentation said the editor
  decides. Dark Desk now shows a **Digging model** picker next to **Keep
  digging**: Automatic, Codex Terra, Codex Sol or Claude Opus. The choice is
  checked before any spend, pinned on the job the way a draft's is, and
  remembered on the file so Keep digging stays on the model that file was
  started with. A round on Automatic whose login lapses fails over once to the
  next rung and digs again; an explicit choice never falls back. The round
  history now names the model that dug each round.
- **The brief is a queued job.** Writing an investigation's read-me-first
  block is a model call, and it ran inline inside the request — so it could
  not carry a model choice and held an HTTP connection open for as long as the
  provider took. It is a job now, on the ordinary lane, and the page polls.
- **The planner substitution now follows the model you picked.** Dark Desk
  plans hops on a cheaper model from the SAME provider — Claude plans on
  Haiku, either Codex plans on Terra, a gateway is left alone. It used to ask
  `resolveProvider()` what the machine preferred, so a round pinned to Codex
  was planned and budgeted as if it were Claude.
- **Groundwork for local models.** A llama.cpp / LM Studio entry is now a
  registry entry plus environment variables, not a code change: the `local`
  kind already carries its own generous default budget, and every picker,
  ladder, budget and help sentence reads from the registry. See
  [docs/local-models.md](docs/local-models.md).
- **Automatic's one-shot fail-over is now proven in a browser, not just by
  unit test.** `scripts/failover-e2e.mjs` drives a real desk end to end on
  Automatic while Claude Code's login lapses mid-draft, and asserts the desk
  actually moves to Codex Terra and lands the draft — including the stage
  text an editor would see ("Switched to Codex Terra: Claude Opus sign-in
  lapsed"), read straight off the wire the same way the desk's own polling
  does. Runs in CI as the `failover` job, model-free (`scripts/fakes/`
  extended: the fake Claude now answers `-p` with the real 401 envelope a
  lapsed OAuth token produced live on 2026-09-02; the fake Codex now answers
  `exec` with a plausible draft for either research or write pass).
- **The full scan-then-draft path now runs nightly against a real model,
  unattended.** `scripts/live-pipeline-proof.mjs` + `ops\nightly-proof.ps1`
  drive a disposable copy of production data (`townreporter_dev`) through
  one real Scan and one real Draft on Automatic, every night at 03:30, using
  the operator's own Claude Code / Codex logins — the one path in this repo
  CI cannot prove, because CI must never spend real money or depend on a
  real login. Writes `artifacts/nightly/<date>.json`; see
  `docs/nightly-proof.md`.
- **Duplicate-lead matcher catches a same-source rewrite with almost no
  shared words.** A killed/drafted lead's headline and the scanner's reworded
  version of the same story could share a source URL but too few words to
  clear the existing Jaccard/containment thresholds (real case: "Longmont
  council has two closed-door executive sessions on the books for late
  September" vs. the scanner's later "Council books two executive sessions
  in eight days — Sept. 22 and Sept. 29 — with packets already posted").
  `findMatchingLead` now also matches when a source URL is shared and the two
  headlines share 2 or more "anchors" — specific dates, dollar amounts,
  multi-digit numbers, or proper nouns that aren't the paper's own furniture
  (city/paper name, "Council", months, weekdays). A single shared date, or a
  shared URL with unrelated anchors, still does not match.
- **"≈ PRINTED" no longer flags unrelated killed leads on city/month
  furniture alone.** `nearDuplicate()`'s proper-noun path used to count
  "Longmont" + "Sept" (or "City", "Council", "Wednesday") as 2 shared proper
  nouns, wrongly tagging unrelated leads as covering an already-printed
  story. It now excludes the same furniture stoplist the matcher uses, and
  additionally requires the two leads' `topic` to agree (unless the existing
  title-overlap check already says yes on its own).
- **The "seen again" stamp is now a real badge, not muted meta text.** It
  used to render inline with the age/origin text in the small grey meta line,
  where a live screenshot showed an editor scroll right past it. It's now a
  bordered pill in the same family as KILLED and ≈ PRINTED, reading
  **SEEN AGAIN ×N** with the last-seen date, and the Killed tab shows a
  one-line explainer under the filter row the first time any lead on it
  carries a stamp.
- **Dark-desk readability fix, and a Text: Normal/Large control.** An operator
  screenshot of the Killed tab in dark mode: small text that also wasn't
  white, unreadable on a dark background. Root cause was two things —
  informational text throughout the desk sat below the 14px floor (chips,
  dates, meta lines, table labels down to 9.5px), and several pages'
  Tailwind `text-muted`/`text-ink-2` utilities render the fixed light-mode
  brown regardless of theme, so on the dark desk they rendered as
  low-contrast dark-on-dark (as low as 1.4:1). Fixed without touching the
  files other in-flight agents own: `.desk-ltr .text-muted` etc. now resolve
  through the desk's own theme variables via a CSS selector in
  `src/styles.css`, and every informational text token in both themes now
  measures at least 4.5:1 (checked by the new `scripts/contrast-audit.mjs`,
  which fails the build under that ratio). Added a **Text: Normal / Large**
  toggle next to Light/Dark in the desk header (`src/components/desk-chrome.tsx`),
  persisted the same way the theme is.

## 0.6.1 — 2026-09-02

- **Scan gets the same per-run writing-model picker Story has.** Scan used to
  call the model with no choice at all, so it always rode the configured-provider
  chain (gateway → API key → Claude Code) with no picker and no way to switch
  providers short of an operator change — a lapsed Claude Code login just
  killed every scan. Scan now shows a **Writing model** picker next to **Run
  scan**: Automatic (the default), Codex Terra, Codex Sol, or Claude Opus,
  identical to Story's. The choice is checked before anything is fetched — a
  scan with no ready model refuses immediately with setup guidance, spending
  nothing — and the concrete provider is pinned on the job the same way a
  draft is. If a scan on Automatic loses its login mid-run, it fails over to
  the next rung exactly once, reusing the sources it already fetched rather
  than fetching them again, and the run records which provider took over and
  why. An explicit choice never falls back. A scan already open on a
  different model reports the same conflict guidance a lead already drafting
  does.
- **Scan's AI read gets the same time budget as a draft.** It used to hardcode
  a flat 90s regardless of provider while Story drafts size every call with
  `providerBudget(choice).callMs` (150s on the Claude Code / Codex CLIs). A
  full 31-source read on Claude Opus timed out in production at exactly that
  flat ceiling after fetching cleanly in 35s. The scan's read now gets 150s on
  the CLI providers, floored at the old 90s for the configured-gateway path;
  a mid-run Automatic failover recomputes the budget for whichever rung it
  actually lands on. The timeout message now names how long the desk waited
  when the provider reports it.
- **A killed lead the scanner finds again is stamped "seen again", not
  refiled.** Every lead the scan AI returned used to be inserted as a brand
  new row with no check against what was already on the desk, so a lead you
  killed came back every scan and you killed it again, and again. A
  deterministic code-side matcher — no AI call, no extra token cost — now
  checks each AI-returned lead against everything on the desk from the last
  60 days (matching on a shared source URL plus headline overlap, or on very
  close headlines alone when the source differs) before filing it. A match
  against a killed lead stamps that row's resurfaced count and date instead
  of inserting a duplicate; the Killed tab shows a plain **seen again ×N**
  badge and sorts what keeps coming back to the top. A match against an open
  lead (New, Held, Drafted) stamps the same way instead of duplicating it. A
  story that already printed is never matched — a genuinely new development
  on a published story still files as news. Nothing is ever hidden or
  deleted: a killed lead keeps every field it had, **Back** still returns it
  to New, and Dark Desk's context pack now marks a resurfaced killed lead
  `(killed, resurfaced ×N)` so it stays visible there too. The Scan page's
  result summary now says when this happened ("N leads matched stories you
  already killed and were stamped, not refiled").
- **The Server page now says what its buttons do.** Operator feedback: no
  clue from the screen what Paper setup Save, Invite an editor, or Give up
  the desk actually do, whether they warn you, or where an invited person
  puts "the code." Paper setup now spells out what Save writes (every
  field, the front-page kicker and deck, the welcome article — published
  stories untouched, no undo) and says plainly that the starting watch list
  becomes real rows on the Sources page, not just a stored default. Invite
  an editor now says up front that TownReporter sends nothing — the owner
  sends the link themselves — and mints a ready-to-send message (with
  **Copy message**, alongside **Copy link**) spelling out the one-time,
  seven-day, no-code-needed mechanics for the person receiving it. Give up
  the desk now names the consequence — the archive, Dark Desk files, notes
  and Server controls, no way back — in the sub line itself, before the
  first click, not just in the confirm dialog.
- **Dark Desk and Opinion now say "sign in again" when a login lapses.** A
  mid-round 401 on Dark Desk used to fall into the generic "the writing model
  did not finish this round" copy and tell the editor to click Keep digging —
  a retry that cannot succeed until the login is renewed. Opinion showed the
  provider's raw error text with no guidance at all. Both now recognize a
  lapsed provider login and show the same "sign in again" sentence, with the
  Sign in button next to it, instead of "Keep digging" or a raw error.
- Server page logs are readable in dark mode.
- Before every promote the release is now staged on a copy of the live data:
  `ops\stage.ps1` in the dev checkout restores the newest backup into
  `townreporter_dev`, builds, and serves on `127.0.0.1:3100` for a
  walk-through; see [docs/staging.md](docs/staging.md).

## 0.6.0 — 2026-09-02

- **Sign in to a writing model from inside the desk.** The paper drafts through
  two programs installed on this machine — Claude Code and Codex — on the
  operator's own subscriptions. When one of those logins lapsed, every draft
  failed and the only cure was a terminal, which for a point-and-click operator
  meant the paper stayed down. The Server page now opens with a **Writing
  models** panel: one row per program, saying in words whether it is installed,
  whether it is signed in (and as whom, where the program will say), and whether
  the operator has switched it off. **Sign in** runs the program's own headless
  sign-in and shows what it prints — an authorize link for Claude Code, a link
  and a one-time code for Codex — with a countdown and a Cancel, and the row
  flips to "Signed in" on its own when the sign-in completes. No credential is
  read, stored or logged anywhere in the desk: each CLI writes its own file and
  owns its own refresh, and the last line the CLI said is redacted before it is
  kept.
- **A Test button, because "signed in" is not "will work".** One tiny real call
  — one word in, one word out — reported as "Answered in 4.2 s" or the
  provider's own error. This is the only check that separates a login that looks
  present from one the provider has since refused, which is exactly the live 401
  0.5.11 was chasing.
- **The failed draft now carries the button that fixes it.** A draft or scan
  that failed on a lapsed login used to end at a sentence telling the editor to
  sign in again, with nothing to press. It now shows **Sign in to Claude Code**
  / **Sign in to Codex**, which starts the sign-in and hands over to the panel
  with the link already waiting.
- **No sign-out button, on purpose.** One mis-click would stop the live paper,
  and nothing here needs it — a stale login is fixed by signing in again, not by
  signing out first. A test asserts it stays absent.
- **The desk can be pointed at a CLI's JavaScript entry point.** `CLAUDE_CLI_PATH`
  and `CODEX_CLI_PATH` now accept the `.js`/`.mjs` file the npm package ships,
  not only the platform binary beside it: Windows cannot exec a `.js`, so that
  path used to report the CLI as missing on a machine where it was plainly
  installed. Probe and call resolve it the same way, in one place.
- Says plainly, under the panel, that being signed in to claude.ai in a browser
  or in the Claude desktop app is a **separate** login that does not count here.
- `npm run dev` listens on this PC only by default; `npm run dev:lan` opens it
  to your network.

## 0.5.12 — 2026-09-02

- **Docs no longer name a fixed version in the "unreleased features" notice.**
  The model picker and the native Codex path shipped in 0.5.7-0.5.9 and are
  what production runs; the README, editor manual and full manual still said
  those features were candidate work held back from a "0.5.6" tag. The stale
  disclaimer is gone from README.md and docs/editor.md.
- **Quickstart says what a stranger actually needs.** README.md and
  docs/setup.md now check `node -v` before cloning, and the `.env` step notes
  that without `DATABASE_URL` the paper runs on an embedded database that is
  lost when `npm run dev` stops. The Codex/Claude "no API key" line in
  README.md now says that relies on a signed-in subscription, not a bare
  login. `.env.example` notes that 5433 is one production box's port
  workaround (5432 is standard) and that PORT/HOST only apply to the built
  server.
- **Server page no longer calls the embedded database "postgres".** PGLite
  answers `current_database()` with "postgres" too, so the Database health
  tile printed that word even with no `DATABASE_URL` set and no real Postgres
  in reach. The tile now reads "embedded (PGLite) -- data is lost when the
  server stops" for that case, and "postgres" only when `DATABASE_URL` is
  actually set.

## 0.5.11 — 2026-09-02

- **Automatic now fails over when the first provider's login lapses mid-run.**
  0.5.10 made a mid-draft 401 say "sign in again" instead of "click again" —
  but on a job left on Automatic, clicking Draft again still ran the same
  lapsed provider, because by the time a job runs, `desk_jobs.model_choice`
  already holds the CONCRETE choice Automatic picked ("claude-frontier"), and
  nothing on the row remembered Automatic picked it. Live case, job 41: Claude
  Code's OAuth token expired between the pre-draft probe and the real call
  (`Claude Code error (401): ... OAuth access token has expired.`), and Codex
  was never tried. The job now remembers whether Automatic queued it
  (`desk_jobs.model_choice_source`), and when a login-lapse error lands on an
  Automatic job, the desk tries exactly one later rung of the ladder — if it
  is ready, the job switches to it and drafts once more; the stage says which
  provider it moved to and why. An editor's explicit model choice never falls
  back, and a content refusal, a timeout, or an empty response never fails
  over either — only a login lapse does.

## 0.5.10 — 2026-09-02

- **A lapsed login now says "sign in again", not "click again".** The desk
  checks that Claude Code is signed in before it starts a draft, but that check
  reads the saved login; the token can expire between the check and the real
  call. On the live desk that produced a 401 mid-draft and the screen said
  "The writing model did not finish this draft. Click Draft with AI again." No
  click fixes an expired login. Draft and Scan failures that carry a provider
  auth error now say which login lapsed (Claude Code, Codex, or the API key),
  that clicking again will fail the same way until it is renewed, and that a
  claude.ai login in the browser is a separate login. The detection is shared
  with the preflight so the two cannot drift.

## 0.5.9 — 2026-09-02

- **Claude and Codex only, for now.** Zen MiMo and Local Qwen are gone from
  the Story picker and from the Automatic ladder. The picker offers Automatic,
  Codex Terra, Codex Sol, and Claude Opus; Automatic tries Claude Opus, then
  Codex Terra. The free Zen endpoint kept answering 429 and the local lane never
  completed a real Story run, so neither is offered until it earns its place.
  A job queued before this release with `local` or `zen` stored on it is
  treated as Automatic. The env-only `LLM_BASE_URL` gateway path is unchanged;
  see docs/local-models.md for pointing Story at your own hardware that way.
- Documentation swept for the removed options; the environment table in the
  manual no longer lists the dead `TOWNREPORTER_LOCAL_*` / `TOWNREPORTER_ZEN_*`
  overrides.

## 0.5.8 — 2026-09-02

- **Automatic drafts with your own providers first.** 0.5.7's Automatic
  ladder tried the free OpenCode Zen endpoint before the operator's signed-in
  Claude, and on the live paper that pinned every draft to a rate-limited
  endpoint answering 429. The order is now Claude Opus, then Codex Terra, then
  Zen. A run still stays pinned to the provider it started with.

## 0.5.7 — 2026-09-02

- **The AI is told which city it works in.** Every Story draft, on every
  provider, ran under a system prompt that said "TownReporter in Longmont,
  Colorado", and the follow-up searches had "Longmont" appended -- so a paper
  set up as another city got stories about Longmont. The release walkthrough
  caught it with a real draft. The research and write prompts, the search
  queries and the Opinion desk note now name the configured paper, city and
  state.
- **Opinion is Claude only.** Codex's model declines to write an editorial
  that takes a position on a local policy question; that is the provider's
  policy, not a bug, so Codex is not offered for editorials. The Opinion
  picker shows Automatic and Claude Opus, both meaning Claude, and says why.
- **Saving first-run setup lands on the desk and stays there.** It could
  bounce straight back to a blank setup form; the browser gate now asserts
  the desk holds.
- The "AI is not available" message names the providers the picker actually
  offers instead of a Grok key and six gateways.

- **Setup help is in the editor.** Queue, workbench and Opinion pickers include
  installation, same-server-account sign-in and retry guidance, with Opinion's
  voice-file prerequisite. Opinion's Close control now closes the editor, draft
  actions use the correct draft identity, and deletion copy explains the
  existing 30-day Undo window.

- **Opinion keeps legitimate disagreement.** Phrases such as "we cannot endorse
  this proposal" and quoted refusals no longer get mistaken for an AI declining
  to write. Actual provider refusals still fail visibly without filing a draft.
  A late failure from an old worker also cannot overwrite an Opinion that has
  already been filed successfully.
- **Operator instructions match the release boundary.** Rebuild guidance now
  requires a stopped target server and the production promotion script. Manuals
  distinguish the unreleased candidate, label historical screens, and explain
  Opinion's per-pass timeout and the live-test opt-in accurately.
- **Codex now runs as the native signed-in Windows user, without a hidden
  capability policy.** TownReporter no longer injects feature-disable flags,
  a read-only sandbox, ignored user configuration/rules, or a skipped-repository
  check. Every Codex Story call keeps native search plus the user's
  available shell/file, browser/computer, app, plugin, hook, skill and
  multi-agent capabilities. Prompts still travel over stdin, model names are
  validated, and timeout cleanup still targets only the child process tree the
  call owns. Expired Codex or Claude OAuth now produces provider-specific
  sign-in guidance before a job is queued; invalid Anthropic API credentials
  are also rejected by a no-generation readiness check.
- **The editor chooses the writing model per run.** Queue and story workbench
  drafts now offer Automatic plus direct Local, Zen, Codex Terra, Codex Sol and
  Claude Opus choices. Automatic uses a configured `LLM_*` gateway exclusively
  when present; otherwise it resolved the first ready Zen → Codex Terra →
  Claude Opus rung before enqueueing (reordered in 0.5.8). That effective choice is stored on the
  durable job and used for every pass. Explicit choices never fall back. Queue
  puts the picker and result beside each lead's Draft/Redraft action. Local
  remains an explicit choice after a loaded local model failed to complete the
  full reporting pipeline during the release gate. A failed job's actionable
  provider detail now survives a page reload instead of disappearing with the
  click; the release gate also completed and filed a full Story through Zen.
- **The default test command is database-safe.** `npm test` now enters through
  a fail-closed launcher that removes inherited `DATABASE_URL` and hosted
  runtime flags before either test lane starts. It also clears an inherited
  `RUN_LIVE_MODEL_TESTS`, so an ordinary run cannot accidentally contact or
  bill a provider. Tests that need Postgres create and opt into their own
  disposable database after the startup guard runs.
- **Model choice has a real migration.** Migration 0025 adds the durable choice
  to Story jobs and Opinion requests. Its fresh-install path now creates the
  historically lazy Opinion request table before altering it, with a PGlite
  regression test for the failure found during this release's first-run gate.

- **Paper setup now controls meeting discovery end to end.** The setup and
  Server screens expose the paper's YouTube meeting channels and meeting-title
  keywords. Channel scans, meeting classification and sister-tape transcript
  recovery read those saved values instead of silently using Longmont's
  defaults.
- The environment-wrapper test now checks its database diagnostic separately
  from child-process output, matching the deliberate stdout behavior used by
  CI and operators.
- README, operator setup, editor manual, full manual and landing page now
  describe the actual 0.5.6 first-run, Paper setup and invitation screens.

## 0.5.6 — 2026-08-31

**A second city needs no file edits at all.** The paper's identity — name,
city, state, timezone, tagline, watch list, video channels, meeting
keywords, council-votes link, editor contact email — lives in the database
now. A new owner is asked for it once, on a setup screen that appears after
claiming the desk, and can change it later from the Server page. The
welcome article is written for the city being set up. The Pull excerpts,
the model prompts, the search queries, the on-subject check, the dates on
every page and the RSS feed all follow the configured city and timezone.

**Before setup, the paper claims to be nobody.** A fresh install used to
serve Longmont's masthead, Longmont's welcome article and a live link to
Longmont's real city council to anyone who visited. It now shows a plain
"not yet set up" state and publishes nothing until the owner finishes
setup. Installs that already have an owner are marked set-up automatically
and render exactly as before.

**Three release walkthroughs hunted the leaks.** Each found real ones: the
watch list pre-seeded with Longmont's eleven civic sources, the council
link hard-wired to another town, the setup form arriving with "Longmont"
already typed in the City box, the About page naming another city's
newspaper, a corrections address for the wrong town. All closed, each with
a browser test that reads the rendered HTML — links included — so a leak
cannot hide in an href again.

**The Server page stops reaching across installs.** On a machine running
the live paper and a dev copy, the dev copy's Server page reported the
production tunnel as its own and offered to restart it — and the restart
script stopped every cloudflared on the machine. One install now owns the
tunnel (`TOWNREPORTER_TUNNEL=1`); every other install says so and refuses.

## 0.5.5 — 2026-08-30

Repairs from a live incident, plus two small fixes that were measured
rather than assumed.

**The paper served a half-written build for eleven minutes.** The v0.5.4
promotion stopped the app to rebuild; the watchdog, which checks every five
minutes, saw "app down" and started it 45 seconds before the build finished
writing. The running server then answered with pages naming script files
that no longer existed -- the front page still returned 200, which is why
the promotion's own check passed. Now the promotion tells the watchdog to
stand down before it stops anything (with a thirty-minute cap, so a promote
that dies cannot silence the watchdog for good), and its final check fetches
a script the served page itself names, not just the front page. A tab left
open across a deploy now quietly reloads itself once instead of showing
"Failed to fetch dynamically imported module".

**A signed-in editor was told to sign in.** Every desk navigation flashed
"If this sits here, use Sign in" for about 150 milliseconds -- advice for a
problem that had not happened. Measured frame by frame, fixed by letting the
offer wait a beat, and measured again to confirm it is gone.

**Keyboard focus is visible everywhere**, as a real outline rather than a
border-color swap, in both the light and dark desk themes.

**Two clicks on Scan at the wrong moment could error** instead of joining
the scan already running. A narrow double-race in the job queue now
coalesces like every other path.

**The watchdog would have killed the live paper.** Its stale-process sweep
stopped every `node.exe` running this app anywhere on the machine, not the
one on the port it was repairing -- and this machine runs the live paper and
a development copy side by side. It now starts from whoever holds that port,
and still confirms the owner is this app before stopping it.

**Watchdog recovery is proven by machine now, not by outage.** A Windows CI
job boots the built server on a spare port, kills it, runs the watchdog, and
fails unless the app comes back. It also fails if the port was already empty
before the kill, so it cannot pass by killing nothing.

**Hostile pages render inside Chromium's sandbox again.** `--no-sandbox` is
gone from the default launch; `TOWNREPORTER_CHROMIUM_NO_SANDBOX=1` is the
documented opt-out for machines where the sandbox cannot start, and a failed
sandboxed launch falls back once while saying plainly what it gave up.

**Publishing warns when a source newsroom goes uncredited.** If a local
outlet's story is in the sources and the body never names them, you are told
before you print. It warns, never blocks -- a source can be background
rather than leaned on -- and the editor still decides.

**Dependencies:** pglite moves to 0.5.8. Nitro stays where it is: the pin is
what npm resolves as latest, and the only non-beta release is eight months
older.

## 0.5.4 — 2026-08-30

Two editors, one story, at the same time -- now tested. A permanent
integration harness drives two signed-in browser sessions (owner and an
invited editor) against a built server on a real Postgres and races them:
a save against a deleted lead loses with a message and no crash; a
double-save ends last-write-wins with one whole body; and two simultaneous
publishes print exactly one article -- the second confirm found the
two-step publish guard doing its job. The invite table also moves into a
real migration.

## 0.5.3 — 2026-08-30

A second person can join the desk. **Invite an editor**, at the bottom of
the Server page, mints a one-time link for one email address: it expires in
seven days, burns on use, and the person sets their own password and
arrives as an editor -- everything works for them, but they cannot invite
others, and leaving removes only their own seat. The signup wall stays
shut for everyone else; the invite is the single keyed door through it
(there were, it turned out, TWO walls -- the release walk found the second).

## 0.5.2 — 2026-08-30

The Pull button on the story workbench now drops the passage that answers
the pulled line -- readable paragraphs, breaks intact -- instead of the
first 1,600 flattened characters of a page's navigation. Its own release
gate hardened it twice: a long-document crash path became a loop, and a
live walk caught the excerpt anchoring on a page title.

## 0.5.1 — 2026-08-30

The paper went dark for hours and nothing said so. That is the shape of this
release: the newsroom now watches itself, the reader is nobody's product, and
the investigative desk finally does the thing it was built to do.

**Hardening pass (August 30)**

A release-gate audit — first-run walkthrough plus a five-role review — ran
against the finished candidate, and what it found went in before the tag:

- The archive search is index-backed. It was an unindexed substring scan over
  every published body that any anonymous reader could trigger; trigram
  indexes keep the behaviour identical and make it a lookup (measured at
  20,000 stories: 220 ms to 0.1 ms).
- The rendered-page fetcher can no longer be steered onto this machine or the
  local network. The browser it drives now resolves every address through the
  same guard the plain fetcher uses, so a hostile site cannot answer a safety
  check with one address and hand the connection a different one.
- The built server recovers stuck background work by itself, on the same
  schedule the dev server always had. Before, a job orphaned by a crash waited
  for the next human click.
- On a phone, both the paper and the desk fold their navigation behind a
  single button. A reader used to scroll nearly two screens of chrome before
  the first headline.
- A failed desk fetch now says so and offers "Try again." It used to spin
  forever, or worse, render as an empty page that looked like there was
  nothing to show.
- Beat memory explains itself when empty; screen-reader heading order no
  longer skips a level on Published; the voice file's containment check
  resolves links before comparing paths, so a link pointing back into the
  public repo counts as inside it.
- Four megabytes of audit screenshots left the repository; a gate keeps
  every non-report file out of it from now on.

**Availability**

- A watchdog runs every five minutes. It checks the app, the tunnel and the
  public URL, restarts what is down, and writes what it did. Proved by killing
  the tunnel and watching it come back.
- A **Server** page (`/desk/ops`): version, uptime, memory, the public URL as
  answered from this machine, tunnel processes, database size, queue depth,
  last watchdog run, free disk, and whether the reader made any outside
  request. Every button says what it will do before it does it, and the two
  that interrupt the paper ask twice.
- Restart and tunnel-restart are Windows scheduled tasks, not child processes.
  The old inline restart reported "Started" and did nothing, and the tunnel
  restart reported an error while succeeding — its own reply was travelling
  over the tunnel it had just killed.

**The machine it runs on**

- The server binds `127.0.0.1` when `HOST` says so, and it does. Without it the
  app answered on every interface, so anything fronting it — a tunnel, a proxy
  — was not the only way in. Measured after the change: `netstat` shows
  loopback and nothing else, the LAN address refuses, and the public site still
  answers 200.
- **Two console windows stopped stealing focus every five minutes.** Both
  five-minute tasks put a window on the operator's screen, which took focus and
  interrupted whatever was being typed — twelve times an hour. `-WindowStyle
Hidden` does not fix it: Task Scheduler creates the console host and shows it
  before the script's own window style applies. They now run through
  `ops/run-hidden.vbs`, which has no console of its own.
- `ops/status.ps1` answers "is it up" in plain words, and works when the paper
  is down — which is exactly when `/desk/ops` cannot, because it lives inside
  the paper. `ops/TownReporter Control.cmd` is the same for someone who does
  not want a terminal: double-click, pick a number. It cannot publish or delete
  anything.
- Documented plainly: both start triggers are _at logon_, so a machine sitting
  at a lock screen after a reboot runs nothing until someone signs in. Verified
  by stopping the database, the app and the tunnel, then firing only the logon
  tasks: fully up in 45 seconds.

**Local models**

- Measured rather than assumed, and written down in
  [docs/local-models.md](docs/local-models.md): a local 35B finds about half as
  many leads per Dark Desk hop as Haiku (26 against 50, median of four runs and
  three), so the planner stays where it is. The same test found that a
  reasoning model behind `LLM_BASE_URL` spends its whole output budget thinking
  and returns nothing, which the app cannot tell from a refusal.

**The reader**

- Fonts are served from this machine. Reading the paper made no request to
  Google or anyone else. Verified: zero outside requests on a cold load.
- A third-party builder script was being injected into every reader's page.
  Removed, along with the share-metadata stripping that came with it.
- Every story carries its own title, description, canonical URL, published
  time and social card. They all used to share one blurb, so every link
  anyone posted looked identical.
- `sitemap.xml`, and `robots.txt` points at it.
- A real 404 is a 404. A missing slug used to render an empty article.

**Opinion**

- An Opinion desk (`/desk/opinion`). Give it a subject, a sentence or a URL and
  it writes an unsigned editorial — OPINION in the headline, no byline, the
  paper's own position — with a claims-and-sources appendix at the end. It
  fetches its own records before it writes, so it takes ten to forty minutes;
  the page shows a running clock rather than a frozen word.
- The editorial voice is a file on disk, named by path in the environment. Only
  the path ever reaches a command line, and the file is never read into the
  app's memory. It is not in this repository and cannot be.
- The writer gets its own timeout. Measured: 9m53s and 32 turns for a piece
  with one document pointer. Fifteen minutes had no headroom and the first real
  request died at the cap with the work already paid for.
- **No editorial could ever have been filed.** `drafts.lead_id` was declared
  not null in the newsroom's second migration, because until now every draft
  began as a lead. An editorial has none — an editor types a subject and the
  paper states its position — so every finished piece hit a not-null violation
  at the moment it was stored. The two visible failures on the desk were
  timeouts; this one was waiting behind them.
- The writer's ceiling is now 45 minutes, set from three measured runs (9m53s
  at $2.66, 24m06s at $23.76, and one still going at 30). It is the most
  expensive call the newsroom makes.
- A piece that opens with a working note — a sentence ending "Here's the
  piece", or a paragraph followed by a rule — no longer loses its headline to
  it. Both were real deliveries; both put the real headline in the body.

**The desk**

- **An editorial could be read and nothing else.** The story workbench opens by
  lead, and an editorial has no lead, so a finished piece could not be edited,
  printed or thrown away. The panel even told the editor to "edit it in the
  story editor" — a promise the software could not keep. There is now an
  editorial workbench at `/desk/story/draft/:id` with save, publish and delete.
- **Delete, everywhere.** Leads, editorials and published stories. Kill was
  never delete: a killed lead stays under Killed, which is right for "not this
  one" and wrong for a lead filed against the wrong person. Each delete
  confirms in place and says what it costs — taking a story off the paper says
  plainly that its URL becomes a 404 and that a correction is what the paper
  normally does instead.
- **Nothing deleted is gone straight away.** A copy of anything removed waits
  30 days under _Recently deleted_ on the Server page, and an Undo appears
  where the delete happened. Restoring puts the row back with its original id,
  so a story keeps its URL and its corrections, and an editorial keeps its fact
  sheet, rather than coming back orphaned. It is a snapshot table rather than a
  `deleted_at` flag on purpose: a flag means every list, the feed, the sitemap
  and the public article route must each remember to filter, and the one that
  forgets serves something the editor believes is gone.
- **Row actions are visible.** Open, Hold, Kill and Delete used to fade in on
  hover, so an editor scanning twenty leads had to sweep the mouse along the
  list to discover they existed. Touch screens already showed them; now
  everyone gets the same desk.
- The server binds `127.0.0.1` when `HOST` says so. Without it the app answers
  on every interface, so anything fronting it — a tunnel, a proxy — was not the
  only way in.

**Dark Desk**

- Two dials: **Dig** — how far it chases — and **Nerve** — how speculative it
  may be. The panel spells out in a sentence what the current setting will
  actually do, computed from the same functions the run uses, so the promise
  and the run cannot drift.
- The planner had never once run. Its budget was 45 seconds against a call that
  needs 150, and every failure fell back to keyword matching in silence. The
  whole database held zero entities, zero claims and zero hypotheses.
- Planning moved to Haiku, synthesis stays on Opus. Measured over five runs
  each, not guessed: same output quality, about a quarter of the cost.
- Confidence is capped by the label in code, not asked for in a prompt. A
  HYPOTHESIS cannot be filed at 0.9 because the prompt said not to.
- A claim labelled FACT with no citation is downgraded, and claims about the
  desk's own digging are dropped instead of filed as findings. 76 existing
  self-referential claims were archived, not deleted.
- A brief that answers the question the editor actually has: what connects,
  what the hypothesis is, how strong it is, what supports it, the boring
  explanation, and what would kill it.
- A NUL byte in a captured page killed an entire round after 21 documents.
  Sanitised at the point of ingest.

**Leads**

- r/longmont is a tip line. Posts are scored for civic content, paced to stay
  welcome, and filed as unverified tips that are never mistaken for reporting.
- Search works. Exa runs first, and the redirect wrapper that made every Bing
  result unusable is unwrapped.
- A PULL used to answer a Longmont question with three California school
  district PDFs. It now writes several queries, prefers the issuing body's own
  document pages, and drops results that are not on the subject.
- Reporting notes are packed to fit rather than cut at 16,000 characters — the
  old cut landed mid-token and silently wiped every note on the story.

**Layout**

- Opinion and City Council Votes in the paper's navigation; archive search is a
  magnifying glass in the top bar.
- Nothing scrolls sideways any more. The rails wrap.

## 0.5.0 — 2026-08-28

Self-hosted. Runs on the operator's Claude Code login instead of an API key. Ten review findings fixed, plus five things that stopped the software running on Windows at all.

**Deployment**

- Builds to a plain Node server (`node-server`) rather than Vercel. A long-lived process means the Chromium page reader works and background jobs are not chopped up. `NITRO_PRESET=vercel` still builds for Vercel.
- App output is captured to `logs/`, readable while the server runs.

**Model**

- The desk talks to Claude through the local Claude Code CLI — no API key. The harness is stripped per call; `--setting-sources ""` keeps the operator's own CLAUDE.md and skills out of the newsroom's prompts. An API key or a local OpenAI-compatible gateway still take precedence when set.
- Draft budgets come from the provider. 38 seconds was sized for an HTTP API; the CLI needs minutes, so every draft failed before the writing pass ever ran.

**Correctness**

- Jobs no longer run twice. Nothing refreshed `updated_at` mid-run, so any job past the two-minute stale line was re-claimed and run alongside the original. Heartbeat plus a claim token.
- SSRF is closed at connect time. The guard resolved DNS and then let the request resolve again; the address approved is now the address connected to.
- Newsletter signup was a site-wide lockout lever and never counted repeats of an existing address. Now per-address, with a much higher global backstop.
- The signup response no longer reveals whether an address is already subscribed.
- RSS emits absolute links and escapes titles. A CDATA terminator in a headline used to break the entire feed, not just one item.
- The rate limiter records before it decides, so two concurrent clicks cannot both pass.
- A crashed Chromium is dropped rather than cached, which had silently degraded every later fetch for the life of the process.
- Slug collisions are checked until free; the single-retry fallback could still hit the unique index and throw a 500.
- PDF escape decoding is single-pass. Chained replaces turned an escaped backslash into a line break.

**Desk**

- The queue orders by score within a batch. Ordering on the timestamp alone put a 14-point lead below an 8-point one.
- Clicking Draft once is enough. A stale failed job cancelled the new draft the instant it started, so the first click looked dead.
- Three seed source URLs were dead, including NextLight pointing at a domain that does not exist. Corrected against the city's own site.
- Source-line parsing moved out of `desk.ts` and given tests. A `TIER` header on the same line as a URL was ignored, silently filing a news outlet as an official record. Bare hostnames are now accepted.

**Windows**

- `npm run dev` and `npm run build` both failed: spawn cannot execute npm's `.cmd` shim.
- Every route returned 500 on a self-hosted build; the SSR barrel repair only knew the Vercel output path.
- PGLite's binaries were never copied into the build, so the first database read hit ENOENT.
- The scripts test glob matched nothing, so 170 tests had never run.
- No favicon link at all, so every page load 404'd on `/favicon.ico`.

Not in 0.5.0: real OCR, city picker, mailer, invite.

## 0.4.3 — 2026-08-28

URL history, watches, cadence, and names belong to the newsroom. Two drainers cannot both run the same job. An empty quote is unresolved.

- `artifact_versions`, `source_monitors`, `recurring_baselines`, and `entities` unique keys and lookups are `(newsroom_id, …)`. A later editor reuses the captured page, the watch, the cadence, and the name graph. Who clicked is still stored.
- Job claim is compare-and-set: only one drainer can take a queued (or stale-running) row. The loser walks away.
- Provenance with no excerpt is unresolved even when the model named a real capture id. The cited version is kept so you can see what it pointed at.
- `deskIsClaimed`, first-user-owns, and the public paper / RSS list this newsroom, not a global count.

Not in 0.4.3: real OCR, city picker, mailer, invite.

## 0.4.2 — 2026-08-27

The cited document has to contain the quote. Mapped IPv6 loopback is blocked. Leave only clears this newsroom.

- Provenance `resolved` means the quoted evidence is in the captured text (or a stored chunk of it), not that the model named an id that exists. A real capture with an invented quote stays unresolved. The cited version is still stored so you can see what it pointed at.
- `http://[::ffff:7f00:1]/` and `http://[::ffff:a9fe:a9fa]/` are blocked. The URL parser emits the hex form; the guard was only unwrapping dotted `::ffff:127.0.0.1`, which production never sees. Tests hit the production function, not a copy.
- **Leave as editor** deletes members of this newsroom, not every row in the table.

Not in 0.4.2: real OCR, city picker, mailer, invite, newsroom-keyed URL history / monitors / names.

## 0.4.1 — 2026-08-27

Dark hops belong to the file. Jobs finish after the click even if this program goes to sleep.

- After the desk is claimed, `/login` is sign-in only. Paper top-right **Create editor** only while nobody owns the desk. **Leave as editor** on the desk drops the owner, signs them out, and puts Create editor back. The paper stays. Next person in owns it. Signed-in but not the editor sees the desk is taken, not an empty Scan page.
- Dark Desk hops (frontier, captures, search log, claims) are the file's, not whoever opened it. A later editor on the same newsroom continues the trail. Who clicked is still stored.
- Scan, Draft, and Keep digging still write a job and return. A wake-up finishes waiting jobs: the same monitors ping (`GET /api/cron/monitors` with `CRON_SECRET`), and this long-lived process also drains on its own. A frozen serverless host needs that ping. Documented.

Not in 0.4.1: real OCR, city picker, mailer, invite a second editor.

## 0.4.0 — 2026-08-27

Hardening. Trustworthiness and lifecycle, not a redesign.

- One newsroom row; members carry `newsroom_id`. Two concurrent first users can no longer both become owner. Desk and Dark lists are keyed by that id. Investigate hops still write as the editor who opened the file.
- `NEWSROOM_SETUP_TOKEN`: when set, creating an account does not own the desk until the token is presented. Preview with the token unset is still first-account-owns.
- Chromium aborts subrequests to private/LAN/metadata addresses. Cron with no `CRON_SECRET` is disabled.
- Captures store extracted vs raw hashes when bytes exist. Public provenance cannot be minted by the model for a URL we did not fetch.
- Image-only PDFs are unread. JPEG-as-chat is not OCR.
- Scan, Draft/Redraft, and Keep digging enqueue a persisted job and return. The UI watches `desk_jobs` / unfinished `scan_runs` / `investigating`. The drain is in-process — it runs on a long-lived Node host, not on a frozen serverless function.
- Dark Start no longer dumps the last 16 snapshots into the file. Command-center Start digging continues into research. Keep digging / Set aside disabled while a round runs.
- Redraft saves Pulled notes first. Killed has Back. Queue All excludes killed. Send-to-queue is idempotent with a real topic.
- Corrections render on the article, timestamped. Published correction errors are errors.
- Source URLs are links; kind/tier inferred from the host. Nested button-in-link removed. Forced-night Dark Desk hides the Light switch. Newsletter promise removed. GitHub tag is the source download.
- Filing a lead fills the workbench even when the first draft body is empty.
- One Playwright lifecycle path in CI: create the desk → file a lead → publish → correction on the article. `npm run typecheck` and GitHub Actions on test+types.
- Longmont edition. No mailer. No city picker. OCR is still unread-image, not an engine.

## 0.3.9 — 2026-08-26

Designer pass. Paper search and newsletter inputs have borders again. Version leaves the desk masthead. Pulled notes uses the same does-not-print chip as reporting notes. Publish keeps pulled notes. Dark Desk noticed list caps; Start digging errors stay on one surface.

## 0.3.8 — 2026-08-26

Start digging no longer swallows a failed open. The card stays put, says so, and you can click again. A previous click that died on the cookie glitch had hidden the card for the rest of the session.

## 0.3.7 — 2026-08-26

Redraft no longer dies on a sign-in cookie glitch (`Cannot destructure property 'setCookie'`). You stay signed in; the click can finish.

## 0.3.6 — 2026-08-26

Draft with AI actually reports. Still-to-pull lines can be pulled into a paste box.

- Research looks for the named company’s or agency’s own press release / newsroom page before it settles for another paper’s rewrite. A Leader listing is a lead, not the story.
- Every load-bearing number, name, date, and quote is supposed to land as a claim with a URL in notes (primary document, official record, or credited news).
- On the workbench, **Pull** next to a still-to-pull line searches that item and drops the excerpt into **Pulled notes** under the story — cut and paste, does not print. Redraft reads that box.
- A missing company announcement becomes a still-to-pull line instead of a silent hole.

## 0.3.5 — 2026-08-26

Draft with AI paints the workbench when the writing pass finishes, even if the click already died.

- The workbench no longer stops looking after two minutes. It polls until a body is actually on the lead, then fills headline / dek / body without a reload.
- The click returning the finished draft writes it straight into the form. A dropped connection is not treated as "nothing happened."
- The "Drafting…" state stays up and keeps checking. Reload is not required.

## 0.3.4 — 2026-08-26

Draft with AI no longer looks empty when the server already wrote. Credit the originating newsroom with a story URL, not a homepage.

- Workbench polls while Draft with AI is in flight. A gateway timeout no longer leaves a blank form; the draft appears when it lands, without a reload. A real failure says so and asks you to click again — not Dark Desk “Keep digging.”
- One draft click is budgeted so the writing pass usually finishes before the request dies. Extra fetches that would hang are skipped; a matching article URL is still followed.
- A listing page (homepage, `/local-news`) yields article URLs. When a draft hangs on another newsroom, the body names them and links the exact story. A homepage is not a story URL. If only a listing remains, notes ask for the full URL instead of paraphrasing their legal claims as TownReporter’s.
- Printed stories render those markdown links.

## 0.3.3 — 2026-08-26

Longmont edition cleanliness. Dates, cadence, and the printed paper all stay on Mountain Time and stop repeating themselves.

- Masthead, bylines, and desk clocks use `PAPER.timezone` (`America/Denver`). A Wednesday evening in Longmont no longer prints as Thursday UTC.
- Meeting-cadence math (`nthWeekday`, usual weekday) uses Denver, not the host clock.
- The public paper and RSS collapse overlapping printed headlines and keep the longer body. Quiet-zone ×2 and survey ×2 drop; Airport Vision (Sept 26) stays next to the Boulder County joint session (Sept 21). Search is unchanged. Archive URLs stay live.
- Desk sources table no longer forces `display:block` on every table. On a phone the rows stack instead of shoving a 674px THEAD sideways.
- Desk chrome says `Editor's desk — Longmont` from `PAPER.city`.

## 0.3.2 — 2026-08-26

Product documentation. Clone-and-run was not a product.

- Full README: pitch, disclaimer, two rooms, how it works, city swap, FAQ.
- Operator manual: `docs/setup.md` — Node 22, env, Playwright, Postgres, gateways, Vercel limits, second editor, city swap via `paper.ts`.
- Editor manual: `docs/editor.md` — login through publish, meetings/tapes (captions are not minutes), Dark Desk piles, corrections.
- Marketing landing: `docs/index.html` (cream / ink / rust) for GitHub Pages from `/docs`. `docs/.nojekyll`. Enable Pages: Settings → Pages → branch `main` / `/docs`.
- `package.json` `engines.node` `>=22`.

## 0.3.1 — 2026-08-26

Self-host pack. Clone it, run it, point it at Grok or any OpenAI-compatible gateway.

- MIT license. `.env.example`. README is a clone-and-run.
- Grok (`XAI_API_KEY`) is the default model.
- `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL` is any `/v1/chat/completions` gateway: LiteLLM, Bifrost, Helicone, MLflow AI Gateway, Kong AI Gateway, Ollama, OpenAI, OpenRouter. No extra package. Bifrost must not bind port 8080 (TownReporter).
- Self-host desk: email + password on `/login`. Grok Google/X buttons only on `*.grok.me`.
- `npx playwright install chromium` for meeting transcripts and JS civic sites.
- `.env` is loaded by the dev wrapper.

## 0.3.0 — 2026-08-26

Meeting records, reporting notes, and Dark Desk actually reading the tape. Draft notebook language stays off the paper.

- **PrimeGov.** `longmont.primegov.com` is a watched official source. Catalog comes from the public JSON API (upcoming + archived), not Crawl4AI. Agenda/packet/minutes PDFs are separate records via `CompiledDocument`. YouTube titles join the matching meeting (206 S. Main ↔ Avis notice; council 08/25/2026 ↔ that packet). Minutes not posted after 36 hours is a catalog note.
- **YouTube meetings.** Channel page is a catalog. Full timestamped transcripts live on each watch URL (Show transcript; no 12k slice). Upcoming livestreams stay listed with no fake transcript and are rechecked every 6 hours. `@LongmontPublicMedia` is the second tape; same-meeting titles are merged; if the city tape has no captions we use theirs.
- **Dark Desk.** Planner no longer feeds the first 1,800 characters of a five-hour tape (hold music). Retrieval picks the vote, the aside, “skip it all.” Captions are a map, not minutes; names may be wrong; quotes need a check.
- **Reporting notes** on the story workbench (designer 2): to-dos strike/restore, human lines tagged “yours,” add-a-line, research memo persists across redrafts and never prints.
- Draft with AI strips reporter-notebook leftovers (`What is solid`, `Next checks are…`) from the story body.
- Playwright civic hosts now include PrimeGov. SSR export patch after build. Site walkthrough script checked in.

## 0.2.5 — 2026-08-26

Playwright render path for JavaScript civic sites. Simple GET remains the default.

- After SSRF checks, HTML that is an app shell (Municode IE9 page, empty `#root`, “enable JavaScript”) is opened in headless Chromium. The captured copy is the rendered text, not the sorry-page.
- Known JS hosts (Municode, eCode360, Granicus, Legistar, CivicClerk, BoardDocs, CivicPlus, American Legal) always try the browser.
- PDFs and ordinary static city pages stay on the existing GET. Playwright is skipped when it is missing or still returns a shell.
- Fetch User-Agent is a current Chrome string plus TownReporter/1.0.

## 0.2.4 — 2026-08-26

Dark Desk open file puts captured records first. Designer brief checked in. Investigative engine unchanged.

- “34 records on file” is no longer a count with nowhere to click. The open file leads with **What to read**: title, excerpt, Open original, Read captured copy.
- Empty “What we know / testing / questions” sections stay hidden.
- Still unopened is labeled as not-yet-fetched, not the reading list.
- Designer handoff: `docs/dark-desk-editor.md`.

## 0.2.3 — 2026-08-26

Dark Desk editor language and desk piles. Investigative engine unchanged.

- A round of research is five short passes, then a stop. Remaining pages, names, and documents stay on the file. That stop is not a failure and not “too many leads.”
- Editor copy no longer uses hop, frontier, or research-budget jargon. Status, progress, findings, and run logs are plain English.
- Dark Desk is three piles: To look at (not opened yet), On the desk (started, including files that stopped with more to read), Set aside (parked or finished, pull back anytime).
- Start digging moves a card off To look at and onto the desk. Close file leaves it on the desk. Set aside files it. Pull back restores it.
- On-desk files show records saved, things still unopened, and last touched. The open file is the work surface.
- Fetch and model errors no longer leak as raw TypeErrors. A hop-budget pause is not overwritten by a later model hiccup.

## 0.2.2 — 2026-08-26

Reporting breadth and evidence chronology. Dark Desk engine unchanged; editor UI rewritten.

- Four reporting lanes are allocated by lane, not array order. A four-search budget is one context, one stakeholder, one contradiction, one gap. Extra budget on explainers and investigations comes after that.
- A prospective brief is challenged once (attachments already followed, one context/contradiction search, beat memory) before the classification sticks. Money, history, a changed timeline, affected people, contradiction or a missing record promote it to reported and the normal lanes run. A genuine small item stays a brief.
- Story form follows the reporting that exists. It does not control what the system is allowed to discover.
- “What TownReporter found” requires a published source URL and a specific captured version or capture event. A URL match alone is not enough. Unbound hypotheses stay in the newsroom.
- Public evidence history is capture chronology (`capture_events.observed_at`), not unique content versions. Repeated observation of the same bytes is kept. A missing check is an event. A revert compares B → A when A is what TownReporter last saw.
- Public evidence is scoped to source URLs cited in a published story, not a door into the evidence store.
- Original-bytes language no longer implies a download the page does not provide.
- Dark Desk editor UI: Worth a Look cards use headlines, not raw URLs. Start digging opens an investigation immediately and shows progress on the card while hops run. Results live in an investigation workspace (what started this / what we know / what Dark Desk found / next leads / evidence). API errors such as 403 are translated. Research log is behind a disclosure. The investigative engine is still non-gating.

## 0.2.1 — 2026-08-26

Evidence hardening on the path from capture → reporting → story → proof. Dark Desk engine unchanged.

- Paragraph collapse requires near-equivalence. A richer paragraph with new numbers, names, dates, quotes or consequences is kept.
- Rewrite detection is near-verbatim n-gram reuse of the announcing source, not bag-of-words overlap with the evidence. Grounded reporting is not auto-downgraded to a brief.
- Reported stories run four research lanes before writing: context/precedent, stakeholders/impact, alternative/contradiction, gap filling. Briefs skip extra lanes.
- The writer is fed retrieved evidence chunks (cost, dates, amendments, contradictions), not only document prefixes. Context limits belong in retrieval.
- Provenance merges field-by-field. Capture timestamps/version IDs win forensically; blank capture rows do not wipe title, organization, date or role.
- Public captured-version and compare-versions routes. Only records already cited in a published story are visible.
- “What TownReporter found” is a structured finding. The public module renders only when source URLs or version IDs resolve against published provenance.
- Worth a Look is open-ended: every open/reopened frontier item is eligible. Known patterns get ranking bonuses. Ranking is not a gate.
- First signed-in user remains owner. A second identity is not auto-granted editor.

## 0.2.0 — 2026-08-26

The public record is only the beginning. Stories are researched before they are written. Dark Desk opens on things worth examining.

- Drafting is a reporting pass, not a rewrite of the announcing source. Research follows attachments, named records, and prior meetings; consecutive restatements and empty AI filler are stripped; a rewrite is cut to a civic brief.
- Reader-facing provenance: source title, organization, document date, exact URL, capture time. Homepages are not stand-ins for documents. Disappeared sources say so. Multiple versions: Compare versions. Distinctive finds: What TownReporter found.
- Paper positioning: independent civic reporting for Longmont; “Civic news, human-edited” is supporting trust language. About and How we report describe watch → detect → follow → preserve → investigate → write, then a human gate.
- Dark Desk is an investigative desk UI. Worth a look ranks missing reports, disappeared records, monitor alerts, reopened trails, open promises, and high-newsworthiness leads. Three starts: Find something to dig into, Investigate a lead, Keep digging. Investigation view: what we know / testing / found / trail / open questions / leads / dead ends / evidence. The investigative engine is unchanged.

## 0.1.0 — 2026-08-26

First tagged release. Civic paper + editor desk for Longmont. Scan up to 200 sources. Dark Desk investigates without using uncertainty as a stop.

- Dark Desk does not gate on unknown classification, unresolved identity, missing provenance, weak sources, contradictions, or low confidence. Those states are recorded; the next hop still runs.
- Exhausted / dead-end frontier items reopen on materially new evidence. Prior status, reason, timestamp, and search history stay on the record.
- One zero-result query is not exhaustion. Remaining strategies continue. Failed providers fall through DuckDuckGo → Bing → Brave → Wikipedia.
- Hop budget pauses remaining work (`paused` + `pause_reason`). Continue digging resumes leftover URLs. Evidence exhaustion closes a path; budget does not.
- Production OCR: native PDF text, then Grok vision on embedded JPEGs, then optional tesseract.js. `needs-ocr` does not defer the lead.
- Original artifact bytes stored (`artifact_blobs`, ≤4MB).
- Source monitors tick in the background (dev interval + `GET /api/cron/monitors`). They do not wait for an editor to open Dark Desk.
- Prompt: coordination is not automatically wrongdoing. Private citizens: no drive-by dossiers; follow material public-interest trails.
- Eight non-gating regression tests plus Bing/Brave parser coverage.
