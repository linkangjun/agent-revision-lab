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
