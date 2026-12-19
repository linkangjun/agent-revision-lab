export type OperationState = 'PROPOSED' | 'APPROVED' | 'IN_FLIGHT' | 'UNKNOWN' | 'CONFIRMED' | 'ABANDONED';

export interface BoundOperation {
  id: string;
  revision: number;
  argsHash: string;
  state: OperationState;
  approvedUntil?: string | null;
}

export type ApprovalRefusal = 'stale_revision' | 'stale_operation';

/** An approval is for one proposal on the current goal revision. */
export function approveOperation(input: {
  goalRevision: number;
  expectedRevision: number;
  operation: BoundOperation;
}): { ok: true } | { ok: false; reason: ApprovalRefusal } {
  if (input.expectedRevision !== input.goalRevision) return { ok: false, reason: 'stale_revision' };
  if (input.operation.state !== 'PROPOSED' || input.operation.revision !== input.goalRevision) {
    return { ok: false, reason: 'stale_operation' };
  }
  return { ok: true };
}

/** A new dispatch requires positive evidence that the approval is still valid. */
export function approvalIsCurrent(approvedUntil: BoundOperation['approvedUntil'], now: number): boolean {
  return typeof approvedUntil === 'string' && Number.isFinite(now) && Date.parse(approvedUntil) > now;
}

export type WriteDecision =
  | { action: 'wait_for_approval' }
  | { action: 'dispatch' }
  | { action: 'lookup' }
  | { action: 'wait_for_reconciliation'; reason: 'no_lookup' | 'unknown' }
  | { action: 'record_only' }
  | { action: 'apply_receipt' }
  | { action: 'reject'; reason: 'expired' | 'args_mismatch' | 'abandoned' | 'terminal' };

/**
 * What may happen to a write that is already on the ledger.
 * An in-flight operation is looked up or held for reconciliation before any other decision.
 * A confirmed receipt from an older revision is recorded and does not count as success for the current goal.
 * This function does not send the write and does not persist anything.
 */
export function decideWrite(input: {
  goalRevision: number;
  terminal: boolean;
  operation: BoundOperation;
  argsHash: string;
  now: number;
  lookupAvailable: boolean;
}): WriteDecision {
  const operation = input.operation;
  if (operation.state === 'IN_FLIGHT') {
    return input.lookupAvailable
      ? { action: 'lookup' }
      : { action: 'wait_for_reconciliation', reason: 'no_lookup' };
  }
  if (operation.state === 'CONFIRMED') {
    return operation.revision === input.goalRevision ? { action: 'apply_receipt' } : { action: 'record_only' };
  }
  if (operation.state === 'UNKNOWN') return { action: 'wait_for_reconciliation', reason: 'unknown' };
  if (input.terminal) return { action: 'reject', reason: 'terminal' };
  if (operation.state === 'ABANDONED' || operation.revision !== input.goalRevision) {
    return { action: 'reject', reason: 'abandoned' };
  }
  if (operation.state === 'PROPOSED') return { action: 'wait_for_approval' };
  if (operation.argsHash !== input.argsHash) return { action: 'reject', reason: 'args_mismatch' };
  if (!approvalIsCurrent(operation.approvedUntil, input.now)) {
    return { action: 'reject', reason: 'expired' };
  }
  return { action: 'dispatch' };
}
