# When to use Agent Revision Lab

Agent Revision Lab answers one question: after a crash or a retry, is this write still authorized for the goal the user has now, and is the receipt known?

An approval is stored for one operation, one goal revision, and the canonical argument hash. It expires after five minutes. Revising the goal abandons proposals that have not been sent. A write is recorded as `IN_FLIGHT` before it is sent. If the response is missing, the next tick looks that operation up or waits. A receipt from an older revision stays on the ledger with `staleForCurrentGoal: true` and does not complete the new goal. Commands with the same id and the same payload return the stored result. None of that is a claim that an arbitrary external write runs exactly once.

The durable executor in this repository is [DBOS on Postgres](dbos-notes.md). There is one queue. The in-memory helpers (`approveOperation`, `decideWrite`, `revisionNode`) do not start DBOS and do not survive a process exit. The workbench is a trusted, single-user, local alpha. The default model is scripted. Background: [architecture](architecture.md), [references](references.md).

## Comparison

| | Retry with backoff | LangGraph checkpoint and interrupt | Temporal | DBOS | Idempotency key on the API | Agent Revision Lab |
| --- | --- | --- | --- | --- | --- | --- |
| Resume the agent after the process exits | The loop is gone with the process | A persistent checkpointer restores that thread's graph state. An in-memory saver does not | The workflow resumes from its event history | The workflow resumes from the last completed step | The API can replay a stored response. It does not resume the caller | The worker does, because it is DBOS on Postgres. The exported helpers do not |
| Bind an approval to one goal revision and the exact arguments | Whatever the loop stores before it exits | You store it in graph state. `interrupt()` pauses until you resume | You store it in the workflow | You store it in the workflow. A workflow id dedupes starting that workflow | The key names one request. It does not name a goal revision | Stored on the operation. A revise abandons unsent proposals. The approval expires after five minutes |
| A write whose response was lost | The usual loop sends the call again | Your tool's retry policy | The activity can run again until it reports completion. Idempotency is the called service's job | The step can run again until it completes. A database transaction commits once; an arbitrary HTTP call does not | The same key and the same payload should get the completed request's response, when the server implements the key | Intent is `IN_FLIGHT` first. Recovery looks that id up, or waits. The write is not sent again |
| A receipt that arrives after the goal changed | The retried call still finishes the old request | The resumed node receives the value you put in graph state. Tying it to a goal revision is your code | The workflow receives the activity result. Tying it to a goal revision is your code | The workflow receives the completed step result. Tying it to a goal revision is your code | The API returns the stored result for that key. It has no goal revision | Kept on the ledger, flagged `staleForCurrentGoal`. It does not complete the new goal |
| Where you look | Your logs | Graph state, including the `__interrupt__` payload | [Temporal UI](https://docs.temporal.io/web-ui) shows workflow history | Workflow status in the DBOS system database. This repo adds a workbench on that executor | The HTTP response | Local workbench: revision, timeline, arguments, context estimate |

The sections below say what each column is for. This table is a summary of public behavior, not a benchmark. The only counted run in this repository is the local script in [benchmark.md](benchmark.md), and that page states it is not a measurement of LangGraph, Temporal, or DBOS.

## Retry and backoff around a tool call

**What it solves.** A call failed in a way that is safe to repeat: a timeout, a connection reset, an HTTP 429 or 500, on an operation whose second attempt has the same effect as the first. This repository does that for reads. `retryRead` retries a `TransientError`, three times by default, with backoff, and the caller owns the deadline. Report lookup uses it for transport failures, 429, and 5xx. The read path stops at the deadline.

**What it leaves open.** A write whose response was lost may already have committed. Sending it again under a new attempt id is a second effect, unless the destination dedupes. Backoff also has no record of which goal revision the attempt belonged to. When the process exits, an in-memory loop has nothing to resume.

The publish path in this repo does not retry the POST. The comment on that call is the contract: an unconfirmed write is looked up, not sent again. A lookup that fails or finds nothing moves the operation to `UNKNOWN` and the run to `WAITING_RECONCILIATION`. **Reconcile outcome** records what a person checked. It does not send or undo the write.

**Better fit for this repo.** The tool has a side effect, the response might be lost after commit, and the goal can change before the receipt is known. The destination can be queried by the original operation id, or a person can check it.

**Worse fit.** The call is a read, or the destination already treats a repeated identical request as the same effect, and the goal will not change while the call is in flight. Use a bounded retry. This repo's own read path is that retry.

### A local count of resending

`npm run bench:faults -- --runs 200 --seed 1` is an in-process scripted run. Postgres, DBOS, and a worker process stay out of it. One column, implemented only in that script, POSTs again under a new attempt id (`<operation id>:retry`) and still sends the original proposal after the goal changes. On the run recorded in [benchmark.md](benchmark.md) (2026-12-12, Node.js v22.24.0, seed 1):

| Strategy in that script | Duplicate committed writes | Writes under a stale approval | Runs waiting for manual resolution |
| --- | ---: | ---: | ---: |
| New POST on an uncertain outcome; original proposal kept after a revision | 98 | 144 | 0 |
| Lookup of the in-flight id; approval bound to the goal revision | 0 | 0 | 65 |

The 98 duplicates are the dropped responses plus the restarts after the row was inserted. The 65 waiting runs are restarts before the publisher inserted a row: lookup found nothing, and the trial did not POST again. A second run printed the same counts. Wall-clock times differ by machine; the page records 193 ms and 243 ms for that first run.

Those numbers compare two strategies inside the script. The publisher dedupes a repeated POST of the same operation id, so the duplicate count is the new attempt id. They are not a result for LangGraph, Temporal, DBOS, or an arbitrary HTTP API.

## LangGraph checkpoints and interrupts

Official guides used here: [persistence / durable execution](https://docs.langchain.com/oss/javascript/langgraph/durable-execution) and [interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts). Python guides for the same topics are linked from [references.md](references.md).

**What it solves.** A checkpointer saves the thread's graph state so a later invoke can continue that thread, including after a failure, and so a person can take part in the run. The docs name `PostgresSaver` and `SqliteSaver` as savers that outlive the process, and `MemorySaver` as RAM that does not. `interrupt()` pauses inside a node and surfaces a payload to the caller. Resuming with `Command` supplies the return value of that `interrupt()` call. That is the right shape for "ask a person, then continue the graph."

**What it leaves open.** The checkpoint stores the state you put in the graph. It does not define a goal revision, an argument hash, or a rule that a late tool result is stale for a new goal. On resume, the node starts again from the beginning, so code before `interrupt()` runs again. A write placed before the interrupt is exposed to that second pass. Binding the approval to the current goal, and looking up a write that might already have landed, is still code in the node.

**Better fit for this repo.** The graph already runs, and the missing piece is that decision. `examples/langgraph-node.ts` registers `revisionNode` on a graph-shaped `addNode`. `examples/langgraph-tool-node.ts` puts the same approval check inside a `ToolNode` shape. Those files mirror the shape. They do not install `@langchain/langgraph`, they do not start a checkpointer, and they do not survive a crash. The crash-safe path is the Postgres worker in this repository, which is a separate executor from a LangGraph checkpointer.

**Worse fit.** You need the graph: branches, cycles, time travel, subgraphs, a checkpointer you choose. This repository is one agent loop with an operation ledger and a local workbench. It is not a graph runtime. Adopting the worker next to an existing checkpointer is a second durable backend. This repo runs one, DBOS on Postgres, and does not ship a LangGraph checkpointer.

## Durable execution engines

### Temporal

Official page used here: [Activity definition — Idempotency](https://docs.temporal.io/activity-definition#idempotency). The [AI cookbook](https://docs.temporal.io/ai-cookbook) is listed in [references.md](references.md); this page does not restate it.

**What it solves.** A workflow records progress in event history and continues after a worker crash. Activity retries, including the backoff, are tracked by the service. Temporal recommends that activities be idempotent. A completed activity is not run again on replay. An activity that never reports completion is retried, so the function can execute more than once, including the case where the work finished and the worker died before telling the service. With a retry policy, Temporal's guarantee is that the activity is observed as completed once, while parts of it may have run more than once. The docs say to put idempotency keys on the request to the downstream service. The service enforces the key. The activity does not.

**What it leaves open.** Workflow history does not know that the user changed the goal, that an approval was for the previous revision, or that a recovered receipt must not count as success for the new goal. You encode that. This repository has no Temporal adapter.

**Better fit for this repo.** The workflow engine is already chosen, and the open question is the revision ledger: abandon the unsent proposal, look up the in-flight id, keep a stale receipt out of the new goal. You can call `approveOperation` and `decideWrite` from an activity or from the code that decides whether to schedule one. Those functions do not persist. Putting this repo's DBOS worker beside a Temporal worker is two durable backends. This project does not do that.

**Worse fit.** You need Temporal's workflow model: activities on their own retry and timeout policy, signals, several services, workers in more than one language. Use Temporal, make the activities idempotent, and let the destination enforce the key. This alpha is a local single-user workbench on DBOS.

### DBOS

Official page used here: [DBOS workflows](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial), including Workflow IDs and the workflow guarantees. This repo's pin and recovery procedure: [dbos-notes.md](dbos-notes.md).

**What it solves.** A workflow interrupted by a crash resumes from the last completed step. Steps are tried at least once and are not re-executed after they complete. Transactions commit exactly once. A caller-chosen workflow id is an idempotency key for starting that workflow: the same id returns the existing execution. Queues, durable sleep, and (in the Enterprise package) suspending a long wait are DBOS features. This alpha uses the public TypeScript SDK 5.4.0 and does not require the Enterprise suspend feature.

**What it leaves open.** "A step is not re-executed after it completes" means the step function returned or threw into the workflow. A step that sent HTTP and then crashed before returning can run again. DBOS does not, by itself, record that the user's goal revision moved. This repo's own notes say the checkpoints do not guarantee exactly-once effects at an arbitrary HTTP service. A database restore does not undo an external write.

**Better fit for this repo.** DBOS is already the executor you want, and the application problem is the ledger on top: `IN_FLIGHT` before the POST, lookup or manual reconciliation on the next tick, approval bound to the revision and the argument hash, stale receipts kept out of the new goal, and the local workbench that shows that trail. That policy lives in this repository. DBOS is what resumes the tick.

**Worse fit.** The program is a durable workflow and the authorization question above is not the problem. Call DBOS directly. Also stay with DBOS alone when you need a guarantee this alpha does not have: automatic detection of another executor's failure, cross-host takeover, rolling upgrades, or a published large-scale run. The queue limit here is eight active workflows. Waiting runs release their slot. That is not a throughput or fairness result. See the [roadmap](roadmap.md).

## Idempotency keys on the API

Official source used here: the IETF HTTPAPI working group's Internet-Draft, [The Idempotency-Key HTTP Header Field](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header). It is a work in progress, not an RFC. Servers differ in whether they implement it.

**What it solves.** The client sends a unique key with a `POST` or `PATCH`. The resource recognizes a retry of that same request. The draft says a key must not be reused with a different payload. For a retry after the original request completed, the resource should respond consistently with that completed request. A different key is a different request, even when the body matches. Temporal's activity page describes the same arrangement: the downstream service stores the key and ignores the duplicate.

**What it leaves open.** The key dedupes one payload at one resource. It does not record which goal the caller was pursuing, and it does not abandon an unsent proposal when that goal changes. A client that mints a new key per attempt (`operation-id:retry`) asks for a second effect. The draft also says a general client cannot assume an unknown server honors the header. A key without a lookup still leaves the caller unsure if the first request is in progress, finished, or lost, until the server's duplicate rule answers.

This repo's harness commands are idempotent at the command layer: the same `commandId` and the same payload return the recorded result; a changed payload or an outdated `expectedRevision` conflicts. That is the local API. It is not the external tool. The fixture publisher dedupes on operation id plus argument hash. An external system needs its own idempotency and lookup contract. The worker will not invent one by sending the write again.

**Better fit for this repo.** The destination can dedupe or can be looked up, and you still need the authorization decision: the goal changed, the approval was for the previous revision, or the receipt is known but stale for the new goal. The key answers "was this HTTP request already accepted?" The ledger answers "is this the write we are still allowed to treat as success?"

**Worse fit.** The API already stores the key and returns the completed response, the payload is stable, and you are willing to retry that same request. You do not need a revision ledger, a workbench, or Postgres. Use the key. If the destination has no key and no lookup, this repo will not complete the write for you. The run waits.

## When not to use Agent Revision Lab

- The only requirement is to resume a graph, a workflow, or a step after a crash. Use the checkpointer or the durable engine. This repo is the policy on top of one engine, DBOS, plus a local workbench.
- The call is a read, or a write the destination already dedupes, and the goal will not change while it is in flight. Bounded retry, or the API's idempotency key, is the whole problem. This repo already retries reads that way and does not retry writes.
- You need a general agent framework: a graph you compose, many tools, model routing, production hosting. The alpha runs one scripted loop against a synthetic report tool. Framework-shaped examples are in-memory stand-ins and do not install those SDKs. See [examples/README.md](../examples/README.md).
- You already run Temporal, or another durable engine, and you do not want a second Postgres/DBOS queue. There is no Temporal integration here. The in-memory helpers can sit in the caller's process; they are not a second executor, and they are not crash-safe.
- You need accounts, tenant isolation, automatic failover, rolling upgrades, or a measured capacity result. Those are open on the [roadmap](roadmap.md). Validation limits are listed in [validation.md](validation.md). No live-model run is claimed.
- The destination has neither a lookup nor its own idempotency contract, and the write must finish with no person in the loop. This repo leaves the operation `UNKNOWN` and waits. Changing the goal does not retract a request that was already sent.
- You cannot run Postgres and you need crash recovery. `npm run demo` starts a temporary database. The recorded page at `docs/try` replays a saved session; it does not run a model or write a report.

Use the workbench when you want to see the failure: revise the goal, reject the old approval, lose a receipt, and either look it up once or record a manual resolution. The three demo scenarios and the `SIGKILL` regression in `tests/integration/durable.test.ts` are that demonstration.
