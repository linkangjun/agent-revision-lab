// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, RunDetail } from '../src/contracts';
import { ReplayApp, resetReplaySession } from '../web/replay-app';
import {
  createReplay,
  replayScenarios,
  resolveReplayScenario,
  type ReplayFrame,
} from '../web/replay';
import { frames as recordedGoalRevision, missingReceiptFrames } from '../web/replay-frames';

const now = '2026-11-27T00:00:00.000Z';
const run = (revision: number, status: Run['status']): Run => ({
  id: 'run-recorded', goal: 'Compare', revision, status, model: 'scripted', scenario: 'clean',
  turns: 1, maxTurns: 12, deadline: now, messages: [], pending: [], final: null, error: null,
  context: null, createdAt: now, updatedAt: now,
});
const detail = (revision: number, status: Run['status']): RunDetail => ({
  run: run(revision, status), operations: [], events: [], reports: [],
});
const frames: ReplayFrame[] = [
  { runs: [], detail: null },
  { runs: [run(1, 'WAITING_APPROVAL')], detail: detail(1, 'WAITING_APPROVAL') },
  { runs: [run(2, 'SUCCEEDED')], detail: detail(2, 'SUCCEEDED') },
];

const start = { method: 'POST' };
const revise = { method: 'POST', body: JSON.stringify({ kind: 'revise' }) };
const approve = { method: 'POST', body: JSON.stringify({ kind: 'approve' }) };

afterEach(() => {
  cleanup();
  resetReplaySession();
  delete (globalThis as { __ARL_REPLAY__?: unknown }).__ARL_REPLAY__;
});

describe('recorded demo replay', () => {
  it('starts empty and advances one saved frame per recorded action', async () => {
    const replay = createReplay(frames, ['start', 'revise']);
    expect(await replay.handle('/api/runs')).toEqual([]);
    expect(await replay.handle('/api/runs', start)).toEqual({ id: 'run-recorded' });
    expect(await replay.handle('/api/runs/run-recorded')).toMatchObject({ run: { revision: 1, status: 'WAITING_APPROVAL' } });
    expect(await replay.handle('/api/runs/run-recorded/commands', revise)).toMatchObject({ revision: 2, status: 'SUCCEEDED' });
    expect(replay.index).toBe(2);
    await expect(replay.handle('/api/runs/run-recorded/commands', revise)).rejects.toThrow(/restart replay/i);
    expect(replay.index).toBe(2);
  });

  it('keeps the recorded frame when an unrelated write, wrong run, or premature approval is attempted', async () => {
    const replay = createReplay(frames, ['start', 'revise']);
    await expect(replay.handle('/not-a-replay-route', start)).rejects.toThrow();
    expect(replay.index).toBe(0);
    await replay.handle('/api/runs', start);
    await expect(replay.handle('/api/runs/run-recorded/commands', approve)).rejects.toThrow(/revise goal/i);
    await expect(replay.handle('/api/runs/another-run/commands', revise)).rejects.toThrow();
    expect(replay.index).toBe(1);
    await replay.handle('/api/runs/run-recorded/commands', revise);
    expect(replay.index).toBe(2);
  });

  it('walks the saved goal-revision recording through revise and approve', async () => {
    const replay = createReplay(recordedGoalRevision, replayScenarios['goal-revision'].actions);
    const started = await replay.handle<{ id: string }>('/api/runs', start);
    const waiting = await replay.handle<RunDetail>(`/api/runs/${started.id}`);
    expect(waiting.run.status).toBe('WAITING_APPROVAL');
    await expect(replay.handle(`/api/runs/${started.id}/commands`, approve)).rejects.toThrow(/revise goal/i);
    const revised = await replay.handle<Run>(`/api/runs/${started.id}/commands`, revise);
    expect(revised).toMatchObject({ revision: 2, status: 'WAITING_APPROVAL' });
    const afterRevise = await replay.handle<RunDetail>(`/api/runs/${started.id}`);
    expect(afterRevise.operations.some(operation => operation.state === 'ABANDONED')).toBe(true);
    const done = await replay.handle<Run>(`/api/runs/${started.id}/commands`, approve);
    expect(done.status).toBe('SUCCEEDED');
  });

  it('walks the saved missing-receipt recording through crash, lookup, and a single write', async () => {
    const selected = replayScenarios['missing-receipt'];
    const replay = createReplay(missingReceiptFrames, selected.actions, selected.hints);
    const started = await replay.handle<{ id: string }>('/api/runs', start);
    await expect(replay.handle(`/api/runs/${started.id}/commands`, revise)).rejects.toThrow(/approve write/i);
    expect(replay.index).toBe(1);
    await replay.handle(`/api/runs/${started.id}/commands`, approve);
    const crashed = await replay.handle<RunDetail>(`/api/runs/${started.id}`);
    expect(crashed.run.status).toBe('RUNNING');
    expect(crashed.operations).toMatchObject([{ state: 'IN_FLIGHT', attempts: 1, result: null }]);
    expect(crashed.reports).toHaveLength(1);
    expect(crashed.events.some(event => event.type === 'operation.dispatched')).toBe(true);
    expect(crashed.events.some(event => event.type === 'operation.recovered')).toBe(false);
    await expect(replay.handle(`/api/runs/${started.id}/commands`, approve)).rejects.toThrow(/continue recording/i);
    expect(replay.expected).toBe('recover');
    await replay.handle('/api/replay/continue', start);
    const done = await replay.handle<RunDetail>(`/api/runs/${started.id}`);
    expect(done.run.status).toBe('SUCCEEDED');
    expect(done.operations).toMatchObject([{ state: 'CONFIRMED', attempts: 1 }]);
    expect(done.reports).toHaveLength(1);
    expect(done.events.filter(event => event.type === 'operation.dispatched')).toHaveLength(1);
    expect(done.events).toContainEqual(expect.objectContaining({
      type: 'operation.recovered',
      detail: expect.objectContaining({ staleForCurrentGoal: false }),
    }));
  });

  it('defaults to the goal-revision scenario and accepts a missing-receipt deep link', () => {
    expect(resolveReplayScenario('')).toBe('goal-revision');
    expect(resolveReplayScenario('?scenario=goal-revision')).toBe('goal-revision');
    expect(resolveReplayScenario('?scenario=missing-receipt')).toBe('missing-receipt');
    expect(resolveReplayScenario('scenario=missing-receipt')).toBe('missing-receipt');
    expect(resolveReplayScenario('?scenario=unknown')).toBe('goal-revision');
  });
});

