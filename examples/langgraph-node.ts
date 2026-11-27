/**
 * LangGraph.js node wrapper.
 * Run: npx tsx examples/langgraph-node.ts
 *
 * This file does not depend on @langchain/langgraph. The registration matches
 * StateGraph.addNode. In an app that installs LangGraph:
 *
 *   import { StateGraph, START, END } from '@langchain/langgraph';
 *   import { addRevisionNode } from 'agent-revision-lab';
 *   addRevisionNode(new StateGraph(Annotation) as never)
 *     .addEdge(START, 'revision')
 *     .addEdge('revision', END);
 */
import assert from 'node:assert/strict';
import { addRevisionNode, type RevisionState, type RevisionUpdate } from '../src/index.js';

class TinyGraph {
  readonly nodes = new Map<string, (state: RevisionState) => RevisionUpdate>();
  addNode(name: string, action: (state: RevisionState) => RevisionUpdate) {
    this.nodes.set(name, action);
    return this;
  }
  invoke(state: RevisionState): RevisionUpdate {
    const node = this.nodes.get('revision');
    if (!node) throw new Error('revision node was not registered');
    return node(state);
  }
}

const graph = new TinyGraph();
addRevisionNode(graph);
const now = Date.parse('2026-11-27T00:00:00.000Z');
const stale = graph.invoke({
  goalRevision: 2,
  expectedRevision: 1,
  terminal: false,
  operation: { id: 'report:r1', revision: 1, argsHash: 'hash', state: 'PROPOSED', approvedUntil: null },
  argsHash: 'hash',
  now,
  lookupAvailable: true,
});
assert.equal(stale.approval.ok, false);
if (!stale.approval.ok) assert.equal(stale.approval.reason, 'stale_revision');

const recovered = graph.invoke({
  goalRevision: 2,
  expectedRevision: 2,
  terminal: false,
  operation: { id: 'report:r1', revision: 1, argsHash: 'hash', state: 'IN_FLIGHT', approvedUntil: null },
  argsHash: 'hash',
  now,
  lookupAvailable: false,
});
assert.deepEqual(recovered.write, { action: 'wait_for_reconciliation', reason: 'no_lookup' });

console.log('langgraph node: stale revision refused, in-flight write waits when lookup is unavailable');
