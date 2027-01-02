# Changelog

## Unreleased

### Fixes

- Update the `ws` development dependency resolved through `jsdom` to 8.23.4 so `npm audit --audit-level=high` no longer reports GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, and GHSA-25qv-j4h4-x525.

### Docs

- Add [docs/minimal-pattern.md](docs/minimal-pattern.md): the two repository rules in a copy-pasteable in-memory TypeScript file, with the limits of that file and pointers to `approveOperation`, `decideWrite`, the Postgres worker, [docs/recipes.md](docs/recipes.md), and [docs/failure-gallery.md](docs/failure-gallery.md).

- Add [docs/failure-gallery.md](docs/failure-gallery.md) with six generic write-tool incident patterns: duplicate refund after a timeout retry, double-sent email after a re-plan, ticket created twice after a crash mid-step, conflicting database upsert after a stale read, lost ack after a successful tool call, and a partial multi-step write. Each pattern names the existing mechanism in this repository and one offline command. The patterns are not reports from named companies.

- Confirm a database recipe receipt only when its payload matches the approved arguments. An existing row with conflicting content stays unresolved for manual reconciliation; it is not overwritten or resent.

- Add [docs/recipes.md](docs/recipes.md) with write-tool recipes for email, payment refunds, GitHub issues, and database upserts. Each recipe names the lost-receipt failure, the stable operation key, the reconciliation read, and a snippet that uses the public helpers. Destinations stay mocked. The helpers remain in memory and do not claim that an arbitrary external write runs exactly once.

### Examples

- Add `examples/minimal-pattern.ts`: a dependency-free in-memory file that rejects a stale approval after a goal revision, recovers a lost receipt by lookup with one send, and waits in `UNKNOWN` when lookup is unavailable. It has no imports from `src/` and no npm dependencies. Run `npx tsx examples/minimal-pattern.ts`. The ledger does not survive a process exit. A real host must persist `IN_FLIGHT` before dispatch. This is not a claim that an arbitrary external write runs exactly once.

- Gate a write in a Mastra-shaped `createTool({ id, description, inputSchema, execute })` loop in `examples/mastra-tool.ts`. The file mimics that call shape and does not install `@mastra/core`. It is shape-compatible, not an official Mastra integration. It runs offline and does not call a live model. The first approved call dispatches once. A retried or duplicated tool call with the same idempotency key looks up the original receipt and does not dispatch twice. An unknown or unqueryable outcome is held for review instead of being sent again.

This example keeps the ledger in memory. It does not start DBOS or Postgres, and it does not survive a crash.

- Record `IN_FLIGHT` before invoking a synthetic write in the LangChain.js, Vercel AI SDK, MCP, OpenAI Agents SDK, LangGraph ToolNode, and Anthropic examples. Immediate retries now look up the original receipt without manually changing state. Regressions cover repeated calls and lost responses after commit. These markers are in memory, not crash-durable storage.

- Gate a write in a LangChain.js-shaped `tool(fn, { name, description, schema })` / `ToolMessage` loop in `examples/langchain-tool.ts`. The file mimics that call shape and does not install `langchain` or `@langchain/core`. It is shape-compatible, not an official LangChain integration. It runs offline and does not call a live model. A write runs under the current goal revision. After the goal changes, the stale call is refused. Lookup replaces a resend. A fresh approval on the new revision is dispatched once, and a retry does not write again.

This example keeps the ledger in memory. It does not start DBOS or Postgres, and it does not survive a crash.

- Add `examples/recipe-refund.ts`: a mocked refund provider commits, the caller times out, and recovery looks up the original operation id without posting again. The example is offline, needs no API key, and is included in `npm run examples:smoke`.

- Add `examples/recipe-email.ts` and `examples/recipe-ticket.ts`: mocked mail and Linear/Jira-shaped ticket destinations commit, the caller times out, and recovery looks up the original operation id without sending or creating again. Both examples are offline, need no API key, and are included in `npm run examples:smoke`. `npm run examples:recipe-email`, `npm run examples:recipe-refund`, and `npm run examples:recipe-ticket` run one recipe at a time.

## 0.1.0-alpha.6 — 2026-12-21

