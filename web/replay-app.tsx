import { useEffect, useState } from 'react';
import { Workbench } from './Workbench';
import {
  createReplay,
  replayScenarioSearch,
  replayScenarios,
  resolveReplayScenario,
  type ReplayScenarioId,
} from './replay';
import { frames, missingReceiptFrames } from './replay-frames';

const framesFor: Record<ReplayScenarioId, typeof frames> = {
  'goal-revision': frames,
  'missing-receipt': missingReceiptFrames,
};

let session: { id: ReplayScenarioId; replay: ReturnType<typeof createReplay> } | undefined;
const listeners = new Set<() => void>();

function sessionReplay(id: ReplayScenarioId) {
  if (!session || session.id !== id) {
    const selected = replayScenarios[id];
    session = {
      id,
      replay: createReplay(framesFor[id], selected.actions, selected.hints, () => {
        for (const listener of listeners) listener();
      }),
    };
  }
  return session.replay;
}

export function resetReplaySession() {
  session = undefined;
}

function GuideCopy({ scenario }: { scenario: ReplayScenarioId }) {
  if (scenario === 'missing-receipt') {
    return <>
      <p className="replay-question">The worker stops after the write. Does recovery send it again?</p>
      <p>This is a recorded offline walkthrough with synthetic data. The controls advance saved frames from a scripted run. The page does not start Postgres or DBOS, call a model, or write a report. The real worker <code>SIGKILL</code> recovery regression is in <a href="https://github.com/linkangjun/agent-revision-lab/blob/main/tests/integration/durable.test.ts"><code>tests/integration/durable.test.ts</code></a>.</p>
      <ol>
        <li>Click <strong>Start run</strong> and find the pending proposal.</li>
        <li>Click <strong>Approve write</strong>. The saved frame shows the operation <strong>In flight</strong> after the worker stopped, with the report already at the destination and no stored receipt.</li>
        <li>Click <strong>Continue recording</strong>. Recovery looks up that operation and the run finishes with one write. The recording does not resend it. If lookup cannot confirm the outcome, a live run pauses for reconciliation instead.</li>
      </ol>
    </>;
  }
  return <>
    <p className="replay-question">The user changes the goal. What happens to the pending write?</p>
    <p>This is a recorded offline walkthrough with synthetic data. The controls advance the recording, but edits do not change the saved goal or scenario. No Postgres, DBOS, or model runs, and no report is written. To export a run trace, use the local workbench.</p>
    <ol>
      <li>Click <strong>Start run</strong> and find the pending proposal.</li>
      <li>Click <strong>Revise goal</strong>, edit the text, then <strong>Save revision</strong>. The old proposal becomes <strong>Abandoned</strong>.</li>
      <li>Click <strong>Approve write</strong> on the new proposal to finish the replay.</li>
    </ol>
  </>;
}

export function ReplayApp({ search = typeof window === 'undefined' ? '' : window.location.search }: { search?: string }) {
  const scenario = resolveReplayScenario(search);
  const replay = sessionReplay(scenario);
  const [, setIndex] = useState(replay.index);
  const [generation, setGeneration] = useState(0);
  (globalThis as { __ARL_REPLAY__?: ReturnType<typeof createReplay> }).__ARL_REPLAY__ = replay;

  useEffect(() => {
    const sync = () => setIndex(replay.index);
    listeners.add(sync);
    sync();
    return () => { listeners.delete(sync); };
  }, [replay]);

  async function continueRecording() {
    await replay.handle('/api/replay/continue', { method: 'POST' });
    setGeneration(value => value + 1);
  }

  return <>
    <section className="replay-guide" aria-label="Recorded demo guide">
      <div>
        <nav className="replay-scenarios" aria-label="Recorded scenarios">
          {Object.values(replayScenarios).map(item => {
            const href = replayScenarioSearch(item.id) || '.';
            return <a key={item.id} href={href} aria-current={item.id === scenario ? 'page' : undefined}>{item.title}</a>;
          })}
        </nav>
        <GuideCopy scenario={scenario} />
      </div>
      <div className="replay-actions">
        {replay.expected === 'recover' &&
          <button type="button" className="button primary" onClick={() => void continueRecording()}>Continue recording</button>}
        <button type="button" className="button outline" onClick={() => window.location.reload()}>Restart replay</button>
        <a href="https://github.com/linkangjun/agent-revision-lab#quickstart">Run the workbench locally</a>
        <a href="https://github.com/linkangjun/agent-revision-lab">View on GitHub</a>
      </div>
    </section>
    <Workbench key={scenario + generation} traceExport={false} />
  </>;
}
