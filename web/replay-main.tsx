import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReplayApp } from './replay-app';
import './styles.css';
import './replay.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ReplayApp />
  </StrictMode>,
);
