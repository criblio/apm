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
import { activeId, monitoringId } from './api/applicationScope';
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

// The Cribl shell can load the installation root first, then send the
// bookmark as a popstate after iframe load. Do not mount Overview and
// dispatch primary queries while waiting for that initial navigation.
let mounted = false;
let fallback: number | undefined;
function mount() {
  if (mounted) return;
  mounted = true;
  window.clearTimeout(fallback);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ResilienceBoundary title="Cribl APM could not start">
        <App />
      </ResilienceBoundary>
    </StrictMode>,
  );
}

function handleHostNavigation(event: PopStateEvent) {
  const target = monitoringId(window.location.pathname, window.CRIBL_BASE_PATH ?? '/');
  if (target !== activeId) {
    // The shell has already updated this frame's URL. Load that route
    // in a fresh document so module-level caches and writers cannot mix.
    event.stopImmediatePropagation();
    window.clearTimeout(fallback);
    window.location.reload();
    return;
  }
  mount();
}

window.addEventListener('popstate', handleHostNavigation, true);
const rootPath = (window.CRIBL_BASE_PATH ?? '/').replace(/\/$/, '');
if (window.parent !== window && window.location.pathname.replace(/\/$/, '') === rootPath) {
  // An actual home visit can have no navigation event. A later host
  // navigation still passes through the scope check above.
  const onLoad = () => { if (!mounted) fallback = window.setTimeout(mount, 500); };
  if (document.readyState === 'complete') onLoad();
  else window.addEventListener('load', onLoad, { once: true });
} else mount();

if (import.meta.hot) import.meta.hot.dispose(() => {
  window.clearTimeout(fallback);
  window.removeEventListener('popstate', handleHostNavigation, true);
});
