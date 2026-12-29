/**
 * MCP tools/call shape, gated by a revision-bound approval.
 * Run: npx tsx examples/mcp-write-tool.ts
 *
 * This offline example mimics MCP tools/call without an SDK or server.
 * propose uses the JSON-RPC request id as the operation id in this fixture.
 * A real host needs a stable operation id across sessions and retries.
 * handleToolsCall checks the request against the proposal, then asks
 * decideWrite whether to wait, dispatch or look up the original receipt.
 * The host records approval separately; a lookup needs no new approval.
 *
 * The model is scripted. The ledger is in memory and does not survive
 * a crash. The durable path is the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, scriptedModel, validateCall,
  type BoundOperation, type ToolCall, type ToolSpec, type WriteDecision,
} from '../src/index.js';

/** Local stand-in for an MCP tools/call request. Installing the SDK is left to the host app. */
interface ToolsCallRequest {
  jsonrpc: '2.0';
  method: string;
  id: string;
  params: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

interface ToolsCallResponse {
  jsonrpc: '2.0';
  id: string;
  result: {
    content: Array<{ type: 'text'; text: string }>;
  };
}

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
let sends = 0;
const committed = new Map<string, ReportReceipt>();

const publishSpec: ToolSpec = {
  name: 'publish_report',
  description: 'Publish one cited compatibility report for the current goal revision.',
  effect: 'write',
  parameters: {
    type: 'object',
    properties: { report: { type: 'string', minLength: 20 } },
    required: ['report'],
    additionalProperties: false,
  },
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

function toolsCallOf(call: ToolCall, revision: number): ToolsCallRequest {
  const args = call.arguments;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('tools/call arguments must be an object');
  }
  return {
    jsonrpc: '2.0',
    method: 'tools/call',
    id: `${call.id}:r${revision}`,
    params: { name: call.name, arguments: args as Record<string, unknown> },
  };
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

function propose(call: ToolCall, revision: number): { operation: BoundOperation; request: ToolsCallRequest } {
  const input = reportOf(call);
  const request = toolsCallOf(call, revision);
  return {
    request,
    operation: {
      id: request.id,
      revision,
      argsHash: canonicalHash(input),
      state: 'PROPOSED',
      approvedUntil: null,
    },
  };
}

function responseFor(id: string, receipt: ReportReceipt): ToolsCallResponse {
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: JSON.stringify(receipt) }] },
  };
}

/** In-memory stand-in for the destination write. This example does not open a socket. */
async function commitReport(callId: string, operation: BoundOperation): Promise<ReportReceipt> {
  assert.equal(operation.state, 'IN_FLIGHT', 'Record the intent before calling the destination');
  sends += 1;
  const receipt: ReportReceipt = { ok: true, reportId: `rpt_${callId}` };
  // The destination committed. A lost tools/call result does not remove this receipt.
  committed.set(callId, receipt);
  return receipt;
}

type GateResult =
  | { action: 'dispatch'; receipt: ReportReceipt; response: ToolsCallResponse }
  | { action: 'lookup'; receipt: ReportReceipt; response: ToolsCallResponse }
  | Exclude<WriteDecision, { action: 'dispatch' } | { action: 'lookup' }>;

/** Call the destination only for a dispatch. An in-flight write is looked up and is not called again. */
async function handleToolsCall(request: ToolsCallRequest, operation: BoundOperation): Promise<GateResult> {
  if (request.method !== 'tools/call') throw new Error('Only tools/call is handled here');
  const input = reportOf({ id: request.id, name: request.params.name, arguments: request.params.arguments });
  if (request.id !== operation.id) throw new Error('request id does not match the bound operation');
  const argsHash = canonicalHash(input);
  if (argsHash !== operation.argsHash) throw new Error('request arguments drifted from the bound operation');
  const decision = decideWrite({
    goalRevision,
    terminal: false,
    operation,
    argsHash,
    now,
    lookupAvailable: true,
  });
  if (decision.action === 'dispatch') {
    // This in-memory marker must be recorded before invoking the destination.
    operation.state = 'IN_FLIGHT';
    const receipt = await commitReport(operation.id, operation);
    return { action: 'dispatch', receipt, response: responseFor(request.id, receipt) };
  }
  if (decision.action === 'lookup') {
    const receipt = committed.get(operation.id);
    if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
    return { action: 'lookup', receipt, response: responseFor(request.id, receipt) };
  }
  return decision;
}

