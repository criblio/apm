/**
 * Shared by guided setup and Configuration. Runs the same core
 * (framework runMetricsBackfill via src/api/metricsBackfill.ts) that
 * `npm run deploy` runs — only the deps
 * (transport) differ (src/api/metricsBackfillBrowser.ts).
 */
import { useState } from 'react';
import { createStore, useStore } from '@criblio/app-utils/store';
import { loadAppSettings } from '../api/appSettings';
import { eventDatasetStore } from '../api/eventDataset';
import { Button } from '@capra/core';
import { useDataset } from '@criblio/app-utils/dataset';
import {
  emitterFamilyLabel,
  runMetricsBackfill,
  type EmitterBackfillResult,
  type MetricsBackfillResult,
} from '../api/metricsBackfill';
import { makeBrowserBackfillDeps } from '../api/metricsBackfillBrowser';
import { createBrowserHttpClient, plannedEmitters } from '../api/provisioner';
import { getMetricsEmit } from '../api/metricsEmit';
import s from './DatasetProvisioningPanel.module.css';

const HORIZON_SEC = 24 * 3600;
// Exports continue across navigation. Both entry points observe the same
// operation within this tab, including a partial or failed result.
type Run = {
  scope: string;
  progress?: string;
  lines: string[];
  labels: Map<string, string>;
  result?: MetricsBackfillResult;
  error?: string;
  verified?: boolean;
};
const operation = createStore<Run | undefined>(undefined);

function statusText(e: EmitterBackfillResult): string {
  if (e.status === 'skipped') return 'already covered';
  if (e.status === 'failed') return `FAILED — ${e.error ?? 'export dropped every event'}`;
  if (e.status === 'aborted') return 'aborted';
  if (e.eventsDropped > 0) return `${e.eventsDropped} DROPPED`;
  if (e.unreportedExports > 0) return `backfilled (${e.unreportedExports} export(s) unverified: no stats)`;
  return 'backfilled';
}

type Props = {
  onFinish?: (outcome: 'skipped' | 'reviewed') => void;
  onBusy?: (busy: boolean) => void;
  onReview?: () => void;
};

