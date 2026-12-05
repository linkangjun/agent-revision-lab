/**
 * OpenAI Agents SDK tool shape, gated by a revision-bound approval.
 * Run: npx tsx examples/openai-agents-sdk-tool.ts
 *
 * This file does not depend on `@openai/agents` or `zod`. The definition matches
 * tool({ name, description, parameters, needsApproval, execute }) from the
 * current JS/TS SDK. Official guides accept a Zod schema, a Standard Schema, or
 * a raw JSON schema for `parameters`; this stand-in takes the JSON schema.
 * `needsApproval: true` does not run `execute`. The run pauses and returns
 * `interruptions`. The host resolves each item with `state.approve(interruption)`
 * or `state.reject(interruption, { message })`, then resumes with
 * `run(agent, state)`. Call ids are read from `interruption.rawItem.callId`.
 *
 * In an app that installs the SDK:
 *
 *   import { Agent, run, tool } from '@openai/agents';
 *   import { z } from 'zod';
 *   import { approveOperation, decideWrite } from 'agent-revision-lab';
 *
 *   const publishReport = tool({
 *     name: 'publish_report',
 *     description: 'Publish one cited report.',
 *     parameters: z.object({ report: z.string().min(20) }),
 *     needsApproval: true,
 *     execute: async ({ report }) => {
 *       // Call this only after approveOperation and decideWrite allow the current revision.
 *       return publish(report);
 *     },
 *   });
 *
 *   const agent = new Agent({ name: 'Report publisher', instructions: '...', tools: [publishReport] });
 *   let result = await run(agent, goal);
 *   for (const interruption of result.interruptions) {
 *     const approval = approveOperation({ goalRevision, expectedRevision: operation.revision, operation });
 *     if (!approval.ok) result.state.reject(interruption, { message: approval.reason });
 *     else result.state.approve(interruption);
 *   }
 *   result = await run(agent, result.state);
 *
 * The scripted model below proposes the write. execute runs only when both
 * checks allow this operation on the current goal. An in-flight write is looked
 * up and is not sent again. No network. No API key. The ledger is in memory and
 * does not survive a crash. This is not a durable executor. The durable path is
 * still the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, scriptedModel, validateCall,
  type ApprovalRefusal, type BoundOperation, type ToolCall, type ToolSpec,
} from '../src/index.js';

interface RunContext {
  goalRevision: number;
}

/** Function-call item. `arguments` is the JSON string the SDK shows a reviewer. */
interface FunctionCallItem {
  type: 'function_call';
  name: string;
  callId: string;
  arguments: string;
}

interface ToolCallDetails {
  toolCall?: FunctionCallItem;
}

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

interface FunctionTool<INPUT, OUTPUT> {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: true;
  needsApproval: (runContext: RunContext, input: INPUT, callId?: string) => Promise<boolean>;
  execute: (input: INPUT, runContext?: RunContext, details?: ToolCallDetails) => Promise<OUTPUT>;
}

/** Local stand-in for `tool()` from `@openai/agents`. Installing that package is left to the host app. */
function tool<INPUT extends Record<string, unknown>, OUTPUT>(definition: {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  needsApproval?: boolean | ((runContext: RunContext, input: INPUT, callId?: string) => Promise<boolean>);
  execute: (input: INPUT, runContext?: RunContext, details?: ToolCallDetails) => Promise<OUTPUT>;
}): FunctionTool<INPUT, OUTPUT> {
  if (definition.parameters.type !== 'object' || definition.parameters.additionalProperties !== false) {
    throw new Error('This example only accepts a strict object parameters schema');
  }
  const needsApproval = definition.needsApproval ?? false;
  return {
    type: 'function',
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    strict: true,
    needsApproval: typeof needsApproval === 'function' ? needsApproval : async () => needsApproval,
    execute: definition.execute,
  };
}

/** Local stand-in for `RunToolApprovalItem`. Reviewers read `name`, `arguments`, and `agent.name`. */
class RunToolApprovalItem {
  readonly type = 'tool_approval_item' as const;
  constructor(
    readonly rawItem: FunctionCallItem,
    readonly agent: { name: string },
  ) {}
  get name(): string { return this.rawItem.name; }
  get arguments(): string { return this.rawItem.arguments; }
}

