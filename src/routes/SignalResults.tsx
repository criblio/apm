import { useCallback, useEffect, useState } from 'react';
import { Button } from '@capra/core';
import MetricsPage from './MetricsPage';
import { ViewScope } from '../hooks/useViewScope';
import ServicesListPage from './ServicesListPage';
import SystemArchPage from './SystemArchPage';
import OverviewPage from './OverviewPage';
import { Link, Navigate, useLocation, useMatch, useNavigate, useOutletContext } from 'react-router-dom';
import { usePanelRead } from '../hooks/usePanelRead';
import { applicationPath, APPLICATIONS_PATH, MAPPED_PATH, isLogPanel, mappedPath, signalPath } from './paths';
import MappedServices from './MappedServices';
import { viewLimit } from '../api/mappedServiceReads';
import MappedLogs from './MappedLogs';
import LogsPage from './LogsPage';
import { type Signal } from '../api/telemetryMapping';
import { readSignals, verifyLink, type SignalLink } from '../api/mappedSignals';
import type { Application } from '../api/applications';
import CopyAppLink from '../components/CopyAppLink';
import TelemetryPreview from './TelemetryPreview';
import { labels } from './useMappingTask';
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
      : selected.type === 'metrics' ? panel !== 'metrics' : !['traces','overview','map','health'].includes(panel??'')))) {
    return <div><p role={match ? 'alert' : 'status'}>{match ? 'This mapped signal is unavailable for this application.'
      : 'No active mappings. Choose Data sources to link or restore a view.'}</p>
      <Link to={applicationPath(app.id)+'/sources'}>Data sources</Link> · <Link to={APPLICATIONS_PATH}>Back to applications</Link></div>;
  }
  const spans=selected.type==='spans'?selected:links.find(l=>l.type==='spans');
  return <section className={s.workspace} aria-label="Application signals">
    <div className={s.lead}>
      <div><h2>{app.name}</h2>{panel === 'services' && links.length <= viewLimit ? <span>All linked views · On demand</span> : links.length > 1 ?
        <label>Dataset View<select value={selected.view} onChange={e => {
          const next = links.find(link => link.view === e.target.value);
          if (next) navigate(panel === 'services' ? mappedPath(app.id,next.view,'services') + location.search : signalPath(app.id, next) + '?' + new URLSearchParams({range}));
        }}>{links.map(link => <option key={link.view} value={link.view}>{labels[link.type]} · {link.view}</option>)}</select></label>
        : <span>{labels[selected.type]} · <code>{selected.view}</code> · On demand</span>}</div>
      <div className={s.actions}>
        {spans && panel!=='health' && <Link to={mappedPath(app.id,spans.view,'health')+'?'+new URLSearchParams({range})}>Request health</Link>}
        <Link to={applicationPath(app.id)+'/sources'}>Data sources</Link>
        <CopyAppLink subject="application" path={location.pathname + (bookmark.size ? '?' + bookmark : '')} />
        <Button variant="secondary" size="sm" onClick={() => navigate(APPLICATIONS_PATH)}>Back to applications</Button>
      </div>
    </div>
    {location.state?.linked && <p role="status">Linked the verified view to {app.name}.</p>}
    {panel === 'map' || panel==='health' || (panel==='overview' && selected.type==='spans')
      ? <ViewScope.Provider key={selected.view} value={{id:app.id,link:selected}}>
          <div className={s.viewPanel}>
            {panel==='map'?<SystemArchPage />:panel==='health'?<ServicesListPage />:<OverviewPage />}
          </div>
        </ViewScope.Provider>
      : panel === 'services' ? <MappedServices key={JSON.stringify([selected.view,focus])} id={app.id} active={selected} links={links} add={add} />
    : selected.type === 'logs'
      ? panel === 'logs' || panel === 'errors'
        ? <LogsPage key={selected.view + '/' + panel} mapped={selected} errorsOnly={panel === 'errors'} />
        : <MappedLogs key={selected.view} id={app.id} link={selected} />
      : selected.type === 'metrics' ? <MetricsPage key={selected.view} mapped={{id:app.id,link:selected}} />
      : <div className={s.mapper} key={JSON.stringify([selected.view,focus,range])}>
          <TelemetryPreview service={focus} range={range} verifyAccess={signal => verifyLink(selected, signal)} dataset={selected.view} active={false} registered view />
        </div>}
  </section>;
}
