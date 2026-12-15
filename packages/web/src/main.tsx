import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { installHelpRecorder } from './help/instrument.js';
import './index.css';

// Halley Help's flight recorder: always on, kept on this device (it never breaks the page)
installHelpRecorder();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
