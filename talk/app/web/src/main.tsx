import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { refuseFiles } from '../../../src/refuse-files.ts';
import { App } from './App.tsx';
import { desktop } from './desktop.ts';
import './styles.css';

refuseFiles();

if (!desktop && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
