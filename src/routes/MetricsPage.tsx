import { activeId } from '../api/applicationScope';
import { derivedName } from '../api/eventDataset.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@capra/core';
import { useRangeParam } from '@criblio/app-utils/url-state';
import { entityColor } from '@criblio/app-utils/viz';
import { newQueryGeneration } from '../api/queryGeneration';
import { usePanelRead } from '../hooks/usePanelRead';
import LineChart from '../components/LineChart';
import TimeRangePicker from '../components/TimeRangePicker';
import StatusBanner from '../components/StatusBanner';
import ResilienceBoundary from '../components/ResilienceBoundary';
import { metricMatches } from '../api/telemetry';
import { METRIC_REQUESTS_TOTAL } from '../api/metricNames';
import { stepForRange } from '../api/metrics';
import { formatMetric, aggregations, promAggQuery, type ExplorerMetric } from '../api/metricExplorer';
import { applicationMetrics, mappedAggregations, type MetricSource } from '../api/applicationMetrics';
import type { SignalLink } from '../api/mappedSignals';
import { mappedPath } from './paths';
import { TIME_RANGES } from '@criblio/app-utils/time';
import type { MetricAgg } from '../api/types';
import s from './MetricsPage.module.css';

const sources = { native: 'Cribl Metrics', dataset: 'Search dataset' };
type MappingTarget = {id:string; link:SignalLink};
const topN = 8;
function seriesColor(groupBy: string, key: string) {
  if (!groupBy || (groupBy === 'outcome' && key === 'ok')) return 'var(--cds-color-accent)';
  if (groupBy === 'outcome' && key === 'error') return 'var(--cds-color-danger)';
  return entityColor(key || 'other');
}

function rank(name: string, query: string) {
  if (!query) return 0;
  const lower = name.toLowerCase();
  if (lower === query) return 4;
  if (lower.startsWith(query)) return 3;
  if (lower.includes(query)) return 2;
  return metricMatches(lower, query) ? 1 : -1;
}

