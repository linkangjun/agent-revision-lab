# Release validation

## 0.1.0-alpha.6 — 2026-12-21 (Asia/Shanghai)

- Node 22.23.2: `npm run verify` passed type checks, 73 unit/UI tests, nine offline examples and the build. `npm run test:integration` passed 53 tests on disposable PostgreSQL, including process death, duplicate commands, unreadable approval expiry, demo database selection and replay capture. The recorder checks one report POST and one lookup across the injected crash.
- With the API listening on an OS-assigned port, the browser initially received HTTP 403 for its own JavaScript module. After the fix that request returned 200, and the integration test still rejects origins using port 0 or another port. The built API and worker passed the local headless Edge workbench smoke: revision, approval, lost receipt, manual reconciliation, trace download and a 390px viewport. Health and both incident exports reported `0.1.0-alpha.6`.
- Both static recordings passed a separate headless Edge walkthrough at 1440px and 375px, including the missing-receipt deep link and restart. No horizontal overflow or external requests were observed. These are desktop browser viewports, not physical devices.
- Upgrade evidence reused from the alpha.5 tag to `1ca117c` on the same disposable database and executor ID. A revision-2 proposal survived a coordinated stop and restart. Replaying the revision was idempotent, the stale approval returned 409, and one fresh approval finished through a lost receipt. A second run recovered a committed report after an actual worker SIGKILL. Each run had one HTTP POST, one lookup and one report. Both builds used the same installed dependencies (the Vite development version differs between lockfiles). The engine, store and durable workflow have not changed since that check; the release candidate's HTTP origin and version changes were exercised separately.
- The official npm audit reported zero vulnerabilities. `npm pack --dry-run` verified 35 files including both SDK entry points. This did not publish a package.

