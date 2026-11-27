import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Workbench } from './Workbench';
import { createReplay } from './replay';
import { frames } from './replay-frames';
import './styles.css';

(globalThis as { __ARL_REPLAY__?: ReturnType<typeof createReplay> }).__ARL_REPLAY__ = createReplay(frames);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <p className="replay-banner">Recorded demo. Each button steps through a saved scripted run in this browser. No server, database, or model is contacted.</p>
    <Workbench />
  </StrictMode>,
);
