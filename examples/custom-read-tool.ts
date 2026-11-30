/** Offline read-tool example. Run: npx tsx examples/custom-read-tool.ts */
import assert from 'node:assert/strict';
import { retryRead, TransientError, validateCall, withTimeout, type ToolCall, type ToolSpec } from '../src/index.js';
// Repository fixture, not a public package export. Importing it starts no worker or database.
import { inspectSpecs } from '../src/engine.js';

const readEvidence: ToolSpec = {
  name: 'read_evidence',
  description: 'Read one synthetic stable API comparison; beta endpoints are excluded.',
  effect: 'read',
  parameters: {
    type: 'object',
    properties: { evidenceId: { type: 'string', enum: ['ev_users_name', 'ev_orders_limit'] } },
    required: ['evidenceId'],
    additionalProperties: false,
  },
};

let reads = 0;
async function executeRead(call: ToolCall) {
  const validation = validateCall(call, [readEvidence]);
  if (!validation.ok) throw new Error(validation.error);
  // Schema validation is not a TypeScript type guard; narrow only after it succeeds.
  const { evidenceId } = call.arguments as { evidenceId: string };
  return withTimeout(signal => retryRead(async attempt => {
    signal.throwIfAborted();
    reads++;
    if (attempt === 1) throw new TransientError('Synthetic evidence store temporarily busy');
    return inspectSpecs(true).evidence.find(item => item.id === evidenceId)!;
  }, { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, signal }), 1000);
}

const call: ToolCall = { id: 'read-1', name: 'read_evidence', arguments: { evidenceId: 'ev_orders_limit' } };
const evidence = await executeRead(call);
assert.equal(reads, 2);
assert.equal(evidence.id, 'ev_orders_limit');
assert.equal(evidence.before, 100);
assert.equal(evidence.after, 50);

await assert.rejects(executeRead({ ...call, arguments: { evidenceId: 'ev_orders_limit', extra: true } }), /Invalid tool arguments/);
assert.equal(reads, 2, 'Invalid arguments must not execute the reader');
await assert.rejects(executeRead({ ...call, name: 'unregistered_tool' }));
assert.equal(reads, 2, 'Unknown tools must not execute the reader');

let permanentAttempts = 0;
await assert.rejects(retryRead(async () => {
  permanentAttempts++;
  throw new Error('Synthetic access denied');
}, { baseDelayMs: 0 }), /Synthetic access denied/);
assert.equal(permanentAttempts, 1, 'Permanent errors must not be retried');

console.log(`custom read: ${evidence.id}, ${evidence.before} -> ${evidence.after}; transient read retried, invalid calls and permanent errors refused`);