This release targets the local, single-user workbench. See [upgrade instructions](docs/dbos-notes.md#upgrading-from-alpha5) and [validation](docs/validation.md).

### Examples

- Gate a write in an Anthropic Messages API-shaped `tool_use` / `tool_result` loop in `examples/anthropic-tool-use.ts`. The file mimics those content blocks and does not install `@anthropic-ai/sdk`. It runs offline and does not call a live model. A scripted proposal pauses for approval, a goal change rejects the old approval, lookup replaces a resend, and a re-plan on the new revision is approved and returned once as a `tool_result`.

This example keeps the ledger in memory. It does not start DBOS or Postgres, and it does not survive a crash.

### Fixes

- When the API binds to port 0, the workbench accepts its actual loopback origin instead of blocking the browser's module request with HTTP 403.
- The offline MCP and LangGraph examples check the original call ID and arguments before dispatch or lookup. The Vercel example also checks the input before returning a receipt.
- Replay capture uses a disposable local database and a dedicated loopback API for both recordings. It ignores an inherited demo URL and connects directly. The crash recording checks for one report POST and one lookup.
- Update the Vite development dependency to 7.3.8. CI now runs the examples with a network guard.

- Treat an unparseable approval expiry as expired before dispatch in both the worker and `decideWrite`. The helper also rejects a non-finite `now`. In-flight writes still go to lookup or reconciliation.
- The demo no longer initializes a database just because the shell exports `DATABASE_URL`. If it is set, choose `npm run demo -- --ephemeral` for a temporary database or `npm run demo -- --use-database-url` for a dedicated persistent Lab database. Without the variable, `npm run demo` still starts a temporary database.

### Docs

- The no-install replay now includes both recorded scenarios: goal revision with a stale approval, and a missing receipt after the worker stopped. The crash recording shows the write left `IN_FLIGHT`, then a lookup that finishes with one write. The page stays an offline walkthrough with synthetic data. It does not start Postgres or DBOS, call a model, or write a report. The real `SIGKILL` recovery regression remains in `tests/integration/durable.test.ts`. Deep-link the crash recording with `?scenario=missing-receipt`.
- The experimental Codespaces configuration requests Node 22, `npm ci` and port 4317. Hosted startup and forwarding were not tested. Check that the port is private before opening the workbench.
- Inside GitHub Codespaces (`CODESPACES=true`), the workbench also accepts the forwarded host `${CODESPACE_NAME}-4317.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}` and that `https` origin. A different codespace name, or any other `app.github.dev` host, is refused. Outside Codespaces the host check is unchanged.

## 0.1.0-alpha.5 — 2026-12-13

### Examples

- Gate a write on an MCP-shaped `tools/call` in `examples/mcp-write-tool.ts`. The file mimics that request and does not install `@modelcontextprotocol/sdk`. It is not a hosted MCP server. A scripted proposal pauses for approval, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval.
- Gate a write behind an OpenAI Agents SDK-shaped `tool({ name, description, parameters, needsApproval, execute })` interruption in `examples/openai-agents-sdk-tool.ts`. The file mimics that shape and does not install `@openai/agents`. A scripted proposal pauses for approval, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval.
- Gate a write inside a LangGraph.js-shaped `ToolNode` on a `StateGraph` in `examples/langgraph-tool-node.ts`. The file mirrors that shape and does not install `@langchain/langgraph`. A tool call planned against an older goal revision is deferred, and a re-plan on the current revision is approved and sent once.

These examples keep the ledger in memory. They do not start DBOS or Postgres, and they do not survive a crash.

### Benchmark

- Add `npm run bench:faults`, a seeded in-process benchmark of dropped receipts, goal changes while a proposal is waiting, and restarts during a write. It counts duplicate committed writes, writes under a stale approval, and runs left waiting, for a resend baseline and for `approveOperation` / `decideWrite`. The scripted model is the one in this repository. Postgres and DBOS stay out of the command. Counts and limits: [docs/benchmark.md](docs/benchmark.md).

### Docs

- The recorded workbench walks a first visit: start the saved run, revise the goal, see the old proposal abandoned, and approve the new one. A command that skips the next step is refused and the recording stays on that step. Edits do not change the saved goal or scenario. The page does not run a model or write a report. Restart replay reloads it from the beginning.

### Fixes

- The recorded demo no longer shows **Export trace**. That link asked the static page for `/api/runs/.../export`, which the recording does not serve. The local workbench still exports a redacted incident file.

The durable checkpoint contract remains alpha.2. Package, health, and incident-export versions are alpha.5. See the [upgrade notes](docs/dbos-notes.md#upgrading-from-alpha4) and [validation](docs/validation.md).

## 0.1.0-alpha.4 — 2026-12-04

- Try the recorded Workbench without installing dependencies or starting Postgres. The replay uses a saved scripted run and performs no writes.
- Reuse the in-memory decision helpers and offline examples for a plain loop, mocked providers, a LangGraph-shaped node, a Vercel AI SDK-shaped tool, and a custom read tool. The helpers do not provide durable execution by themselves.
- See OpenAI's prompt and completion counts for the displayed request beside the local context estimate when both counts are valid. The workbench keeps the estimate as a separate number; it does not report total cost.
- Inspect stale proposals and approval deadlines more easily, focus command fields when opening them, and read event titles in the redacted incident export.

The durable checkpoint contract remains alpha.2. See the [coordinated upgrade instructions](docs/dbos-notes.md#upgrading-from-alpha3) and [validation](docs/validation.md) for the tested stop-and-restart path.

## 0.1.0-alpha.3 — 2026-11-13

Fix receipt recovery after a failed execution is cancelled. Previously, an in-flight write could be stranded: retry rejected the ended run, while manual reconciliation required an UNKNOWN outcome. An explicit retry is now permitted only when an in-flight operation remains and the execution stopped with an error. The workbench calls this **Recover pending receipt**. The run stays ended, no model or new write is invoked, and an unconfirmed lookup moves to manual reconciliation.

The durable checkpoint contract remains alpha.2; package, health and export release versions are alpha.3. Stop and replace API/workers together while retaining the database and stable executor IDs. No alpha.1 checkpoint migration or rolling-upgrade guarantee is added.

Validation: 29 unit/UI tests, 45 PostgreSQL integration tests, type checks and build passed. A real worker/DBOS/HTTP regression fails before the fix (retry returns 409) and passes after it: one original POST, one receipt lookup, one report, no additional model turn and status still CANCELLED. MAX_RECOVERY and no-lookup controls use real PostgreSQL with mocked execution status/effects. See [validation](docs/validation.md).

## 0.1.0-alpha.2 — 2026-11-12

Approval and reconciliation waits now complete a short durable execution and release its queue slot. Eight waiting runs no longer prevent the next run from reaching approval. Commands atomically enqueue a new execution with their state change; execution fencing and delayed lock-contention continuations preserve handoffs without a second scheduler.

A separate durable deadline job expires unattended runs. In-flight writes and stopped execution errors retain a recovery path: lookup precedes expiry, and an error still requires an explicit retry. Unknown effects are never blindly redispatched. DBOS remains pinned at 5.4.0; no Enterprise suspend feature is required.

**Upgrade:** the workflow contract and application version changed. Finish existing runs with alpha.1 API/workers before upgrading; do not mix versions or expect automatic checkpoint migration. A fresh disposable demo database is recommended. Retain any records you need.

Local verification passed: 26 unit/UI tests, 35 PostgreSQL integration tests, type checks, production build, and the isolated browser smoke. The integration tests include actual worker SIGKILL and outbound HTTP write counts. Some deadline/lock regressions use real PostgreSQL with mocked dispatch/effects; see [validation](docs/validation.md). The queue remains limited to eight active workflows; no throughput, tenant fairness, production, or 10,000-agent claim is made.

## 0.1.0-alpha.1 — 2026-11-09

Initial experimental release: a TypeScript agent loop with explicit context projection, operation-bound approval, goal revisions, durable DBOS/Postgres execution and a local React workbench. Includes synthetic clean/lost-receipt/no-lookup scenarios, process-kill recovery tests and redacted incident exports.

This release is for trusted local evaluation. All 50 tests and the Docker Compose API/worker smoke passed in GitHub Actions. Real-model behavior and large-scale capacity remain unverified; see `docs/validation.md` for the precise boundaries.
