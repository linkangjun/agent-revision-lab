/**
 * LangGraph.js ToolNode shape, gated by a revision-bound approval.
 * Run: npx tsx examples/langgraph-tool-node.ts
 *
 * This offline example mimics LangGraph.js StateGraph and ToolNode.
 * The revision checks in ToolNode.invoke are custom to this example.
 * They run before tool.invoke and bind one call on the last AI message
 * to the planned operation. A stale plan returns to the agent for a new
 * proposal and approval. Resuming an unanswered in-flight call looks up
 * the existing receipt. There is no LangGraph SDK or checkpointer here.
 *
 * The model is scripted. The ledger is in memory and does not survive
 * a crash. The durable path is the Postgres worker.
 */
import assert from 'node:assert/strict';
import {
  approveOperation, canonicalHash, decideWrite, scriptedModel, validateCall,
  type BoundOperation, type ToolCall, type ToolSpec,
} from '../src/index.js';

const START = '__start__';
const END = '__end__';

interface ToolCallRequest {
  id: string;
  name: string;
  args: Record<string, unknown>;
  type: 'tool_call';
}

interface HumanMessage {
  type: 'human';
  content: string;
}

interface AIMessage {
  type: 'ai';
  content: string;
  tool_calls?: ToolCallRequest[];
}

interface ToolResultMessage {
  type: 'tool';
  content: string;
  tool_call_id: string;
  name: string;
  status: 'success' | 'error';
}

type GraphMessage = HumanMessage | AIMessage | ToolResultMessage;

type Deferred =
  | null
  | { action: 'wait_for_approval' }
  | { action: 'lookup' }
  | { action: 'reject'; reason: string };

interface GraphState {
  messages: GraphMessage[];
  goal: string;
  goalRevision: number;
  /** Revision the current tool call was planned against. Not one of the tool arguments. */
  plannedRevision: number | null;
  operation: BoundOperation | null;
  deferred: Deferred;
}

interface NodeResult {
  messages?: GraphMessage[];
  goal?: string;
  goalRevision?: number;
  plannedRevision?: number | null;
  operation?: BoundOperation | null;
  deferred?: Deferred;
  /** Stops the graph after this node. Stands in for `interrupt()` before a side effect. */
  interrupt?: boolean;
}

interface StructuredTool<INPUT, OUTPUT> {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  invoke: (input: INPUT, config?: { toolCallId?: string }) => Promise<OUTPUT>;
}