See [upgrade notes](dbos-notes.md#upgrading-from-alpha5). The Codespaces configuration is experimental: only local host/origin checks ran, not hosted startup, port visibility or forwarding. No live model, real provider SDK, rolling upgrade, cross-host takeover, production isolation or scale was validated.

## 0.1.0-alpha.5 — 2026-12-13 (Asia/Shanghai)

- `npm ci` and `npm run verify` passed: TypeScript, 63 non-integration tests, eight offline examples, and the production build. The MCP, OpenAI Agents SDK, and LangGraph.js examples use stand-in shapes. They do not install those SDKs and they do not make network calls. `npm test` includes the benchmark shape checks in `tests/bench-faults.test.ts` (24 seeded runs) and does not run the 200-run `npm run bench:faults` command.
- `npm run test:integration` passed: 47 tests on an isolated temporary PostgreSQL cluster, including the existing worker-death and outbound write-count regressions. This release adds no new integration cases.
- `npm audit --audit-level=high` reported zero vulnerabilities. `npm pack --dry-run` reported `agent-revision-lab@0.1.0-alpha.5` and the `dist/src` JavaScript and TypeScript entry points. It did not publish a package.
- `docker compose up -d --build --wait` and `node scripts/api-smoke.mjs` passed: one approved write, lost-receipt lookup, one report, and one dispatch. `/api/health` returned `0.1.0-alpha.5`.
- Replay guide and hidden export control are covered by `tests/replay.test.ts`. This release did not repeat the headless browser smoke, and it did not repeat the alpha.3 to alpha.4 stop-and-restart smoke. `src/durable.ts`, `src/engine.ts`, and `src/store.ts` are unchanged from alpha.4. Health and incident-export version strings moved to alpha.5. The DBOS application version remains `0.1.0-alpha.2`.

See [upgrade notes](dbos-notes.md#upgrading-from-alpha4). No live model, aggregate billing, rolling upgrade, cross-host takeover, production isolation, or scale was validated. The benchmark counts in [docs/benchmark.md](benchmark.md) are for the in-process scripted command. They are not a measurement of LangGraph, Temporal, or DBOS.

## 0.1.0-alpha.4 — 2026-12-04 (Asia/Shanghai)

- `npm run verify` passed: TypeScript, 51 unit/UI tests, five offline examples and the production build. The Vercel AI SDK-shaped example uses a synthetic tool; it does not make SDK/network calls.
- `npm run test:integration` passed: 47 tests on isolated PostgreSQL, including actual worker death and outbound write-count regressions. New usage tests use mock replies and cover a subsequent turn without counts, a stale revision, a deadline crossed while waiting for a row lock, and the redacted export.
- The documented local scripted browser smoke on the runtime/UI change ([PR #15](https://github.com/linkangjun/agent-revision-lab/pull/15)) exercised goal revision, approval, lost-receipt lookup, manual reconciliation, trace download and mobile width. The release version bump does not change the browser bundle. The provider-count view is covered by offline fixtures.
- A disposable two-version smoke used the tagged alpha.3 API and worker, then started the alpha.4 candidate against the same PostgreSQL database and stable executor ID after stopping the old processes. A waiting revision-2 proposal and its history survived; replaying a command returned the recorded result and approving the abandoned proposal returned HTTP 409. A separate alpha.3 worker was killed after the synthetic report had committed but before its receipt was stored. The alpha.4 worker looked up the original write and completed with one original POST, one lookup and one report. The upgraded waiting run also completed through the lost-receipt fixture with one POST, one lookup and one report. Health and export versions matched, and `incident-v1` retained its redaction.
- The official npm audit reported zero vulnerabilities. `npm pack --dry-run` confirmed the alpha.4 version and SDK JavaScript and TypeScript entry points; it did not publish a package.

See [coordinated upgrade instructions](dbos-notes.md#upgrading-from-alpha3). No live model, aggregate billing, rolling upgrade, cross-host takeover, production isolation or scale was validated.

## 0.1.0-alpha.3 — 2026-11-13 (Asia/Shanghai)

- `npm run verify` passed: TypeScript, 29 unit/UI tests, and production build.
- `npm run test:integration` passed: 45 tests across six files on isolated PostgreSQL. Existing actual SIGKILL and HTTP dispatch-count tests remain.
- A new real worker commits a synthetic HTTP report, withholds the receipt, then fails outside the engine handler so DBOS records ERROR. After cancellation, explicit retry recovers the receipt: actual POST count 1, actual GET count 1, report count 1, attempts 1, unchanged model turns and CANCELLED state. The same regression failed before the fix with HTTP 409 on retry.
- Focused Store regressions failed before the fix and passed after it. They use real PostgreSQL with mocked dispatcher/effects for ERROR and MAX_RECOVERY_ATTEMPTS_EXCEEDED, successful lookup and no-lookup/manual reconciliation, duplicate commands, normal terminal rejection and PENDING rejection. MAX_RECOVERY is not an actual DBOS recovery-exhaustion experiment.
- Three new UI cases failed before the fix and passed after it; the UI suite now has 13 tests. These tests mock fetch, so they do not establish browser/server integration by themselves.
- Isolated Edge headless browser smoke passed goal revision, approval, lost-receipt lookup, manual reconciliation, trace export and mobile width. The new recovery button is covered by the UI tests; this browser smoke covers the existing end-to-end flows.
- Changed worker fixture and integration files passed a dedicated strict TypeScript check.
- npm audit against the official registry returned zero vulnerabilities for the unchanged dependencies.

The fix keeps the alpha.2 durable checkpoint contract and changes command eligibility for receipt recovery; it does not reopen terminal goals. No model-quality, scale, tenant-isolation, rolling-upgrade or cross-host takeover validation was added. See [upgrade guidance](dbos-notes.md#upgrading-from-alpha2).

## 0.1.0-alpha.2 — 2026-11-12 (Asia/Shanghai)

- `npm run verify` passed: TypeScript checks, 26 unit/UI tests, and Vite production build.
- `npm run test:integration` passed: 35 tests across six files, using an isolated temporary PostgreSQL database.
- New real-worker regressions cover admission after eight approval waits, deadline expiry without a command, command arrival before execution / during handoff / after completed waiting, cancellation, and an offline approval after worker death. Existing process-kill and actual outbound POST-count tests remain in the suite.
- Additional real-PostgreSQL regressions use mocked dispatch and effects to force advisory-lock contention and deadline recovery states. They verify a durable continuation is requested rather than parking an in-flight operation, and lookup occurs without publish. PENDING, ERROR and MAX_RECOVERY_ATTEMPTS_EXCEEDED cases retain the in-flight recovery path; a stopped execution without effects also requires explicit retry.
- Baseline regressions failed on the old behavior: the ninth run did not reach approval within the test bound, and a 2.5-second deadline remained waiting after 10 seconds with the old 15-second receive. These demonstrate bounded admission/deadline failures, not throughput or real-time timer guarantees.
- Isolated Microsoft Edge headless smoke passed: goal revision, approval, lost-receipt lookup, manual reconciliation, trace download and mobile width.
- npm audit against the official registry completed with zero vulnerabilities for the unchanged dependency lockfile. This is a dated check, not security certification.
- Independent source/test review found no outstanding blocker. This is review evidence, not an additional independent test run.

The workflow contract is versioned for alpha.2. Old pending checkpoints are not migrated; see [upgrade instructions](dbos-notes.md#upgrading-from-alpha1). Expiry can be delayed by queue/worker availability, and is deferred for in-flight writes or execution errors so recovery remains possible. Delayed deadline jobs remain stored until due. The queue still permits eight active workflows. No per-tenant fairness, large-scale capacity or real-model validation was added.

## Historical alpha.1 validation

Version: **0.1.0-alpha.1**. Validation date: **2026-11-09** (Asia/Shanghai).

### Local results

- Clean lockfile install with Node 22.23.2 and npm 10.9.8.
- TypeScript checks and Vite production build passed.
- 26 unit/UI tests passed: context grouping and budgets, strict arguments, timeouts/retries, mocked model protocol, and UI commands.
- 24 PostgreSQL integration tests passed: real HTTP tool effects, actual worker `SIGKILL` and same-ID replacement; state/command races; failed execution retry; malformed/late receipts; snapshot retention; redacted export; and deadline enforcement after waiting on a row lock.
- The crash test counts actual outbound POSTs, not just deduplicated report rows. After an old effect and a goal revision, the replacement performs a lookup; a new write requires new approval.
- Isolated Microsoft Edge headless browser smoke passed for revision/approval, lost-receipt recovery, manual reconciliation, metadata download, and a 390px layout. The README image is captured from the running local app.
- `npm audit --registry=https://registry.npmjs.org` reported zero advisories in the checked lockfile. This is a dated dependency check, not a security certification.
- The integration launcher was deliberately given an invalid test option and verified to propagate exit code 1. This guards against a native Postgres helper's shutdown hook masking failures.

### GitHub Actions results

[CI run 42522479080](https://github.com/linkangjun/agent-revision-lab/actions/runs/42522479080) passed for commit `82a7494960002e0f7b5e396211226f3375337900`: clean install, type checks, all 50 unit/UI and PostgreSQL integration tests, production build, dependency audit, and Docker Compose build/start plus API/worker smoke. The container check used the Ubuntu GitHub-hosted runner and the repository Compose definition.

### Boundaries

The default model is deterministic scripted code. OpenAI requests are protocol-tested with mocked HTTP, not with a paid live account. PostgreSQL, worker processes, HTTP receipts, and the browser in the checks above are real local processes.

The demo report service is synthetic. A real destination must provide its own idempotency and reconciliation contract. No claim is made about arbitrary tools executing exactly once, production tenancy/security, exact provider token accounting, 10,000 concurrent agents, throughput improvements, or independent user adoption.

Local Docker runtime validation was unavailable during development. The Compose path was runtime-verified in the successful GitHub Actions run above using `scripts/api-smoke.mjs`; this smoke does not establish production readiness, cross-host failover, or database disaster recovery.

## Reproduce

```sh
npm ci
npm run verify
npm run test:integration
npm audit --registry=https://registry.npmjs.org
```

`npm run test:integration` provisions an isolated temporary PostgreSQL cluster unless `ARL_TEST_DATABASE_URL` is supplied. The supplied database must be disposable. The browser smoke also writes synthetic runs; use a disposable local demo.

```sh
npm run demo
# In another terminal, with Microsoft Edge installed:
node tests/e2e/smoke.mjs
```
