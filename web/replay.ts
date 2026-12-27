import type { Command, Run, RunDetail } from '../src/contracts';

export interface ReplayFrame {
  runs: Run[];
  detail: (RunDetail & { execution?: { status: string; executorId?: string } | null }) | null;
}

export type ReplayAction = 'start' | Command['kind'] | 'recover';
export const replayScenarioIds = ['goal-revision', 'missing-receipt'] as const;
export type ReplayScenarioId = typeof replayScenarioIds[number];
export const defaultReplayScenario: ReplayScenarioId = 'goal-revision';
export const playgroundScenarioId = 'playground' as const;
export type ReplayViewId = ReplayScenarioId | typeof playgroundScenarioId;
export const playgroundNav = {
  id: playgroundScenarioId,
  title: 'Policy playground',
} as const;

export const replayScenarios: Record<ReplayScenarioId, {
  id: ReplayScenarioId;
  title: string;
  actions: readonly ReplayAction[];
  hints?: Partial<Record<ReplayAction, string>>;
}> = {
  'goal-revision': {
    id: 'goal-revision',
    title: 'Goal revision (stale approval)',
    actions: ['start', 'revise', 'approve'],
  },
  'missing-receipt': {
    id: 'missing-receipt',
    title: 'Missing receipt after crash (lookup, not resend)',
    actions: ['start', 'approve', 'recover'],
    hints: {
      approve: 'Choose Approve write on the pending proposal. The recording then shows the write in flight after the worker stopped.',
    },
  },
};

const actionHint: Record<ReplayAction, string> = {
  start: 'Click Start run to begin the recording.',
  revise: 'Choose Revise goal and save a change before approving the new proposal.',
  approve: 'Choose Approve write on the current proposal to finish the recording.',
  cancel: 'This recording does not include cancellation. Follow the guide for the next saved step.',
  reconcile: 'This recording does not include manual reconciliation. Follow the guide for the next saved step.',
  retry: 'This recording does not include an execution retry. Follow the guide for the next saved step.',
  recover: 'Choose Continue recording to show the saved receipt lookup. The recording does not resend the write.',
};

export function resolveReplayScenario(search: string): ReplayViewId {
  const query = search.startsWith('?') ? search.slice(1) : search;
  const scenario = new URLSearchParams(query).get('scenario');
  if (scenario === 'missing-receipt' || scenario === playgroundScenarioId) return scenario;
  return defaultReplayScenario;
}

export function replayScenarioSearch(id: ReplayViewId): string {
  return id === 'missing-receipt' || id === playgroundScenarioId ? `?scenario=${id}` : '';
}

export function isRecordedReplayScenario(id: ReplayViewId): id is ReplayScenarioId {
  return id === 'goal-revision' || id === 'missing-receipt';
}

export function createReplay(
  frames: ReplayFrame[],
  actions: readonly ReplayAction[],
  hints: Partial<Record<ReplayAction, string>> = {},
  onAdvance?: () => void,
) {
  if (frames.length !== actions.length + 1) throw new Error('Replay needs one more frame than actions');
  const hintsForAction = { ...actionHint, ...hints };
  let index = 0;
  const current = () => frames[index];
  function advance(action: unknown) {
    const expected = actions[index];
    if (!expected) throw new Error('This recording is complete. Choose Restart replay to start over.');
    if (action !== expected) throw new Error(hintsForAction[expected]);
    const frame = frames[++index];
    onAdvance?.();
    return frame;
  }
  return {
    get index() { return index; },
    get expected() { return actions[index] ?? null; },
    continueRecording() {
      return advance('recover');
    },
    async handle<T>(path: string, init?: RequestInit): Promise<T> {
      const method = (init?.method ?? 'GET').toUpperCase();
      const frame = current();
      if (method === 'GET' && (path === '/api/runs' || path.startsWith('/api/runs?'))) return frame.runs as T;
      if (method === 'POST' && path === '/api/runs') {
        const started = advance('start').detail;
        if (!started) throw new Error('Recorded demo has no run for this step');
        return { id: started.run.id } as T;
      }
      if (method === 'POST' && path === '/api/replay/continue') {
        const next = advance('recover').detail;
        if (!next) throw new Error('Recorded demo has no run for this step');
        return next.run as T;
      }
      const command = path.match(/^\/api\/runs\/([^/]+)\/commands$/);
      if (method === 'POST' && command) {
        if (!frame.detail || frame.detail.run.id !== decodeURIComponent(command[1])) {
          throw new Error('Recorded demo has no run for this request');
        }
        const payload: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        const kind = payload && typeof payload === 'object' && 'kind' in payload ? payload.kind : null;
        const next = advance(kind).detail;
        if (!next) throw new Error('Recorded demo has no run for this step');
        return next.run as T;
      }
      const detail = path.match(/^\/api\/runs\/([^/]+)$/);
      if (method === 'GET' && detail) {
        if (!frame.detail || frame.detail.run.id !== decodeURIComponent(detail[1])) {
          throw new Error('Recorded demo has no run for this request');
        }
        return frame.detail as T;
      }
      throw new Error(`Recorded demo does not serve ${method} ${path}`);
    },
  };
}
