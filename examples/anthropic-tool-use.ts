/**
 * Anthropic Messages API tool_use / tool_result shape, gated by a revision-bound approval.
 * Run: npx tsx examples/anthropic-tool-use.ts
 *
 * This file does not depend on `@anthropic-ai/sdk`. It mimics the Messages API
 * content blocks and runs fully offline. It does not call a live model. An
 * assistant message carries one `tool_use` block (`id`, `name`, `input`). The
 * following user message carries one `tool_result` block with the same
 * `tool_use_id`. `stop_reason` is `tool_use` on that proposal. A kept result for
 * the current revision is followed by an `end_turn` text block. The tool
 * definition uses `input_schema`.
 *
 * In an app that installs the SDK:
 *
 *   import Anthropic from '@anthropic-ai/sdk';
 *   import { approveOperation, decideWrite, canonicalHash } from 'agent-revision-lab';
 *
 *   const response = await client.messages.create({ model, max_tokens: 1024, tools, messages });
 *   messages.push({ role: 'assistant', content: response.content });
 *   const results = [];
 *   for (const block of response.content) {
 *     if (block.type !== 'tool_use') continue;
 *     const approval = approveOperation({ goalRevision, expectedRevision: operation.revision, operation });
 *     if (!approval.ok) {
 *       results.push({ type: 'tool_result', tool_use_id: block.id, content: approval.reason, is_error: true });
 *       continue;
 *     }
 *     const decision = decideWrite({
 *       goalRevision, terminal: false, operation,
 *       argsHash: canonicalHash(block.input),
 *       now: Date.now(), lookupAvailable: true,
 *     });
 *     // Perform the write only when the current revision is approved. Look up an in-flight write.
 *     if (decision.action !== 'dispatch') continue;
 *     const receipt = await publish(block.input);
 *     results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(receipt) });
 *   }
 *   messages.push({ role: 'user', content: results });
 *
 * The scripted model below proposes the write. The tool runs only when both
 * checks allow this operation on the current goal. An in-flight write is looked
 * up and is not sent again. A `tool_result` for that call is returned once.
 * No network. No API key. The ledger is in memory and does not survive a crash.
 * This is not a durable executor and is not a call to the Messages API. The
 * durable path is still the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, parseAnthropicMessage, scriptedModel, validateCall,
  type BoundOperation, type ToolCall, type ToolSpec,
} from '../src/index.js';

interface TextBlock {
  type: 'text';
  text: string;
}

interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

interface UserMessage {
  role: 'user';
  content: string | Array<TextBlock | ToolResultBlock>;
}

interface AssistantMessage {
  role: 'assistant';
  content: Array<TextBlock | ToolUseBlock>;
}

type MessageParam = UserMessage | AssistantMessage;

/** Local stand-in for one `messages.create` response. The `model` field is the local script. */
interface MessagesResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  model: 'scripted';
  content: Array<TextBlock | ToolUseBlock>;
  stop_reason: 'tool_use' | 'end_turn';
  stop_sequence: null;
}

/** Local stand-in for the `messages.create` request body. This object is not sent. */
interface MessagesCreateRequest {
  model: 'scripted';
  max_tokens: number;
  tools: Array<{
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
  }>;
  messages: MessageParam[];
}

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
let sends = 0;
const committed = new Map<string, ReportReceipt>();

const publishTool = {
  name: 'publish_report',
  description: 'Publish one cited compatibility report for the current goal revision.',
  input_schema: {
    type: 'object',
    properties: { report: { type: 'string', minLength: 20 } },
    required: ['report'],
    additionalProperties: false,
  },
};

const publishSpec: ToolSpec = {
  name: publishTool.name,
  description: publishTool.description,
  effect: 'write',
  parameters: publishTool.input_schema,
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

function toolResults(messages: readonly MessageParam[], toolUseId: string): ToolResultBlock[] {
  const found: ToolResultBlock[] = [];
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') continue;
    for (const block of message.content) {
      if (block.type === 'tool_result' && block.tool_use_id === toolUseId) found.push(block);
    }
  }
  return found;
}

function unansweredToolUse(messages: readonly MessageParam[]): ToolUseBlock {
  let block: ToolUseBlock | undefined;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const uses = message.content.filter((part): part is ToolUseBlock => part.type === 'tool_use');
    if (uses.length !== 1) continue;
    block = uses[0];
  }
  if (!block) throw new Error('expected one tool_use block');
  if (toolResults(messages, block.id).length > 0) throw new Error('tool_use already has a tool_result');
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant') throw new Error('expected an assistant message with tool_use');
  const uses = last.content.filter((part): part is ToolUseBlock => part.type === 'tool_use');
  if (uses.length !== 1 || uses[0]?.id !== block.id) throw new Error('expected an assistant message with tool_use');
  return block;
}

