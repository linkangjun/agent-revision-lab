<div align="center">

# Agent Revision Lab

**An approval is valid for one goal revision. A missing receipt is looked up, not sent again.**

LangGraph checkpoints, Temporal, and DBOS can resume a workflow. This TypeScript harness decides whether that resumed write is still authorized, and shows the answer in a local workbench.

[![CI](https://github.com/linkangjun/agent-revision-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/linkangjun/agent-revision-lab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/linkangjun/agent-revision-lab?include_prereleases&label=release)](https://github.com/linkangjun/agent-revision-lab/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.12-339933)](package.json)
[![npm](https://img.shields.io/badge/npm-not%20published-lightgrey)](#faq)

**[Try the no-install replay →](https://linkangjun.github.io/agent-revision-lab/try/)** Change the goal and watch the old write proposal become invalid, or open the crash recording where a missing receipt is looked up instead of resent.

**[Failure gallery →](docs/failure-gallery.md)** Six generic write-tool incidents, each with a short timeline, the mechanism in this repo, and an offline command.

**[Minimal pattern →](docs/minimal-pattern.md)** The two rules in about 90 lines of TypeScript, with no library imports. Run `npx tsx examples/minimal-pattern.ts`.

[Quickstart](#quickstart) · [Codespaces](#codespaces) · [Failure walkthrough](#failure-walkthrough) · [Failure gallery](docs/failure-gallery.md) · [Benchmark](#benchmark) · [Comparison](#comparison) · [Recipes](docs/recipes.md) · [FAQ](docs/faq.md) · [Roadmap](docs/roadmap.md) · [中文](README.zh-CN.md)

</div>

![Workbench recording: a scripted run reaches approval, the goal is revised, the old proposal is abandoned, and the new revision is approved](docs/workbench.gif)

Still frame of the revised run, with the old proposal abandoned: [docs/workbench.png](docs/workbench.png).

**Experimental alpha.** Trusted, single-user, local. The default model is scripted. The API docs and report service are synthetic. This is not a production multi-tenant service, a tool sandbox, or a claim that an arbitrary external write runs exactly once.

## Quickstart

No model API key. The scripted model is labeled in the workbench.

Starting with alpha.6, if your shell already sets `DATABASE_URL`, `npm run demo` stops before connecting. Use `npm run demo -- --ephemeral` to ignore it, or `npm run demo -- --use-database-url` only for a dedicated Lab database. The latter creates tables and keeps data after shutdown. **On alpha.5 and earlier, unset `DATABASE_URL` before trying the demo**: those versions use it automatically and ignore these flags.

### Codespaces

Experimental setup. Hosted startup and port visibility have not been verified for this release.

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/linkangjun/agent-revision-lab?quickstart=1)

Open this repository in GitHub Codespaces. The dev container uses Node 22 and runs `npm ci` when it is created. Then:

```sh
npm run demo
```

In the **Ports** tab, confirm that **4317 (Workbench)** has **Port Visibility → Private**, then open it in your browser. Keep it private: the Workbench has no sign-in of its own. The demo listens on localhost and starts its own ephemeral Postgres. Stopping the demo removes that database.

### Local with Docker

Clone the repository and start Compose from its directory:

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
docker compose up --build
```

Open **http://127.0.0.1:4317**. Compose binds the workbench to localhost and does not publish Postgres. The database uses trust authentication inside the Compose network. Keep this on your machine.

The first start builds the image. Later starts reuse it. Stop and keep the database volume with `docker compose down`.

### Local with Node.js

No Docker required. Install Node.js 22.12 or newer, then:

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
npm ci && npm run demo
```

By default, `npm run demo` starts a dedicated ephemeral Postgres, the API, and a separate DBOS worker. Stopping the demo deletes that temporary database. If either child exits, the launcher stops the demo and deletes it too. To practice worker recovery, keep Postgres up and restart a confirmed-stopped worker with the same executor ID. See [DBOS recovery](docs/dbos-notes.md#recovering-a-stopped-worker).

In the workbench, try three scenarios:

1. **Clean run.** Approve the proposed report and read the confirmed receipt.
2. **Lost receipt.** The demo service commits the report and drops the response. The worker looks up the same operation and does not POST again.
3. **No lookup.** The same uncertain write has no lookup contract. The run waits. Record a manual resolution after you inspect the synthetic report.

Click **Revise goal** before approval. The previous proposal becomes abandoned and the new report needs a new approval.

### No install

Two recorded walkthroughs are in [`docs/try`](docs/try/index.html). The default recording revises a waiting goal, abandons the old proposal, and approves the new one. The second recording, also at [`?scenario=missing-receipt`](https://linkangjun.github.io/agent-revision-lab/try/?scenario=missing-receipt), shows an approved write left `IN_FLIGHT` after the worker stopped, then a lookup that finishes with one write. Restart replay returns the active scenario to the beginning. These pages are offline recordings with synthetic data: they do not start Postgres or DBOS, run a model, or write a report. The real `SIGKILL` recovery regression is [`tests/integration/durable.test.ts`](tests/integration/durable.test.ts). Open the replay at [https://linkangjun.github.io/agent-revision-lab/try/](https://linkangjun.github.io/agent-revision-lab/try/). To refresh both recordings, run `npx tsx scripts/capture-replay.mjs`, then `npm run build:replay`. Capture starts its own temporary Postgres, loopback API and workers. It ignores `ARL_E2E_URL` and does not need a running demo.

The policy playground at [https://linkangjun.github.io/agent-revision-lab/try/?scenario=playground](https://linkangjun.github.io/agent-revision-lab/try/?scenario=playground) runs `approveOperation` and `decideWrite` from `src/policy.ts` in the browser.

## How it works

An approval is bound to one goal revision and the canonical argument hash of that write. `approveOperation` only checks that a current `PROPOSED` operation is still eligible; after the user approves, the host records `APPROVED` with `approvedUntil` and `argsHash`. If a crash or dropped response leaves the write `IN_FLIGHT`, recovery looks that operation up when a lookup exists, or waits for reconciliation when it does not, and a missing receipt is not sent again.

```mermaid
stateDiagram-v2
    [*] --> PROPOSED
    PROPOSED --> APPROVED: approveOperation ok, host records APPROVED with approvedUntil and argsHash
    PROPOSED --> ABANDONED: goal revised
    APPROVED --> ABANDONED: goal revised
    ABANDONED --> ABANDONED: decideWrite reject abandoned
    APPROVED --> APPROVED: decideWrite reject expired, args_mismatch, or terminal
    APPROVED --> IN_FLIGHT: decideWrite dispatch, host marks IN_FLIGHT before tool call
    IN_FLIGHT --> CONFIRMED: lookupAvailable true, lookup found
    IN_FLIGHT --> UNKNOWN: lookupAvailable true, lookup missing
    IN_FLIGHT --> IN_FLIGHT: lookupAvailable false, wait_for_reconciliation no_lookup
    UNKNOWN --> UNKNOWN: wait_for_reconciliation unknown
    CONFIRMED --> CONFIRMED: same goalRevision apply_receipt, older goalRevision record_only
```

`decideWrite` returns the next action. It does not persist state or call the tool. The host marks `IN_FLIGHT` before dispatch.

## Failure walkthrough

The demo below talks to a workbench that is already running. The model is the scripted model. The report service is the in-process fixture.

### 1. The goal changes while a proposal is waiting

```js
const base = 'http://127.0.0.1:4317';
const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then(async response => ({ status: response.status, body: await response.json() }));

const created = await post('/api/runs', {
  goal: 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  scenario: 'clean',
  model: 'scripted',
});
const id = created.body.id;

let detail;
for (let i = 0; i < 50; i++) {
  detail = await fetch(`${base}/api/runs/${id}`).then(response => response.json());
  if (detail.run.status === 'WAITING_APPROVAL') break;
  await new Promise(resolve => setTimeout(resolve, 200));
}
const oldOperation = detail.operations.find(operation => operation.state === 'PROPOSED');

const revised = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'revise',
  goal: 'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.',
});
// revised.body.revision === 2
```

Revision 2 archives the previous snapshot, clears the model history, and marks the unsent proposal `ABANDONED`. Repeating the same `commandId` and payload returns the recorded result.

### 2. The old approval is rejected

```js
const staleRevision = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'approve',
  operationId: oldOperation.id,
});
// staleRevision.status === 409
// staleRevision.body.error === "Goal changed. Refresh before submitting this command."

const staleOperation = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 2,
  kind: 'approve',
  operationId: oldOperation.id,
});
// staleOperation.status === 409
// staleOperation.body.error === "This proposal is no longer current"
```

An approval stores the operation id, the goal revision, and the canonical argument hash. It expires after five minutes. A matching command against a proposal from the previous revision does not dispatch.

If the worker cannot parse the approval expiry before dispatch, it asks for fresh approval. Replaying the old command does not renew it. If the write is already in flight, the worker still looks up the receipt or waits for reconciliation.

### 3. The worker dies after the remote commit

The crash case is an integration test, not a button in the workbench. [`tests/integration/durable.test.ts`](tests/integration/durable.test.ts) starts a real worker, lets the fixture publisher commit the report, then `SIGKILL`s the worker before the receipt is stored. The operation stays `IN_FLIGHT`. The test then revises the goal and starts a replacement with the same executor ID.

What that run checks:

- The publisher received **one** POST for the old operation.
- The replacement looks the operation up. It does not POST it again.
- The receipt is stored as `operation.recovered` with `staleForCurrentGoal: true`.
- That receipt is not inserted as a tool result for revision 2.
- Approving the old operation id against revision 2 returns 409.
- A new proposal for revision 2 requires its own approval. Publishing that report is a second POST.

```ts
const revise = {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'revise',
  goal: 'Compare stable v1 and v2, exclude beta, and include pagination in the cited compatibility report.',
};
// After the kill, this command returns revision 2 and WAITING_RECONCILIATION.
// The recovered event on the new revision:
// { type: 'operation.recovered',
//   detail: { operationRevision: 1, staleForCurrentGoal: true } }
```

If the tool has no lookup contract, the run stays in `WAITING_RECONCILIATION`. **Reconcile outcome** records what you verified. It does not send or undo the write. If an execution fails with a write still in flight and the run is then cancelled, **Recover pending receipt** checks that write and leaves the run cancelled.

## Benchmark

`npm run bench:faults` runs 200 seeded in-process trials: a dropped response after commit, a goal change while the proposal is waiting, and a restart during the write. One column retries that POST and keeps the original proposal; the other calls `approveOperation` and `decideWrite`. Counts and limits: [docs/benchmark.md](docs/benchmark.md). Postgres stays out of this command. The baseline is local to the benchmark script.

## Comparison

| | LangGraph checkpoint | Temporal | DBOS | Agent Revision Lab |
| --- | --- | --- | --- | --- |
| Resume after a process crash | Yes, from the checkpoint | Yes, from workflow history | Yes, checkpointed steps | Yes. DBOS on Postgres is the durable executor |
| Human approval bound to the goal revision and the exact arguments | You encode it | You encode it | You encode it | Stored on the operation. Revise abandons unsent approvals |
| A write whose response was lost | Your tool's retry policy | Your activity retry policy | Your step's retry policy | Intent is saved as `IN_FLIGHT` first. Recovery looks up that operation, or waits |
| A receipt that arrives after the goal changed | Applied to the resumed graph | Applied to the workflow that is still open | Applied to the recovered step | Kept in the ledger. Flagged `staleForCurrentGoal`. It does not complete the new goal |
| A place to watch the failure | You build the UI | Temporal Web shows workflows | Your own UI, or the DBOS console | Local workbench: revision, timeline, arguments, context estimate |

LangGraph interrupts, Temporal activity idempotency, and DBOS transactions are the right tools for their jobs. This repo uses DBOS and adds the revision ledger on top. It does not replace those systems, and it does not claim a measured advantage over them. The table is the short version. What each approach solves, what it leaves open, and when this repo is the wrong tool: [docs/comparison.md](docs/comparison.md). Background and attribution: [docs/references.md](docs/references.md).

## What is implemented

| Area | In this alpha |
| --- | --- |
| Agent loop | Explicit stop reasons, paired tool calls and results, bounded turns, deadline, per-call timeout. Truncated arguments never execute |
| Harness | Strict JSON Schema validation, tool allowlist, per-operation approval, bounded read retries, no automatic write redispatch |
| Context | Trusted goal and revision, grouped history, retained write receipts, tool-schema-aware token estimate, fail-closed oversized input |
| Recovery | Postgres operation ledger, DBOS durable steps, real `SIGKILL` regression, stale-result handling, operator reconciliation |
| Workbench | Goal revision, approval, timeline, context inspection, manual reconciliation, execution-error retry, redacted incident export |

The queue allows eight active workflows. A run that is waiting for approval or reconciliation ends its short execution and releases the slot. A separate durable job expires unattended runs, unless an in-flight write or an execution error has to be recovered first. That is not a throughput or fairness result. See the [roadmap](docs/roadmap.md).

```text
Model → validated tool call → revision-bound approval → persisted intent
                                                        ↓
                                               external tool service
                                                        ↓
                     next model turn ← confirmed receipt, or an explicit unknown
```

- [`src/engine.ts`](src/engine.ts) — loop and recovery decisions
- [`src/core.ts`](src/core.ts) — context, validation, deadlines, read retries
- [`src/store.ts`](src/store.ts) — commands, revision snapshots, approvals, events
- [`src/durable.ts`](src/durable.ts) — DBOS execution. There is no second task queue
- [`tests/integration/durable.test.ts`](tests/integration/durable.test.ts) — worker death and outbound HTTP write counts

The runnable workbench compares two synthetic API versions. Adapting it to a real tool takes an effect plus a lookup or a manual reconciliation contract. See [architecture](docs/architecture.md). Practical write-tool recipes for email, refunds, tickets, and database upserts: [docs/recipes.md](docs/recipes.md). The same failures as short incident patterns: [docs/failure-gallery.md](docs/failure-gallery.md).

## Use the decision helpers

`agent-revision-lab` exports `approveOperation`, `decideWrite`, context projection, provider parsers, and a LangGraph-shaped node. The examples put that gate in front of a plain loop, mocked provider fixtures, and the framework-shaped tools below. The helpers are in memory. They do not start DBOS and they do not survive a crash. The durable path is still the Postgres worker in this repository.

Start with [the plain loop](examples/plain-loop.ts). To put the same gate in front of a real side-effecting tool, see [docs/recipes.md](docs/recipes.md). `approveOperation` checks whether a proposal is still eligible for approval. It leaves the operation in `PROPOSED`. After explicit approval, the host records `APPROVED` and `approvedUntil` for that operation. On resume, match the call ID and arguments, then use `decideWrite` directly. Requiring another approval check here would block both dispatch and receipt lookup.

Run this from a repository checkout. The npm package is not published yet. The helpers stay in memory: they do not start DBOS and they do not survive a crash.

```ts
import { approveOperation, canonicalHash, decideWrite, type BoundOperation } from './src/index.js';

const argsHash = canonicalHash({ title: 'Compatibility report' });
const now = Date.parse('2026-12-26T00:00:00.000Z');
const operation: BoundOperation = {
  id: 'report:r1', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

const approval = approveOperation({ goalRevision: 1, expectedRevision: 1, operation });
// approval is { ok: true }. Host records APPROVED, approvedUntil, and argsHash.
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

const decision = decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
});
// decision is { action: 'dispatch' }. Host marks IN_FLIGHT before calling the tool.
console.log(approval, decision);
```

The write-tool examples record `IN_FLIGHT` before calling the synthetic destination, so a retry using the same in-memory operation looks up the receipt instead of sending again. This does not survive process loss; a real host must persist intent before dispatch.

`npm run examples:smoke` runs every `examples/*.ts` file with `tsx`. It passes no API keys and fails if an example contacts the network. A row that names a framework is shaped like that API and does not import the real SDK.

| Example | Framework shape it mimics | What it demonstrates | Run |
| --- | --- | --- | --- |
| `minimal-pattern.ts` | None. No imports from `src/` and no npm dependencies | A stale approval is rejected after a goal revision, a lost receipt is recovered by lookup with one send, and an unavailable lookup ends in `UNKNOWN` / wait for reconciliation | `npx tsx examples/minimal-pattern.ts` |
| `plain-loop.ts` | None. Calls the decision helpers directly | A goal change rejects the old approval, the old receipt is kept, and the new revision needs its own approval | `npx tsx examples/plain-loop.ts` |
| `mocked-providers.ts` | Fixture OpenAI and Anthropic messages. No provider SDK | Parses those fixtures, validates the tool calls, and rejects a stale approval. The printed model is the scripted fixture | `npx tsx examples/mocked-providers.ts` |
| `langgraph-node.ts` | Shaped like LangGraph `StateGraph.addNode`. Does not import `@langchain/langgraph` | Registers `revisionNode`. A stale revision is refused. An in-flight write with no lookup waits | `npx tsx examples/langgraph-node.ts` |
| `vercel-ai-sdk-tool.ts` | Shaped like Vercel AI SDK `tool({ description, inputSchema, execute })`. Does not import `ai` | A scripted proposal pauses, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval | `npx tsx examples/vercel-ai-sdk-tool.ts` |
| `mcp-write-tool.ts` | Shaped like MCP `tools/call`. Does not import `@modelcontextprotocol/sdk`. Not a hosted server | The same gate in front of that request | `npx tsx examples/mcp-write-tool.ts` |
| `openai-agents-sdk-tool.ts` | Shaped like OpenAI Agents SDK `tool({ name, description, parameters, needsApproval, execute })`. Does not import `@openai/agents` | `needsApproval` pauses on an interruption. A goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval | `npx tsx examples/openai-agents-sdk-tool.ts` |
| `langgraph-tool-node.ts` | Shaped like LangGraph.js `StateGraph` and `ToolNode`. Does not import `@langchain/langgraph` | A write planned against an older goal revision is deferred. The re-plan on the current revision is approved and sent once | `npx tsx examples/langgraph-tool-node.ts` |
| `anthropic-tool-use.ts` | Shaped like Anthropic Messages API `tool_use` / `tool_result` content blocks. Does not import `@anthropic-ai/sdk`. Does not call a live model | A scripted `tool_use` pauses, a goal change rejects the old approval, lookup replaces a resend, and the new revision's `tool_result` is returned once | `npx tsx examples/anthropic-tool-use.ts` |
| `langchain-tool.ts` | Shaped like LangChain.js `tool(fn, { name, description, schema })` and `ToolMessage`. Does not import `langchain` or `@langchain/core`. Shape-compatible, not an official LangChain integration | A write runs under the current revision. After the goal changes, the stale call is refused. Lookup replaces a resend. A fresh approval on the new revision is dispatched once, and a retry does not write again | `npx tsx examples/langchain-tool.ts` |
| `mastra-tool.ts` | Shaped like Mastra `createTool({ id, description, inputSchema, execute })`. Does not import `@mastra/core`. Shape-compatible, not an official Mastra integration | The first approved call dispatches once. A retry with the same idempotency key looks up the receipt and does not send again. An unknown or unqueryable outcome is held for review | `npx tsx examples/mastra-tool.ts` |
| `custom-read-tool.ts` | None. A local read tool | Validates a read schema, retries one synthetic transient failure within a deadline, and reuses the repository evidence fixture | `npx tsx examples/custom-read-tool.ts` |
| `recipe-email.ts` | None. A mocked mail provider | The provider accepts the message, the caller times out, lookup recovers the original email, and the send count stays 1 | `npx tsx examples/recipe-email.ts` |
| `recipe-refund.ts` | None. A mocked payment refund | The provider commits, the caller times out, lookup recovers the original refund, and the send count stays 1 | `npx tsx examples/recipe-refund.ts` |
| `recipe-ticket.ts` | Shaped like Linear or Jira ticket create. Does not import a Linear or Jira SDK | The provider creates the ticket, the caller times out, lookup recovers the original ticket, and the create count stays 1 | `npx tsx examples/recipe-ticket.ts` |

Details: [examples/README.md](examples/README.md). The npm package is not published. The tag workflow publishes only after an `NPM_TOKEN` secret exists. See [docs/publishing.md](docs/publishing.md).

## Optional real model

Set `OPENAI_API_KEY` and an explicit `OPENAI_MODEL` in the server and worker environment, then choose OpenAI in the workbench. The adapter calls Chat Completions with tool calls and a 1,000-token output cap. The key stays in those processes.

The wire protocol is tested with mocked responses. **No paid live model run is claimed.** The context budget is an `o200k_base` estimate of the serialized request, not the provider's usage count. When OpenAI returns both counts, the Workbench shows prompt and completion tokens for the displayed request separately. This is per request, not a run total, bill, or budget.

## FAQ

Longer first-look answers: [docs/faq.md](docs/faq.md).

**Why would I use this instead of a LangGraph checkpointer, Temporal, or DBOS alone?**
Use those when you need to resume a graph, a workflow, or a step. Use this when the hard part is the authorization: the user changed the goal, an approval was for the previous revision, or a write may already have landed. DBOS is already the executor underneath this repo. The longer comparison, including plain retries and API idempotency keys, is [docs/comparison.md](docs/comparison.md).

**Do I need an API key?**
No. The default model is scripted and does not call an inference API. The workbench labels it **Scripted model**.

**Can I skip Postgres?**
The durable demo cannot. DBOS is the only task backend, and this alpha uses Postgres for the ledger, locks, and worker recovery. `npm run demo` starts a temporary database with `embedded-postgres` so you do not install Postgres yourself. The recorded page at [https://linkangjun.github.io/agent-revision-lab/try/](https://linkangjun.github.io/agent-revision-lab/try/) (`docs/try`) is the view that needs neither Docker nor Postgres. There is no second in-memory queue.

**Does a command or a tool run exactly once?**
A command with the same id and the same payload returns the stored result. A changed payload or an outdated `expectedRevision` conflicts. An external write is not claimed to be exactly-once. The worker does not send it a second time when the receipt is missing.

**What if my tool cannot be queried?**
The run waits in `WAITING_RECONCILIATION`. You record the outcome you checked at the destination. The harness does not guess and does not resend.

**Can I expose the Compose demo?**
Keep it on localhost. The database trusts every connection inside the Compose network, and the API is a single local user. Authentication and tenant isolation are on the [roadmap](docs/roadmap.md), before any hosted version.

**Where do I start if I want to contribute?**
A small, reproducible failure is the useful unit. See [CONTRIBUTING.md](CONTRIBUTING.md). Sanitized scenarios only: no credentials, production prompts, or private documents. The incident export drops goal text, prompts, reports, and operator notes, and it keeps ids and hashes. Read an export before you share it.

## Verify

```sh
npm run verify             # types, unit and UI tests, offline examples, production build
npm run examples:smoke     # every examples/*.ts file; mocked providers, no network, no API keys
npm run test:integration   # disposable Postgres and real worker processes
```

The integration runner creates its own temporary cluster unless `ARL_TEST_DATABASE_URL` points at a dedicated test database. It checks final state and the number of outbound write requests.

With the demo running and Microsoft Edge installed:

```sh
ARL_E2E_URL=http://127.0.0.1:4317 node tests/e2e/smoke.mjs
```

That launches a separate headless browser. It does not use your personal profile. [Validation notes](docs/validation.md) separate mocked inference, real Postgres, HTTP and process faults, browser checks, and claims that are not made.
