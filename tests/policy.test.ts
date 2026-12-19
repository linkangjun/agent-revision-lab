import { describe, expect, it } from 'vitest';
import { approveOperation, decideWrite, type BoundOperation } from '../src/policy.js';

const now = Date.parse('2026-11-27T00:00:00.000Z');
const operation = (overrides: Partial<BoundOperation> = {}): BoundOperation => ({
  id: 'op-1', revision: 1, argsHash: 'hash', state: 'PROPOSED', approvedUntil: null, ...overrides,
});

describe('approveOperation', () => {
  it('rejects an approval whose expected revision is behind the goal', () => {
    expect(approveOperation({ goalRevision: 2, expectedRevision: 1, operation: operation() })).toEqual({
      ok: false, reason: 'stale_revision',
    });
  });

  it('rejects the previous proposal even when the command names the new revision', () => {
    expect(approveOperation({
      goalRevision: 2, expectedRevision: 2, operation: operation({ state: 'ABANDONED' }),
    })).toEqual({ ok: false, reason: 'stale_operation' });
  });

  it('accepts the proposal on the current revision', () => {
    expect(approveOperation({ goalRevision: 1, expectedRevision: 1, operation: operation() })).toEqual({ ok: true });
  });
});

describe('decideWrite', () => {
  const base = { goalRevision: 1, terminal: false, argsHash: 'hash', now, lookupAvailable: true };

  it('looks up an in-flight write and does not treat a missing lookup as permission to send it', () => {
    expect(decideWrite({ ...base, operation: operation({ state: 'IN_FLIGHT' }) })).toEqual({ action: 'lookup' });
    expect(decideWrite({
      ...base, lookupAvailable: false, operation: operation({ state: 'IN_FLIGHT' }),
    })).toEqual({ action: 'wait_for_reconciliation', reason: 'no_lookup' });
  });

  it('keeps looking up a receipt after the run is cancelled', () => {
    expect(decideWrite({
      ...base, terminal: true, operation: operation({ state: 'IN_FLIGHT' }),
    })).toEqual({ action: 'lookup' });
    expect(decideWrite({
      ...base, terminal: true, operation: operation(),
    })).toEqual({ action: 'reject', reason: 'terminal' });
  });

  it('records an older confirmed receipt without applying it to the new goal', () => {
    expect(decideWrite({
      ...base, goalRevision: 2, operation: operation({ state: 'CONFIRMED' }),
    })).toEqual({ action: 'record_only' });
    expect(decideWrite({
      ...base, goalRevision: 2, operation: operation({ state: 'UNKNOWN' }),
    })).toEqual({ action: 'wait_for_reconciliation', reason: 'unknown' });
  });

  it('rejects an unreadable expiry or a non-finite clock without blocking reconciliation', () => {
    const approved = operation({ state: 'APPROVED', approvedUntil: 'not-a-date' });
    const expired = { action: 'reject', reason: 'expired' };
    expect(decideWrite({ ...base, operation: approved })).toEqual(expired);
    const valid = operation({ state: 'APPROVED', approvedUntil: new Date(now + 60_000).toISOString() });
    for (const clock of [NaN, -Infinity, Infinity]) {
      expect(decideWrite({ ...base, operation: valid, now: clock })).toEqual(expired);
    }
    expect(decideWrite({
      ...base, now: NaN, operation: { ...approved, state: 'IN_FLIGHT' },
    })).toEqual({ action: 'lookup' });
  });

  it('dispatches only a current unexpired approval of the same arguments', () => {
    const approved = operation({
      state: 'APPROVED', approvedUntil: new Date(now + 60_000).toISOString(),
    });
    expect(decideWrite({ ...base, operation: approved })).toEqual({ action: 'dispatch' });
    expect(decideWrite({ ...base, now: now + 60_000, operation: approved })).toEqual({ action: 'reject', reason: 'expired' });
    expect(decideWrite({ ...base, argsHash: 'other', operation: approved })).toEqual({ action: 'reject', reason: 'args_mismatch' });
  });
});
