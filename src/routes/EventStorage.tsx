import { useEffect, useState } from 'react';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { Button } from '@capra/core';
import { createBrowserHttpClient, planOnly } from '../api/provisioner';
import { eventDatasetStore } from '../api/eventDataset';
import { inspectEventStorage, provisionEventStorage, type StoragePlan } from '../api/eventStorage';
import { loadAppSettings, saveAppSettings } from '../api/appSettings';
import s from './SettingsPage.module.css';

type Props = {
  hidden: boolean;
  telemetry: string;
  current: string;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  configured?: string;
  fresh: boolean;
  onVerified: () => void;
};

export default function EventStorage({ hidden, telemetry, current, configured, fresh, onVerified, saving, onSaving }: Props) {
  const [plan, setPlan] = useState<StoragePlan>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (!telemetry || (!fresh && !configured)) return;
    let active = true;
    const timer = setTimeout(() => {
      void inspectEventStorage(createBrowserHttpClient(), telemetry, configured).then(result => {
        if (!active) return;
        setPlan(result);
        if (configured) onVerified();
      }).catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : 'Could not check APM storage.');
      });
    }, telemetry === current ? 0 : 350);
    return () => { active = false; clearTimeout(timer); };
  }, [telemetry, current, configured, fresh, retry, onVerified]);

  async function setup() {
    if (configured || !fresh || !plan || !confirm || saving) return;
    onSaving(true);
    try {
      const http = createBrowserHttpClient();
      const settings = await loadAppSettings();
      if (settings.eventDataset !== undefined || (settings.dataset ?? 'otel') !== current ||
          (await planOnly(http)).current.length) {
        throw Error('Settings or installed searches changed. Reload before continuing.');
      }
      const id = await provisionEventStorage(http, telemetry, plan);
      const latest = await loadAppSettings();
      if (latest.eventDataset !== undefined || latest.dataset !== settings.dataset) {
        throw Error('Dataset settings changed. Reload and review the event destination.');
      }
      await saveAppSettings({ dataset: telemetry, eventDataset: id });
      const verified = await loadAppSettings();
      if (verified.dataset !== telemetry || verified.eventDataset !== id) {
        throw Error('Could not confirm both datasets in settings/app. Reload to review the saved settings.');
      }
      eventDatasetStore.set(id);
      if (telemetry !== current) setCurrentDataset(telemetry);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not set up event storage. Review Search and retry.');
      setConfirm(false);
    } finally { onSaving(false); }
  }

  return <section hidden={hidden} id="event-storage" className={s.card} aria-labelledby="event-heading">
    <h2 id="event-heading" tabIndex={-1} className={s.sectionTitle}>APM event storage</h2>
    <p className={s.sectionHelp}>
      {telemetry && <>Spans and logs come from <code>{telemetry}</code>. </>}
      {fresh && !configured ? <>APM will store alerts, incidents and deployments on the engine used by <code>metrics</code>.</>
        : <>This setting controls alert, incident and deployment history.</>}
    </p>
    {!telemetry ? <p role="status">Enter a valid telemetry dataset above to check storage.</p>
      : !configured && !fresh ? <p>Existing searches use <code>{telemetry}</code> for history.
      Keep that destination until history is migrated.</p>
      : error ? <>
        <p role="alert">{error}</p>
        <Button variant="secondary" onClick={() => { setPlan(undefined); setError(''); setRetry(n => n + 1); }}>Retry storage check</Button>
      </> : !plan ? <p role="status">Checking event storage…</p>
      : configured ? <p role="status">Verified <code>{plan.id}</code> on the engine used by <code>metrics</code>. Retention is {plan.retentionDays} days.</p>
      : <>
        {!confirm ? <p>APM will {plan.action === 'create' ? 'create' : 'reuse'} <code>{plan.id}</code> and verify it before provisioning searches.</p>
          : <p role="status">
          {plan.action === 'create' ? 'Create' : 'Reuse'} <code>{plan.id}</code> for events and save <code>{telemetry}</code> as the
          telemetry source in <code>settings/app</code> for everyone?
          Retention is {plan.retentionDays} days. Existing data stays in place. Storage charges may apply.
        </p>}
        <div className={s.actions}>
          {confirm && <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Cancel</Button>}
          <Button variant="primary" disabled={saving} onClick={() => confirm ? void setup() : setConfirm(true)}>
            {saving ? 'Verifying…' : !confirm ? 'Set up event storage' : plan.action === 'create' ? 'Create dataset' : 'Use existing dataset'}
          </Button>
        </div>
      </>}
  </section>;
}
