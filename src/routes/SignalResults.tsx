import { useCallback, useEffect, useState } from 'react';
import { Button, TextField } from '@capra/core';
import { runQuery } from '../api/cribl';
import { Link, Navigate, useLocation, useMatch, useNavigate, useOutletContext } from 'react-router-dom';
import { usePanelRead } from '../hooks/usePanelRead';
import { APPLICATIONS_PATH, MAPPED_PATH, isLogPanel, mappedPath, signalPath } from './paths';
import MappedServices from './MappedServices';
import { viewLimit } from '../api/mappedServiceReads';
import MappedLogs from './MappedLogs';
import LogsPage from './LogsPage';
import { datasetQuery, groupsQuery, metricTrend, type Signal } from '../api/telemetryMapping';
import { readSignals, verifyLink, type SignalLink } from '../api/mappedSignals';
import type { Application } from '../api/applications';
import LineChart from '../components/LineChart';
import { entityColor } from '@criblio/app-utils/viz';
import CopyAppLink from '../components/CopyAppLink';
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
      const query = metricTrend(link.view, String(row.svc), String(row.metric_name), String(row.metric_unit), String(row.metric_kind), period === '-24h' ? 300 : 60);
      const points = await runQuery(query, period, 'now', 361, signal);
      if (points.some(p => [p.bucket, p.low, p.high].some(v => v == null || !Number.isFinite(Number(v))))) {
        throw Error('Incomplete time series. Check metric values and timestamps.');
      }
      setValues(points);
    })}>Chart range</Button></div>
    {status}
    {values && <LineChart title={String(row.metric_name)} subtitle={String(row.svc) + (period === '-24h' ? ' · five-minute ranges' : ' · one-minute ranges')} yFormat={fmt}
      series={['low', 'high'].map(key => ({ name: key, color: entityColor(key), format: fmt,
        data: values.map(p => ({ t: Number(p.bucket) * 1000, v: Number(p[key]) })) }))} />}
  </>;
}

function MetricSamples({ link, focus, range }: { link: SignalLink; focus: string; range: string }) {
  const { busy, run, status, failed } = useMappingTask();
  const [service, setService] = useState(focus);
  const [rows, setRows] = useState<Rows>();
  const [period, setPeriod] = useState(['-15m','-1h','-6h','-24h'].includes(range) ? range : '-1h');
  function read() {
    void run('Checking view and loading results', async signal => {
      await verifyLink(link, signal);
      setRows(await runQuery(groupsQuery(datasetQuery(link.view), link.type, service), period, 'now', 20, signal));
    });
  }
  return <>
    <div className={s.fields}>
      <TextField label="Exact service name" value={service} onChange={v => { setService(v); setRows(undefined); }} disabled={busy} />
      <label>Period<select value={period} disabled={busy} onChange={e => { setPeriod(e.target.value); setRows(undefined); }}>
        <option value="-15m">Last 15 minutes</option><option value="-1h">Last hour</option><option value="-6h">Last 6 hours</option><option value="-24h">Last day</option>
      </select></label>
    </div>
    <div><Button disabled={busy} variant="primary" onClick={read}>Show metric samples</Button></div>
    {status}
    {failed && rows && <p>Previous results may be stale.</p>}
    {rows && <><p>Up to 20 groups. Ranges show observed values. No rates or resets are inferred.</p>
      <SignalGroups rows={rows} type={link.type} />
      {!!rows.length && !busy && !failed && <MetricTrend link={link} rows={rows} period={period} />}</>}
  </>;
}

export function MappedSignals({ app, add }: { app: Application; add: (service?:string)=>void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const match = useMatch(MAPPED_PATH);
  const [retry, setRetry] = useState(0);
  const load = useCallback((signal: AbortSignal) =>
    readSignals(app, AbortSignal.any([signal, AbortSignal.timeout(10000)])), [app]);
  const { data: links, error, loading } = usePanelRead(load, retry);
  const setNavigation = useOutletContext<(links?: SignalLink[]) => void>();
  useEffect(() => { setNavigation(links); return () => setNavigation(undefined); },[links, setNavigation]);
  const filters = new URLSearchParams(location.search);
  const focus = filters.get('service') || '';
  const range = filters.get('range') || '-1h';
  const bookmark = new URLSearchParams();
  if (focus) bookmark.set('service',focus);
  if (['-15m','-6h','-24h'].includes(range)) bookmark.set('range',range);
  if (loading) return <p role="status">Loading mapped signals…</p>;
  if (error || !links) return <div><p role="alert">{error || 'Signal links unavailable.'}</p>
    <Button variant="secondary" onClick={() => setRetry(n => n + 1)}>Retry signal links</Button></div>;
  if (!match && links.length) return <Navigate replace to={links.length > 1 ? mappedPath(app.id,links[0].view,'services') : signalPath(app.id, links[0])} />;
  const selected = links.find(link => link.view === match?.params.view);
  const panel = match?.params.panel;
  if (!selected || (panel !== 'services' && (selected.type === 'logs' ? !isLogPanel(panel)
      : panel !== (selected.type === 'metrics' ? 'metrics' : 'traces')))) {
    return <div><p role={match ? 'alert' : 'status'}>{match ? 'This mapped signal is unavailable for this application.'
      : 'No signals linked yet. Choose Map telemetry in Manage applications.'}</p>
      <Link to={APPLICATIONS_PATH}>Back to applications</Link></div>;
  }
  return <section className={s.workspace} aria-label="Application signals">
    <div className={s.lead}>
      <div><h2>{app.name}</h2>{panel === 'services' && links.length <= viewLimit ? <span>All linked views · On demand</span> : links.length > 1 ?
        <label>Dataset View<select value={selected.view} onChange={e => {
          const next = links.find(link => link.view === e.target.value);
          if (next) navigate(panel === 'services' ? mappedPath(app.id,next.view,'services') + location.search : signalPath(app.id, next));
        }}>{links.map(link => <option key={link.view} value={link.view}>{labels[link.type]} · {link.view}</option>)}</select></label>
        : <span>{labels[selected.type]} · <code>{selected.view}</code> · On demand</span>}</div>
      <div className={s.actions}>
        <CopyAppLink subject="application" path={location.pathname + (bookmark.size ? '?' + bookmark : '')} />
        <Button variant="secondary" size="sm" onClick={() => navigate(APPLICATIONS_PATH)}>Back to applications</Button>
      </div>
    </div>
    {location.state?.linked && <p role="status">Linked the verified view to {app.name}.</p>}
    {panel === 'services' ? <MappedServices key={JSON.stringify([selected.view,focus])} id={app.id} active={selected} links={links} add={add} />
    : selected.type === 'logs'
      ? panel === 'logs' || panel === 'errors'
        ? <LogsPage key={selected.view + '/' + panel} mapped={selected} errorsOnly={panel === 'errors'} />
        : <MappedLogs key={selected.view} id={app.id} link={selected} />
      : <div className={s.mapper} key={JSON.stringify([selected.view,focus,range])}>
          {selected.type === 'metrics' ? <MetricSamples link={selected} focus={focus} range={range} />
            : <TelemetryPreview service={focus} range={range} verifyAccess={signal => verifyLink(selected, signal)} dataset={selected.view} active={false} registered view />}
        </div>}
  </section>;
}
