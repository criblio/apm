import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@capra/core';
import { usePanelRead } from '../hooks/usePanelRead';
import { databasePeers, findTraces, listErrorClasses, listRecentErrorTraces, searchLogs } from '../api/search';
import type { DependencyEdge } from '../api/types';
import StatusBanner from '../components/StatusBanner';
import TraceTable from '../components/TraceTable';
import TraceBriefList from '../components/TraceBriefList';
import TraceClassList from '../components/TraceClassList';
import s from './ServiceDetailPage.module.css';

interface Scope {
  service: string;
  range: string;
  revision: number;
}

function ReadStatus({ panel, result }: {
  panel: string;
  result: { loading: boolean; data?: unknown; error?: string };
}) {
  if (result.error) return <StatusBanner kind="error">Could not load {panel}. {result.error} {result.data != null && 'Showing previous results.'}</StatusBanner>;
  if (!result.loading) return null;
  return <div role="status" className={s.sectionSubtitle}>{result.data != null ? 'Refreshing' : 'Loading'} {panel}…</div>;
}

function Traces({ service, range, revision }: Scope) {
  const result = usePanelRead(useCallback((signal: AbortSignal) =>
    findTraces({ service, limit: 30 }, range, 'now', signal), [service, range]), revision);
  return <>
    <ReadStatus panel="traces" result={result} />
    {result.data && <TraceTable traces={result.data.summaries} />}
  </>;
}

