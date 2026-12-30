/**
 * Offline email/notification recipe.
 * Run: npx tsx examples/recipe-email.ts
 *
 * A mocked mail provider commits, then the caller times out. Recovery looks
 * up the original operation id and does not send again. The provider is an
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

type EmailInput = { to: string; subject: string; body: string };
type EmailReceipt = { messageId: string; to: string; subject: string };

const now = Date.parse('2026-12-26T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
const input: EmailInput = {
  to: 'ops@example.test',
  subject: 'Report ready',
  body: 'The cited report is published.',
};
const argsHash = canonicalHash(input);
let sends = 0;
const committed = new Map<string, EmailReceipt>();

const operation: BoundOperation = {
  id: 'email:run-1:r1:call-9',
  revision: 1,
  argsHash,
  state: 'PROPOSED',
  approvedUntil: null,
};

console.log('recipe email');
console.log(`  operation: ${operation.id}`);

assert.equal(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}).action, 'wait_for_approval');
assert.equal(sends, 0, 'A proposal is not an email');
console.log('  proposed: waiting for approval; send count 0');

assert.deepEqual(approveOperation({ goalRevision: 1, expectedRevision: 1, operation }), { ok: true });
operation.state = 'APPROVED';
operation.approvedUntil = until;
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'dispatch' });
console.log('  approved: dispatch once');

operation.state = 'IN_FLIGHT';
await assert.rejects(
  () => withTimeout(async signal => {
    sends += 1;
    committed.set(operation.id, {
      messageId: `msg_${operation.id}`,
      to: input.to,
      subject: input.subject,
    });
    // Provider accepted the message. The receipt never returns before the deadline.
    await new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('mail provider should have timed out')), 200);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
  }, 30),
  (error: unknown) => error instanceof TimeoutError,
);
assert.equal(sends, 1);
assert.equal(operation.state, 'IN_FLIGHT');
assert.equal(committed.get(operation.id)?.messageId, `msg_${operation.id}`);
console.log(`  timeout: provider stored msg_${operation.id}; response lost`);

assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'lookup' });

const receipt = await retryRead(async () => {
  const found = committed.get(operation.id);
  if (!found) throw new Error('email lookup found no receipt');
  return found;
}, { baseDelayMs: 0, maxDelayMs: 0 });
assert.equal(receipt.messageId, `msg_${operation.id}`);
assert.equal(sends, 1, 'Lookup must not send the email again');
operation.state = 'CONFIRMED';
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'apply_receipt' });
console.log(`  lookup: recovered original message; send count stayed ${sends}`);

const retry = decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
});
assert.equal(retry.action, 'apply_receipt');
assert.equal(sends, 1, 'A confirmed email is not sent again');
console.log('  confirmed retry: apply_receipt; send count stayed 1');

const noLookup: BoundOperation = {
  id: 'email:run-1:r1:call-10',
  revision: 1,
  argsHash,
  state: 'IN_FLIGHT',
  approvedUntil: until,
};
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation: noLookup, argsHash, now, lookupAvailable: false,
}), { action: 'wait_for_reconciliation', reason: 'no_lookup' });
assert.equal(sends, 1, 'No lookup means wait, not a second email');
console.log('  no lookup: wait for human reconciliation; send count stayed 1');

console.log('recipe email: timeout after commit, lookup recovered the original message, send count stayed 1');
