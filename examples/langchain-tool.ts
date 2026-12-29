/**
 * LangChain.js tool() / ToolMessage shape, gated by a revision-bound approval.
 * Run: npx tsx examples/langchain-tool.ts
 *
 * This offline stand-in for LangChain.js mimics
 * tool(fn, { name, description, schema }) and a ToolMessage reply.
 * It does not import `langchain` or `@langchain/core`. It is shape-compatible
 * with that call pattern. It is not an official LangChain integration.
 *
 * Follow gatedInvoke: the host checks decideWrite before tool.invoke.
 * A proposal waits for explicit approval. An in-flight operation goes to
 * lookup instead. A ToolMessage is returned for dispatch, lookup, or a
 * refused stale call. Registering a tool alone does not enforce those checks.
 *
 * The model is scripted. The ledger is in memory and does not survive
 * a crash. The durable path is the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, scriptedModel, validateCall,
  type BoundOperation, type ToolCall, type ToolSpec, type WriteDecision,
} from '../src/index.js';

interface ToolInvokeConfig {
  toolCallId: string;
}

interface StructuredTool<INPUT, OUTPUT> {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  invoke: (input: INPUT, config?: ToolInvokeConfig) => Promise<OUTPUT>;
}

/** Local stand-in for `tool()` from `@langchain/core/tools`. Installing that package is left to the host app. */
function tool<INPUT extends Record<string, unknown>, OUTPUT>(
  func: (input: INPUT, config?: ToolInvokeConfig) => Promise<OUTPUT>,
  fields: { name: string; description: string; schema: Record<string, unknown> },
): StructuredTool<INPUT, OUTPUT> {
  if (fields.schema.type !== 'object' || fields.schema.additionalProperties !== false) {
    throw new Error('This example only accepts a strict object schema');
  }
  return {
    name: fields.name,
    description: fields.description,
    schema: fields.schema,
    invoke: (input, config) => func(input, config),
  };
}

interface ToolCallRequest {
  id: string;
  name: string;
  args: Record<string, unknown>;
  type: 'tool_call';
}

/** Local stand-in for `AIMessage` with `tool_calls`. */
interface AIMessage {
  type: 'ai';
  content: string;
  tool_calls: ToolCallRequest[];
}

/** Local stand-in for `ToolMessage` from `@langchain/core/messages`. */
class ToolMessage {
  readonly type = 'tool' as const;
  readonly content: string;
  readonly tool_call_id: string;
  readonly name: string;
  readonly status: 'success' | 'error';
  constructor(fields: {
    content: string;
    tool_call_id: string;
    name: string;
    status?: 'success' | 'error';
  }) {
    this.content = fields.content;
    this.tool_call_id = fields.tool_call_id;
    this.name = fields.name;
    this.status = fields.status ?? 'success';
  }
}

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
let sends = 0;
let dropNextReceipt = false;
const committed = new Map<string, ReportReceipt>();

const reportSchema: Record<string, unknown> = {
  type: 'object',
  properties: { report: { type: 'string', minLength: 20 } },
  required: ['report'],
  additionalProperties: false,
};

const publishReport = tool<ReportInput, ReportReceipt>(async (_input, config) => {
  const toolCallId = config?.toolCallId;
  if (!toolCallId) throw new Error('tool.invoke requires the tool call id');
  sends += 1;
  const receipt: ReportReceipt = { ok: true, reportId: `rpt_${toolCallId}` };
  // The destination committed. A lost ToolMessage does not remove this receipt.
  committed.set(toolCallId, receipt);
  if (dropNextReceipt) {
    dropNextReceipt = false;
    throw new Error('synthetic lost receipt after commit');
  }
  return receipt;
}, {
  name: 'publish_report',
  description: 'Publish one cited compatibility report for the current goal revision.',
  schema: reportSchema,
});

