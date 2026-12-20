import { useState } from 'react';
import { Button } from '@capra/core';
import { applyProvisioningActions, savedSearchesPath, type ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { DEFAULT_CADENCE, getSearchCadence } from '@criblio/app-utils/cadence';
import { loadAppSettings } from '../api/appSettings';
import { inspectEventStorage } from '../api/eventStorage';
import { getMetricsEmit } from '../api/metricsEmit';
import { getLowVolumeMode } from '../api/lowVolumeMode';
import { getStreamFilterEnabled } from '../api/streamFilter';
import { optionsStore, scheduleOptions } from '../api/scheduleOptions';
import { APM_PROVISIONER_CONFIG, createBrowserHttpClient, planOnly } from '../api/provisioner';
import s from './SetupGuide.module.css';

type Props = {
  source: string;
  events: string;
  plan: ProvisionedSearch[];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onFinish: (failed: string[]) => void;
};

// The shared maintenance panel also offers deletion and updates. New installs
// only need the framework's guarded create path and a short confirmation.
export default function InstallSchedules({ source, events, plan, busy, onBusy, onFinish }: Props) {
  const [review, setReview] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');

  async function create() {
    if (!review || busy || !plan.length) return;
    onBusy(true);
    setProgress('Verifying the selected datasets and saved searches…');
    try {
      const http = createBrowserHttpClient();
      await inspectEventStorage(http, source, events);
      const latest = await loadAppSettings();
      const checked = await planOnly(http);
      if (latest.dataset !== source || latest.eventDataset !== events ||
          (latest.searchCadence ?? DEFAULT_CADENCE) !== getSearchCadence() ||
          (latest.lowVolumeMode === true) !== getLowVolumeMode() ||
          (latest.metricsEmit !== false) !== getMetricsEmit() ||
          (latest.filterLongPollTraces !== false) !== getStreamFilterEnabled() ||
          JSON.stringify(scheduleOptions(latest)) !== JSON.stringify(optionsStore.get()) ||
          checked.current.length || checked.actions.some(action => action.kind !== 'create') ||
          JSON.stringify(checked.plan) !== JSON.stringify(plan)) {
        setError('The installation changed. Reload to review the current settings and schedules. No searches were created.');
        return;
      }
      setProgress('Checking required lookups…');
      let count = 0;
      const { results } = await applyProvisioningActions({
        ...http,
        async post(path, body) {
          if (path === savedSearchesPath()) setProgress(`Creating search ${++count} of ${plan.length}…`);
          return http.post(path, body);
        },
      }, { ...APM_PROVISIONER_CONFIG, plan }, checked.actions);
      onFinish(results.flatMap(({ ok, action }) => !ok && action.kind === 'create' ? [action.want.id] : []));
    } catch {
      setError('Could not confirm setup. Check the datasets, saved searches and permissions in Search, then reload to review before retrying.');
    } finally {
      setProgress('');
      onBusy(false);
    }
  }

  return <div className={s.plan}>
    <h3>Schedule searches</h3>
    {error ? <p role="alert" className={s.problem}>{error}</p>
      : progress ? <p role="status">{progress} Keep this page open.</p>
      : !review ? <>
        <p>Review the changes for <strong>{source}</strong> before enabling collection.</p>
        <Button variant="primary" disabled={busy} onClick={() => setReview(true)}>Preview plan</Button>
      </> : <>
        <p>Create {plan.length} saved searches for this workspace? They read <strong>{source}</strong>,
          publish metrics and write history to <strong>{events}</strong>. Scheduled runs use Search capacity.
          APM also initializes missing lookups. Exported data can remain after you stop the schedules.</p>
        <details>
          <summary>Search names, IDs and lookup tables</summary>
          <ul>{plan.map(row => <li key={row.id}>{row.name} · <code>{row.id}</code></li>)}</ul>
          <p>Lookups · {APM_PROVISIONER_CONFIG.seedLookups?.map(row => row.name).join(', ')}</p>
        </details>
        <div className={s.actions}>
          <Button variant="primary" disabled={busy} onClick={create}>{'Create ' + plan.length + ' searches'}</Button>
          <Button variant="secondary" disabled={busy} onClick={() => setReview(false)}>Cancel</Button>
        </div>
      </>}
  </div>;
}
