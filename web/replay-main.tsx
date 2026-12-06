import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Workbench } from './Workbench';
import { createReplay } from './replay';
import { frames } from './replay-frames';
import './styles.css';
import './replay.css';

(globalThis as { __ARL_REPLAY__?: ReturnType<typeof createReplay> }).__ARL_REPLAY__ = createReplay(frames, ['start', 'revise', 'approve']);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <section className="replay-guide" aria-label="Recorded demo guide">
      <div>
        <p className="replay-question">The user changes the goal. What happens to the pending write?</p>
        <p>This is a saved scripted run. The controls advance the recording, but edits do not change the saved goal or scenario. No model runs and no report is written. To export a run trace, use the local workbench.</p>
        <ol>
          <li>Click <strong>Start run</strong> and find the pending proposal.</li>
          <li>Click <strong>Revise goal</strong>, edit the text, then <strong>Save revision</strong>. The old proposal becomes <strong>Abandoned</strong>.</li>
          <li>Click <strong>Approve write</strong> on the new proposal to finish the replay.</li>
        </ol>
      </div>
      <div className="replay-actions">
        <button type="button" className="button outline" onClick={() => window.location.reload()}>Restart replay</button>
        <a href="https://github.com/linkangjun/agent-revision-lab#quickstart">Run the workbench locally</a>
      </div>
    </section>
    <Workbench traceExport={false} />
  </StrictMode>,
);
