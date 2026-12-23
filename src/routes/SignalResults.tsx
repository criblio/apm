import { useEffect, useState } from 'react';
import { Button, TextField } from '@capra/core';
import { runQuery } from '../api/cribl';
import { searchLogs } from '../api/search';
import { datasetQuery, groupsQuery, metricTrend, type Signal } from '../api/telemetryMapping';
import { readSignals, verifyLink, type SignalLink } from '../api/mappedSignals';
import type { Application } from '../api/applications';
import LineChart from '../components/LineChart';
import { entityColor } from '@criblio/app-utils/viz';
import TraceLogsView from '../components/TraceLogsView';
import TelemetryPreview from './TelemetryPreview';
import { labels, useMappingTask } from './useMappingTask';
import s from './ApplicationsPage.module.css';

type Rows = Record<string, unknown>[];

export function SignalGroups({ type, rows }: { type: Signal; rows: Rows }) {
  const metric = type === 'metrics';
  if (!rows.length) return <p role="status">No mapped samples in this interval. Check the filter and source.</p>;
  return <div className={s.scroll}>
    <table className={s.samples} aria-label="Mapped service samples">
      <thead><tr><th>Service</th>{metric ? <><th>Metric</th><th>Type</th><th>Unit</th></> : type === 'spans' && <th>Operation</th>}
        <th>Samples</th>{metric ? <><th>Min</th><th>Max</th></> : <th>Errors</th>}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}><td>{String(row.svc)}</td>
        {metric ? <><td>{String(row.metric_name)}</td><td>{String(row.metric_kind)}</td><td>{String(row.metric_unit)}</td></>
          : type === 'spans' && <td>{String(row.name)}</td>}
        <td>{Number(row.samples).toLocaleString()}</td>
        {metric ? <><td>{String(row.low)}</td><td>{String(row.high)}</td></> : <td>{String(row.errors ?? '—')}</td>}</tr>)}</tbody>
    </table>
  </div>;
}

function MetricTrend({ link, rows, period }: { link: SignalLink; rows: Rows; period: string }) {
  const { busy, run, status } = useMappingTask();
  const [index, setIndex] = useState(0);
  const [values, setValues] = useState<Rows>();
  const row = rows[index];
  const fmt = (v: number) => v.toLocaleString(undefined, { maximumSignificantDigits: 5 }) + ' ' + row.metric_unit;
  return <>
    <label>Metric series<select disabled={busy} value={index} onChange={e => { setIndex(Number(e.target.value)); setValues(undefined); }}>
      {rows.map((r, i) => <option key={i} value={i}>{String(r.svc)} · {String(r.metric_name)} ({String(r.metric_unit)})</option>)}
    </select></label>
    <div><Button disabled={busy} variant="secondary" onClick={() => void run('Reading metric trend', async signal => {
      await verifyLink(link, signal);
      const query = metricTrend(link.view, String(row.svc), String(row.metric_name), String(row.metric_unit), String(row.metric_kind));
      const points = await runQuery(query, period, 'now', 361, signal);
      if (points.some(p => [p.bucket, p.low, p.high].some(v => v == null || !Number.isFinite(Number(v))))) {
        throw Error('Incomplete time series. Check metric values and timestamps.');
      }
      setValues(points);
    })}>Chart range</Button></div>
    {status}
    {values && <LineChart title={String(row.metric_name)} subtitle={String(row.svc) + ' · one-minute ranges'} yFormat={fmt}
      series={['low', 'high'].map(key => ({ name: key, color: entityColor(key), format: fmt,
        data: values.map(p => ({ t: Number(p.bucket) * 1000, v: Number(p[key]) })) }))} />}
  </>;
}

function SignalReader({ link }: { link: SignalLink }) {
  const { busy, run, status, failed } = useMappingTask();
  const [service, setService] = useState('');
  const [severity, setSeverity] = useState('1');
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof searchLogs>>>();
  const [rows, setRows] = useState<Rows>();

  const [window, setWindow] = useState('-1h');
  const logsMode = link.type === 'logs';
  const spans = link.type === 'spans';
  function read() {
    void run('Checking view and loading results', async signal => {
      await verifyLink(link, signal);
      if (logsMode) setLogs(await searchLogs({ service, minSeverity: Number(severity), limit: 100 }, window, 'now', signal, link.view));
      else if (!spans) setRows(await runQuery(groupsQuery(datasetQuery(link.view), link.type, service), window, 'now', 20, signal));
    });
  }
  return <>
    {!spans && <div className={s.fields}>
      <TextField label="Exact service name" value={service} onChange={v => { setService(v); setRows(undefined); setLogs(undefined); }} disabled={busy} />
      <label>Period<select value={window} disabled={busy} onChange={e => { setWindow(e.target.value); setRows(undefined); setLogs(undefined); }}>
        <option value="-15m">Last 15 minutes</option><option value="-1h">Last hour</option><option value="-6h">Last 6 hours</option>
      </select></label>
      {logsMode && <label>Severity<select disabled={busy} value={severity} onChange={e => { setSeverity(e.target.value); setLogs(undefined); }}>
        <option value="1">All levels</option><option value="13">Warning and above</option><option value="17">Error and above</option>
      </select></label>}
    </div>}
    {!spans && <div><Button disabled={busy} variant="primary" onClick={read}>
      {logsMode ? 'Search mapped logs' : 'Show metric samples'}</Button></div>}
    {status}
    {failed && (logs || rows) && <p>Previous results may be stale.</p>}
    {logs && <TraceLogsView logs={logs} loading={false} title="Mapped logs" subtitle="Up to 100 events, newest first"
      absoluteTimestamps emptyMessage="No mapped logs match these filters." />}
    {rows && <><p>Up to 20 groups. Ranges show observed values. No rates or resets are inferred.</p>
      <SignalGroups rows={rows} type={link.type} />
      {!!rows.length && !busy && !failed && <MetricTrend link={link} rows={rows} period={window} />}</>}
    {spans && <TelemetryPreview verifyAccess={signal => verifyLink(link, signal)} dataset={link.view} active={false} registered view />}
  </>;
}

export function MappedSignals({ app, initial }: { app: Application; initial?: SignalLink[] }) {
  const [links, setLinks] = useState(initial);
  const [index, setIndex] = useState(0);
  const { busy, run, status } = useMappingTask();
  useEffect(() => {
    if (!initial) void run('Loading mapped signals', async signal => setLinks(await readSignals(app, signal)));
  }, [app, initial, run]);
  const selected = links?.[index];
  return <>
    <h2>Mapped signals · {app.name}</h2>
    {status}
    {!busy && !links && <Button variant="secondary" onClick={() => void run('Loading mapped signals',
      async signal => setLinks(await readSignals(app, signal)))}>Retry signal links</Button>}
    {links?.length === 0 && <p>No signals linked yet. Choose Map telemetry in Manage applications.</p>}
    {selected && <>
      <label>Dataset View<select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {links?.map((link, i) => <option key={link.view} value={i}>{labels[link.type]} · {link.view}</option>)}
      </select></label>
      <SignalReader key={selected.view} link={selected} />
    </>}
  </>;
}
