/**
 * Offline payment-refund recipe.
 * Run: npx tsx examples/recipe-refund.ts
 *
 * A mocked refund provider commits, then the caller times out. Recovery looks
 * up the original operation id and does not POST again. The provider is an
 * in-memory map. This file makes no network request and needs no API key.
 *
 * The ledger is in memory and does not survive a crash. The durable path is
 * the Postgres worker. See docs/recipes.md.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, retryRead, TimeoutError, withTimeout,
  type BoundOperation,
} from '../src/index.js';

type RefundInput = { paymentId: string; amountCents: number; reason: string };
type RefundReceipt = { refundId: string; paymentId: string; amountCents: number };

const now = Date.parse('2026-12-26T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
const input: RefundInput = { paymentId: 'pay_1001', amountCents: 2500, reason: 'duplicate_charge' };
const argsHash = canonicalHash(input);
let posts = 0;
const committed = new Map<string, RefundReceipt>();

const operation: BoundOperation = {
  id: 'refund:pay_1001:r1:call-3',
  revision: 1,
  argsHash,
  state: 'PROPOSED',
  approvedUntil: null,
};

assert.equal(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}).action, 'wait_for_approval');
assert.equal(posts, 0, 'A proposal is not a refund');

assert.deepEqual(approveOperation({ goalRevision: 1, expectedRevision: 1, operation }), { ok: true });
operation.state = 'APPROVED';
operation.approvedUntil = until;
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'dispatch' });

operation.state = 'IN_FLIGHT';
await assert.rejects(
  () => withTimeout(async signal => {
    posts += 1;
    committed.set(operation.id, {
      refundId: `rf_${operation.id}`,
      paymentId: input.paymentId,
      amountCents: input.amountCents,
    });
    // Provider accepted the refund. The receipt never returns before the deadline.
    await new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('refund provider should have timed out')), 200);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
  }, 30),
  (error: unknown) => error instanceof TimeoutError,
);
assert.equal(posts, 1);
assert.equal(operation.state, 'IN_FLIGHT');
assert.equal(committed.get(operation.id)?.refundId, `rf_${operation.id}`);

assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'lookup' });

const receipt = await retryRead(async () => {
  const found = committed.get(operation.id);
  if (!found) throw new Error('refund lookup found no receipt');
  return found;
}, { baseDelayMs: 0, maxDelayMs: 0 });
assert.equal(receipt.refundId, `rf_${operation.id}`);
assert.equal(posts, 1, 'Lookup must not POST the refund again');
operation.state = 'CONFIRMED';
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'apply_receipt' });

const retry = decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
});
assert.equal(retry.action, 'apply_receipt');
assert.equal(posts, 1, 'A confirmed refund is not sent again');

const noLookup: BoundOperation = {
  id: 'refund:pay_1001:r1:call-4',
  revision: 1,
  argsHash,
  state: 'IN_FLIGHT',
  approvedUntil: until,
};
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation: noLookup, argsHash, now, lookupAvailable: false,
}), { action: 'wait_for_reconciliation', reason: 'no_lookup' });
assert.equal(posts, 1, 'No lookup means wait, not a second refund');

console.log('recipe refund: timeout after commit, lookup recovered the original refund, send count stayed 1');