/** In-memory stand-in for the destination write. This example does not open a socket. */
async function publishReport(callId: string): Promise<ReportReceipt> {
  sends += 1;
  const receipt: ReportReceipt = { ok: true, reportId: `rpt_${callId}` };
  // The destination committed. A lost tool_result does not remove this receipt.
  committed.set(callId, receipt);
  return receipt;
}

function appendToolResult(messages: MessageParam[], block: ToolUseBlock, receipt: ReportReceipt): ToolResultBlock {
  const result: ToolResultBlock = {
    type: 'tool_result',
    tool_use_id: block.id,
    content: JSON.stringify(receipt),
  };
  messages.push({ role: 'user', content: [result] });
  return result;
}

type ApplyResult =
  | { action: 'wait_for_approval' }
  | { action: 'dispatch'; receipt: ReportReceipt; result: ToolResultBlock }
  | { action: 'lookup'; receipt: ReportReceipt; result: ToolResultBlock };

/**
 * Local stand-in for the step that answers one `tool_use`.
 * A proposal appends nothing. A dispatch appends one `tool_result`.
 * An in-flight write is looked up and is not sent again.
 */
async function applyToolUse(
  messages: MessageParam[],
  operation: BoundOperation,
  input: ReportInput,
): Promise<ApplyResult> {
  const block = unansweredToolUse(messages);
  if (block.id !== operation.id || block.name !== publishTool.name) {
    throw new Error('tool_use does not match the bound operation');
  }
  const parsed = reportOf({ id: block.id, name: block.name, arguments: block.input });
  if (canonicalHash(parsed) !== canonicalHash(input) || canonicalHash(parsed) !== operation.argsHash) {
    throw new Error('tool_use input drifted from the bound arguments');
  }
  const decision = decideWrite({
    goalRevision,
    terminal: false,
    operation,
    argsHash: canonicalHash(block.input),
    now,
    lookupAvailable: true,
  });
  if (decision.action === 'wait_for_approval') return { action: 'wait_for_approval' };
  if (decision.action === 'lookup') {
    const receipt = committed.get(operation.id);
    if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
    return { action: 'lookup', receipt, result: appendToolResult(messages, block, receipt) };
  }
  if (decision.action === 'dispatch') {
    const receipt = await publishReport(operation.id);
    return { action: 'dispatch', receipt, result: appendToolResult(messages, block, receipt) };
  }
  throw new Error(`tool_use was not run: ${decision.action}`);
}

/**
 * Local stand-in for `client.messages.create`. Installing the SDK is left to the host app.
 * The returned request is the shape that would be sent. This function does not send it.
 * Each goal starts a new `messages` array.
 */
async function createMessage(
  messages: MessageParam[],
  goal: string,
  evidence: Array<Record<string, unknown>>,
): Promise<{ request: MessagesCreateRequest; response: MessagesResponse; operation: BoundOperation; input: ReportInput }> {
  if (messages.length !== 0) throw new Error('this example starts each goal in a new messages array');
  const call = await scriptedProposal(goal, evidence);
  const input = reportOf(call);
  const operation: BoundOperation = {
    id: `${call.id}:r${goalRevision}`,
    revision: goalRevision,
    argsHash: canonicalHash(input),
    state: 'PROPOSED',
    approvedUntil: null,
  };
  const response: MessagesResponse = {
    id: `msg_${operation.id}`,
    type: 'message',
    role: 'assistant',
    model: 'scripted',
    content: [{ type: 'tool_use', id: operation.id, name: call.name, input }],
    stop_reason: 'tool_use',
    stop_sequence: null,
  };
  const parsed = parseAnthropicMessage(response);
  assert.equal(parsed.stop, 'tools');
  assert.equal(parsed.calls.length, 1);
  assert.equal(parsed.calls[0]?.id, operation.id);
  assert.equal(parsed.calls[0]?.name, publishTool.name);
  assert.equal(canonicalHash(parsed.calls[0]?.arguments), operation.argsHash);
  messages.push({ role: 'user', content: goal });
  messages.push({ role: 'assistant', content: response.content });
  const request: MessagesCreateRequest = {
    model: 'scripted',
    max_tokens: 1024,
    tools: [publishTool],
    messages,
  };
  return { request, response, operation, input };
}

