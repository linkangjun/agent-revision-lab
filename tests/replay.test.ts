import { describe, expect, it } from 'vitest';
import type { Run, RunDetail } from '../src/contracts';
import { createReplay, type ReplayFrame } from '../web/replay';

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
});
