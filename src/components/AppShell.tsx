import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import ProvisioningBanners from './ProvisioningBanners';
import { useStore } from '@criblio/app-utils/store';
import { settingsReady } from '../api/appSettings';
import StatusBanner from './StatusBanner';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import s from './AppShell.module.css';

export default function AppShell() {
  const dataset = useDataset();
  // Even when telemetry stays on the default, history can live elsewhere.
  // Avoid starting queries against the wrong dataset before KV resolves.
  const ready = useStore(settingsReady);
  const error = useDatasetLoadError();
  return (
    <div className={s.shell}>
      <Sidebar />
      <main className={s.content}>
        <ProvisioningBanners />
        {error && <StatusBanner kind="error">Could not load storage settings. Showing defaults.
          Reload before recording incident updates.</StatusBanner>}
        {ready || error ? <Outlet key={dataset} /> : <p role="status">Loading APM settings…</p>}
      </main>
    </div>
  );
}