/** The tool_result was built here and then lost before the next request. */
function loseToolResult(messages: MessageParam[], toolUseId: string): void {
  const last = messages.at(-1);
  if (!last || last.role !== 'user' || typeof last.content === 'string' || last.content.length !== 1) {
    throw new Error('expected the tool_result to be the last message');
  }
  const block = last.content[0];
  if (block?.type !== 'tool_result' || block.tool_use_id !== toolUseId) {
    throw new Error('expected one undelivered tool_result');
  }
  messages.pop();
}

async function confirmedText(receipt: ReportReceipt): Promise<string> {
  const reply = await scriptedModel.respond([
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'script-publish', name: 'publish_report', arguments: { report: '' } }],
    },
    { role: 'tool', toolCallId: 'script-publish', content: JSON.stringify(receipt) },
  ], [publishSpec], new AbortController().signal);
  assert.equal(reply.stop, 'final');
  return reply.text;
}

/** Local stand-in for the assistant turn after a kept tool_result. Not a provider call. */
async function appendEndTurn(messages: MessageParam[], receipt: ReportReceipt, operation: BoundOperation): Promise<MessagesResponse> {
  if (operation.revision !== goalRevision) {
    throw new Error('a receipt from another revision cannot finish the current goal');
  }
  const text = await confirmedText(receipt);
  const response: MessagesResponse = {
    id: `msg_${receipt.reportId}`,
    type: 'message',
    role: 'assistant',
    model: 'scripted',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
  };
  const parsed = parseAnthropicMessage(response);
  assert.equal(parsed.stop, 'final');
  assert.equal(parsed.calls.length, 0);
  assert.equal(parsed.text, text);
  messages.push({ role: 'assistant', content: response.content });
  return response;
}

const unused: BoundOperation = {
  id: 'bad', revision: 1, argsHash: 'unused', state: 'APPROVED', approvedUntil: until,
};
const badMessages: MessageParam[] = [
  { role: 'user', content: 'publish' },
  {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'bad', name: 'publish_report', input: { report: 'too short', extra: true } }],
  },
];
await assert.rejects(
  () => applyToolUse(badMessages, unused, { report: 'x'.repeat(20) }),
  /Invalid tool arguments/,
);
await assert.rejects(
  () => applyToolUse(
    [{ role: 'assistant', content: [{ type: 'text', text: 'no tool use' }] }],
    unused,
    { report: 'x'.repeat(20) },
  ),
  /tool_use/,
);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');
assert.equal(committed.size, 0);
assert.equal(toolResults(badMessages, 'bad').length, 0);

const messages: MessageParam[] = [];
const first = await createMessage(
  messages,
  'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  [usersEvidence],
);
assert.equal(first.request.model, 'scripted');
assert.equal(first.request.max_tokens, 1024);
assert.equal(first.request.tools[0]?.input_schema, publishTool.input_schema);
assert.equal(first.response.stop_reason, 'tool_use');
assert.equal(first.response.model, 'scripted');
assert.equal(first.response.stop_sequence, null);
assert.equal(messages.length, 2);
assert.equal(messages[0]?.role, 'user');
assert.equal(messages[1]?.role, 'assistant');
const proposed = unansweredToolUse(messages);
assert.equal(proposed.type, 'tool_use');
assert.equal(proposed.id, first.operation.id);
assert.equal(proposed.name, 'publish_report');
assert.equal(toolResults(messages, first.operation.id).length, 0);
assert.equal((await applyToolUse(messages, first.operation, first.input)).action, 'wait_for_approval');
assert.equal(messages.length, 2, 'A proposal does not append a tool_result');
assert.equal(sends, 0, 'A proposal is not a send');
console.log(`scripted tool_use paused for approval: ${proposed.name} ${proposed.id}`);

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: first.operation }), { ok: true });
first.operation.state = 'APPROVED';
first.operation.approvedUntil = until;
const sent = await applyToolUse(messages, first.operation, first.input);
assert.equal(sent.action, 'dispatch');
assert.equal(sends, 1);
if (sent.action !== 'dispatch') throw new Error('expected dispatch');
assert.equal(sent.result.type, 'tool_result');
assert.equal(sent.result.tool_use_id, proposed.id);
assert.equal(sent.result.is_error, undefined);
assert.equal(JSON.parse(sent.result.content).reportId, sent.receipt.reportId);
assert.equal(toolResults(messages, first.operation.id).length, 1);
assert.equal(messages.length, 3);
await assert.rejects(
  () => applyToolUse(messages, first.operation, first.input),
  /already has a tool_result/,
);
assert.equal(sends, 1, 'The same tool_use does not publish again');
console.log(`revision 1 approved; the write ran once: ${sent.receipt.reportId}`);

