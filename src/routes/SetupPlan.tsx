import { activeId } from '../api/applicationScope';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@capra/core';
import { createBrowserHttpClient } from '../api/provisioner';
import { inspectSetup, reviewAccess, type Outcome } from '../api/setupOutcomes';
import type { Inventory } from './useSetupInventory';
import s from './SetupGuide.module.css';

export function SetupPlan({ owners, volume }: Pick<Inventory, 'owners' | 'volume'>) {
  const { count, starts, metrics, backendStarts } = volume;
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewAccess>>>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  async function checkAccess() {
    setChecking(true);
    try {
      setReview(await reviewAccess(createBrowserHttpClient()));
      setFailed(false);
    } catch { setFailed(true); }
    finally { setChecking(false); }
  }
  return <div className={s.plan}>
    <dl className={s.stats}>
      <div><dt>Saved searches</dt><dd>{count}</dd></div>
      <div><dt>Scheduled starts / day</dt><dd>{starts.toLocaleString()}</dd></div>
      <div><dt>Metric exporters</dt><dd>{metrics}</dd></div>
    </dl>
    <p>Planned workload with the current cadence, even when APM is closed. Interactive queries and backfills are extra.
      {activeId && <> These are additional starts for this application. Scheduled Search evaluates its alerts.</>}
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
      <Button size="sm" variant="secondary" disabled={checking} onClick={checkAccess}>
        {checking ? 'Checking access…' : 'Review owners and bindings'}
      </Button>
      {failed && <p className={s.problem} role="alert">Check saved search permissions. Any previous review is stale.</p>}
      {review && <>
        <p role="status">{review.bindings === undefined ? 'Binding visibility unknown. Check notification read access.'
          : review.bindings ? review.bindings + ' visible notification bindings. Confirm receipt at the destination.'
          : 'No visible APM notification bindings.'} Delivery unverified.</p>
        {!review.changes.length && <p>No pending search changes.</p>}
        <ul>{review.changes.map(change => <li key={change.id}>
          <strong>{change.id}</strong> · {change.action} · {change.owner} · {change.bindings ?? 'Unknown'} bindings
        </li>)}</ul>
      </>}
    </details>
  </div>;
}

export function RecentRuns() {
  const [results, setResults] = useState<Awaited<ReturnType<typeof inspectSetup>>['runs']>();
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [lastGood, setLastGood] = useState<Record<string, Outcome>>({});
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function check() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    try {
      const { runs, outcomes: observed } = await inspectSetup(createBrowserHttpClient(), controller.signal);
      if (controller.signal.aborted) return;
      setResults(runs);
      setOutcomes(observed);
      setLastGood(previous => ({ ...previous, ...Object.fromEntries(observed.filter(o => o.ok).map(o => [o.label, o])) }));
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error && /\b403\b/.test(err.message)
        ? 'Access denied. Ask an administrator for read access to saved searches and scheduled jobs in Search History.'
        : 'Could not verify the plan and latest runs. Check Search History and refresh.');
    } finally { request.current = null; if (!controller.signal.aborted) setPending(false); }
  }
  return <div className={s.plan}>
    <h3>Check scheduled results</h3>
    <p>Optional after setup. Allow two cycles after Apply for results to appear. This checks the latest visible runs for key inputs, metric exports, alerts and incidents.
      It reads metric samples and runs up to one bounded Search to compare alert history. Verify delivery at the notification destination separately.</p>
    <Button size="sm" variant="secondary" disabled={pending} onClick={check}>
      {pending ? 'Checking…' : 'Check recent runs'}
    </Button>
    {error && <p className={s.problem} role="alert">{error} {results && 'Previous results are stale.'}</p>}
    {results && <>
      <p role="status">{results.filter(row => row.ok).length} of {results.length} scheduled runs verified at last check.</p>
      {outcomes.map(row => <div className={s.result} key={row.label}>
        <strong>{row.label} · <span className={row.ok ? undefined : s.problem}>{row.ok ? 'Verified' : 'Needs review'}</span></strong>
        <p>{row.detail}</p>
        <small>Checked {new Date(row.observed).toLocaleString()}</small>
        {!row.ok && lastGood[row.label] && <p>Last verified {new Date(lastGood[row.label].observed).toLocaleString()} · {lastGood[row.label].detail}</p>}
      </div>)}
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