const unused: BoundOperation = {
  id: 'bad:r1', revision: 1, argsHash: 'unused', state: 'APPROVED', approvedUntil: until,
};
await assert.rejects(
  () => handleToolsCall({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 'bad',
    params: { name: 'publish_report', arguments: { report: 'too short', extra: true } },
  }, unused),
  /Invalid tool arguments/,
);
await assert.rejects(
  () => handleToolsCall({
    jsonrpc: '2.0',
    method: 'resources/read',
    id: 'note',
    params: { name: 'publish_report', arguments: { report: 'A report that is long enough to pass the schema.' } },
  }, unused),
  /Only tools\/call is handled here/,
);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');
assert.equal(committed.size, 0);

const first = await scriptedProposal(
  'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  [usersEvidence],
);
const old = propose(first, goalRevision);
assert.equal(old.request.method, 'tools/call');
assert.equal(old.request.params.name, 'publish_report');
assert.equal(old.request.id, old.operation.id);
assert.equal((await handleToolsCall(old.request, old.operation)).action, 'wait_for_approval');
assert.equal(sends, 0, 'A proposal is not a send');

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), { ok: true });
old.operation.state = 'APPROVED';
old.operation.approvedUntil = until;
const unrelated = { ...old.request, id: 'another-call' };
await assert.rejects(() => handleToolsCall(unrelated, old.operation), /request id/);
assert.equal(sends, 0, 'A different call cannot use this approval, even with identical arguments');
const sent = await handleToolsCall(old.request, old.operation);
assert.equal(sent.action, 'dispatch');
const immediateRetry = await handleToolsCall(old.request, old.operation);
assert.equal(immediateRetry.action, 'lookup', 'An immediate retry must look up the original write');
assert.equal(sends, 1, 'An immediate retry must not send again');
if (sent.action !== 'dispatch') throw new Error('expected dispatch');
if (immediateRetry.action !== 'lookup') throw new Error('expected lookup');
assert.equal(immediateRetry.receipt.reportId, sent.receipt.reportId);
assert.equal(sent.response.id, old.request.id);
assert.equal(JSON.parse(sent.response.result.content[0]?.text ?? '').reportId, sent.receipt.reportId);
// The tools/call result never came back. The intent stays in flight. The goal then changes.
goalRevision = 2;

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), {
  ok: false, reason: 'stale_revision',
});
await assert.rejects(() => handleToolsCall(unrelated, old.operation), /request id/);
const changed = { ...old.request, params: { ...old.request.params, arguments: { report: 'A different compatibility report.' } } };
await assert.rejects(() => handleToolsCall(changed, old.operation), /arguments/);
const lookedUp = await handleToolsCall(old.request, old.operation);
assert.equal(lookedUp.action, 'lookup');
assert.equal(sends, 1, 'Lost receipt: lookup returns the committed report and the send count stays 1');
if (lookedUp.action !== 'lookup') throw new Error('expected lookup');
assert.equal(lookedUp.response.id, old.request.id);
assert.equal(lookedUp.receipt.reportId, sent.receipt.reportId);
assert.equal(committed.get(old.operation.id)?.reportId, lookedUp.receipt.reportId);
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
assert.notEqual(next.request.id, old.request.id);
assert.notEqual(next.operation.argsHash, old.operation.argsHash);
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: old.operation }), {
  ok: false, reason: 'stale_operation',
});
assert.equal((await handleToolsCall(next.request, next.operation)).action, 'wait_for_approval');
assert.equal(sends, 1, 'The new revision needs its own approval before the next send');
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: next.operation }), { ok: true });
next.operation.state = 'APPROVED';
next.operation.approvedUntil = until;
const published = await handleToolsCall(next.request, next.operation);
assert.equal(published.action, 'dispatch');
assert.equal(sends, 2, 'The new revision is a separate write');
if (published.action !== 'dispatch') throw new Error('expected dispatch');
assert.equal(published.response.id, next.request.id);
assert.equal(committed.size, 2);
assert.equal(committed.get(old.operation.id)?.reportId, lookedUp.receipt.reportId);

console.log('mcp tools/call: scripted proposal, stale approval rejected, in-flight write looked up, new revision approved and sent once');
