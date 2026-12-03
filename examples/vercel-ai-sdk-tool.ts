/**
 * Vercel AI SDK tool shape, gated by a revision-bound approval.
 * Run: npx tsx examples/vercel-ai-sdk-tool.ts
 *
 * This file does not depend on the `ai` package. The definition matches
 * tool({ description, inputSchema, execute }). In an app that installs the SDK:
 *
 *   import { tool, jsonSchema } from 'ai';
 *   import { approveOperation, decideWrite, canonicalHash } from 'agent-revision-lab';
 *
 *   const publishReport = tool({
 *     description: 'Publish one cited report.',
 *     inputSchema: jsonSchema({
 *       type: 'object',
 *       properties: { report: { type: 'string', minLength: 20 } },
 *       required: ['report'],
 *       additionalProperties: false,
 *     }),
 *     execute: async ({ report }, { toolCallId }) => {
 *       // Call this only after approveOperation and decideWrite allow the current revision.
 *       return publish(report, toolCallId);
 *     },
 *   });
 *
 * The scripted model below proposes the write. execute runs only when both
 * checks allow this operation on the current goal. An in-flight write is looked
 * up and is not sent again. No network. No API key. The ledger is in memory and
 * does not survive a crash. The durable path is still the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, scriptedModel, validateCall,
  type BoundOperation, type ToolCall, type ToolSpec, type WriteDecision,
} from '../src/index.js';

interface ToolExecuteOptions {
  toolCallId: string;
}

/** Local stand-in for `tool()` from `ai`. Installing that package is left to the host app. */
function tool<INPUT extends Record<string, unknown>, OUTPUT>(definition: {
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (input: INPUT, options: ToolExecuteOptions) => Promise<OUTPUT>;
}) {
  if (definition.inputSchema.type !== 'object' || definition.inputSchema.additionalProperties !== false) {
    throw new Error('This example only accepts a strict object inputSchema');
  }
  return definition;
}

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
let sends = 0;
const committed = new Map<string, ReportReceipt>();

const publishReport = tool<ReportInput, ReportReceipt>({
  description: 'Publish one cited compatibility report for the current goal revision.',
  inputSchema: {
    type: 'object',
    properties: { report: { type: 'string', minLength: 20 } },
    required: ['report'],
    additionalProperties: false,
  },
  async execute(_input, { toolCallId }) {
    sends += 1;
    const receipt: ReportReceipt = { ok: true, reportId: `rpt_${toolCallId}` };
    // The destination committed. A lost HTTP response does not remove this receipt.
    committed.set(toolCallId, receipt);
    return receipt;
  },
});

// The SDK names a tool by its key. The name is not a field on tool().
const tools = { publish_report: publishReport };
const publishSpec: ToolSpec = {
  name: 'publish_report',
  description: tools.publish_report.description,
  effect: 'write',
  parameters: tools.publish_report.inputSchema,
};

const usersEvidence = {
  id: 'ev_users_name',
  resource: 'synthetic/stable-v1.json -> synthetic/stable-v2.json',
  pointer: '/users/name',
  before: 'required',
  after: 'removed',
};
const ordersEvidence = {
  id: 'ev_orders_limit',
  resource: 'synthetic/stable-v1.json -> synthetic/stable-v2.json',
  pointer: '/orders/limit',
  before: 100,
  after: 50,
};

function reportOf(call: ToolCall): ReportInput {
  const validation = validateCall(call, [publishSpec]);
  if (!validation.ok) throw new Error(validation.error);
  const args: unknown = call.arguments;
  if (args === null || typeof args !== 'object' || Array.isArray(args) || typeof (args as { report?: unknown }).report !== 'string') {
    throw new Error('publish_report arguments have no report string');
  }
  const input = { report: (args as { report: string }).report };
  if (canonicalHash(args) !== canonicalHash(input)) throw new Error('scripted proposal was not exactly { report }');
  return input;
}