function Logs({ service, range, revision }: Scope) {
  const [severity, setSeverity] = useState(0);
  const result = usePanelRead(useCallback((signal: AbortSignal) =>
    searchLogs({ service, minSeverity: severity || undefined, limit: 100 }, range, 'now', signal),
  [service, range, severity]), revision);
  return <>
    <div className={s.actions}>
      <label>Minimum severity <select value={severity} onChange={e => setSeverity(Number(e.target.value))}>
        <option value={0}>All logs</option><option value={13}>Warning</option><option value={17}>Error</option>
      </select></label>
      <span className={s.sectionSubtitle}>Latest 100 entries</span>
    </div>
    <ReadStatus panel="logs" result={result} />
    {result.data && (result.data.length === 0 ? <StatusBanner kind="info">No matching logs in this range. Try a wider range or lower severity.</StatusBanner> :
      <div className={s.dataCard}>
        <table className={s.opsTable}>
          <thead><tr><th>Time</th><th>Severity</th><th>Message</th><th>Trace</th></tr></thead>
          <tbody>{result.data.map((row, i) => <tr key={i}>
            <td>{new Date(row.time).toLocaleString()}</td>
            <td className={row.severityNumber >= 17 ? s.errHigh : ''}>{row.severityText || row.severityNumber || '—'}</td>
            <td className={s.logBody}>{row.body}</td>
            <td>{row.traceID ? <Link to={'/trace/' + encodeURIComponent(row.traceID)}>{row.traceID.slice(0,8)}</Link> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>)}
  </>;
}

function Errors({ service, range, revision }: Scope) {
  const classes = usePanelRead(useCallback((signal: AbortSignal) =>
    listErrorClasses(range, 'now', 300, 20, service, signal), [service, range]), revision);
  const traces = usePanelRead(useCallback((signal: AbortSignal) =>
    listRecentErrorTraces(service, range, 'now', signal), [service, range]), revision);
  return <>
    <ReadStatus panel="error classes" result={classes} />
    {classes.data && <TraceClassList title="Error classes" mode="errors" loading={false}
      subtitle="Filtered errors grouped by operation and message"
      items={classes.data.map(c => ({ ...c, key: JSON.stringify([c.operation, c.message]), sampleTraceID: c.sampleTraceIDs[0] ?? '' }))}
      emptyMessage="No errors matched the active classification rules." />}
    <ReadStatus panel="error traces" result={traces} />
    {traces.data && <TraceBriefList title="Recent errors" subtitle="Traces with any failed span on this service"
      mode="errors" traces={traces.data} loading={false} emptyMessage="No failed spans in this time range." />}
  </>;
}

function Dependencies({ service, range, revision, edges, loading, failed }: Scope & {
  edges: DependencyEdge[]; loading: boolean; failed: boolean;
}) {
  const peers = usePanelRead(useCallback((signal: AbortSignal) => databasePeers(range, signal), [range]), revision);
  const connections = [...edges, ...(peers.data ?? [])]
    .filter(e => e.parent !== e.child && (e.parent === service || e.child === service))
    .sort((a, b) => b.errorCount - a.errorCount || b.callCount - a.callCount);
  return <>
    {loading && <div role="status">Loading service calls…</div>}
    <ReadStatus panel="database peers" result={peers} />
    {!connections.length && !loading && !peers.loading && !peers.error && !failed &&
      <StatusBanner kind="info">No callers or dependencies observed for this service in the selected range.</StatusBanner>}
    {connections.length > 0 && <div className={s.dataCard}>
      <table className={s.opsTable}>
        <thead><tr><th>Direction</th><th>Peer</th><th>Connection</th>
          <th className={s.num}>Calls</th><th className={s.num}>Errors</th><th className={s.num}>p95</th></tr></thead>
        <tbody>{connections.map((edge,i) => {
          const inbound = edge.child === service;
          const name = inbound ? edge.parent : edge.child;
          return <tr key={i}>
            <td>{inbound ? 'Caller' : 'Dependency'}</td>
            <td>{edge.kind === 'database' ? name :
              <Link to={'/service/' + encodeURIComponent(name) + '?' + new URLSearchParams({ range })}>{name}</Link>}</td>
            <td>{edge.kind === 'database' ? 'Database' : edge.kind === 'messaging' ? edge.topic || 'Messaging' : 'Direct call'}</td>
            <td className={s.num}>{edge.callCount.toLocaleString()}</td>
            <td className={s.num}>{edge.errorCount.toLocaleString()}{edge.callCount > 0 && ' · ' + (100 * edge.errorCount / edge.callCount).toFixed(2) + '%'}</td>
            <td className={s.num}>{edge.p95DurUs > 0 ? (edge.p95DurUs / 1000).toLocaleString() + ' ms' : '—'}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </>;
}

export default function ServiceEvidence({ tab, service, range, edges, loading, failed, reload }: {
  tab: 'traces' | 'errors' | 'logs' | 'dependencies'; service: string; range: string;
  edges: DependencyEdge[]; loading: boolean; failed: boolean; reload: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const scope = { service, range, revision };
  const destinations = {
    traces: '/traces?' + new URLSearchParams({ service, lookback: range }),
    logs: '/logs?' + new URLSearchParams({ service, range }),
    dependencies: '/map?' + new URLSearchParams({ range }),
    errors: '/traces?' + new URLSearchParams({ service, lookback: range, kql: 'tostring(status.code) == "2"' }),
  };
  return <section className={s.section} aria-label={tab}>
    <div className={s.sectionHeader}>
      <h2 className={s.sectionTitle}>{tab[0].toUpperCase() + tab.slice(1)}</h2>
      <div className={s.actions}>
        <Link to={destinations[tab]}>{tab === 'dependencies' ? 'Open Service Map' : tab === 'logs' ? 'Open Logs' : 'Open Traces'}</Link>
        <Button size="sm" variant="secondary" onClick={() => {
          if (tab === 'dependencies') reload();
          setRevision(r => r + 1);
        }}>{'Refresh ' + tab}</Button>
      </div>
    </div>
    {tab === 'traces' && <Traces {...scope} />}
    {tab === 'logs' && <Logs {...scope} />}
    {tab === 'errors' && <Errors {...scope} />}
    {tab === 'dependencies' && <Dependencies {...scope} edges={edges} loading={loading} failed={failed} />}
  </section>;
}