// The tool_result never made it into the next request. The receipt stays.
// The intent stays in flight. The goal then changes.
loseToolResult(messages, first.operation.id);
assert.equal(toolResults(messages, first.operation.id).length, 0);
assert.equal(messages.at(-1)?.role, 'assistant');
first.operation.state = 'IN_FLIGHT';
goalRevision = 2;

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 1, operation: first.operation }), {
  ok: false, reason: 'stale_revision',
});
assert.equal(sends, 1, 'Rejecting the stale approval must not send');
console.log('goal revised to 2 before the next approval; old approval rejected: stale_revision');

const lookedUp = await applyToolUse(messages, first.operation, first.input);
assert.equal(lookedUp.action, 'lookup');
assert.equal(sends, 1, 'The uncertain write is looked up, not sent again');
if (lookedUp.action !== 'lookup') throw new Error('expected lookup');
assert.equal(lookedUp.result.tool_use_id, first.operation.id);
assert.equal(lookedUp.result.content, sent.result.content);
assert.equal(toolResults(messages, first.operation.id).length, 1);
assert.equal(committed.get(first.operation.id)?.reportId, sent.receipt.reportId);
await assert.rejects(
  () => appendEndTurn(messages, lookedUp.receipt, first.operation),
  /cannot finish the current goal/,
);
console.log(`lookup returned the pending receipt ${sent.receipt.reportId}; send count stayed 1`);
first.operation.state = 'CONFIRMED';
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: first.operation, argsHash: first.operation.argsHash, now, lookupAvailable: true,
}).action, 'record_only');

const secondMessages: MessageParam[] = [];
const second = await createMessage(
  secondMessages,
  'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.',
  [usersEvidence, ordersEvidence],
);
assert.equal(second.response.stop_reason, 'tool_use');
const replanned = unansweredToolUse(secondMessages);
assert.notEqual(second.operation.id, first.operation.id);
assert.notEqual(second.operation.argsHash, first.operation.argsHash);
assert.equal(replanned.id, second.operation.id);
assert.equal(replanned.name, 'publish_report');
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: first.operation }), {
  ok: false, reason: 'stale_operation',
});
assert.equal((await applyToolUse(secondMessages, second.operation, second.input)).action, 'wait_for_approval');
assert.equal(toolResults(secondMessages, second.operation.id).length, 0);
assert.equal(sends, 1, 'The new revision needs its own approval before the next send');
console.log(`revision 2 paused for approval: ${replanned.name} ${replanned.id}`);

assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: second.operation }), { ok: true });
second.operation.state = 'APPROVED';
second.operation.approvedUntil = until;
const published = await applyToolUse(secondMessages, second.operation, second.input);
assert.equal(published.action, 'dispatch');
assert.equal(sends, 2, 'The new revision is a separate write and is sent once');
if (published.action !== 'dispatch') throw new Error('expected dispatch');
assert.equal(published.result.type, 'tool_result');
assert.equal(published.result.tool_use_id, replanned.id);
assert.equal(published.result.is_error, undefined);
assert.equal(toolResults(secondMessages, second.operation.id).length, 1);
assert.notEqual(published.receipt.reportId, sent.receipt.reportId);
await assert.rejects(
  () => applyToolUse(secondMessages, second.operation, second.input),
  /already has a tool_result/,
);
assert.equal(sends, 2, 'Returning the tool_result does not send the write again');
const finished = await appendEndTurn(secondMessages, published.receipt, second.operation);
assert.equal(finished.stop_reason, 'end_turn');
assert.equal(finished.content[0]?.type, 'text');
if (finished.content[0]?.type !== 'text') throw new Error('expected an end_turn text block');
assert.equal(finished.content[0].text, `Compatibility report confirmed (receipt ${published.receipt.reportId}).`);
assert.equal(secondMessages.length, 4);
assert.equal(committed.size, 2);
assert.equal(committed.get(first.operation.id)?.reportId, sent.receipt.reportId);
console.log(`revision 2 approved; tool_result returned once: ${published.receipt.reportId}`);

console.log('anthropic messages tool_use: scripted proposal, stale approval rejected, in-flight write looked up, new revision approved and returned once');
