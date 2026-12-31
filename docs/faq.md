# FAQ

Short answers for a first look. The comparison, including when this repository is the wrong tool, is [comparison.md](comparison.md). How a run is stored and resumed is [architecture.md](architecture.md).

## What problem does this solve?

Agent Revision Lab answers one question: after a crash or a retry, is this write still authorized for the goal the user has now, and is the receipt known?

An approval is stored for one operation, one goal revision, and the canonical argument hash. Revising the goal abandons proposals that have not been sent. A write is recorded as `IN_FLIGHT` before it is sent. If the response is missing, the next tick looks that operation up or waits. A receipt from an older revision stays on the ledger with `staleForCurrentGoal: true` and does not complete the new goal.

LangGraph checkpoints, Temporal, and DBOS can resume a workflow. This TypeScript harness decides whether that resumed write is still authorized, and shows the answer in a local workbench. The durable executor in this repository is DBOS on Postgres. It does not replace those systems.

## When should I not use it?

Use a checkpointer or a durable engine when the only job is to resume a graph, a workflow, or a step. Use a bounded retry, or the API's own idempotency key, when the call is a read, or a write the destination already dedupes, and the goal will not change while it is in flight. This repository retries reads that way and does not retry writes.

It is also the wrong tool when you need a general agent framework, a second durable backend beside Temporal or another engine, accounts and tenant isolation, automatic failover, or a write that must finish with no person in the loop when the destination has neither a lookup nor its own idempotency contract. The full list is [When not to use Agent Revision Lab](comparison.md#when-not-to-use-agent-revision-lab).

## Do I need Postgres? Can I try it without a database?

The durable demo needs Postgres. DBOS is the only task backend, and this alpha uses Postgres for the ledger, locks, and worker recovery. There is no second in-memory queue.

You do not have to install Postgres yourself:

- [GitHub Codespaces](https://codespaces.new/linkangjun/agent-revision-lab?quickstart=1) is configured to use Node 22 and run `npm ci` when the container is created. Hosted startup and forwarding are unverified. Then `npm run demo` starts a temporary database and listens on localhost. In the Ports tab, keep **4317 (Workbench)** set to **Port Visibility → Private**. The workbench has no sign-in. Stopping the demo removes that database.
- On your machine, `npm run demo` starts the same kind of temporary Postgres with `embedded-postgres`. `docker compose up --build` starts Postgres inside Compose, binds the workbench to localhost, and does not publish the database port.
- The recorded page at [https://linkangjun.github.io/agent-revision-lab/try/](https://linkangjun.github.io/agent-revision-lab/try/) (`docs/try`) needs neither Docker nor Postgres. It replays a saved revision. It does not run a model or write a report. Restart replay returns to the beginning.

The helpers exported for examples (`approveOperation`, `decideWrite`, and `revisionNode`) and the programs under [`examples/`](../examples/README.md) stay in memory. They do not start DBOS and do not survive a process exit. `npm run examples:smoke` runs every `examples/*.ts` file with no API keys and fails if an example opens a network connection.

Starting with alpha.6, if the shell already sets `DATABASE_URL`, `npm run demo` stops before connecting. `npm run demo -- --ephemeral` ignores that URL. `npm run demo -- --use-database-url` is only for a dedicated Lab database: it creates tables and keeps data after shutdown. On alpha.5 and earlier, unset `DATABASE_URL` before the demo. Those versions use it automatically and ignore these flags.

## Do I need a model API key?

No. The default model is scripted and does not call an inference API. The workbench labels it **Scripted model**. The API docs and the report service in the demo are synthetic.

An optional OpenAI path exists. Set `OPENAI_API_KEY` and an explicit `OPENAI_MODEL` in the server and worker environment, then choose OpenAI in the workbench. The adapter calls Chat Completions with tool calls and a 1,000-token output cap. The key stays in those processes. The wire protocol is tested with mocked responses. No paid live model run is claimed.

## How does this work with LangGraph.js, the OpenAI Agents SDK, the Vercel AI SDK, MCP, Anthropic Messages, LangChain.js, or Mastra?

The examples put the same in-memory approval check in front of a call shaped like each of those APIs. A row that names a framework does not import that SDK. Nothing in this table starts a checkpointer, a hosted MCP server, or a provider. The Anthropic row mimics `tool_use` and `tool_result` blocks and does not call the Messages API. The LangChain.js row mimics `tool(fn, { name, description, schema })` and a `ToolMessage` reply. It is shape-compatible. It is not an official LangChain integration. The Mastra row mimics `createTool({ id, description, inputSchema, execute })`. It does not import `@mastra/core`. It is shape-compatible. It is not an official Mastra integration. The crash-safe path is still the Postgres worker in this repository, which is a separate executor from a LangGraph checkpointer. This repository has no Temporal adapter.

| Example | Shape it mimics | Run |
| --- | --- | --- |
| [`examples/langgraph-node.ts`](../examples/langgraph-node.ts) | LangGraph `StateGraph.addNode` | `npx tsx examples/langgraph-node.ts` |
| [`examples/langgraph-tool-node.ts`](../examples/langgraph-tool-node.ts) | LangGraph.js `StateGraph` and `ToolNode` | `npx tsx examples/langgraph-tool-node.ts` |
| [`examples/openai-agents-sdk-tool.ts`](../examples/openai-agents-sdk-tool.ts) | OpenAI Agents SDK `tool({ needsApproval, execute })` | `npx tsx examples/openai-agents-sdk-tool.ts` |
| [`examples/vercel-ai-sdk-tool.ts`](../examples/vercel-ai-sdk-tool.ts) | Vercel AI SDK `tool({ inputSchema, execute })` | `npx tsx examples/vercel-ai-sdk-tool.ts` |
| [`examples/mcp-write-tool.ts`](../examples/mcp-write-tool.ts) | MCP `tools/call` | `npx tsx examples/mcp-write-tool.ts` |
| [`examples/anthropic-tool-use.ts`](../examples/anthropic-tool-use.ts) | Anthropic Messages API `tool_use` / `tool_result` | `npx tsx examples/anthropic-tool-use.ts` |
| [`examples/langchain-tool.ts`](../examples/langchain-tool.ts) | LangChain.js `tool(fn, { name, description, schema })` and `ToolMessage` | `npx tsx examples/langchain-tool.ts` |
| [`examples/mastra-tool.ts`](../examples/mastra-tool.ts) | Mastra `createTool({ id, description, inputSchema, execute })` | `npx tsx examples/mastra-tool.ts` |

What each file checks is in [examples/README.md](../examples/README.md). The npm package is not published. Publishing waits on an `NPM_TOKEN` secret; see [publishing.md](publishing.md).

## What happens if the worker crashes during a tool call?

Before a write is sent, the engine records the intent as `IN_FLIGHT`. If the process exits or the reply is lost, a later tick looks up that operation. It does not POST the write again. A matching receipt confirms the effect. A missing or unverifiable receipt leaves the operation `UNKNOWN` and parks the run in `WAITING_RECONCILIATION`.

The crash case is an integration test, not a button in the workbench. [`tests/integration/durable.test.ts`](../tests/integration/durable.test.ts) lets the fixture publisher commit the report, then sends `SIGKILL` to the worker before the receipt is stored. A replacement started with the same executor ID looks the operation up. If the goal was revised first, the receipt is stored as `operation.recovered` with `staleForCurrentGoal: true`. That receipt is not a tool result for the new revision. Approving the old operation id against the new revision returns 409. A new proposal needs its own approval, and publishing that report is a separate POST.

Changing the goal or cancelling the run does not retract a request that has already been sent. Reads are separate: `retryRead` retries a transient read, with a bound and a caller-owned deadline. The publish path does not use that retry.

DBOS resumes the tick from the last completed step. Those checkpoints do not make an arbitrary HTTP write exactly-once. A database restore does not undo an external write. This alpha does not automatically detect a different failed executor or take over its work. Restart and operator recovery: [dbos-notes.md](dbos-notes.md).

## What if the outcome is unknown and the tool cannot be queried?

The run stays in `WAITING_RECONCILIATION`. **Reconcile outcome** records what you checked at the destination. It does not send the write and it does not undo it. The harness does not guess, and it does not resend.

If an execution fails while a write is still in flight and the run is then cancelled, **Recover pending receipt** checks that write and leaves the run cancelled.

## How are stale approvals detected?

An approval is for one operation on one goal revision. The command carries `expectedRevision`. The stored argument hash is the canonical JSON payload. The approval expires after five minutes. When the worker claims the write, it checks the current revision, the operation state, the expiry, and the argument hash.

On the local API, a mismatch is HTTP 409:

- `expectedRevision` is not the run's current revision: `Goal changed. Refresh before submitting this command.`
- The operation is not a `PROPOSED` proposal on the current revision: `This proposal is no longer current`.

A revise archives the previous snapshot, clears the active model history, and marks proposals that have not been sent `ABANDONED`. The same `commandId` with the same payload returns the recorded result. A different payload, or an outdated `expectedRevision`, conflicts. The command sequence is in the [README failure walkthrough](../README.md#failure-walkthrough).

## Does a command or an external write run exactly once?

A harness command with the same id and the same payload returns the stored result. That idempotency is the local command API.

An external write is not claimed to run exactly once. When the receipt is missing, the worker looks the operation up or waits. It does not send the write again. The fixture publisher deduplicates on operation id plus argument hash. Another system needs its own idempotency and lookup contract. The worker does not invent one by retrying the POST.

## Is this production-ready?

No. Version 0.1.0-alpha.6 is an experimental alpha for a trusted, single-user, local workbench. The default model is scripted. This is not a production multi-tenant service, a tool sandbox, or a claim that an arbitrary external write runs exactly once.

The API has no accounts. Authentication and tenant isolation are on the [roadmap](roadmap.md), before any hosted version. Also still open: automatic failure detection, cross-host takeover, rolling upgrades, and a published large-scale run. The queue allows eight active workflows. A run waiting for approval or reconciliation releases its slot. That is not a throughput or fairness result. What was actually checked is separated in [validation.md](validation.md). Deployment limits are in [SECURITY.md](../SECURITY.md).

Keep the Compose demo on localhost. The database trusts every connection inside the Compose network.

## What is the license?

[MIT](../LICENSE). Copyright (c) 2026 linkangjun. You can use, copy, modify, and distribute the software under that license. The software is provided as is, without warranty. Contributors retain copyright to their contributions under the same license.

## How do I contribute?

Start with a small, reproducible failure: the input, the timing of the fault, and the invariant that must hold. Use Node.js 22.12 or newer and `npm ci`. Put pure-logic regressions in `tests/` and PostgreSQL or process behavior in `tests/integration/`. Run `npm run verify` and `npm run test:integration`. The steps are in [CONTRIBUTING.md](../CONTRIBUTING.md). Conduct is in [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md).

Use synthetic or public fixtures. Do not include credentials, production prompts, private documents, or raw production incidents. The incident export drops goal text, prompts, reports, and operator notes, and it keeps ids and hashes. Read an export before you share it.

A bug report uses the reproducible-failure issue form. A framework that is not already sketched in `examples/` uses the integration request form: name the framework, the tool-call shape, and the failure you want handled. The [roadmap](roadmap.md) takes framework integrations from actual demand, not from an integration-count target.
