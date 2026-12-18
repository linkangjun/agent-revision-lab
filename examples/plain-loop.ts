/**
 * In-memory revision loop.
 * Run: npx tsx examples/plain-loop.ts
 * Package import after publish: import { approveOperation, decideWrite } from 'agent-revision-lab'
 *
 * This process does not persist and does not kill a worker. The Postgres crash
 * regression lives in tests/integration/durable.test.ts.
 */
import assert from 'node:assert/strict';
import { approveOperation, decideWrite, type BoundOperation } from '../src/index.js';

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
const oldWrite: BoundOperation = {
  id: 'report:r1', revision: 1, argsHash: 'args-v1', state: 'PROPOSED', approvedUntil: null,
};

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: oldWrite }), { ok: true });
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: oldWrite, argsHash: oldWrite.argsHash, now, lookupAvailable: true,
}).action, 'wait_for_approval', 'Eligibility alone must not authorize a write');

// Simulate the host recording the user's explicit approval for this proposal.
oldWrite.state = 'APPROVED';
oldWrite.approvedUntil = until;
assert.deepEqual(decideWrite({
  goalRevision, terminal: false, operation: oldWrite, argsHash: oldWrite.argsHash, now, lookupAvailable: true,
}), { action: 'dispatch' });

// The response never came back. The intent stays in flight. The goal then changes.
oldWrite.state = 'IN_FLIGHT';
goalRevision = 2;
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: oldWrite }), {
  ok: false, reason: 'stale_revision',
});
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: oldWrite, argsHash: oldWrite.argsHash, now, lookupAvailable: true,
}).action, 'lookup');

// Lookup finds the receipt. It is kept, and it does not finish revision 2.
oldWrite.state = 'CONFIRMED';
assert.deepEqual(decideWrite({
  goalRevision, terminal: false, operation: oldWrite, argsHash: oldWrite.argsHash, now, lookupAvailable: true,
}), { action: 'record_only' });

const newWrite: BoundOperation = {
  id: 'report:r2', revision: 2, argsHash: 'args-v2', state: 'PROPOSED', approvedUntil: null,
};
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: oldWrite }), {
  ok: false, reason: 'stale_operation',
});
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: newWrite }), { ok: true });

console.log('plain loop: stale approval rejected, old receipt recorded, new revision needs its own approval');
