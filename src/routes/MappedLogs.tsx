import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextField } from '@capra/core';
import { useRangeParam } from '@criblio/app-utils/url-state';
import { TIME_RANGES, binSecondsFor } from '@criblio/app-utils/time';
import { usePanelRead } from '../hooks/usePanelRead';
import { verifyLink, type SignalLink } from '../api/mappedSignals';
import { bucketLimit, logBuckets, logGroups, logStatsQuery, serviceLimit } from '../api/mappedLogStats';
import { runQuery } from '../api/cribl';
import LineChart from '../components/LineChart';
import TimeRangePicker from '../components/TimeRangePicker';
import StatusBanner from '../components/StatusBanner';
import { mappedPath } from './paths';
import s from './MappedLogs.module.css';

const lines = [
  { key: 'events', name: 'All logs', color: 'var(--cds-color-accent)' },
  { key: 'warnings', name: 'Warnings', color: 'var(--cds-color-warning)' },
  { key: 'errors', name: 'Errors and fatal', color: 'var(--cds-color-danger)' },
] as const;

export default function MappedLogs({ id, link, overview }: { id: string; link: SignalLink; overview: boolean }) {
  const [requested, setRange] = useRangeParam('-1h');
  const range = TIME_RANGES.some(item => item.value === requested) ? requested : '-1h';
  const [filter, setFilter] = useState('');
  const [refresh, setRefresh] = useState(0);
  const step = binSecondsFor(range);
  const readBuckets = useCallback(async (signal: AbortSignal) => {
    await verifyLink(link, signal);
    return logBuckets(await runQuery(logStatsQuery(link.view, step), range, 'now', bucketLimit, signal));
  }, [link, range, step]);
  const readGroups = useCallback(async (signal: AbortSignal) => {
    await verifyLink(link, signal);
    return logGroups(await runQuery(logStatsQuery(link.view), range, 'now', serviceLimit + 1, signal));
  }, [link, range]);
  const trend = usePanelRead(overview ? readBuckets : null, refresh);
  const groups = usePanelRead(readGroups, refresh);
  const buckets = trend.data;
  const results = groups.data?.services;
  const rows = overview ? results?.slice(0, 8)
    : results?.filter(row => row.service.toLowerCase().includes(filter.trim().toLowerCase()));
  const path = (panel: 'services' | 'logs' | 'errors', service?: string) =>
    mappedPath(id, link.view, panel) + '?' + new URLSearchParams(service ? { range, service } : { range });
  const loading = groups.loading || trend.loading;
  return <div className={s.dashboard}>
    <div className={s.top}>
      <h1>{overview ? 'Log overview' : 'Services'}</h1>
      <div className={s.controls}><TimeRangePicker value={range} onChange={setRange} />
        <Button size="sm" variant="secondary" disabled={loading} onClick={() => setRefresh(n => n + 1)}>Refresh</Button>
      </div>
    </div>
    {loading && <span role="status">Loading mapped logs…</span>}
    {overview && <>
      {trend.error && <StatusBanner kind="error">Log volume unavailable. {trend.error} {buckets && 'Previous totals may be stale.'}</StatusBanner>}
      {buckets && (buckets.length ? <>
        <div className={s.tiles}>
          {lines.map(({ key, name }) => <div key={key}>
            <span>{name}</span><strong>{buckets.reduce((n, row) => n + row[key], 0).toLocaleString()}</strong>
          </div>)}
          <div><span>Services logging</span><strong>{results ? results.length.toLocaleString() + (groups.data?.truncated ? '+' : '') : '—'}</strong></div>
        </div>
        <LineChart title="Log volume" subtitle={step === 60 ? 'Events per minute' : 'Events per ' + (step < 60 ? step + ' seconds' : step / 60 + ' min')}
          series={lines.map(({ key, name, color }) => ({ name, color, data: buckets.map(row => ({ t: row.t, v: row[key] })) }))}
          refreshing={trend.loading} height={204} />
      </> : <p role="status">No log events returned for this interval. Try a longer range or check the view filter.</p>)}
    </>}
    <div className={s.top}>
      {overview ? <><h2>Services by error count</h2><Link to={path('services')}>View all services</Link></>
        : <TextField label="Filter services" value={filter} onChange={setFilter} />}
      <div className={s.controls}><Link to={path('logs')}>Browse logs</Link><Link to={path('errors')}>View error logs</Link></div>
    </div>
    {groups.error && <StatusBanner kind="error">Service counts unavailable. {groups.error} {groups.data && 'Previous results may be stale.'}</StatusBanner>}
    {groups.data?.truncated && <p>Showing the first {serviceLimit} services by error count. Narrow the time range to see more.</p>}
    {rows && (rows.length ? <div className={s.table}>
      <table aria-label="Log events by service">
        <thead><tr><th>Service</th><th>Logs</th><th>Warnings</th><th title="Errors and fatal">Errors</th><th>Last log</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.service}>
          <td><Link to={path('logs', row.service)}>{row.service}</Link></td>
          <td>{row.events.toLocaleString()}</td><td>{row.warnings.toLocaleString()}</td>
          <td>{row.errors ? <Link aria-label={'Open error logs for ' + row.service} className={s.errors}
            to={path('errors', row.service)}>{row.errors.toLocaleString()}</Link> : '0'}</td>
          <td><time dateTime={new Date(row.last).toISOString()} title={new Date(row.last).toLocaleString()}>{new Date(row.last).toLocaleTimeString()}</time></td>
        </tr>)}</tbody>
      </table>
    </div> : <p>{results?.length ? 'No service matches this filter.' : 'No service names returned in this interval.'}</p>)}
    <p>Counts reflect mapped log records. Request latency, dependencies and traces require spans.</p>
  </div>;
}
