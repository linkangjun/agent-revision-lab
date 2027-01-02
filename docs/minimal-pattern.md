# Minimal pattern

This page is the copy-paste version of the two rules in this repository. It is for a reader who will not install the workbench, Postgres, or DBOS.

1. An approval is bound to one goal revision and the canonical argument hash of that write. If the goal revision changed, the old approval is invalid. Abandon it. Do not dispatch.
2. Before calling the destination, persist the operation as `IN_FLIGHT` with a stable operation key. On resume, if a write was `IN_FLIGHT` and no receipt exists, look the write up by that key. Do not send it again. If lookup is unavailable or finds nothing, mark `UNKNOWN` and wait for a person to reconcile.

The runnable file is [`examples/minimal-pattern.ts`](../examples/minimal-pattern.ts). It has no imports from `src/` and no npm dependencies. From a checkout with Node.js 22.12 or newer:

```sh
npx tsx examples/minimal-pattern.ts
```

`tsx` is a development dependency of this repository. The example itself uses only TypeScript and the Node.js process. It opens no network connection and needs no API key. `npm run examples:smoke` runs it with the other offline examples.

The printed timeline covers three cases:

- A stale approval is rejected after a goal revision, and the destination send count stays 0.
- The destination commits and drops the response. Resume looks the operation key up and recovers the receipt. The send count stays 1.
- Lookup is unavailable. The operation is marked `UNKNOWN` and the run waits for reconciliation. The write is not sent again.

The process exits non-zero if a duplicate send happens.

## What this file is not

The ledger and the destination are in-memory maps. They do not survive a process exit. A real host must durably persist `IN_FLIGHT` before dispatch. This example does not start Postgres or DBOS.

Looking up a missing receipt, or waiting when lookup is unavailable, is not a claim that an arbitrary external write runs exactly once. The destination in this file stores the operation key so a second send of the same key can be detected. An arbitrary remote API may not offer that lookup, and it may not dedupe retries.

The hash in the example is sorted-key JSON. The library hashes canonical JSON with SHA-256 in `canonicalHash`.

When lookup is unavailable, this short file marks the operation `UNKNOWN`. In the library, `decideWrite` leaves an `IN_FLIGHT` write in place and returns `wait_for_reconciliation` with reason `no_lookup`. A lookup that ran and found nothing is what becomes `UNKNOWN`. Both paths wait. Neither path sends the write again.

## Full library pieces

The durable path is still this repository's Postgres worker.

- [`approveOperation`](../src/policy.ts) checks that a current `PROPOSED` operation is still eligible. After the user approves, the host records `APPROVED`, `approvedUntil`, and `argsHash`.
- [`decideWrite`](../src/policy.ts) returns the next action for a stored operation. It does not persist state and it does not call the tool. The host marks `IN_FLIGHT` before dispatch.
- The Postgres worker in [`src/worker.ts`](../src/worker.ts) and [`src/engine.ts`](../src/engine.ts) records intent, looks up a missing receipt, and waits for reconciliation. The process-kill regression is [`tests/integration/durable.test.ts`](../tests/integration/durable.test.ts).

