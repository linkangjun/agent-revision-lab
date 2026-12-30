/**
 * Offline ticket-creation recipe, shaped like Linear or Jira.
 * Run: npx tsx examples/recipe-ticket.ts
 *
 * A mocked ticket API commits, then the caller times out. Recovery looks up
 * the original operation id and does not create again. The destination is an
 * in-memory list. This file makes no network request and needs no API key.
 * It does not import a Linear or Jira SDK.
 *
 * The ledger is in memory and does not survive a crash. The durable path is
 * the Postgres worker. See docs/recipes.md.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, retryRead, TimeoutError, withTimeout,
  type BoundOperation,
} from '../src/index.js';

type TicketInput = { project: string; title: string; description: string };
type TicketReceipt = { ticketKey: string; externalId: string; project: string; title: string };

const now = Date.parse('2026-12-26T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
const input: TicketInput = {
  project: 'LAB',
  title: 'Pagination limit dropped',
  description: 'The cited report omitted the last page.',
};
const argsHash = canonicalHash(input);
let creates = 0;
const tickets: TicketReceipt[] = [];

const operation: BoundOperation = {
  id: 'ticket:LAB:r1:call-4',
  revision: 1,
  argsHash,
  state: 'PROPOSED',
  approvedUntil: null,
};

console.log('recipe ticket');
console.log(`  operation: ${operation.id}`);

assert.equal(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}).action, 'wait_for_approval');
assert.equal(creates, 0, 'A proposal is not a ticket');
console.log('  proposed: waiting for approval; create count 0');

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
    creates += 1;
    tickets.push({
      ticketKey: 'LAB-17',
      externalId: operation.id,
      project: input.project,
      title: input.title,
    });
    // Provider created the ticket. The receipt never returns before the deadline.
    await new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('ticket provider should have timed out')), 200);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
  }, 30),
  (error: unknown) => error instanceof TimeoutError,
);
assert.equal(creates, 1);
assert.equal(operation.state, 'IN_FLIGHT');
assert.equal(tickets.find(ticket => ticket.externalId === operation.id)?.ticketKey, 'LAB-17');
console.log(`  timeout: provider stored LAB-17 for ${operation.id}; response lost`);

assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'lookup' });

const receipt = await retryRead(async () => {
  const found = tickets.find(ticket => ticket.externalId === operation.id);
  if (!found) throw new Error('ticket lookup found no receipt');
  return found;
}, { baseDelayMs: 0, maxDelayMs: 0 });
assert.equal(receipt.ticketKey, 'LAB-17');
assert.equal(receipt.externalId, operation.id);
assert.equal(creates, 1, 'Lookup must not create the ticket again');
assert.equal(tickets.length, 1, 'Lookup must not open a duplicate ticket');
operation.state = 'CONFIRMED';
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
}), { action: 'apply_receipt' });
console.log(`  lookup: recovered original ticket ${receipt.ticketKey}; create count stayed ${creates}`);

const retry = decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
});
assert.equal(retry.action, 'apply_receipt');
assert.equal(creates, 1, 'A confirmed ticket is not created again');
console.log('  confirmed retry: apply_receipt; create count stayed 1');

const noLookup: BoundOperation = {
  id: 'ticket:LAB:r1:call-5',
  revision: 1,
  argsHash,
  state: 'IN_FLIGHT',
  approvedUntil: until,
};
assert.deepEqual(decideWrite({
  goalRevision: 1, terminal: false, operation: noLookup, argsHash, now, lookupAvailable: false,
}), { action: 'wait_for_reconciliation', reason: 'no_lookup' });
assert.equal(creates, 1, 'No lookup means wait, not a second ticket');
console.log('  no lookup: wait for human reconciliation; create count stayed 1');

console.log('recipe ticket: timeout after commit, lookup recovered the original ticket, create count stayed 1');
