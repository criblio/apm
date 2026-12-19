/**
 * Settings UI for the metrics backfill. Runs the SAME core
 * (framework runMetricsBackfill via src/api/metricsBackfill.ts) that
 * `npm run deploy` runs — only the deps
 * (transport) differ (src/api/metricsBackfillBrowser.ts).
 */
import { useCallback, useRef, useState } from 'react';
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
import { getMetricEmitters } from '../api/provisionedSearches';
import { getMetricsEmit } from '../api/metricsEmit';
import s from './DatasetProvisioningPanel.module.css';

const HORIZON_SEC = 24 * 3600;
const mono: React.CSSProperties = {
  fontFamily: 'var(--cds-font-family-mono, monospace)',
  fontSize: '12px',
  whiteSpace: 'pre-wrap',
  maxHeight: '220px',
  overflowY: 'auto',
  background: 'var(--cds-color-bg-subtle)',
  padding: 'var(--cds-space-sm)',
  borderRadius: '4px',
  marginTop: 'var(--cds-space-sm)',
};

/** Family label per emitter id (a percentile emitter covers one quantile). */
const FAMILY_LABELS = new Map(getMetricEmitters().map((e) => [e.id, emitterFamilyLabel(e)]));

function statusText(e: EmitterBackfillResult): string {
  if (e.status === 'skipped') return 'already covered';
  if (e.status === 'failed') return `FAILED — ${e.error ?? 'export dropped every event'}`;
  if (e.status === 'aborted') return 'aborted';
  if (e.eventsDropped > 0) return `${e.eventsDropped} DROPPED`;
  if (e.unreportedExports > 0) return `backfilled (${e.unreportedExports} export(s) unverified: no stats)`;
  return 'backfilled';
}

export default function MetricsBackfillPanel() {
  const dataset = useDataset();
  const [confirmDataset, setConfirmDataset] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [result, setResult] = useState<MetricsBackfillResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<string[]>([]);

  const run = useCallback(async () => {
    setConfirmDataset(null);
    setRunning(true);
    setError(null);
    setResult(null);
    logRef.current = [];
    setLines([]);
    const log = (msg: string) => {
      logRef.current = [...logRef.current, msg];
      setLines(logRef.current);
    };
    try {
      const deps = makeBrowserBackfillDeps(log);
      const nowSec = Math.floor(Date.now() / 1000);
      const emitters = await plannedEmitters(createBrowserHttpClient());
      const res = await runMetricsBackfill(emitters, deps, {
        horizonSec: HORIZON_SEC,
        nowSec,
      });
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, []);

  const emitOn = getMetricsEmit();

  return (
    <div className={s.panel}>
      <p className={s.subtitle}>
        Read spans from <code>{dataset}</code> to fill the last 24 hours before
        each metric’s earliest available sample. Gaps between samples remain.
      </p>
      {!emitOn && (
        <p className={s.error}>
          Metric emit is off — enable it first (the emitters must exist before
          backfilling into them).
        </p>
      )}
      {confirmDataset === dataset && <p className={s.subtitle} role="status">
        Write up to 24 hours of APM metrics from <code>{dataset}</code> to <code>metrics</code>?
        These writes can’t be undone. Overlapping runs can double counts.
      </p>}
      <div className={s.actions}>
        {confirmDataset === dataset ? <>
          <Button variant="secondary" onClick={() => setConfirmDataset(null)}>Cancel</Button>
          <Button variant="primary" onClick={() => void run()} disabled={running || !emitOn}>Write metrics</Button>
        </> : <Button variant="primary" onClick={() => setConfirmDataset(dataset)} disabled={running || !emitOn}>
          {running ? 'Backfilling…' : 'Backfill last 24h'}
        </Button>}
      </div>

      {error && <p className={s.error}>Backfill failed: {error}</p>}

      {result && (
        <table style={{ width: '100%', marginTop: 'var(--cds-space-sm)', fontSize: '13px' }}>
          <thead>
            <tr style={{ textAlign: 'left' }}>
              <th>Metric</th><th>Status</th><th>Exports</th><th>Events</th>
            </tr>
          </thead>
          <tbody>
            {result.emitters.map((e) => (
              <tr key={e.id}>
                <td>{FAMILY_LABELS.get(e.id) ?? e.metricName}</td>
                <td>{statusText(e)}</td>
                <td>{e.exportsRun}</td>
                <td>{e.eventsOut.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {lines.length > 0 && <div style={mono}>{lines.slice(-40).join('\n')}</div>}
    </div>
  );
}
