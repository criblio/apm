import { useEffect, useState } from 'react';
import { Button } from '@capra/core';
import { createBrowserHttpClient, planOnly } from '../api/provisioner';
import { eventDatasetStore } from '../api/eventDataset';
import { inspectEventStorage, provisionEventStorage, type StoragePlan } from '../api/eventStorage';
import { loadAppSettings, saveAppSettings } from '../api/appSettings';
import s from './SettingsPage.module.css';

type Props = {
  telemetry: string;
  configured?: string;
  fresh: boolean;
  onVerified: (id: string) => void;
};

export default function EventStorage({ telemetry, configured, fresh, onVerified }: Props) {
  const [plan, setPlan] = useState<StoragePlan>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!fresh && !configured) return;
    let active = true;
    void inspectEventStorage(createBrowserHttpClient(), telemetry, configured).then(result => {
      if (!active) return;
      setPlan(result);
      if (configured) onVerified(configured);
    }).catch((e: unknown) => {
      if (active) setError(e instanceof Error ? e.message : 'Could not check APM storage.');
    });
    return () => { active = false; };
  }, [telemetry, configured, fresh, retry, onVerified]);

  async function setup() {
    if (configured || !fresh || !plan || !confirm || saving) return;
    setSaving(true);
    try {
      const http = createBrowserHttpClient();
      const settings = await loadAppSettings();
      if (settings.eventDataset !== undefined || (settings.dataset ?? 'otel') !== telemetry ||
          (await planOnly(http)).current.length) {
        throw Error('Settings or installed searches changed. Reload before continuing.');
      }
      const id = await provisionEventStorage(http, telemetry, plan);
      const latest = await loadAppSettings();
      if (latest.eventDataset !== undefined || latest.dataset !== settings.dataset) {
        throw Error('Dataset settings changed. Reload and review the event destination.');
      }
      await saveAppSettings({ eventDataset: id });
      if ((await loadAppSettings()).eventDataset !== id) throw Error('Could not confirm the event dataset in settings/app.');
      eventDatasetStore.set(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not set up event storage. Review Search and retry.');
      setConfirm(false);
    } finally { setSaving(false); }
  }

  return <section id="event-storage" className={s.card} aria-labelledby="event-heading">
    <h2 id="event-heading" className={s.sectionTitle}>APM event storage</h2>
    <p className={s.sectionHelp}>
      Spans and logs come from <code>{telemetry}</code>. Alerts, incident activity and deployments
      use a log dataset on a lakehouse engine.
    </p>
    {!configured && !fresh ? <p>Existing searches use <code>{telemetry}</code> for history.
      Keep that destination until history is migrated.</p>
      : error ? <>
        <p role="alert">{error}</p>
        <Button variant="secondary" onClick={() => { setPlan(undefined); setError(''); setRetry(n => n + 1); }}>Retry storage check</Button>
      </> : !plan ? <p role="status">Checking event storage…</p>
      : configured ? <p role="status">Verified <code>{plan.id}</code> on the engine used by <code>metrics</code>. Retention is {plan.retentionDays} days.</p>
      : <>
        <p>Set up <code>{plan.id}</code> on the engine used by <code>metrics</code> before provisioning searches.</p>
        {confirm && <p role="status">
          {plan.action === 'create' ? 'Create' : 'Reuse'} <code>{plan.id}</code> and update <code>settings/app</code> for everyone?
          Retention is {plan.retentionDays} days. Existing data stays in place. Storage charges may apply.
        </p>}
        <div className={s.actions}>
          {confirm && <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Cancel</Button>}
          <Button disabled={saving} onClick={() => confirm ? void setup() : setConfirm(true)}>
            {saving ? 'Verifying…' : !confirm ? 'Set up event storage' : plan.action === 'create' ? 'Create dataset' : 'Use existing dataset'}
          </Button>
        </div>
      </>}
  </section>;
}
