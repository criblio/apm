import { useState } from 'react';
import { Button } from '@capra/core';
import { hasSavedSource, reconnectDatasets } from '../api/appSettings';
import { inspectEventStorage } from '../api/eventStorage';
import type { DatasetPair, EventBindingConflict } from '../api/eventBinding';
import { createBrowserHttpClient, readInstalledBindings } from '../api/provisioner';
import s from './SettingsPage.module.css';

type Props = {
  conflict: EventBindingConflict;
  current: string;
  configured?: string;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onRestored: (pair: DatasetPair) => void;
  onRetry: () => void;
};

export default function EventRecovery({ conflict, current, configured, saving, onSaving, onRestored, onRetry }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const { recovery, bindings, destination } = conflict;

  async function restore() {
    if (!confirm || saving || !recovery || error) return;
    onSaving(true);
    try {
      const http = createBrowserHttpClient();
      await inspectEventStorage(http, recovery.dataset, recovery.eventDataset);
      const { conflict: latest } = await readInstalledBindings(http, destination)
        .catch(() => { throw Error('Could not verify the installed searches. Check Search access and retry setup.'); });
      if (latest?.recovery?.dataset !== recovery.dataset || latest.recovery.eventDataset !== recovery.eventDataset) {
        throw Error('The installed searches changed. Retry setup to review their datasets.');
      }
      await reconnectDatasets({ dataset: current, eventDataset: configured }, recovery);
      hasSavedSource.set(true);
      onRestored(recovery);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reconnect. Reload Configuration to check the saved settings.');
    } finally {
      onSaving(false);
    }
  }

  return <section className={`${s.card} ${s.recovery}`} aria-labelledby="recovery-heading">
    <h2 id="recovery-heading" className={s.sectionTitle}>Reconnect existing APM history</h2>
    <p className={s.sectionHelp}>APM expects events in <code>{destination}</code>.
      {recovery ? <> Existing searches use <strong>{recovery.eventDataset}</strong> for alerts, incidents and deployments
        and <strong>{recovery.dataset}</strong> for traces.</> :
        <> APM could not confirm one consistent set of datasets. Check the searches below for missing definitions,
          conflicting datasets or restricted visibility. Ask a Search administrator to resolve them before retrying.</>}
    </p>
    <details open={!recovery} className={s.connect}>
      <summary>Installed searches and datasets</summary>
      <ul>{bindings.map(b => <li key={b.id}><code>{b.id}</code> · {b.source && b.target ?
        <>input <code>{b.source}</code> · events in <code>{b.target}</code></> : 'Unable to verify'}</li>)}</ul>
    </details>
    {error ? <p role="alert">{error}</p> : confirm && recovery && <p role="status">
      Update <code>settings/app</code> for everyone? This will {current === recovery.dataset
        ? <>keep telemetry on <code>{current}</code></>
        : <>change telemetry from <code>{current}</code> to <code>{recovery.dataset}</code></>} and set event history
      to <code>{recovery.eventDataset}</code>. Searches, ownership and stored events stay unchanged.
    </p>}
    <div className={s.actions}>
      {confirm && !error ? <>
        <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Cancel</Button>
        <Button variant="primary" disabled={saving} onClick={restore}>{saving ? 'Verifying datasets…' : 'Confirm and reconnect'}</Button>
      </> : <>
        <Button variant="secondary" disabled={saving} onClick={onRetry}>Retry setup check</Button>
        {recovery && !error && <Button variant="primary" disabled={saving} onClick={() => setConfirm(true)}>Review recovery</Button>}
      </>}
    </div>
  </section>;
}