type RecordedDecision =
  | { status: 'approved' }
  | { status: 'rejected'; message?: string };

/** Local stand-in for `RunState`. `approve` and `reject` only record the reviewer's decision. */
class RunState {
  readonly #decisions = new Map<string, RecordedDecision>();
  constructor(readonly items: readonly RunToolApprovalItem[]) {}

  getInterruptions(): RunToolApprovalItem[] {
    return this.items.filter(item => !this.#decisions.has(item.rawItem.callId));
  }

  decision(callId: string): RecordedDecision | undefined {
    return this.#decisions.get(callId);
  }

  approve(interruption: RunToolApprovalItem, _options?: { alwaysApprove?: boolean }): void {
    // `alwaysApprove` is accepted so the call shape matches the SDK. It does not carry to another goal revision.
    this.#require(interruption);
    this.#decisions.set(interruption.rawItem.callId, { status: 'approved' });
  }

  reject(interruption: RunToolApprovalItem, options?: { alwaysReject?: boolean; message?: string }): void {
    this.#require(interruption);
    const decision: { status: 'rejected'; message?: string } = { status: 'rejected' };
    if (options?.message !== undefined) decision.message = options.message;
    this.#decisions.set(interruption.rawItem.callId, decision);
  }

  #require(interruption: RunToolApprovalItem): void {
    if (!this.items.some(item => item.rawItem.callId === interruption.rawItem.callId)) {
      throw new Error('This interruption is not pending on this run');
    }
  }
}

/** Local stand-in for `new Agent({ name, instructions, tools })`. */
class Agent {
  readonly name: string;
  readonly instructions: string;
  readonly tools: Array<FunctionTool<ReportInput, ReportReceipt>>;
  constructor(definition: {
    name: string;
    instructions: string;
    tools: Array<FunctionTool<ReportInput, ReportReceipt>>;
  }) {
    this.name = definition.name;
    this.instructions = definition.instructions;
    this.tools = definition.tools;
  }
}

interface RunResult {
  interruptions: RunToolApprovalItem[];
  state: RunState;
  finalOutput: string | null;
}

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let goalRevision = 1;
let sends = 0;
const committed = new Map<string, ReportReceipt>();
const held = new Map<string, { operation: BoundOperation; input: ReportInput }>();

const publishReport = tool<ReportInput, ReportReceipt>({
  name: 'publish_report',
  description: 'Publish one cited compatibility report for the current goal revision.',
  parameters: {
    type: 'object',
    properties: { report: { type: 'string', minLength: 20 } },
    required: ['report'],
    additionalProperties: false,
  },
  needsApproval: true,
  async execute(_input, _runContext, details) {
    const callId = details?.toolCall?.callId;
    if (!callId) throw new Error('execute requires the function call id');
    sends += 1;
    const receipt: ReportReceipt = { ok: true, reportId: `rpt_${callId}` };
    // The destination committed. A lost run result does not remove this receipt.
    committed.set(callId, receipt);
    return receipt;
  },
});

const agent = new Agent({
  name: 'Report publisher',
  instructions: 'Publish one cited compatibility report for the current goal revision, and only after approval.',
  tools: [publishReport],
});