const publishSpec: ToolSpec = {
  name: publishReport.name,
  description: publishReport.description,
  effect: 'write',
  parameters: publishReport.schema,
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

function asCall(request: ToolCallRequest): ToolCall {
  return { id: request.id, name: request.name, arguments: request.args };
}

function toolSuccess(request: ToolCallRequest, receipt: ReportReceipt): ToolMessage {
  return new ToolMessage({
    content: JSON.stringify(receipt),
    tool_call_id: request.id,
    name: request.name,
    status: 'success',
  });
}

function toolError(request: ToolCallRequest, reason: string): ToolMessage {
  return new ToolMessage({
    content: JSON.stringify({ deferred: true, reason }),
    tool_call_id: request.id,
    name: request.name,
    status: 'error',
  });
}

function parseReceipt(content: string): ReportReceipt | undefined {
  try {
    const value: unknown = JSON.parse(content);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as { ok?: unknown; reportId?: unknown };
    if (record.ok === true && typeof record.reportId === 'string') return { ok: true, reportId: record.reportId };
    return undefined;
  } catch {
    return undefined;
  }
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

function propose(call: ToolCall, revision: number): {
  operation: BoundOperation;
  input: ReportInput;
  message: AIMessage;
} {
  const input = reportOf(call);
  const operation: BoundOperation = {
    id: `${call.id}:r${revision}`,
    revision,
    argsHash: canonicalHash(input),
    state: 'PROPOSED',
    approvedUntil: null,
  };
  return {
    input,
    operation,
    message: {
      type: 'ai',
      content: '',
      tool_calls: [{ id: operation.id, name: call.name, args: input, type: 'tool_call' }],
    },
  };
}

type GateResult =
  | { action: 'dispatch'; receipt: ReportReceipt; message: ToolMessage }
  | { action: 'lookup'; receipt: ReportReceipt; message: ToolMessage }
  | { action: 'wait_for_approval' }
  | { action: 'reject'; reason: string; message: ToolMessage }
  | Exclude<WriteDecision, { action: 'dispatch' } | { action: 'lookup' } | { action: 'wait_for_approval' } | { action: 'reject' }>;

/**
 * Call tool.invoke only for a dispatch. An in-flight write is looked up and
 * is not invoked again. A stale call returns an error ToolMessage and is held.
 */
async function gatedInvoke(message: AIMessage, operation: BoundOperation): Promise<GateResult> {
  if (message.tool_calls.length !== 1) throw new Error('This example runs one tool call');
  const request = message.tool_calls[0];
  if (!request) throw new Error('AIMessage has no tool call');
  if (request.name !== publishReport.name) throw new Error(`No tool named ${request.name}`);
  const input = reportOf(asCall(request));
  if (request.id !== operation.id) throw new Error('tool call id does not match the bound operation');
  const argsHash = canonicalHash(input);
  if (argsHash !== operation.argsHash) throw new Error('tool arguments drifted from the bound operation');
  const decision = decideWrite({
    goalRevision,
    terminal: false,
    operation,
    argsHash,
    now,
    lookupAvailable: true,
  });
  if (decision.action === 'dispatch') {
    // Record intent before the side effect; keep it in flight if the response is lost.
    operation.state = 'IN_FLIGHT';
    const receipt = await publishReport.invoke(input, { toolCallId: operation.id });
    return { action: 'dispatch', receipt, message: toolSuccess(request, receipt) };
  }
  if (decision.action === 'lookup') {
    const receipt = committed.get(operation.id);
    if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
    return { action: 'lookup', receipt, message: toolSuccess(request, receipt) };
  }
  if (decision.action === 'wait_for_approval') return { action: 'wait_for_approval' };
  if (decision.action === 'reject') {
    return { action: 'reject', reason: decision.reason, message: toolError(request, decision.reason) };
  }
  return decision;
}

const unused: BoundOperation = {
  id: 'bad:r1', revision: 1, argsHash: 'unused', state: 'APPROVED', approvedUntil: until,
};
await assert.rejects(
  () => gatedInvoke({
    type: 'ai',
    content: '',
    tool_calls: [{ id: 'bad', name: 'publish_report', args: { report: 'too short', extra: true }, type: 'tool_call' }],
  }, unused),
  /Invalid tool arguments/,
);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');
assert.equal(committed.size, 0);
assert.equal(publishReport.name, 'publish_report');

const first = await scriptedProposal(
  'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  [usersEvidence],
);
const old = propose(first, goalRevision);
assert.equal(old.message.tool_calls[0]?.id, old.operation.id);
assert.equal((await gatedInvoke(old.message, old.operation)).action, 'wait_for_approval');
assert.equal(sends, 0, 'A proposal is not a send');
console.log(`scripted proposal paused for approval: ${publishReport.name} ${old.operation.id}`);

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), { ok: true });
old.operation.state = 'APPROVED';
old.operation.approvedUntil = until;
const oldCall = old.message.tool_calls[0];
if (!oldCall) throw new Error('expected the planned tool call');
const unrelated: AIMessage = {
  type: 'ai',
  content: '',
  tool_calls: [{ ...oldCall, id: 'another-call' }],
};
await assert.rejects(() => gatedInvoke(unrelated, old.operation), /call id/);
assert.equal(sends, 0, 'Identical arguments do not authorize a different call');
const pendingDispatch = gatedInvoke(old.message, old.operation);
assert.equal(old.operation.state, 'IN_FLIGHT', 'Record intent before the first await returns');
const immediateRetry = await gatedInvoke(old.message, old.operation);
const sent = await pendingDispatch;
assert.equal(immediateRetry.action, 'lookup', 'An immediate retry must look up the existing write');
assert.equal(sent.action, 'dispatch');
assert.equal(sends, 1);
if (sent.action !== 'dispatch') throw new Error('expected dispatch');
assert.equal(sent.message.type, 'tool');
assert.equal(sent.message.tool_call_id, old.operation.id);
assert.equal(sent.message.name, 'publish_report');
assert.equal(sent.message.status, 'success');
assert.equal(parseReceipt(sent.message.content)?.reportId, sent.receipt.reportId);
console.log(`revision 1 approved; tool.invoke ran once: ${sent.receipt.reportId}`);