Write-tool recipes for email, refunds, tickets, and database upserts: [recipes.md](recipes.md). The same failures as short incident patterns: [failure-gallery.md](failure-gallery.md). The in-memory helpers that the other examples import: [README.md](../README.md#use-the-decision-helpers).

## Code

```ts
/**
 * Dependency-free minimal pattern. Run: npx tsx examples/minimal-pattern.ts
 * In-memory only. A real host must persist IN_FLIGHT before dispatch.
 * This is not exactly-once for an arbitrary external write.
 */
type State = 'PROPOSED' | 'APPROVED' | 'ABANDONED' | 'IN_FLIGHT' | 'UNKNOWN' | 'CONFIRMED';
type Op = { key: string; revision: number; argsHash: string; state: State };
type Args = Record<string, string | number>;

const hash = (args: Args) => JSON.stringify(Object.keys(args).sort().map(key => [key, args[key]]));
const die = (message: string): never => { console.error(message); process.exit(1); };

const ledger = { revision: 1, ops: new Map<string, Op>() };
const dest = {
  sends: 0, dropNext: false, lookupAvailable: true,
  receipts: new Map<string, { key: string; argsHash: string }>(),
  send(key: string, argsHash: string) {
    this.sends += 1;
    if (this.receipts.has(key)) die(`duplicate send of ${key}`);
    this.receipts.set(key, { key, argsHash }); // commit succeeded
    return this.dropNext ? null : this.receipts.get(key)!; // null: response lost
  },
  lookup(key: string) {
    if (!this.lookupAvailable) return { unavailable: true as const };
    return { unavailable: false as const, receipt: this.receipts.get(key) };
  },
};

function propose(key: string, args: Args): Op {
  const op: Op = { key, revision: ledger.revision, argsHash: hash(args), state: 'PROPOSED' };
  ledger.ops.set(key, op);
  return op;
}
function approve(op: Op, expectedRevision: number, args: Args): boolean {
  if (expectedRevision !== ledger.revision || op.revision !== ledger.revision) return false;
  if (op.state !== 'PROPOSED' || op.argsHash !== hash(args)) return false;
  op.state = 'APPROVED';
  return true;
}
function revise() {
  ledger.revision += 1;
  for (const op of ledger.ops.values()) {
    if (op.state === 'PROPOSED' || op.state === 'APPROVED') op.state = 'ABANDONED';
  }
}
function resume(op: Op, args: Args): string {
  if (op.state === 'IN_FLIGHT') {
    const found = dest.lookup(op.key);
    if (found.unavailable || !found.receipt) { op.state = 'UNKNOWN'; return 'wait_for_reconciliation'; }
    op.state = 'CONFIRMED';
    return 'lookup';
  }
  if (op.state === 'UNKNOWN') return 'wait_for_reconciliation';
  if (op.state === 'ABANDONED' || op.revision !== ledger.revision) return 'abandoned';
  if (op.state !== 'APPROVED' || op.argsHash !== hash(args)) return 'reject';
  op.state = 'IN_FLIGHT'; // persist before the destination is called
  const receipt = dest.send(op.key, op.argsHash);
  if (!receipt) return 'response_lost';
  op.state = 'CONFIRMED';
  return 'confirmed';
}

const args = { title: 'Compatibility report' };
const stale = propose('report:r1', args);
if (!approve(stale, 1, args)) die('current approval should succeed');
revise();
if (approve(stale, 1, args) || resume(stale, args) !== 'abandoned') die('stale approval must not dispatch');
console.log(`(a) goal revised to ${ledger.revision}; ${stale.key} abandoned; stale approval rejected; sends=${dest.sends}`);

const lost = propose('report:r2:lost', args);
if (!approve(lost, ledger.revision, args)) die('revision 2 approval should succeed');
dest.dropNext = true;
console.log(`(b) ${resume(lost, args)}; ${lost.key} committed, response lost; state=${lost.state}; sends=${dest.sends}`);
dest.dropNext = false;
console.log(`(b) resume ${resume(lost, args)}; recovered receipt; state=${lost.state}; sends=${dest.sends}`);
if (lost.state !== 'CONFIRMED' || dest.sends !== 1) die('lost receipt must recover with one send');

const unknown = propose('report:r2:unknown', args);
if (!approve(unknown, ledger.revision, args)) die('second current approval should succeed');
dest.dropNext = true;
resume(unknown, args);
dest.dropNext = false;
dest.lookupAvailable = false;
const sendsBefore = dest.sends;
console.log(`(c) resume ${resume(unknown, args)}; lookup unavailable; state=${unknown.state}; sends=${dest.sends}`);
if (unknown.state !== 'UNKNOWN' || dest.sends !== sendsBefore || dest.sends !== 2) die('unavailable lookup must wait');
console.log('minimal pattern: stale approval rejected; lost receipt recovered by lookup; unavailable lookup waits');
```

## 中文说明

[minimal-pattern.md](minimal-pattern.md) 把本仓库的两条规则写成一份不导入 `src/`、也不依赖 npm 包的 TypeScript。批准绑定一个目标版本和参数的规范化哈希；目标版本变了，旧批准作废，不能派发。调用目的端之前，先把操作记为 `IN_FLIGHT`，并带上稳定的操作键。恢复时如果回执缺失，按这个键查询，不重发。查询不可用或查不到时，标成 `UNKNOWN`，等待人工对账。

在仓库运行 `npx tsx examples/minimal-pattern.ts`。账本和目的端都在内存里，进程退出后不会保留。真实宿主必须在派发前把 `IN_FLIGHT` 持久化。这不是任意外部写入恰好执行一次的保证。完整辅助函数是 `approveOperation` 和 `decideWrite`；持久路径是本仓库的 Postgres Worker。写工具配方见 [recipes.md](recipes.md)，事故模式见 [failure-gallery.md](failure-gallery.md)。