const publishSpec: ToolSpec = {
  name: publishReport.name,
  description: publishReport.description,
  effect: 'write',
  parameters: publishReport.parameters,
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

function requireHeld(callId: string): { operation: BoundOperation; input: ReportInput } {
  const row = held.get(callId);
  if (!row) throw new Error(`no ledger row for ${callId}`);
  return row;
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

/** Record the reviewer's SDK decision only when this revision still accepts the operation. */
function review(
  state: RunState,
  interruption: RunToolApprovalItem,
  operation: BoundOperation,
  expectedRevision: number,
): { ok: true } | { ok: false; reason: ApprovalRefusal } {
  const approval = approveOperation({ goalRevision, expectedRevision, operation });
  if (!approval.ok) {
    state.reject(interruption, { message: approval.reason });
    return approval;
  }
  state.approve(interruption);
  operation.state = 'APPROVED';
  operation.approvedUntil = until;
  return approval;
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

/**
 * Local stand-in for `run()`. A string starts a turn. A `RunState` resumes one.
 * An in-flight write is looked up before the recorded approval is trusted.
 */
async function run(current: Agent, input: string | RunState, evidence: Array<Record<string, unknown>> = []): Promise<RunResult> {
  if (typeof input === 'string') {
    const call = await scriptedProposal(input, evidence);
    const parsed = reportOf(call);
    const operation: BoundOperation = {
      id: `${call.id}:r${goalRevision}`,
      revision: goalRevision,
      argsHash: canonicalHash(parsed),
      state: 'PROPOSED',
      approvedUntil: null,
    };
    const rawItem: FunctionCallItem = {
      type: 'function_call',
      name: call.name,
      callId: operation.id,
      arguments: JSON.stringify(parsed),
    };
    held.set(operation.id, { operation, input: parsed });
    const selected = current.tools.find(candidate => candidate.name === call.name);
    if (!selected) throw new Error(`Agent has no tool ${call.name}`);
    const pause = await selected.needsApproval({ goalRevision }, parsed, operation.id);
    if (!pause) throw new Error('publish_report must pause for approval before execute');
    const state = new RunState([new RunToolApprovalItem(rawItem, { name: current.name })]);
    return { interruptions: state.getInterruptions(), state, finalOutput: null };
  }

  const interruptions = input.getInterruptions();
  if (interruptions.length > 0) return { interruptions, state: input, finalOutput: null };

  let finalOutput: string | null = null;
  for (const item of input.items) {
    const row = requireHeld(item.rawItem.callId);
    const decision = input.decision(item.rawItem.callId);
    const write = decideWrite({
      goalRevision,
      terminal: false,
      operation: row.operation,
      argsHash: canonicalHash(row.input),
      now,
      lookupAvailable: true,
    });
    // The write may already have landed. Look it up before honoring approve or reject.
    if (write.action === 'lookup') {
      const receipt = committed.get(row.operation.id);
      if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
      continue;
    }
    if (decision?.status !== 'approved' || write.action !== 'dispatch') continue;
    const selected = current.tools.find(candidate => candidate.name === item.name);
    if (!selected) throw new Error(`Agent has no tool ${item.name}`);
    const receipt = await selected.execute(row.input, { goalRevision }, { toolCall: item.rawItem });
    finalOutput = await confirmedText(receipt);
  }
  return { interruptions: [], state: input, finalOutput };
}

const invalid = validateCall(
  { id: 'bad', name: 'publish_report', arguments: { report: 'too short', extra: true } },
  [publishSpec],
);
assert.equal(invalid.ok, false);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');
assert.equal(publishReport.type, 'function');
assert.equal(publishReport.strict, true);
assert.equal(
  await publishReport.needsApproval({ goalRevision: 1 }, { report: 'x'.repeat(20) }, 'call'),
  true,
);

const first = await run(
  agent,
  'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  [usersEvidence],
);
assert.equal(first.finalOutput, null);
assert.equal(first.interruptions.length, 1);
const interruption = first.interruptions[0];
if (!interruption) throw new Error('expected an approval interruption');
assert.equal(interruption.type, 'tool_approval_item');
assert.equal(interruption.agent.name, agent.name);
assert.equal(interruption.name, 'publish_report');
assert.equal(first.state.getInterruptions()[0]?.rawItem.callId, interruption.rawItem.callId);
const old = requireHeld(interruption.rawItem.callId);
assert.equal(canonicalHash(JSON.parse(interruption.arguments)), old.operation.argsHash);
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: old.operation, argsHash: old.operation.argsHash, now, lookupAvailable: true,
}).action, 'wait_for_approval');
assert.equal(sends, 0, 'A surfaced interruption is not a send');
console.log(`scripted proposal paused on needsApproval: ${interruption.name} ${interruption.rawItem.callId}`);