export default function MetricsBackfillPanel({ onFinish, onBusy, onReview }: Props) {
  const dataset = useDataset();
  const events = useStore(eventDatasetStore);
  const scope = JSON.stringify([dataset, events]);
  const [confirm, setConfirm] = useState<string>();
  const active = useStore(operation);
  const running = !!active?.progress;
  const current = active?.scope === scope ? active : undefined;
  const { result, error } = current ?? {};
  const emitOn = getMetricsEmit();

  async function run() {
    if (confirm !== scope || operation.get()?.progress || !emitOn) return;
    setConfirm(undefined);
    onBusy?.(true);
    const state: Run = { scope, lines: [], labels: new Map() };
    const update = (progress: string) => operation.set({ ...state, progress });
    update('Checking the saved source and scheduled searches…');
    try {
      const settings = await loadAppSettings();
      if ((settings.dataset ?? 'otel') !== dataset || settings.eventDataset !== events || settings.metricsEmit === false) {
        state.error = 'The saved source or metric settings changed. Reload before continuing.';
        return;
      }
      const emitters = await plannedEmitters(createBrowserHttpClient(), !!onFinish);
      if (!emitters.length) {
        state.error = 'No metric exporters are enabled. Review scheduled searches in Configuration.';
        return;
      }
      state.verified = true;
      state.labels = new Map(emitters.map(e => [e.id, emitterFamilyLabel(e)]));
      const deps = makeBrowserBackfillDeps(message => { state.lines = [...state.lines.slice(-39), message]; });
      state.result = await runMetricsBackfill(emitters, deps, {
        horizonSec: HORIZON_SEC,
        nowSec: Math.floor(Date.now() / 1000),
        onProgress(event) {
          if (event.phase === 'probe') update('Checking metric ' + (event.emitterIndex + 1) + ' of ' + event.emitterCount + '…');
          if (event.phase === 'window') update('Writing metric history · window ' + event.windowsDone + ' of ' + event.windowCount);
        },
      });
    } catch (e) {
      state.error = /403|denied|forbidden/i.test(String(e))
        ? 'Access denied. Check Search job and metrics permissions with your administrator.'
        : state.verified ? 'Could not verify the backfill. Check Search History before retrying.'
        : 'Could not verify the latest settings and schedules. Review Configuration before retrying.';
    } finally {
      operation.set({ ...state });
      onBusy?.(false);
    }
  }

  const incomplete = result && (result.aborted || result.eventsDropped > 0 ||
    result.emitters.some(e => e.status === 'failed' || e.unreportedExports > 0));

  return (
    <div className={onFinish ? s.embedded : s.panel}>
      <p className={s.subtitle}>
        Read spans from <code>{dataset}</code> to fill up to 24 hours before
        each metric’s first available sample. This uses Search capacity and can take several minutes.
        Gaps between samples remain.
      </p>
      {!emitOn && <p className={s.error}>Metric export is off. Enable it before backfilling.</p>}
      {running && <p role="status">{current?.progress ?? 'A backfill is running for another dataset.'} Keep this tab open.</p>}
      {error && <p className={s.error} role="alert">{error} {current?.verified
        ? 'Some data may already have been written.' : 'No backfill jobs started.'}</p>}
      {result && <>
        <p role={incomplete ? 'alert' : 'status'} className={incomplete ? s.error : s.result}>
          {incomplete ? 'Some metrics could not be verified. Review the results before retrying.'
            : result.exportsRun === 0 ? 'All metrics already have coverage. No exports were needed.'
            : result.eventsOut > 0 ? 'Backfill complete. Exported ' + result.eventsOut.toLocaleString() + ' metric samples.'
            : 'No metric samples were exported. Check for recent spans in this dataset.'}
        </p>
        <details open={!!incomplete || !onFinish}>
          <summary>Metric results</summary>
          <div className={s.resultsTable}>
            <table>
              <thead><tr><th>Metric</th><th>Status</th><th>Exports</th><th>Events</th></tr></thead>
              <tbody>{result.emitters.map(e => <tr key={e.id}>
                <td>{current?.labels.get(e.id) ?? e.metricName}</td>
                <td>{statusText(e)}</td>
                <td>{e.exportsRun}</td>
                <td>{e.eventsOut.toLocaleString()}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </>}
      {!!current?.lines.length && <details><summary>Backfill log</summary>
        <pre className={s.log}>{current.lines.join('\n')}</pre>
      </details>}
      {confirm === scope && !running && <p className={s.subtitle} role="status">
        Write up to 24 hours of APM metrics from <code>{dataset}</code> to <code>metrics</code>?
        These writes can’t be undone. Overlapping runs can double counts.
      </p>}
      <div className={s.actions}>
        {confirm === scope && !running ? <>
          <Button variant="secondary" onClick={() => setConfirm(undefined)}>Cancel</Button>
          <Button variant="primary" onClick={() => void run()} disabled={!emitOn}>Write metrics</Button>
        </> : <>
          {error && !current?.verified && onReview ? <Button variant="primary" onClick={onReview}>Review configuration</Button>
            : onFinish && <Button variant={result || error ? 'primary' : 'secondary'} disabled={running}
              onClick={() => onFinish(result || error ? 'reviewed' : 'skipped')}>
            {result || error ? 'Finish setup' : 'Skip for now'}
          </Button>}
          {(!onFinish || (!result && !error)) && <Button variant="primary" onClick={() => setConfirm(scope)} disabled={running || !emitOn}>
            {running ? 'Backfilling…' : 'Backfill last 24h'}
          </Button>}
        </>}
      </div>
    </div>
  );
}