function MetricView({ metric, source, reader, mapped, range, revision, service, groupBy, aggregation, change, retry }: {
  metric: ExplorerMetric; source: MetricSource; reader:ReturnType<typeof applicationMetrics>; mapped?:MappingTarget; range: string; revision: number; service: string;
  groupBy: string; aggregation: string | null;
  change: (fields: Record<string, string>) => void; retry: () => void;
}) {
  const native = source === 'native';
  // Catalog refreshes replace objects even when the selected series has not changed.
  const { name, type: metricType, unit } = metric;
  const identity=useMemo(()=>({name,type:metricType,unit}),[name,metricType,unit]);
  const describe = useCallback((signal:AbortSignal)=>reader.describe(identity,signal),[reader,identity]);
  const context = usePanelRead(describe, revision);
  const { services = [], dimensions = [], serviceLabel } = context.data ?? {};
  const type = context.data?.type === 'unknown' ? metric.type : context.data?.type ?? metric.type;
  const options = mapped ? mappedAggregations(metric) : aggregations(type);
  const chosen = aggregation as MetricAgg;
  const agg = options.includes(chosen) ? chosen : mapped ? (type === 'counter' ? 'min' : 'avg') : type === 'counter' ? 'rate' : type === 'histogram' ? 'p95' : 'avg';
  const invalidService = !!service && !!context.data && !services.includes(service);
  const invalidGroup = !!groupBy && !!context.data && !dimensions.includes(groupBy);
  const blocked = (!!mapped && !context.data) || invalidService || invalidGroup || (!context.data && !!(service || groupBy || (!native && context.loading)));
  const query = useMemo(() => ({
    metric: name, agg, groupBy: groupBy || undefined, service: service || undefined,
    binSeconds: Math.max(60, stepForRange(range, 100)),
  }), [name, agg, groupBy, service, range]);
  const label = service ? serviceLabel : undefined;
  const load = useCallback((signal: AbortSignal) =>
    reader.series(identity,query,label,signal),
    [reader,identity,query,label]);
  const chart = usePanelRead(blocked ? null : load, revision);
  const groups = useMemo(() => [...(chart.data?.groups ?? [])].filter(g => g.points.length)
    .sort((a,b) => b.points.at(-1)!.v - a.points.at(-1)!.v), [chart.data]);
  const fmt = (v: number) => formatMetric(metric, agg, v);
  const series = groups.slice(0, topN).map(g => ({
    name: groupBy ? g.key || '(empty)' : service || agg,
    color: seriesColor(groupBy, g.key),
    data: g.points, format: fmt,
  }));
  const expression = native && !blocked ? promAggQuery(query, type, label) : null;
  return (
    <section className={s.workspace} aria-label="Metric details">
      <header>
        <div className={s.meta}>
          <strong>{type}</strong>
          {metric.unit && <span>{metric.unit}</span>}
          {metric.activeSeries != null && <span>{metric.activeSeries.toLocaleString()} active series</span>}
          {metric.samplesPerMinute != null && <span>{metric.samplesPerMinute.toLocaleString()} samples/min</span>}
          {metric.samples != null && <span>{metric.samples.toLocaleString()} samples</span>}
          {context.loading && <span>Loading labels…</span>}
        </div>
        <h2>{name}</h2>
        {metric.help && <p>{metric.help}</p>}
      </header>
      <div className={s.controls}>
        <label>Aggregation
          <select value={agg} onChange={e => change({ agg: e.target.value })}>
            {options.map(a => <option key={a} value={a}>{a === 'rate' ? 'Rate / second' : a}</option>)}
          </select>
        </label>
        <label>Service
          <select value={service} disabled={!services.length && !service} onChange={e => change({ service: e.target.value })}>
            <option value="">{services.length || context.loading || service ? 'All services' : 'No service label'}</option>
            {service && !services.includes(service) && <option value={service}>{service}</option>}
            {services.map(v => <option key={v}>{v}</option>)}
          </select>
        </label>
        <label>Group by
          <select value={groupBy} disabled={!dimensions.length && !groupBy} onChange={e => change({ group: e.target.value })}>
            <option value="">No grouping</option>
            {groupBy && !dimensions.includes(groupBy) && <option value={groupBy}>{groupBy}</option>}
            {dimensions.map(v => <option key={v}>{v}</option>)}
          </select>
        </label>
      </div>
      {context.error && <StatusBanner kind="error">Could not load metric labels. {context.error} <button onClick={retry}>Retry</button></StatusBanner>}
      {(invalidService || invalidGroup) && <StatusBanner kind="info">
        This metric has no matching {invalidService ? 'service' : 'label'}.{' '}
        <button onClick={() => change({ service: invalidService ? '' : service, group: invalidGroup ? '' : groupBy })}>Clear filters</button>
      </StatusBanner>}
      {chart.error && <StatusBanner kind="error">{chart.data ? 'Refresh failed. Showing previous results.' : 'Could not load metric values.'} {chart.error} <button onClick={retry}>Retry</button></StatusBanner>}
      {!blocked && <>
        {chart.loading && chart.data && <span role="status">Refreshing values…</span>}
        <ResilienceBoundary title="Metric chart is unavailable">
          <LineChart title={agg === 'rate' ? 'Rate per second' : agg.toUpperCase()}
            subtitle={groupBy ? 'Grouped by ' + groupBy : service || 'All matching series'}
            series={series} yFormat={fmt}
            emptyMessage={chart.loading ? 'Loading metric values…' : chart.error ? 'Query failed' : 'No samples in this range. Try a wider range or another metric.'} />
        </ResilienceBoundary>
        {expression && <details className={s.expression}><summary>PromQL query</summary><code>{expression}</code></details>}
      </>}
      {series.length > 0 && <div className={s.summary}>
        <div className={s.row}>
          <h3>{groupBy || 'Series'}</h3>
          {groups.length > topN && <span>Top {topN} of {groups.length} by latest value</span>}
          {service && <Link to={mapped ? mappedPath(mapped.id,mapped.link.view,'services')+'?'+new URLSearchParams({range,service}) : '/service/' + encodeURIComponent(service) + '?range=' + range}>View service</Link>}
        </div>
        <table>
          <thead><tr><th>Series</th><th>Latest</th><th>Min</th><th>Mean</th><th>Max</th></tr></thead>
          <tbody>{series.map((item, index) => {
            const values = item.data.map(p => p.v);
            return <tr key={index}>
              <td><i style={{ background: item.color }} />{item.name}</td>
              <td><strong>{fmt(values.at(-1)!)}</strong></td>
              <td>{fmt(Math.min(...values))}</td>
              <td>{fmt(values.reduce((a,b) => a+b, 0) / values.length)}</td>
              <td>{fmt(Math.max(...values))}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
  );
}

export default function MetricsPage({mapped}:{mapped?:MappingTarget}) {
  useEffect(() => { newQueryGeneration(); }, []);
  const [requested, setRange] = useRangeParam('-1h');
  const range = mapped && !TIME_RANGES.some(r=>r.value===requested) ? '-1h' : requested;
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('');
  const [revision, setRevision] = useState(0);
  const retry = () => setRevision(n => n + 1);
  const change = (fields: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(fields)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const source: MetricSource = mapped?.link ?? (params.get('source') === 'dataset' ? 'dataset' : 'native');
  const sourceName = typeof source === 'string' ? sources[source] : source.view;
  const [limit, setLimit] = useState(80);
  const reader = useMemo(()=>applicationMetrics(source,range),[source,range]);
  const catalog = usePanelRead(reader.catalog,revision);
  const selection = params.get('metric');
  const metrics = useMemo(() => [...(catalog.data ?? [])].sort((a,b) =>
    Number(!a.activeSeries) - Number(!b.activeSeries) ||
    Number(b.name === derivedName(METRIC_REQUESTS_TOTAL)) - Number(a.name === derivedName(METRIC_REQUESTS_TOTAL)) || a.name.localeCompare(b.name)), [catalog.data]);
  const selected = selection ? metrics.find(m => m.name === selection) :
    metrics[0];
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? metrics.map(m => ({ m, score: rank(m.name, q) })).filter(r => r.score >= 0)
      .sort((a,b) => b.score - a.score).map(r => r.m) : metrics;
  }, [filter, metrics]);
  const pick = (metric: string) => change({ metric, group: '', agg: '' });
  return <div className={s.page}>
    <div className={s.row}>
      <h1>Metrics</h1>
      {!mapped && activeId && <p>Showing this application’s derived metrics and dataset. Shared engine metrics have no application mapping.</p>}
      <div className={s.row}>
        <TimeRangePicker value={range} onChange={setRange} />
        <Button size="sm" variant="secondary" onClick={retry}>Refresh now</Button>
      </div>
    </div>
    <div className={s.layout}>
      <aside className={s.catalog} aria-label="Metric catalog">
        {!mapped && <div className={s.switcher}>
          {(Object.keys(sources) as (keyof typeof sources)[]).map(key => <button key={key} aria-pressed={key === source}
            onClick={() => {
              if (source === key) return;
              change({ source: key, metric: '', group: '', agg: '' });
              setFilter(''); setLimit(80);
            }}>{sources[key]}</button>)}
        </div>}
        <input type="search" value={filter} aria-label="Filter metric names" placeholder="Filter metric names…"
          onChange={e => { setFilter(e.target.value); setLimit(80); }}
          onKeyDown={e => { if (e.key === 'Enter' && filtered.length) pick(filtered[0].name); }} />
        <span role="status">{catalog.loading ? 'Loading catalog…' : filtered.length.toLocaleString() + ' metrics'}</span>
        <div className={s.list}>
          {filtered.slice(0, limit).map(m =>
            <button key={m.name} aria-pressed={selected?.name === m.name} title={m.name} onClick={() => pick(m.name)}>
              <span>{m.name}</span>
              <small>{m.type}{m.activeSeries != null && ' · ' + m.activeSeries.toLocaleString() + ' active series'}</small>
            </button>)}
          {filtered.length > limit && <button onClick={() => setLimit(n => n + 80)}>Show more metrics</button>}
          {!filtered.length && metrics.length > 0 && <p>No matching metrics. Try fewer terms.</p>}
        </div>
      </aside>
      <div className={s.main}>
        {catalog.error && <StatusBanner kind="error">{catalog.data && 'Showing the previous catalog. '}Could not load {sourceName}. {catalog.error} <button onClick={retry}>Retry</button></StatusBanner>}
        {selected ? <MetricView reader={reader} mapped={mapped} metric={selected} source={source} range={range} revision={revision}
          aggregation={params.get('agg')} groupBy={params.get('group') || ''}
          service={params.get('service') || ''} change={change} retry={retry} /> :
          catalog.loading ? <div className={s.loading} role="status">Discovering metrics…</div> :
          !catalog.error && <StatusBanner kind="info">{metrics.length && selection ? <>
            This metric is missing from {sourceName}. Choose another metric or{' '}
            <button onClick={() => pick('')}>show the default metric</button>.
          </> :
            'No metrics found. Check the time range and dataset access or switch sources.'}</StatusBanner>}
      </div>
    </div>
  </div>;
}