assert.deepEqual(review(first.state, interruption, old.operation, 1), { ok: true });
assert.equal(first.state.getInterruptions().length, 0);
assert.equal(old.operation.state, 'APPROVED');
const sent = await run(agent, first.state);
assert.equal(sent.interruptions.length, 0);
assert.equal(sends, 1);
const firstReceipt = committed.get(old.operation.id);
if (!firstReceipt) throw new Error('expected a committed receipt');
assert.equal(sent.finalOutput, `Compatibility report confirmed (receipt ${firstReceipt.reportId}).`);
console.log(`revision 1 approved; execute ran once: ${firstReceipt.reportId}`);

// The response never came back. The intent stays in flight. The goal then changes,
// before anyone approves this call again.
old.operation.state = 'IN_FLIGHT';
goalRevision = 2;
const stale = review(first.state, interruption, old.operation, 1);
assert.deepEqual(stale, { ok: false, reason: 'stale_revision' });
const rejected = first.state.decision(old.operation.id);
assert.equal(rejected?.status, 'rejected');
if (rejected?.status !== 'rejected') throw new Error('expected the stale approval to be rejected');
assert.equal(rejected.message, 'stale_revision');
assert.equal(sends, 1, 'Rejecting the stale approval must not send');
console.log('goal revised to 2 before the next approval; old approval rejected: stale_revision');

assert.equal(decideWrite({
  goalRevision, terminal: false, operation: old.operation, argsHash: old.operation.argsHash, now, lookupAvailable: true,
}).action, 'lookup');
const lookedUp = await run(agent, first.state);
assert.equal(lookedUp.interruptions.length, 0);
assert.equal(lookedUp.finalOutput, null, 'The recovered receipt does not finish revision 2');
assert.equal(sends, 1, 'The uncertain write is looked up, not sent again');
assert.equal(committed.get(old.operation.id)?.reportId, firstReceipt.reportId);
console.log(`lookup returned the pending receipt ${firstReceipt.reportId}; send count stayed 1`);
old.operation.state = 'CONFIRMED';
assert.equal(decideWrite({
  goalRevision, terminal: false, operation: old.operation, argsHash: old.operation.argsHash, now, lookupAvailable: true,
}).action, 'record_only');

const second = await run(
  agent,
  'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.',
  [usersEvidence, ordersEvidence],
);
assert.equal(second.interruptions.length, 1);
const nextInterruption = second.interruptions[0];
if (!nextInterruption) throw new Error('expected an approval interruption for revision 2');
const next = requireHeld(nextInterruption.rawItem.callId);
assert.notEqual(next.operation.id, old.operation.id);
assert.notEqual(next.operation.argsHash, old.operation.argsHash);
assert.equal(nextInterruption.name, 'publish_report');
assert.deepEqual(approveOperation({ goalRevision, expectedRevision: 2, operation: old.operation }), {
  ok: false, reason: 'stale_operation',
});
const resumedEarly = await run(agent, second.state);
assert.equal(resumedEarly.interruptions.length, 1);
assert.equal(resumedEarly.interruptions[0]?.rawItem.callId, next.operation.id);
assert.equal(sends, 1, 'The new revision needs its own approval before execute');
console.log(`revision 2 paused on needsApproval: ${nextInterruption.name} ${nextInterruption.rawItem.callId}`);

assert.deepEqual(review(second.state, nextInterruption, next.operation, 2), { ok: true });
const published = await run(agent, second.state);
assert.equal(published.interruptions.length, 0);
assert.equal(sends, 2, 'The new revision is a separate write and executes once');
const secondReceipt = committed.get(next.operation.id);
if (!secondReceipt) throw new Error('expected a receipt for revision 2');
assert.equal(published.finalOutput, `Compatibility report confirmed (receipt ${secondReceipt.reportId}).`);
assert.notEqual(secondReceipt.reportId, firstReceipt.reportId);
assert.equal(committed.size, 2);
assert.equal(committed.get(old.operation.id)?.reportId, firstReceipt.reportId);
console.log(`revision 2 approved; execute ran once: ${secondReceipt.reportId}`);

console.log('openai agents sdk tool: scripted proposal, stale approval rejected, in-flight write looked up, new revision approved and sent once');
