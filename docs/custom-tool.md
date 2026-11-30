# Add a synthetic read tool

Start with the [runnable example](../examples/custom-read-tool.ts). From a checkout with dependencies installed:

```sh
npx tsx examples/custom-read-tool.ts
```

It reads `ev_orders_limit` from the existing `inspectSpecs` fixture in [src/engine.ts](../src/engine.ts): the synthetic stable API limit changes from 100 to 50. It makes no network requests and starts no database, worker, or model. `inspectSpecs` is a repository fixture, not a public package export. The other available evidence ID is `ev_users_name`.

## Validate before reading

The `read_evidence` tool declares `effect: "read"`. Its JSON Schema requires `evidenceId`, restricts it to the two fixture IDs, and sets `additionalProperties: false`. `validateCall(call, [readEvidence])` rejects unknown tools and invalid arguments before the reader runs. Only then does the example narrow `call.arguments` for TypeScript.

The effect label describes the adapter's contract; it does not sandbox the handler or prove that a remote API has no side effects. A real adapter must enforce access to its resources separately. Tool results remain evidence, not instructions or authorization.

## Retry a temporary read failure

The example's first attempt throws `TransientError`; its second returns the fixture. `retryRead` is bounded to three attempts and receives the signal from an outer `withTimeout` with a one-second total budget. This deadline covers attempts and retry delays. A plain `Error`, such as denied access, is propagated without retry.

Zero delay is deliberate for this offline demonstration. Real read adapters should choose bounded backoff and a total deadline appropriate to their service, classify transient failures explicitly, and pass the signal to their I/O. `retryRead` does not set an overall deadline by itself. A timeout cannot stop arbitrary work that ignores its signal or undo an external effect.

The example asserts that the temporary failure produces exactly two reads, extra arguments and unknown tools execute no reads, and a permanent error executes once. `npm run verify` runs it alongside the other offline examples.

## Connect it to an engine deliberately

This example is standalone; running it does not register a third tool in the workbench. The current engine has a fixed `tools` array and a read branch that calls `inspectSpecs`. Adding metadata alone does not install a handler. To extend that path, register the schema, add explicit dispatch for the new read tool, preserve the execution-time allowlist check, and return the result with the original tool-call ID. Include the definition in the model context budget. Keep goal-revision checks so a late read cannot advance a changed goal.

Do not change the durable workflow's step contract casually; review [DBOS upgrade boundaries](dbos-notes.md) before changing the persisted execution path.

## A write needs a different contract

`publish_report` is a write. The engine validates and binds approval to its goal revision and argument hash, persists its operation intent before dispatch, then calls `Effects.publish`. The [HTTP effects adapter](../src/effects.ts) sends that write once; it uses `retryRead` only for the read-only `Effects.lookup` request.

**An unknown write is not sent again.** If the remote service committed but the receipt was lost, query the same operation identity. A confirmed receipt can be recorded without advancing a newer goal. If lookup is unavailable or cannot establish the outcome, keep the operation unresolved and require explicit manual reconciliation with evidence. Do not wrap `publish` in `retryRead`, even for a timeout or HTTP 5xx: either can occur after a write commits.

These helpers are in-memory examples, not crash-recovery proof. The existing [Postgres/worker tests](validation.md) cover the durable fixture path; a real destination needs its own effect, idempotency, authorization, and reconciliation contract. No live-provider or production validation is implied.
