import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

const refuseFiles = (ev: DragEvent) => {
  if (ev.defaultPrevented || !ev.dataTransfer?.types.includes('Files') || ev.composedPath().some((at) => at instanceof HTMLElement && at.isContentEditable)) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'none';
};
for (const type of ['dragenter', 'dragover', 'drop'] as const) window.addEventListener(type, refuseFiles);

if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