describe('recorded demo scenario switcher', () => {
  it('defaults to the goal-revision guide and links to the crash recording', async () => {
    render(<ReplayApp search="" />);
    expect(screen.getByRole('navigation', { name: 'Recorded scenarios' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Goal revision (stale approval)' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Missing receipt after crash (lookup, not resend)' }).getAttribute('href')).toBe('?scenario=missing-receipt');
    expect(screen.getByText(/recorded offline walkthrough with synthetic data/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View on GitHub' }).getAttribute('href')).toBe('https://github.com/linkangjun/agent-revision-lab');
    expect(screen.queryByRole('button', { name: 'Continue recording' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Start run' })).toBeTruthy();
  });

  it('opens the missing-receipt recording from the query string and continues after approval', async () => {
    const user = userEvent.setup();
    render(<ReplayApp search="?scenario=missing-receipt" />);
    expect(screen.getByRole('link', { name: 'Missing receipt after crash (lookup, not resend)' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText(/does not start Postgres or DBOS/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'tests/integration/durable.test.ts' })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Start run' }));
    await user.click(await screen.findByRole('button', { name: 'Approve write' }));
    expect(await screen.findByText('In flight', { selector: '.operation-state' })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Continue recording' }));
    expect(await screen.findByText('Confirmed', { selector: '.operation-state' })).toBeTruthy();
    expect(screen.getAllByText('Succeeded', { selector: '.badge' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Continue recording' })).toBeNull();
    expect(screen.getByText(/1 attempt/)).toBeTruthy();
    expect(screen.getByText('Operation recovered')).toBeTruthy();
  });
});

describe('recorded demo GitHub Pages landing', () => {
  it('redirects the Pages root to the recorded demo with social preview tags', async () => {
    const html = await readFile(resolve('docs/index.html'), 'utf8');
    expect(html).toContain('url=./try/');
    expect(html).toContain("location.replace('./try/' + location.search + location.hash)");
    expect(html).toContain('href="./try/"');
    expect(html).toContain('<link rel="canonical" href="https://linkangjun.github.io/agent-revision-lab/try/" />');
    expect(html).toContain('property="og:image" content="https://linkangjun.github.io/agent-revision-lab/workbench.png"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
  });

  it('publishes canonical and social preview tags on the recorded demo pages', async () => {
    const pages = await Promise.all([
      readFile(resolve('replay.html'), 'utf8'),
      readFile(resolve('docs/try/index.html'), 'utf8'),
    ]);
    for (const html of pages) {
      expect(html).toContain('<link rel="canonical" href="https://linkangjun.github.io/agent-revision-lab/try/" />');
      expect(html).toContain('property="og:image" content="https://linkangjun.github.io/agent-revision-lab/workbench.png"');
      expect(html).toContain('name="twitter:card" content="summary_large_image"');
    }
  });
});
