# Failure gallery

These are generic incident patterns for an LLM agent that calls a write tool. They are not reports from named companies, and they are not frequency claims.

Each pattern has a short timeline of what happens when the caller treats a timeout, a crash, or a re-plan as permission to send the write again. Then it names the mechanism already in this repository, and one offline command that was run from a checkout.

The offline examples keep the operation ledger in memory. They do not start Postgres or DBOS, and they do not survive a process exit. The durable path is the Postgres worker. An unknown write is looked up or held for reconciliation. It is not sent again. That is not a claim that an arbitrary external write runs exactly once.

Recipes for the same destinations: [recipes.md](recipes.md). Crash recovery with a real worker `SIGKILL`: [`tests/integration/durable.test.ts`](../tests/integration/durable.test.ts).

## 1. Duplicate refund after a timeout retry

**Without protection**

1. The agent is approved to refund `pay_1001` for 2500 cents.
2. The refund API commits the refund.
3. The HTTP response never returns. The caller times out.
4. The loop treats the timeout as a failed refund and POSTs again, often with a new idempotency key.
5. The payment is refunded twice.

**In this repository.** [`examples/recipe-refund.ts`](../examples/recipe-refund.ts) records the operation `IN_FLIGHT` before the mocked provider call. `withTimeout` in [`src/core.ts`](../src/core.ts) can stop waiting for a reply; it cannot undo a remote write. On resume, `decideWrite` in [`src/policy.ts`](../src/policy.ts) returns `lookup` for an `IN_FLIGHT` operation. `retryRead` wraps that lookup only. The committed refund is recovered by the original operation id, and the POST count stays 1. If the destination has no lookup, `decideWrite` returns `wait_for_reconciliation` with reason `no_lookup`. The durable worker follows the same rule in [`src/engine.ts`](../src/engine.ts): a missing receipt leaves the intent in flight, and a later tick looks the operation up. Recipe text: [recipes.md](recipes.md#2-issue-a-payment-refund).

```sh
npx tsx examples/recipe-refund.ts
```

## 2. Double-sent email when the model re-plans

**Without protection**

1. The model proposes an email for the current goal and the send is approved.
2. The user changes the goal, or the model re-plans a different message, before the tools node runs.
3. The loop still holds the old tool call and the old approval.
4. The old email is sent, then the re-planned email is sent.
5. The recipient gets two messages, and the first one belongs to a goal that is no longer current.

**In this repository.** A `revise` command in [`src/store.ts`](../src/store.ts) increments the goal revision and marks unsent `PROPOSED` and `APPROVED` operations `ABANDONED`. `approveOperation` refuses a proposal whose `expectedRevision` is behind the goal (`stale_revision`) and refuses the previous operation on the new revision (`stale_operation`). [`examples/langgraph-tool-node.ts`](../examples/langgraph-tool-node.ts) defers a write that was planned against revision 1 after the goal moves to revision 2, then waits for a new approval of the re-planned call. The current revision is invoked once. An in-flight write is looked up before the planned revision is judged. That command uses the scripted report write; the same `approveOperation` / `decideWrite` gate is what [`examples/recipe-email.ts`](../examples/recipe-email.ts) puts in front of a send. [`examples/plain-loop.ts`](../examples/plain-loop.ts) shows the same gate: the old receipt is `record_only` after the goal changes, and revision 2 needs its own approval.

```sh
npx tsx examples/langgraph-tool-node.ts
```

## 3. Ticket created twice after a crash mid-step

**Without protection**

1. The agent is approved to open a ticket.
2. The ticket API creates `LAB-17` and stores the operation id.
3. The worker dies, or the response is lost, before the receipt is written on the operation.
4. Recovery sees an unfinished step and creates the ticket again.
5. The project has two tickets for one approval.

**In this repository.** [`examples/recipe-ticket.ts`](../examples/recipe-ticket.ts) marks the operation `IN_FLIGHT`, lets the mocked Linear/Jira-shaped API create the ticket, then times out. Resume calls `decideWrite`, which returns `lookup`. The original ticket is found by `externalId` equal to the operation id, and the create count stays 1. A missing lookup waits for reconciliation. The example leaves the ledger in memory to stand in for a crash. The process-kill regression, with a real worker `SIGKILL` after the fixture publisher commits, is [`tests/integration/durable.test.ts`](../tests/integration/durable.test.ts): the replacement looks the operation up and does not POST again. Recipe text: [recipes.md](recipes.md#3-create-a-github-issue-or-ticket).

```sh
npx tsx examples/recipe-ticket.ts
```

## 4. Stale read, then a conflicting database upsert

**Without protection**

1. The agent reads a row, or assumes the key is empty, and proposes an upsert of `{ orderId, status, totalCents }`.
2. Another writer stores a different payload under the same operation key, or the first insert commits and the connection drops.
3. Recovery retries the write, or treats "the key exists" as success.
4. A blind `DO UPDATE` overwrites the stored row. A lookup that only checks the key confirms the wrong payload.
5. The ledger says the approved write landed. The table holds different values.

**In this repository.** The database recipe in [recipes.md](recipes.md#4-write-a-database-row-with-an-upsert) binds the approval to `canonicalHash` of the row payload and upserts with the operation id as the unique key (`INSERT ... ON CONFLICT DO NOTHING`). Lookup `SELECT`s by that key and confirms only when `canonicalHash(row)` matches `operation.argsHash`. A conflicting existing row becomes `UNKNOWN` and waits. The recipe does not overwrite that row and does not upsert again. [`tests/recipes.test.ts`](../tests/recipes.test.ts) runs the snippet for a new row, a matching existing row, a conflicting existing row, and a missing receipt. `decideWrite` still returns `lookup` for `IN_FLIGHT` and `wait_for_reconciliation` when the outcome stays unknown.

```sh
npx vitest run tests/recipes.test.ts
```

## 5. The tool succeeded, and the ack was lost

**Without protection**

1. The mail API accepts the message and stores `msg_<operation id>`.
2. The caller never sees the receipt: the response is dropped, or the process exits after the commit.
3. The operation still looks unfinished, because no ack was stored.
4. The next attempt sends the same notification again.
5. The recipient has two copies. The first send did succeed.

**In this repository.** [`examples/recipe-email.ts`](../examples/recipe-email.ts) commits the message, then lets `withTimeout` raise `TimeoutError`. The operation stays `IN_FLIGHT`. `decideWrite` returns `lookup`. The original `messageId` is recovered, and the send count stays 1. A later `decideWrite` on the confirmed operation returns `apply_receipt`, so a retry does not send again. In the durable engine, [`src/engine.ts`](../src/engine.ts) records `IN_FLIGHT` before `effects.publish`. A lost reply writes `operation.receipt_missing` with `automaticRedispatch: false`. The next tick looks up that operation through [`src/effects.ts`](../src/effects.ts). A matching receipt confirms it. A missing or unverifiable receipt becomes `UNKNOWN` and parks the run in `WAITING_RECONCILIATION`. The workbench **Lost receipt** scenario is the same fixture path with a running demo. Recipe text: [recipes.md](recipes.md#1-send-an-email-or-notification).

```sh
npx tsx examples/recipe-email.ts
```

## 6. Partial multi-step write

**Without protection**

1. The model returns more than one tool call, or the run needs a read and then a write.
2. The first call finishes. The second call is a write that commits, and the ack is lost.
3. Recovery restarts the whole turn.
4. The finished first call runs again, or the unfinished write is POSTed again.
5. The destination shows a duplicated first effect, a duplicated write, or both, while the run still has no stored receipt for the second call.

**In this repository.** [`src/engine.ts`](../src/engine.ts) executes `run.pending[0]` and shifts that call only after a result is stored. A write is its own operation. The engine builds that id from the run id, the goal revision, and a hash of the call id. `Engine.tick` first resolves any `IN_FLIGHT` operation: it looks the write up, or marks it `UNKNOWN`. A `CONFIRMED` operation reuses the stored receipt (`tool.receipt_reused`) and does not dispatch again. [`src/core.ts`](../src/core.ts) `buildContext` keeps write receipts in the projected history and refuses an unpaired tool result. [`examples/mastra-tool.ts`](../examples/mastra-tool.ts) dispatches the first approved call once; a retry with the same idempotency key looks up that receipt; a later revision is a separate write with its own approval. An unknown or unqueryable outcome is held for review. The demo workbench itself registers one write tool, `publish_report`, after the read tool `inspect_specs`.

```sh
npx tsx examples/mastra-tool.ts
```

## Shared commands

These also ran from the same checkout. `npm run bench:faults` injects a dropped response after commit, a goal change while the proposal is waiting, and a restart during the write. Counts and limits: [benchmark.md](benchmark.md).

```sh
npx tsx examples/plain-loop.ts
npx tsx examples/recipe-email.ts
npm run bench:faults -- --runs 8 --seed 1
```

Start from a checkout with `npm ci`. `npm run examples:smoke` runs every `examples/*.ts` file with no API keys and fails if an example opens a network connection.
