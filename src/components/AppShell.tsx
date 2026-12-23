import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useMatch } from 'react-router-dom';
import { APPLICATIONS_PATH, CONFIGURATION_PATH, SETUP_PATH, installationLink } from '../routes/paths';
import { activeId } from '../api/applicationScope';
import { eventDatasetStore } from '../api/eventDataset';
import { useSetupInventory } from '../routes/useSetupInventory';
import Sidebar from './Sidebar';
import type { SignalLink } from '../api/mappedSignals';
import ProvisioningBanners from './ProvisioningBanners';
import { useStore } from '@criblio/app-utils/store';
import { hasSavedSource, settingsReady } from '../api/appSettings';
import StatusBanner from './StatusBanner';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import s from './AppShell.module.css';

export default function AppShell() {
  const dataset = useDataset();
  const [mapped, setMapped] = useState<SignalLink[]>();
  // Even when telemetry stays on the default, history can live elsewhere.
  // Avoid starting queries against the wrong dataset before KV resolves.
  const ready = useStore(settingsReady);
  const error = useDatasetLoadError();
  const location = useLocation();
  const applications = useMatch(APPLICATIONS_PATH + '/*');
  const [entry] = useState(location.key);
  const saved = useStore(hasSavedSource);
  const events = useStore(eventDatasetStore);
  // A CLI installation can have searches but no KV settings. Check before
  // opening setup, and leave deep links and subsequent navigation alone.
  const firstVisit = ready && !error && !saved && location.key === entry &&
    location.pathname === '/' && !location.search && !location.hash;
  const { inventory, problem, conflict } = useSetupInventory(firstVisit, dataset, 0);
  if (activeId && (error || applications)) return <StatusBanner kind="error">
    Could not verify this application. Check its registration, source and settings.
    {' '}<a href={installationLink(APPLICATIONS_PATH)} target="_top">Manage applications</a>
  </StatusBanner>;
  if (activeId && !ready) return <p role="status">Checking application access…</p>;
  if (activeId && !events && location.pathname !== SETUP_PATH && location.pathname !== CONFIGURATION_PATH) {
    return <Navigate to={SETUP_PATH} replace />;
  }
  if (firstVisit && inventory?.fresh) return <Navigate to={SETUP_PATH} replace />;
  if (firstVisit && conflict) return <Navigate to={CONFIGURATION_PATH} replace />;
  const checking = firstVisit && !inventory && !problem;
  return (
    <div className={s.shell}>
      <Sidebar links={mapped} />
      <main className={s.content}>
        {activeId && <StatusBanner kind="info">Application · <strong>{dataset}</strong>
          {' · '}<a href={installationLink(APPLICATIONS_PATH)} target="_top">Manage applications</a></StatusBanner>}
        {checking || (firstVisit && problem) ? <StatusBanner kind="info">
          {problem || 'Checking for an existing APM installation…'}{' '}
          <Link to={CONFIGURATION_PATH}>Open settings</Link>
        </StatusBanner> : !applications && <ProvisioningBanners />}
        {error && <StatusBanner kind="error">Could not load storage settings. Showing defaults.
          Reload before recording incident updates.</StatusBanner>}
        {!checking && (ready || error ? <Outlet key={dataset} context={setMapped} /> : <p role="status">Loading APM settings…</p>)}
      </main>
    </div>
  );
}
