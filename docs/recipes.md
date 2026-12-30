# Write-tool recipes

Use these recipes when a tool has a side effect and the response can disappear after the destination has already accepted the request. Each recipe names the failure, the stable operation key, the reconciliation read, and a short snippet that calls only the public helpers.

The snippets import from a repository checkout. The npm package is not published yet. After publish, import the same names from `agent-revision-lab`. Destinations below are in-memory maps. They do not open a network connection and they do not need an API key.

These helpers stay in memory. They do not start DBOS and they do not survive a crash. A real host must persist the operation, including `IN_FLIGHT`, before the destination is called. The durable path is the Postgres worker in this repository. An unknown write is looked up or held for reconciliation. It is not sent again. That is not a claim that an arbitrary external write runs exactly once.

Start from a checkout with dependencies installed. Three recipes are also runnable programs: [`examples/recipe-email.ts`](../examples/recipe-email.ts), [`examples/recipe-refund.ts`](../examples/recipe-refund.ts), and [`examples/recipe-ticket.ts`](../examples/recipe-ticket.ts). `npm run examples:smoke` runs them with the other offline examples. `npm run examples:recipe-email`, `npm run examples:recipe-refund`, and `npm run examples:recipe-ticket` run one recipe at a time.

## Shared gate

Every write uses the same host sequence:

1. Validate the arguments. Hash them with `canonicalHash`.
2. Persist a `BoundOperation` whose `id` is the stable operation key. Leave it `PROPOSED`.
3. `approveOperation` only checks that the proposal is still eligible. After the user approves, the host records `APPROVED`, `approvedUntil`, and `argsHash`.
4. On resume, call `decideWrite` with the stored operation. Do not call `approveOperation` again: that check would block both dispatch and receipt lookup.
5. `dispatch`: persist `IN_FLIGHT`, then call the destination once with the same operation key.
6. `lookup`: run the reconciliation read for that key. A found receipt is stored. A missing receipt becomes `UNKNOWN` and waits. Do not POST again.
7. `wait_for_reconciliation`: a person records what they verified at the destination. That record does not send or undo the write.

`retryRead` is only for the lookup read. Do not wrap the write in `retryRead`, even for a timeout or HTTP 5xx: either can occur after the destination commits. `withTimeout` can stop waiting for a reply. It cannot undo a remote write.

A confirmed receipt from an older goal revision is `record_only`. It stays on the ledger and does not complete the new goal.

## 1. Send an email or notification

**Failure mode.** The mail API accepts the message and the client times out before the receipt returns. Sending again delivers a second copy.

**Stable key.** Persist one operation id before dispatch, for example `email:${runId}:r${revision}:${callId}`. Reuse that id on every retry. Bind the approval to `canonicalHash({ to, subject, body })`. If the provider accepts an idempotency header, send the operation id there. Also store the id in a header or `Message-ID` the provider will echo, so lookup does not depend on subject text.

**Reconciliation read.** GET the provider's message by that idempotency key or `Message-ID`. If the provider has no lookup, set `lookupAvailable: false` and wait. Check the sent folder or the provider dashboard, then record the outcome. A timeout is not evidence that the message was not sent. Run the full offline program with `npx tsx examples/recipe-email.ts` or `npm run examples:recipe-email`.

```ts
import { approveOperation, canonicalHash, decideWrite, type BoundOperation } from './src/index.js';

const now = Date.parse('2026-12-26T00:00:00.000Z');
const args = { to: 'ops@example.test', subject: 'Report ready', body: 'The cited report is published.' };
const argsHash = canonicalHash(args);
const sent = new Map<string, { messageId: string }>();
const operation: BoundOperation = {
  id: 'email:run-1:r1:call-9', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

if (!approveOperation({ goalRevision: 1, expectedRevision: 1, operation }).ok) throw new Error('not eligible');
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

const first = decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true });
if (first.action === 'dispatch') {
  operation.state = 'IN_FLIGHT'; // persist before the provider call
  sent.set(operation.id, { messageId: `msg_${operation.id}` }); // provider accepted
  // The HTTP response timed out. Leave the operation IN_FLIGHT.
}

const resume = decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true });
if (resume.action !== 'lookup') throw new Error('resume must look up, not send again');
const receipt = sent.get(operation.id); // GET by operation id / Message-ID
if (!receipt) operation.state = 'UNKNOWN';
else operation.state = 'CONFIRMED';
```

## 2. Issue a payment refund

**Failure mode.** The refund API commits the refund and drops the HTTP response. A second POST with a new key refunds twice.

**Stable key.** Persist `refund:${paymentId}:r${revision}:${callId}` before dispatch. Send that value as the provider idempotency key. Bind the approval to `canonicalHash({ paymentId, amountCents, reason })`. Do not mint a new key because the previous attempt timed out. A later, separate refund of the same payment is a new operation id and a new approval.

**Reconciliation read.** GET the refund by the idempotency key, or list refunds for `paymentId` and match the stored operation id in metadata. If the provider cannot be queried, wait for reconciliation against the payment ledger. Run the full offline program with `npx tsx examples/recipe-refund.ts` or `npm run examples:recipe-refund`.

