# Fault-injection benchmark

This command counts what happens when the scripted report run hits a dropped response, a goal change, or a restart during the write. The publisher is in-process. It stores one row per operation id, the same contract as `POST /internal/reports` in `src/server.ts`. Lookup follows `GET /internal/reports/:id`. The project column calls `approveOperation` and `decideWrite` from `src/policy.ts`, and the scripted model from `src/models.ts`. An in-flight operation with no stored receipt is handled by the lookup branch in `Engine.tick` (`src/engine.ts`).

The sample below is one real run. A promotion post can cite that table together with the limits at the bottom of this page.

## How to run

Node.js 22.12 or newer, from a checkout with dependencies installed:

```sh
npm run bench:faults
npm run bench:faults -- --runs 200 --seed 1
```

`--runs` defaults to 200 and accepts 1 through 100000. `--seed` defaults to 1 and is the `mulberry32` seed (an integer from 0 through 4294967295). The same seed and the same code produce the same counts. Time is the wall clock of that process.

`npm test` includes `tests/bench-faults.test.ts`. That file checks each fault shape and 24 seeded runs. It does not replace the 200-run command above. `npm run verify` does not run the 200-run command.

## What is injected

Each run draws three values from `mulberry32`. A draw counts when it is below 1/2.

1. The goal changes while the first proposal is still `PROPOSED`.
2. The worker restarts during the write, before a receipt is stored on the operation.
3. If draw 2 restarted the worker, draw 3 means the publisher had already inserted the row. Otherwise draw 3 means the response was dropped after the insert.

The goal text is the pair in the failure walkthrough. Revision 2 asks for pagination, so the scripted model proposes a different report. The benchmark clock is fixed at `2026-11-27T00:00:00.000Z`. Approval expiry is covered by `tests/policy.test.ts`, not by this command.

A restart here leaves the operation `IN_FLIGHT` in memory. It is the decision the worker makes on the next tick. The process-kill regression, with a real `SIGKILL` and outbound HTTP counts, remains `tests/integration/durable.test.ts`.

## Strategies

Both columns use the same fault schedule and the same scripted proposals for revision 1.

**Naive.** Implemented only in `scripts/bench-faults.ts`. After the goal changes, the original proposal is sent. When the outcome is uncertain (dropped response, or restart), the script POSTs again under a new attempt id (`<operation id>:retry`). It does not look the first attempt up.

**Project.** `approveOperation` refuses the previous proposal after the goal changes (`stale_revision`, then `stale_operation`). `decideWrite` rejects the abandoned operation. The scripted model plans the new goal, and that proposal is approved and sent once. Intent is marked `IN_FLIGHT` before the publisher is called. If the receipt is missing, `decideWrite` returns `lookup`. A matching row is applied. A missing row moves the operation to `UNKNOWN`, and `decideWrite` returns `wait_for_reconciliation`. The trial stops there.

The publisher inserts one row per operation id. A second POST of that same id, with the same args hash, does not add a row. A different args hash is rejected. The naive duplicate count is the extra row from the new attempt id.

## Sample

Recorded on 2026-12-12 with Node.js v22.24.0:

```sh
npm run bench:faults -- --runs 200 --seed 1
```

```text
runs: 200
seed: 1
model: scripted
node: v22.24.0
clock: 2026-11-27T00:00:00.000Z (fixed)
layer: in-process approveOperation, decideWrite, scriptedModel, and the demo report row. Postgres, DBOS, and a worker process stay out of this command.
time: sequential trials in this process, after one untimed scripted warm-up. This is not a throughput result.

Write faults, one schedule for both strategies (these four sum to the run count):
  response dropped after commit: 54
  restart after the publisher committed: 44
  restart before the publisher committed: 65
  no write fault: 37
Goal revised while the proposal was waiting: 100

| Strategy | Duplicate committed writes | Writes under a stale approval | Runs waiting for manual resolution | Time |
| --- | ---: | ---: | ---: | ---: |
| Naive: new POST on an uncertain outcome, original proposal kept after a revision | 98 | 144 | 0 | 193 ms |
| Project: lookup of the in-flight id, approval bound to the goal revision | 0 | 0 | 65 | 243 ms |

Committed report rows: naive 298, project 135.
```

A second run of that command on the same Node printed the same counts. Its times were 193 ms and 252 ms.

Reading the counts off this fault mix: the 98 duplicate rows are the 54 dropped responses plus the 44 restarts after commit. The 65 waiting runs are the restarts before the publisher committed. Project committed rows are 200 − 65 = 135. Naive committed rows are 200 + 98 = 298. The 144 stale-approval writes are the revision-1 rows the naive column inserted after the goal had changed, including the extra row when that send was retried.

## What a count means

| Count | Meaning in this command |
| --- | --- |
| Duplicate committed write | An inserted row for a run and revision that already had a row. |
| Write under a stale approval | An inserted row whose operation revision differs from the goal revision at send time. A retried stale send counts once per inserted row. |
| Run waiting for manual resolution | Lookup found no row for the in-flight operation, and `decideWrite` returned `wait_for_reconciliation`. The trial does not POST again. |
| Time | Wall clock for that column's trials, after one untimed scripted warm-up so the token counter is loaded. Trials run one after another in this process. |
| Committed report rows | Inserted rows. Printed so a zero duplicate count can be read next to the rows that did land. |

## Limits

- The publisher, the ledger, and the model are in one process. The report service is the synthetic demo fixture. There is no network and no separate worker.
- The model is the scripted model. This page does not report a live model, a token bill, or a latency target.
- Postgres and DBOS are not started. The helpers under test are the ones the worker calls. They do not, by themselves, survive a crash. Durable execution remains the Postgres worker in this repository.
- The restart is an `IN_FLIGHT` operation plus an optional row already stored. It is not `SIGKILL`, not a second host, and not DBOS recovery.
- The goal change happens while the proposal is `PROPOSED`. A revision that arrives after a write is already in flight, including a recovered receipt flagged `staleForCurrentGoal`, is the situation covered by `tests/integration/durable.test.ts`.
- The naive column is not a mode of the workbench. It exists to show this schedule against a client that resends.
- The demo publisher dedupes a repeated POST of the same operation id. The duplicate count here is the new attempt id. These numbers are not an exactly-once result for an arbitrary external write. A destination without this lookup contract, or without its own idempotency key, needs its own measurement.
- The fault rate is 1/2, the seed is one integer, and the runs are sequential. The time will differ across machines. The counts are the property that this seed and this code fix.
- Nothing in this table is a measurement of LangGraph, Temporal, or DBOS.
