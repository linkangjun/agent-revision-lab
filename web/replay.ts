import type { Run, RunDetail } from '../src/contracts';

export interface ReplayFrame {
  runs: Run[];
  detail: (RunDetail & { execution?: { status: string; executorId?: string } | null }) | null;
}

export function createReplay(frames: ReplayFrame[]) {
  if (!frames.length) throw new Error('Replay needs at least one frame');
  let index = 0;
  const current = () => frames[Math.min(index, frames.length - 1)];
  return {
    get index() { return index; },
    async handle<T>(path: string, init?: RequestInit): Promise<T> {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST') index = Math.min(index + 1, frames.length - 1);
      const frame = current();
      if (method === 'GET' && (path === '/api/runs' || path.startsWith('/api/runs?'))) return frame.runs as T;
      if (method === 'POST' && path === '/api/runs') {
        if (!frame.detail) throw new Error('Recorded demo has no run for this step');
        return { id: frame.detail.run.id } as T;
      }
      const command = path.match(/^\/api\/runs\/([^/]+)\/commands$/);
      if (method === 'POST' && command) {
        if (!frame.detail) throw new Error('Recorded demo has no run for this step');
        return frame.detail.run as T;
      }
      const detail = path.match(/^\/api\/runs\/([^/]+)$/);
      if (method === 'GET' && detail) {
        if (!frame.detail || frame.detail.run.id !== decodeURIComponent(detail[1])) {
          throw new Error('Recorded demo has no run for this request');
        }
        return frame.detail as T;
      }
      if (method === 'GET' && /\/export$/.test(path)) {
        return {
          format: 'agent-revision-lab/incident-v1',
          recorded: true,
          redaction: 'This static demo serves a placeholder export. Run the local workbench for a real trace.',
        } as T;
      }
      throw new Error(`Recorded demo does not serve ${method} ${path}`);
    },
  };
}
