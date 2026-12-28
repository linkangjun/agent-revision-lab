// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { approveOperation, decideWrite } from '../src/policy';
import { evaluatePlayground, playgroundPresets } from '../web/PolicyPlayground';
import { ReplayApp, resetReplaySession } from '../web/replay-app';
import { resolveReplayScenario } from '../web/replay';

afterEach(() => {
  cleanup();
  resetReplaySession();
  delete (globalThis as { __ARL_REPLAY__?: unknown }).__ARL_REPLAY__;
});

function resultJson(name: 'approveOperation result' | 'decideWrite result') {
  return JSON.parse(screen.getByLabelText(name).textContent ?? '');
}

async function openPlayground() {
  render(<ReplayApp search="?scenario=playground" />);
  expect(screen.getByRole('heading', { name: 'Policy playground' })).toBeTruthy();
}

describe('policy playground navigation', () => {
  it('recognizes the playground deep link without changing recorded defaults', () => {
    expect(resolveReplayScenario('?scenario=playground')).toBe('playground');
    expect(resolveReplayScenario('scenario=playground')).toBe('playground');
    expect(resolveReplayScenario('')).toBe('goal-revision');
    expect(resolveReplayScenario('?scenario=missing-receipt')).toBe('missing-receipt');
  });

  it('renders the playground and live helper output for ?scenario=playground', async () => {
    await openPlayground();
    expect(screen.getByRole('link', { name: 'Policy playground' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Goal revision (stale approval)' }).getAttribute('href')).toBe('.');
    expect(screen.getByText(/real in-memory helpers from/i)).toBeTruthy();
    expect(screen.getAllByText(/does not start Postgres or DBOS, call a model, or dispatch a write/i).length).toBeGreaterThan(0);
    expect(resultJson('approveOperation result')).toEqual({ ok: true });
    expect(resultJson('decideWrite result')).toEqual({ action: 'wait_for_approval' });
    expect(screen.getByText(/The write may not be dispatched/)).toBeTruthy();
    expect(screen.getByLabelText('approveOperation result').textContent).toContain('"ok": true');
    expect(screen.getByText(/const approval = approveOperation/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start run' })).toBeNull();
  });
});

describe('policy playground presets and controls', () => {
  it.each([[1, 2], [2, 1]])('describes a confirmed receipt for goal %s and operation %s as a different revision', async (goal, operation) => {
    const user = userEvent.setup();
    await openPlayground();
    await user.click(screen.getByRole('radio', { name: 'CONFIRMED' }));
    await user.click(within(screen.getByRole('group', { name: 'goalRevision' })).getByRole('radio', { name: String(goal) }));
    await user.click(within(screen.getByRole('group', { name: 'operation.revision' })).getByRole('radio', { name: String(operation) }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'record_only' });
    expect(screen.getByText(/A confirmed receipt belongs to a different goal revision/)).toBeTruthy();
    expect(screen.getByText(/The write may not be dispatched/)).toBeTruthy();
  });

  it('matches src/policy.ts for every preset', async () => {
    const user = userEvent.setup();
    await openPlayground();
    const now = Date.now();

    for (const preset of playgroundPresets) {
      await user.click(screen.getByRole('button', { name: preset.title }));
      expect(screen.getByRole('button', { name: preset.title }).getAttribute('aria-current')).toBe('true');
      const evaluated = evaluatePlayground(preset.inputs, now);
      expect(resultJson('approveOperation result')).toEqual(approveOperation({
        goalRevision: preset.inputs.goalRevision,
        expectedRevision: preset.inputs.expectedRevision,
        operation: evaluated.operation,
      }));
      expect(resultJson('decideWrite result')).toEqual(decideWrite({
        goalRevision: preset.inputs.goalRevision,
        terminal: preset.inputs.terminal,
        operation: evaluated.operation,
        argsHash: evaluated.argsHash,
        now,
        lookupAvailable: preset.inputs.lookupAvailable,
      }));
    }
  });

  it('updates decideWrite immediately when lookup, terminal, arguments, or expiry change', async () => {
    const user = userEvent.setup();
    await openPlayground();

    await user.click(screen.getByRole('button', { name: 'Crash with missing receipt' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'lookup' });
    await user.click(screen.getByLabelText('lookupAvailable'));
    expect(resultJson('decideWrite result')).toEqual({ action: 'wait_for_reconciliation', reason: 'no_lookup' });
    await user.click(screen.getByLabelText('lookupAvailable'));
    expect(resultJson('decideWrite result')).toEqual({ action: 'lookup' });

    await user.click(screen.getByRole('radio', { name: 'APPROVED' }));
    const goalRevision = screen.getByRole('group', { name: 'goalRevision' });
    await user.click(within(goalRevision).getByRole('radio', { name: '1' }));
    const expectedRevision = screen.getByRole('group', { name: 'expectedRevision' });
    await user.click(within(expectedRevision).getByRole('radio', { name: '1' }));
    const operationRevision = screen.getByRole('group', { name: 'operation.revision' });
    await user.click(within(operationRevision).getByRole('radio', { name: '1' }));
    await user.click(screen.getByLabelText('terminal (run cancelled)'));
    expect(resultJson('decideWrite result')).toEqual({ action: 'dispatch' });

    await user.click(screen.getByLabelText('terminal (run cancelled)'));
    expect(resultJson('decideWrite result')).toEqual({ action: 'reject', reason: 'terminal' });
    await user.click(screen.getByLabelText('terminal (run cancelled)'));
    expect(resultJson('decideWrite result')).toEqual({ action: 'dispatch' });

    await user.click(screen.getByRole('radio', { name: 'mutated argsHash' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'reject', reason: 'args_mismatch' });
    await user.click(screen.getByRole('radio', { name: 'matching argsHash' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'dispatch' });

    await user.click(screen.getByRole('radio', { name: 'expired (-1m)' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'reject', reason: 'expired' });
    await user.click(screen.getByRole('radio', { name: 'unreadable ("not-a-date")' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'reject', reason: 'expired' });
    await user.click(screen.getByRole('radio', { name: 'null' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'reject', reason: 'expired' });
    await user.click(screen.getByRole('radio', { name: 'valid (+5m)' }));
    expect(resultJson('decideWrite result')).toEqual({ action: 'dispatch' });
    expect(screen.getByText(/The write may be dispatched/)).toBeTruthy();
  });
});
