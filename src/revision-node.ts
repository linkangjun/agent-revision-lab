import { approveOperation, decideWrite, type BoundOperation, type WriteDecision } from './policy.js';

/** State a graph node can read. LangGraph.js can store the same fields on its annotation. */
export interface RevisionState {
  goalRevision: number;
  expectedRevision: number;
  terminal: boolean;
  operation: BoundOperation;
  argsHash: string;
  now: number;
  lookupAvailable: boolean;
}

export interface RevisionUpdate {
  approval: ReturnType<typeof approveOperation>;
  write: WriteDecision;
}

/** Pure node body. It does not call a model or send a tool. */
export function revisionNode(state: RevisionState): RevisionUpdate {
  return {
    approval: approveOperation({
      goalRevision: state.goalRevision,
      expectedRevision: state.expectedRevision,
      operation: state.operation,
    }),
    write: decideWrite(state),
  };
}

export interface NodeGraph<State> {
  addNode(name: string, action: (state: State) => RevisionUpdate): NodeGraph<State>;
}

/** Register {@link revisionNode} on any graph with LangGraph's addNode shape. */
export function addRevisionNode<State extends RevisionState>(graph: NodeGraph<State>, name = 'revision'): NodeGraph<State> {
  return graph.addNode(name, revisionNode);
}