```ts
import { approveOperation, canonicalHash, decideWrite, type BoundOperation } from './src/index.js';

const now = Date.parse('2026-12-26T00:00:00.000Z');
const args = { paymentId: 'pay_1001', amountCents: 2500, reason: 'duplicate_charge' };
const argsHash = canonicalHash(args);
const refunds = new Map<string, { refundId: string }>();
let posts = 0;
const operation: BoundOperation = {
  id: 'refund:pay_1001:r1:call-3', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

if (!approveOperation({ goalRevision: 1, expectedRevision: 1, operation }).ok) throw new Error('not eligible');
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action === 'dispatch') {
  operation.state = 'IN_FLIGHT';
  posts += 1;
  refunds.set(operation.id, { refundId: `rf_${operation.id}` }); // provider committed
  // Response lost after commit.
}

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action !== 'lookup') {
  throw new Error('lost refund receipt must be looked up');
}
const receipt = refunds.get(operation.id); // GET /refunds?idempotency_key=...
if (!receipt) throw new Error('expected the committed refund');
if (posts !== 1) throw new Error('lookup must not POST again');
operation.state = 'CONFIRMED';
```

## 3. Create a GitHub issue or ticket

**Failure mode.** GitHub creates the issue and the client times out. Issue create has no native idempotency key, so a second POST opens a duplicate ticket.

**Stable key.** Persist `issue:${owner}/${repo}:r${revision}:${callId}` before dispatch. Put a unique marker derived from that id in the issue body or in a dedicated label, for example `arl-op-issue-acme-lab-r1-call-4`. Bind the approval to `canonicalHash({ owner, repo, title, body })`. Search uses the marker, not the title: two issues can share a title.

**Reconciliation read.** Search issues in that repository for the unique marker or label. GitHub search is eventually consistent, so a miss is not proof the issue was not created. Search again, or wait and inspect the repository, before recording `not_applied`. Do not POST again because the first search returned empty. The same pattern applies to Linear, Jira, and other ticket systems that can store an external id and later query by that id. Run the full offline Linear/Jira-shaped program with `npx tsx examples/recipe-ticket.ts` or `npm run examples:recipe-ticket`.

```ts
import { approveOperation, canonicalHash, decideWrite, type BoundOperation } from './src/index.js';

const now = Date.parse('2026-12-26T00:00:00.000Z');
const marker = 'arl-op-issue-acme-lab-r1-call-4';
const args = { owner: 'acme', repo: 'lab', title: 'Pagination limit dropped', body: `See ${marker}.` };
const argsHash = canonicalHash(args);
const issues: Array<{ number: number; body: string }> = [];
const operation: BoundOperation = {
  id: 'issue:acme/lab:r1:call-4', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

if (!approveOperation({ goalRevision: 1, expectedRevision: 1, operation }).ok) throw new Error('not eligible');
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action === 'dispatch') {
  operation.state = 'IN_FLIGHT';
  issues.push({ number: 17, body: args.body }); // GitHub created the issue
  // Response timed out.
}

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action !== 'lookup') {
  throw new Error('lost issue receipt must be looked up');
}
const found = issues.find(issue => issue.body.includes(marker)); // search by marker, not title
if (!found) operation.state = 'UNKNOWN'; // empty search is not permission to create again
else operation.state = 'CONFIRMED';
```

## 4. Write a database row with an upsert

**Failure mode.** `INSERT` commits and the connection drops before the client sees the row. Retrying a plain insert hits a unique-constraint error, or inserts a second row when the table has no unique key.

**Stable key.** Use a unique business key that is stored with the row, for example `order:${orderId}:r${revision}` as the primary key or as a unique `operation_id` column. Bind the approval to `canonicalHash` of the row payload. The upsert is `INSERT ... ON CONFLICT (operation_id) DO NOTHING` or `DO UPDATE` with that same key. The key is assigned by the host before dispatch and reused on recovery.

**Reconciliation read.** `SELECT` the row by that unique key. Confirm only when the returned approved payload matches `operation.argsHash`; finding the key alone is insufficient. `ON CONFLICT DO NOTHING` may have kept a different payload already stored under that key. A mismatch becomes `UNKNOWN` and waits for manual reconciliation without overwriting the row. Select and validate the approved fields before hashing; omit database-generated fields such as timestamps. A missing row means the insert is not visible yet, or it did not land. Keep the operation unresolved until that read succeeds or a person checks the table. `retryRead` may wrap the `SELECT`. It must not wrap the upsert.

```ts
import { approveOperation, canonicalHash, decideWrite, retryRead, type BoundOperation } from './src/index.js';

const now = Date.parse('2026-12-26T00:00:00.000Z');
const args = { orderId: 'ord_88', status: 'paid', totalCents: 4200 };
const argsHash = canonicalHash(args);
const rows = new Map<string, typeof args>();
const operation: BoundOperation = {
  id: 'order:ord_88:r1', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

if (!approveOperation({ goalRevision: 1, expectedRevision: 1, operation }).ok) throw new Error('not eligible');
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action === 'dispatch') {
  operation.state = 'IN_FLIGHT';
  if (!rows.has(operation.id)) rows.set(operation.id, args); // INSERT ... ON CONFLICT DO NOTHING
  // Connection dropped after commit.
}

if (decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action !== 'lookup') {
  throw new Error('lost upsert receipt must be looked up');
}
const row = await retryRead(async () => rows.get(operation.id) ?? null, { baseDelayMs: 0, maxDelayMs: 0 });
if (!row || canonicalHash(row) !== operation.argsHash) operation.state = 'UNKNOWN';
else operation.state = 'CONFIRMED';
```

## What these recipes do not do

They do not start Postgres, DBOS, a mail provider, a payment API, GitHub, or a database server. They do not retry a write. They do not treat a missing lookup as permission to send again. Crash recovery for the fixture report publisher remains [`tests/integration/durable.test.ts`](../tests/integration/durable.test.ts). Adapting the workbench engine to another destination still needs an effect plus a lookup or a manual reconciliation contract; see [custom-tool.md](custom-tool.md) and [architecture.md](architecture.md).
