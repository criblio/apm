import { useState } from 'react';
import { Button } from '@capra/core';
import { saveDatasetPair } from '../api/appSettings';
import { inspectEventStorage } from '../api/eventStorage';
import type { EventBindingConflict } from '../api/eventBinding';
import { createBrowserHttpClient, readInstalledBindings } from '../api/provisioner';
import s from './SettingsPage.module.css';

type Props = {
  conflict: EventBindingConflict;
  current: string;
  selected: string;
  configured?: string;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onRetry: () => void;
};

export default function EventRecovery({ conflict, current, selected, configured, saving, onSaving, onRetry }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const { recovery, bindings, destination } = conflict;

  async function restore() {
    if (!confirm || saving || !recovery || selected !== recovery.dataset || error) return;
    onSaving(true);
    try {
      const http = createBrowserHttpClient();
      await inspectEventStorage(http, selected, recovery.eventDataset);
      const { conflict: latest } = await readInstalledBindings(http, destination)
        .catch(() => { throw Error('Could not verify the installed searches. Check Search access and retry setup.'); });
      if (latest?.recovery?.dataset !== recovery.dataset || latest.recovery.eventDataset !== recovery.eventDataset) {
        throw Error('The installed searches changed. Retry setup to review their datasets.');
      }
      await saveDatasetPair({ dataset: current, eventDataset: configured },
        { dataset: selected, eventDataset: recovery.eventDataset });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reconnect. Reload Configuration to check the saved settings.');
    } finally {
      onSaving(false);
    }
  }

  return <section id="event-recovery" className={`${s.card} ${s.recovery}`} aria-labelledby="recovery-heading">
    <h2 id="recovery-heading" className={s.sectionTitle}>Reconnect existing APM history</h2>
    <p className={s.sectionHelp}>APM expects events in <code>{destination}</code>.
      {recovery ? <> Keep existing alerts, incidents and deployments in <strong>{recovery.eventDataset}</strong>.
        Use <strong>{selected}</strong> for traces and logs. Choose another dataset above to start over.</> :
        <> APM could not confirm one consistent set of datasets. Check the searches below for missing definitions,
          conflicting datasets or restricted visibility. Ask a Search administrator to resolve them before retrying.</>}
    </p>
    <details open={!recovery} className={s.connect}>
      <summary>Installed searches and datasets</summary>
      <ul>{bindings.map(b => <li key={b.id}><code>{b.id}</code> · {b.source && b.target ?
        <>input <code>{b.source}</code> · events in <code>{b.target}</code></> : 'Unable to verify'}</li>)}</ul>
    </details>
    {error ? <p role="alert">{error}</p> : confirm && recovery && <p role="status">
      Update <code>settings/app</code> for everyone? This will set telemetry to <code>{selected}</code> and event history
      to <code>{recovery.eventDataset}</code>. Searches, ownership and stored events stay unchanged.
    </p>}
    <div className={s.actions}>
      {confirm && !error ? <>
        <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Cancel</Button>
        <Button variant="primary" disabled={saving} onClick={restore}>{saving ? 'Verifying datasets…' : 'Confirm and reconnect'}</Button>
      </> : <>
        <Button variant="secondary" disabled={saving} onClick={onRetry}>Retry setup check</Button>
        {recovery && !error && <Button variant="primary" disabled={saving || !selected} onClick={() => setConfirm(true)}>Review recovery</Button>}
      </>}
    </div>
  </section>;
}
