import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Capra design system styles. Order matters: theme first (sets the
// CSS custom properties Capra components read), then core
// (component styles), then icons (icon font + classes). Our own
// base.css comes last so anything we override stays on top.
import '@capra/theme/base.css';
import '@capra/theme/fonts.css';
import '@capra/core/styles.css';
import '@capra/icons/styles.css';
import './styles/base.css';
import App from './App.tsx';
import ResilienceBoundary from './components/ResilienceBoundary.tsx';

// Capra and APM share the theme supplied by the embedding Cribl shell.
function receiveLayout(event: MessageEvent) {
  if (event.source !== window.parent || event.data?.type !== 'CRIBL_APP_LAYOUT') return;
  const theme = event.data.theme;
  if (theme !== 'light' && theme !== 'dark') return;
  document.body.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
}
window.addEventListener('message', receiveLayout);
if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('message', receiveLayout));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ResilienceBoundary title="Cribl APM could not start">
      <App />
    </ResilienceBoundary>
  </StrictMode>,
);