async function scriptedProposal(goal: string, evidence: Array<Record<string, unknown>>): Promise<ToolCall> {
  const reply = await scriptedModel.respond([
    { role: 'user', content: JSON.stringify({ revision: goalRevision, goal }) },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{
        id: 'script-inspect',
        name: 'inspect_specs',
        arguments: { includePagination: /pagination/i.test(goal) },
      }],
    },
    { role: 'tool', toolCallId: 'script-inspect', content: JSON.stringify({ ok: true, evidence }) },
  ], [publishSpec], new AbortController().signal);
  assert.equal(scriptedModel.name, 'scripted');
  assert.equal(reply.stop, 'tools');
  const call = reply.calls[0];
  if (!call || call.name !== 'publish_report') throw new Error('scripted model did not propose publish_report');
  return call;
}

function propose(call: ToolCall, revision: number): { operation: BoundOperation; input: ReportInput } {
  const input = reportOf(call);
  return {
    input,
    operation: {
      id: `${call.id}:r${revision}`,
      revision,
      argsHash: canonicalHash(input),
      state: 'PROPOSED',
      approvedUntil: null,
    },
  };
}

type GateResult =
  | { action: 'dispatch'; receipt: ReportReceipt }
  | { action: 'lookup'; receipt: ReportReceipt }
  | Exclude<WriteDecision, { action: 'dispatch' } | { action: 'lookup' }>;

/** Call execute only for a dispatch. An in-flight write is looked up and is not sent again. */
async function gatedExecute(operation: BoundOperation, input: ReportInput): Promise<GateResult> {
  const decision = decideWrite({
    goalRevision,
    terminal: false,
    operation,
    argsHash: canonicalHash(input),
    now,
    lookupAvailable: true,
  });
  if (decision.action === 'dispatch') {
    const receipt = await tools.publish_report.execute(input, { toolCallId: operation.id });
    return { action: 'dispatch', receipt };
  }
  if (decision.action === 'lookup') {
    const receipt = committed.get(operation.id);
    if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
    return { action: 'lookup', receipt };
  }
  return decision;
}

const invalid = validateCall(
  { id: 'bad', name: 'publish_report', arguments: { report: 'too short', extra: true } },
  [publishSpec],
);
assert.equal(invalid.ok, false);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');

const first = await scriptedProposal(
  'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  [usersEvidence],
);
const old = propose(first, goalRevision);
assert.equal((await gatedExecute(old.operation, old.input)).action, 'wait_for_approval');
assert.equal(sends, 0, 'A proposal is not a send');

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), { ok: true });
old.operation.state = 'APPROVED';
old.operation.approvedUntil = until;
const sent = await gatedExecute(old.operation, old.input);
assert.equal(sent.action, 'dispatch');
assert.equal(sends, 1);
// The response never came back. The intent stays in flight. The goal then changes.
old.operation.state = 'IN_FLIGHT';
goalRevision = 2;

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), {
  ok: false, reason: 'stale_revision',
});
const lookedUp = await gatedExecute(old.operation, old.input);
assert.equal(lookedUp.action, 'lookup');
assert.equal(sends, 1, 'The uncertain write is looked up, not sent again');
if (lookedUp.action !== 'lookup') throw new Error('expected lookup');
old.operation.state = 'CONFIRMED';
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: old.operation, argsHash: old.operation.argsHash, now, lookupAvailable: true,
}).action, 'record_only');

const second = await scriptedProposal(
  'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.',
  [usersEvidence, ordersEvidence],
);
const next = propose(second, goalRevision);
assert.notEqual(next.operation.id, old.operation.id);
assert.notEqual(next.operation.argsHash, old.operation.argsHash);
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: old.operation }), {
  ok: false, reason: 'stale_operation',
});
assert.equal((await gatedExecute(next.operation, next.input)).action, 'wait_for_approval');
assert.equal(sends, 1, 'The new revision needs its own approval before execute');
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: next.operation }), { ok: true });
next.operation.state = 'APPROVED';
next.operation.approvedUntil = until;
const published = await gatedExecute(next.operation, next.input);
assert.equal(published.action, 'dispatch');
assert.equal(sends, 2, 'The new revision is a separate write');
assert.equal(committed.get(old.operation.id)?.reportId, lookedUp.receipt.reportId);

console.log('vercel ai sdk tool: scripted proposal, stale approval rejected, in-flight write looked up, new revision approved and sent once');