/** Local stand-in for `tool()` from `@langchain/core/tools`. Installing that package is left to the host app. */
function tool<INPUT extends Record<string, unknown>, OUTPUT>(
  func: (input: INPUT, config?: { toolCallId?: string }) => Promise<OUTPUT>,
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

type ReportInput = { report: string };
type ReportReceipt = { ok: true; reportId: string };

const now = Date.parse('2026-11-27T00:00:00.000Z');
const until = new Date(now + 5 * 60_000).toISOString();
let sends = 0;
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
  // The destination committed. A lost graph step does not remove this receipt.
  committed.set(toolCallId, receipt);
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

const GOAL_V1 = 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.';
const GOAL_V2 = 'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.';

function evidenceFor(goal: string): Array<Record<string, unknown>> {
  return /pagination/i.test(goal) ? [usersEvidence, ordersEvidence] : [usersEvidence];
}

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

function toolError(request: ToolCallRequest, reason: string): ToolResultMessage {
  return {
    type: 'tool',
    content: JSON.stringify({ deferred: true, reason }),
    tool_call_id: request.id,
    name: request.name,
    status: 'error',
  };
}

function toolSuccess(request: ToolCallRequest, receipt: ReportReceipt): ToolResultMessage {
  return {
    type: 'tool',
    content: JSON.stringify(receipt),
    tool_call_id: request.id,
    name: request.name,
    status: 'success',
  };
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

function requireOperation(state: GraphState): BoundOperation {
  if (!state.operation) throw new Error('tools node has no bound operation');
  if (state.plannedRevision !== state.operation.revision) {
    throw new Error('planned revision drifted from the operation');
  }
  return state.operation;
}

/**
 * Local stand-in for `ToolNode` from `@langchain/langgraph/prebuilt`.
 * The prebuilt node runs every tool call. This one runs the single write call
 * on the last AI message, and only after the current revision allows it.
 */
class ToolNode {
  constructor(private readonly tools: Array<StructuredTool<ReportInput, ReportReceipt>>) {}

  async invoke(state: GraphState): Promise<NodeResult> {
    const last = state.messages.at(-1);
    const calls = last?.type === 'ai' ? last.tool_calls : undefined;
    if (!calls?.length) throw new Error('ToolNode expects the last message to be an AI message with tool_calls');
    if (calls.length !== 1) throw new Error('This example\'s ToolNode runs one tool call');
    const request = calls[0];
    if (!request) throw new Error('ToolNode expects the last message to be an AI message with tool_calls');
    const selected = this.tools.find(candidate => candidate.name === request.name);
    if (!selected) throw new Error(`ToolNode has no tool ${request.name}`);
    const input = reportOf(asCall(request));
    const operation = requireOperation(state);
    if (request.id !== operation.id) throw new Error('tool call id does not match the bound operation');
    const argsHash = canonicalHash(input);
    if (argsHash !== operation.argsHash) throw new Error('tool arguments drifted from the bound operation');
    const decision = decideWrite({
      goalRevision: state.goalRevision,
      terminal: false,
      operation,
      argsHash,
      now,
      lookupAvailable: true,
    });
    // An in-flight write is looked up before the planned revision is judged.
    if (decision.action === 'lookup') {
      const receipt = committed.get(operation.id);
      if (!receipt) throw new Error('lookup found no receipt for the in-flight write');
      return { deferred: { action: 'lookup' }, messages: [toolSuccess(request, receipt)], interrupt: true };
    }
    if (decision.action === 'dispatch') {
      // Record intent in this in-memory ledger before the effect can commit or throw.
      operation.state = 'IN_FLIGHT';
      const receipt = await selected.invoke(input, { toolCallId: operation.id });
      return { deferred: null, messages: [toolSuccess(request, receipt)] };
    }
    if (decision.action === 'wait_for_approval') {
      return { deferred: { action: 'wait_for_approval' }, interrupt: true };
    }
    const approval = approveOperation({
      goalRevision: state.goalRevision,
      expectedRevision: state.plannedRevision ?? operation.revision,
      operation,
    });
    if (!approval.ok && approval.reason === 'stale_revision') {
      // The edge back to the agent node plans again. The write was not invoked.
      return { deferred: { action: 'reject', reason: approval.reason }, messages: [toolError(request, approval.reason)] };
    }
    if (!approval.ok) {
      return {
        deferred: { action: 'reject', reason: approval.reason },
        messages: [toolError(request, approval.reason)],
        interrupt: true,
      };
    }
    throw new Error(`tools node did not invoke the write: ${decision.action}`);
  }
}

type NodeAction = (state: GraphState) => Promise<NodeResult> | NodeResult;

/** Local stand-in for `new StateGraph(Annotation)`. Installing LangGraph is left to the host app. */
class StateGraph {
  readonly #nodes = new Map<string, NodeAction>();
  readonly #edges = new Map<string, string>();
  readonly #conditional = new Map<string, (state: GraphState) => string>();

  addNode(name: string, action: NodeAction | { invoke: NodeAction }): this {
    const fn = typeof action === 'function' ? action : (state: GraphState) => action.invoke(state);
    this.#nodes.set(name, fn);
    return this;
  }

  addEdge(from: string, to: string): this {
    this.#edges.set(from, to);
    return this;
  }

  addConditionalEdges(from: string, path: (state: GraphState) => string): this {
    this.#conditional.set(from, path);
    return this;
  }

  compile(): CompiledGraph {
    return new CompiledGraph(this.#nodes, this.#edges, this.#conditional);
  }
}

class CompiledGraph {
  /** Node names for this invoke. LangGraph's compiled graph does not return this list. */
  trace: string[] = [];

  constructor(
    private readonly nodes: Map<string, NodeAction>,
    private readonly edges: Map<string, string>,
    private readonly conditional: Map<string, (state: GraphState) => string>,
  ) {}

  async invoke(input: GraphState): Promise<GraphState> {
    let state: GraphState = { ...input, messages: input.messages.slice() };
    this.trace = [];
    let current = this.#route(START, state);
    for (let step = 0; step < 8; step += 1) {
      if (current === END) return state;
      const node = this.nodes.get(current);
      if (!node) throw new Error(`graph has no node ${current}`);
      this.trace.push(current);
      const update = await node(state);
      state = apply(state, update);
      if (update.interrupt) return state;
      current = this.#route(current, state);
    }
    throw new Error('graph exceeded 8 steps');
  }

  #route(from: string, state: GraphState): string {
    const path = this.conditional.get(from);
    if (path) return path(state);
    const next = this.edges.get(from);
    if (!next) throw new Error(`node ${from} has no outgoing edge`);
    return next;
  }
}

function apply(state: GraphState, update: NodeResult): GraphState {
  const next: GraphState = { ...state, messages: state.messages };
  if (update.messages) next.messages = state.messages.concat(update.messages);
  if (update.goal !== undefined) next.goal = update.goal;
  if (update.goalRevision !== undefined) next.goalRevision = update.goalRevision;
  if ('plannedRevision' in update) next.plannedRevision = update.plannedRevision ?? null;
  if ('operation' in update) next.operation = update.operation ?? null;
  if ('deferred' in update) next.deferred = update.deferred ?? null;
  return next;
}

/** An unanswered tool call resumes at the tools node. A finished agent message ends the graph. */
function entry(state: GraphState): string {
  const last = state.messages.at(-1);
  if (last?.type === 'ai' && last.content && !last.tool_calls?.length) return END;
  if (last?.type === 'ai' && last.tool_calls?.length) {
    const callId = last.tool_calls[0]?.id;
    const answered = state.messages.some(message => message.type === 'tool' && message.tool_call_id === callId);
    if (!answered) return 'tools';
  }
  return 'agent';
}

function routeAfterAgent(state: GraphState): string {
  const last = state.messages.at(-1);
  return last?.type === 'ai' && last.tool_calls?.length ? 'tools' : END;
}

async function scriptedProposal(goal: string, revision: number, evidence: Array<Record<string, unknown>>): Promise<ToolCall> {
  const reply = await scriptedModel.respond([
    { role: 'user', content: JSON.stringify({ revision, goal }) },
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

/** Agent node. It plans a tool call bound to the current revision. It does not invoke the write. */
async function agentNode(state: GraphState): Promise<NodeResult> {
  const last = state.messages.at(-1);
  if (last?.type === 'tool' && last.status === 'success') {
    const receipt = parseReceipt(last.content);
    if (!receipt) throw new Error('tool success was not a receipt');
    if (state.operation?.revision !== state.goalRevision) {
      throw new Error('a receipt from another revision cannot finish the current goal');
    }
    return { messages: [{ type: 'ai', content: await confirmedText(receipt) }], deferred: null };
  }
  const canPlan = !last || last.type === 'human' || (last.type === 'tool' && last.status === 'error');
  if (!canPlan) throw new Error('agent node has nothing to plan');
  const call = await scriptedProposal(state.goal, state.goalRevision, evidenceFor(state.goal));
  const input = reportOf(call);
  const operation: BoundOperation = {
    id: `${call.id}:r${state.goalRevision}`,
    revision: state.goalRevision,
    argsHash: canonicalHash(input),
    state: 'PROPOSED',
    approvedUntil: null,
  };
  const message: AIMessage = {
    type: 'ai',
    content: '',
    tool_calls: [{ id: operation.id, name: call.name, args: input, type: 'tool_call' }],
  };
  return { messages: [message], plannedRevision: state.goalRevision, operation, deferred: null };
}

const toolsNode = new ToolNode([publishReport]);
const graph = new StateGraph()
  .addNode('agent', agentNode)
  .addNode('tools', toolsNode)
  .addConditionalEdges(START, entry)
  .addConditionalEdges('agent', routeAfterAgent)
  .addEdge('tools', 'agent')
  .compile();

const blank = (messages: GraphMessage[], operation: BoundOperation): GraphState => ({
  messages,
  goal: GOAL_V1,
  goalRevision: 1,
  plannedRevision: 1,
  operation,
  deferred: null,
});

const unused: BoundOperation = {
  id: 'bad:r1', revision: 1, argsHash: 'unused', state: 'APPROVED', approvedUntil: until,
};
await assert.rejects(
  () => toolsNode.invoke(blank([{
    type: 'ai',
    content: '',
    tool_calls: [{ id: 'bad', name: 'publish_report', args: { report: 'too short', extra: true }, type: 'tool_call' }],
  }], unused)),
  /Invalid tool arguments/,
);
await assert.rejects(
  () => toolsNode.invoke(blank([{ type: 'human', content: 'no tool call' }], unused)),
  /tool_calls/,
);
assert.equal(sends, 0, 'Invalid arguments must not execute the write');
assert.equal(committed.size, 0);
assert.equal(publishReport.name, 'publish_report');

let state: GraphState = {
  messages: [{ type: 'human', content: GOAL_V1 }],
  goal: GOAL_V1,
  goalRevision: 1,
  plannedRevision: null,
  operation: null,
  deferred: null,
};
state = await graph.invoke(state);
assert.deepEqual(graph.trace, ['agent', 'tools']);
assert.deepEqual(state.deferred, { action: 'wait_for_approval' });
assert.equal(state.plannedRevision, 1);
assert.equal(state.operation?.revision, 1);
assert.equal(state.operation?.state, 'PROPOSED');
assert.equal(sends, 0, 'A proposal that reaches the tools node is not a send');
const planned = state.operation;
if (!planned) throw new Error('expected a planned operation');
const plannedCall = state.messages.at(-1);
if (plannedCall?.type !== 'ai' || plannedCall.tool_calls?.[0]?.id !== planned.id) {
  throw new Error('expected the planned tool call to be unanswered');
}
console.log(`scripted proposal paused in the tools node: ${plannedCall.tool_calls[0].name} ${planned.id}`);

// The goal changes before the tools node runs that call. The call stays planned against revision 1.
state.goal = GOAL_V2;
state.goalRevision = 2;
state = await graph.invoke(state);
assert.deepEqual(graph.trace, ['tools', 'agent', 'tools']);
assert.equal(sends, 0, 'The stale tool call must not invoke the write');
const deferredCall = state.messages.find((message): message is ToolResultMessage =>
  message.type === 'tool' && message.tool_call_id === planned.id);
if (!deferredCall) throw new Error('expected the tools node to answer the stale call');
assert.equal(deferredCall.status, 'error');
assert.deepEqual(JSON.parse(deferredCall.content), { deferred: true, reason: 'stale_revision' });
assert.deepEqual(approveOperation({ goalRevision: 2, expectedRevision: 2, operation: planned }), {
  ok: false, reason: 'stale_operation',
});
assert.equal(state.plannedRevision, 2);
assert.equal(state.operation?.revision, 2);
assert.equal(state.operation?.state, 'PROPOSED');
assert.notEqual(state.operation?.id, planned.id);
assert.notEqual(state.operation?.argsHash, planned.argsHash);
assert.deepEqual(state.deferred, { action: 'wait_for_approval' });
const replanned = state.operation;
if (!replanned) throw new Error('expected a replanned operation');
const replannedCall = state.messages.at(-1);
if (replannedCall?.type !== 'ai' || !replannedCall.tool_calls?.length) throw new Error('expected a replanned tool call');
assert.equal(replannedCall.tool_calls[0]?.id, replanned.id);
assert.equal(sends, 0, 'The new revision needs its own approval before tool.invoke');
console.log('goal revised to 2 before the tools node ran; stale tool call deferred: stale_revision');
console.log(`revision 2 paused for approval: ${replannedCall.tool_calls[0].name} ${replanned.id}`);

assert.deepEqual(approveOperation({ goalRevision: state.goalRevision, expectedRevision: 2, operation: replanned }), { ok: true });
replanned.state = 'APPROVED';
replanned.approvedUntil = until;
const call = replannedCall.tool_calls[0];
const unrelated = { ...replannedCall, tool_calls: [{ ...call, id: 'another-call' }] };
await assert.rejects(() => toolsNode.invoke({ ...state, messages: [unrelated] }), /call id/);
assert.equal(sends, 0, 'Identical arguments do not authorize a different call');
state = await graph.invoke(state);
assert.deepEqual(graph.trace, ['tools', 'agent']);
assert.equal(sends, 1, 'The current revision is sent once from the tools node');
assert.equal(state.deferred, null);
const finalMessage = state.messages.at(-1);
const receipt = committed.get(replanned.id);
if (!receipt) throw new Error('expected a committed receipt');
if (finalMessage?.type !== 'ai') throw new Error('expected the agent node to finish after the receipt');
assert.equal(finalMessage.content, `Compatibility report confirmed (receipt ${receipt.reportId}).`);
assert.equal(committed.size, 1);
console.log(`revision 2 approved; tool.invoke ran once: ${receipt.reportId}`);

const immediateRetry = await toolsNode.invoke({ ...state, messages: [replannedCall] });
assert.equal(sends, 1, 'An immediate retry must not invoke the same write twice');
assert.deepEqual(immediateRetry.deferred, { action: 'lookup' });

// Discard the graph step that carried the receipt. The already-recorded intent is looked up.
await assert.rejects(() => toolsNode.invoke({ ...state, messages: [unrelated] }), /call id/);
const changed = { ...replannedCall, tool_calls: [{ ...call, args: { report: 'A different compatibility report.' } }] };
await assert.rejects(() => toolsNode.invoke({ ...state, messages: [changed] }), /arguments/);
const lookedUp = await toolsNode.invoke({
  ...state,
  messages: [replannedCall],
  operation: replanned,
  plannedRevision: replanned.revision,
  deferred: null,
});
assert.deepEqual(lookedUp.deferred, { action: 'lookup' });
assert.equal(lookedUp.interrupt, true);
assert.equal(sends, 1, 'The uncertain write is looked up, not sent again');
const lookedUpMessage = lookedUp.messages?.[0];
if (lookedUpMessage?.type !== 'tool') throw new Error('expected a lookup tool message');
assert.equal(parseReceipt(lookedUpMessage.content)?.reportId, receipt.reportId);
assert.equal(committed.get(replanned.id)?.reportId, receipt.reportId);
console.log(`lookup returned the pending receipt ${receipt.reportId}; send count stayed 1`);
replanned.state = 'CONFIRMED';
assert.equal(decideWrite({
  goalRevision: 3, terminal: false, operation: replanned, argsHash: replanned.argsHash, now, lookupAvailable: true,
}).action, 'record_only');

// Inject a lost response after commit, while retaining the in-memory operation ledger.
const faultOperation: BoundOperation = { ...replanned, id: `${replanned.id}:lost`, state: 'APPROVED' };
const faultMessage: AIMessage = {
  ...replannedCall,
  tool_calls: [{ ...call, id: faultOperation.id }],
};
const faultState: GraphState = { ...state, messages: [faultMessage], operation: faultOperation };
const faultNode = new ToolNode([{
  ...publishReport,
  async invoke(input, config) {
    assert.equal(faultOperation.state, 'IN_FLIGHT', 'The host must mark intent before tool.invoke');
    await publishReport.invoke(input, config);
    throw new Error('synthetic receipt lost after commit');
  },
}]);
await assert.rejects(() => faultNode.invoke(faultState), /synthetic receipt lost after commit/);
assert.equal(faultOperation.state, 'IN_FLIGHT', 'A failed receipt must not reopen approval');
assert.equal(sends, 2);
const faultReceipt = committed.get(faultOperation.id);
if (!faultReceipt) throw new Error('expected the synthetic destination to have committed');
const faultRecovery = await faultNode.invoke(faultState);
assert.deepEqual(faultRecovery.deferred, { action: 'lookup' });
assert.equal(sends, 2, 'Recovery after commit must not invoke the write again');
const faultResult = faultRecovery.messages?.[0];
if (faultResult?.type !== 'tool') throw new Error('expected a recovered tool result');
assert.equal(parseReceipt(faultResult.content)?.reportId, faultReceipt.reportId);
console.log('lost receipt after commit: retry looked up the same operation without another tool.invoke');

console.log('langgraph tool node: stale plan deferred, re-plan on the current revision approved and sent once');
