# TownReporter — handoff (2026-12-20)

TownReporter was handed to a new development team on 2026-12-20.

**The full cold-start handoff is `HANDOFF.md` in the private repository
`scottconverse/townreporter-tooling`.** It covers the host machine, the live
paper's daily running, backups, the Dev and Test servers, the release path,
the deploy steps, the owner's working rules and every open item. Ask the
owner (`scottconverse`) for access.

## State in one look

- Live: https://townreporter.org runs **0.8.8** (commit `98e2ffb7`), deployed 2026-12-20.
- `main` adds one small code fix that is not deployed yet: PR 488, the job
  clock no longer waits for the boot "reattach" drain (see `CHANGELOG.md`,
  `## Unreleased`). Later commits are docs only.
- Backlog: `TODO.md`. Release notes: `docs/releases/0.8.8.md`.

## How a change ships (short form)

Branch + pull request → CI green → fast-forward merge to `main` → Dev server
(port 3100) → Test server (port 3400) full walk with **Publish** and **Start**
(`scripts/test-server-publish-walk.mjs`, report must say `PUBLISH-WALK: PASS`
and `START-WALK: PASS`) → release-gate file → production deploy
(`ops/deploy-production.ps1` runs `ops/promote.ps1`). Never skip a step.

## Build and test

```powershell
npm ci
npm run typecheck
npm run lint
npm test
```

## Rules

- Do not add scope without the owner's OK.
- After a fix, run only that fix's tests. Run the full suite once at the end.
- Never weaken a test. Never commit secrets. Never force-push.
