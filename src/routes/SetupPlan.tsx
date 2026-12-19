import { useState } from 'react';
import { Button } from '@capra/core';
import { createBrowserHttpClient } from '../api/provisioner';
import { checkRecentRuns } from '../api/setupReadiness';
import type { Inventory } from './SettingsSetupStatus';
import s from './SetupGuide.module.css';

export function SetupPlan({ owners, volume }: Pick<Inventory, 'owners' | 'volume'>) {
  const { count, starts, metrics, backendStarts } = volume;
  return <div className={s.plan}>
    <dl className={s.stats}>
      <div><dt>Saved searches</dt><dd>{count}</dd></div>
      <div><dt>Scheduled starts / day</dt><dd>{starts.toLocaleString()}</dd></div>
      <div><dt>Metric exporters</dt><dd>{metrics}</dd></div>
    </dl>
    <p>Planned workload with the current cadence, even when APM is closed. Interactive queries and backfills are extra.
      {backendStarts > 0 && <> Backend evaluation adds up to {backendStarts} routine jobs per day.</>}</p>
    {(owners.app + owners.member + owners.unknown > 0) && <p>Visible search owners · {owners.app} APM · {owners.member} member · {owners.unknown} other or unknown.
      Review private searches and bindings before applying changes.</p>}
    <details>
      <summary>Review access and workspace changes</summary>
      <ul>
        <li>Use a trusted installer. Preview needs access to the source, Search jobs and results. Setup reads engine metadata and can create an event dataset and save shared settings.</li>
        <li>Apply manages saved searches and seeds lookups. Schedules read telemetry and write metrics, event history and lookups. Review the exact changes in Provisioning.</li>
        <li>App grants extend beyond this dataset. Members can read other datasets and saved searches, submit jobs and queries, create saved searches and export to Search or replace lookup data.</li>
        <li>Check App Settings → Permissions with an administrator. Ownership transfers and server investigations are separate choices.</li>
      </ul>
    </details>
  </div>;
}

export function RecentRuns({ onCheck }: { onCheck: (ok: boolean) => void }) {
  const [results, setResults] = useState<Awaited<ReturnType<typeof checkRecentRuns>>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function check() {
    setPending(true);
    setError('');
    onCheck(false);
    try {
      const rows = await checkRecentRuns(createBrowserHttpClient());
      setResults(rows);
      onCheck(rows.length > 0 && rows.every(row => row.ok));
    } catch (err) {
      setError(err instanceof Error && /\b403\b/.test(err.message)
        ? 'Access denied. Ask an administrator for read access to saved searches and scheduled jobs in Search History.'
        : 'Could not verify the plan and latest runs. Check Search History and refresh.');
    } finally { setPending(false); }
  }
  return <div className={s.plan}>
    <h3>Verify scheduled runs</h3>
    <p>Allow two cycles after Apply. This checks the latest visible runs for key inputs, metric exports, alerts and incidents.
      Completion alone cannot confirm data quality or notification delivery.</p>
    <Button size="sm" variant="secondary" disabled={pending} onClick={check}>
      {pending ? 'Checking…' : 'Check recent runs'}
    </Button>
    {error && <p className={s.problem} role="alert">{error} {results && 'Previous results are stale.'}</p>}
    {results && <>
      <p role="status">{results.filter(row => row.ok).length} of {results.length} scheduled runs verified at last check.</p>
      <ul>{results.filter(row => !row.ok).map(row =>
        <li key={row.id}><strong>{row.label}</strong> · {row.detail}</li>)}</ul>
      {results.some(row => row.ok) && <details>
        <summary>Verified runs</summary>
        <ul>{results.filter(row => row.ok).map(row =>
          <li key={row.id}>{row.label} · {row.detail}</li>)}</ul>
      </details>}
    </>}
  </div>;
}
