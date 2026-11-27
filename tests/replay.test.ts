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

describe('recorded demo replay', () => {
  it('starts empty and advances one saved frame per command', async () => {
    const replay = createReplay(frames);
    expect(await replay.handle('/api/runs')).toEqual([]);
    expect(await replay.handle('/api/runs', { method: 'POST' })).toEqual({ id: 'run-recorded' });
    expect(await replay.handle('/api/runs/run-recorded')).toMatchObject({ run: { revision: 1, status: 'WAITING_APPROVAL' } });
    expect(await replay.handle('/api/runs/run-recorded/commands', { method: 'POST' })).toMatchObject({ revision: 2, status: 'SUCCEEDED' });
    expect(replay.index).toBe(2);
    await replay.handle('/api/runs/run-recorded/commands', { method: 'POST' });
    expect(replay.index).toBe(2);
  });
});