// The ToolMessage never came back. The intent stays in flight. The goal then changes.
assert.equal(old.operation.state, 'IN_FLIGHT', 'Dispatch must record intent before returning');
goalRevision = 2;

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: old.operation }), {
  ok: false, reason: 'stale_revision',
});
assert.equal(sends, 1, 'Rejecting the stale approval must not send');
console.log('goal revised to 2 before the next approval; old approval rejected: stale_revision');

await assert.rejects(() => gatedInvoke(unrelated, old.operation), /call id/);
const changed: AIMessage = {
  type: 'ai',
  content: '',
  tool_calls: [{ ...oldCall, args: { report: 'A different compatibility report.' } }],
};
await assert.rejects(() => gatedInvoke(changed, old.operation), /arguments/);
const lookedUp = await gatedInvoke(old.message, old.operation);
assert.equal(lookedUp.action, 'lookup');
assert.equal(sends, 1, 'The uncertain write is looked up, not sent again');
if (lookedUp.action !== 'lookup') throw new Error('expected lookup');
assert.equal(lookedUp.message.tool_call_id, old.operation.id);
assert.equal(lookedUp.receipt.reportId, sent.receipt.reportId);
assert.equal(committed.get(old.operation.id)?.reportId, sent.receipt.reportId);
console.log(`lookup returned the pending receipt ${sent.receipt.reportId}; send count stayed 1`);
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
const staleRetry = await gatedInvoke(old.message, { ...old.operation, state: 'APPROVED', approvedUntil: until });
assert.equal(staleRetry.action, 'reject');
if (staleRetry.action !== 'reject') throw new Error('expected the stale call to be refused');
assert.equal(staleRetry.reason, 'abandoned');
assert.equal(staleRetry.message.status, 'error');
assert.equal(staleRetry.message.tool_call_id, old.operation.id);
assert.deepEqual(JSON.parse(staleRetry.message.content), { deferred: true, reason: 'abandoned' });
assert.equal(sends, 1, 'A stale call after the goal change must not invoke the write');
console.log(`stale call refused after the goal change: ${staleRetry.reason}`);

assert.equal((await gatedInvoke(next.message, next.operation)).action, 'wait_for_approval');
assert.equal(sends, 1, 'The new revision needs its own approval before tool.invoke');
console.log(`revision 2 paused for approval: ${publishReport.name} ${next.operation.id}`);

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: next.operation }), { ok: true });
next.operation.state = 'APPROVED';
next.operation.approvedUntil = until;
const published = await gatedInvoke(next.message, next.operation);
assert.equal(published.action, 'dispatch');
assert.equal(sends, 2, 'The new revision is a separate write and is sent once');
if (published.action !== 'dispatch') throw new Error('expected dispatch');
assert.equal(published.message.tool_call_id, next.operation.id);
assert.equal(published.message.status, 'success');
assert.notEqual(published.receipt.reportId, sent.receipt.reportId);
assert.equal(committed.size, 2);
assert.equal(committed.get(old.operation.id)?.reportId, sent.receipt.reportId);
console.log(`revision 2 approved; tool.invoke ran once: ${published.receipt.reportId}`);

// The destination receipt exists, but the host has not confirmed it yet. Retry without changing state.
const retried = await gatedInvoke(next.message, next.operation);
assert.equal(retried.action, 'lookup');
assert.equal(sends, 2, 'Retrying the current write looks it up and does not send again');
if (retried.action !== 'lookup') throw new Error('expected lookup');
assert.equal(retried.receipt.reportId, published.receipt.reportId);
assert.equal(retried.message.tool_call_id, next.operation.id);
next.operation.state = 'CONFIRMED';
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: next.operation, argsHash: next.operation.argsHash, now, lookupAvailable: true,
}).action, 'apply_receipt');
console.log(`retry returned the same receipt ${published.receipt.reportId}; send count stayed 2`);


// Inject a committed write whose response rejects before the caller regains control.
const faultOperation: BoundOperation = {
  ...next.operation, id: 'fault:r2', state: 'PROPOSED', approvedUntil: null,
};
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: faultOperation }), { ok: true });
faultOperation.state = 'APPROVED';
faultOperation.approvedUntil = until;
dropNextReceipt = true;
const faultMessage: AIMessage = {
  ...next.message,
  tool_calls: next.message.tool_calls.map(call => ({ ...call, id: faultOperation.id })),
};
await assert.rejects(() => gatedInvoke(faultMessage, faultOperation), /synthetic lost receipt/);
assert.equal(faultOperation.state, 'IN_FLIGHT');
assert.equal(sends, 3);
const faultLookup = await gatedInvoke(faultMessage, faultOperation);
assert.equal(faultLookup.action, 'lookup');
assert.equal(sends, 3, 'A rejected response must not cause a second send');
if (faultLookup.action !== 'lookup') throw new Error('expected lookup after the injected failure');
assert.equal(faultLookup.receipt.reportId, committed.get(faultOperation.id)?.reportId);
console.log('injected lost receipt: one additional send, original receipt recovered');

console.log('langchain tool: scripted proposal, stale call refused, in-flight write looked up, new revision approved and sent once');
