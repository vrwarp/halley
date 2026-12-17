import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { HelpProvider } from './help/HelpProvider.js';
import { installHelpRecorder } from './help/instrument.js';
import './index.css';

// The app's own scripts loaded: index.html's boot check leaves Help's own bundle unopened
(window as unknown as { __halleyApp?: boolean }).__halleyApp = true;

// Halley Help's flight recorder: always on, kept on this device (it never breaks the page)
installHelpRecorder();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Halley Help sits above the app's error boundary, so Help still works when the app fails */}
    <HelpProvider>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </HelpProvider>
  </StrictMode>,
);
