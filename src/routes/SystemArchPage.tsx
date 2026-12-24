import { useViewScope } from '../hooks/useViewScope';
import { applicationSpans } from '../api/applicationSpans';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Menu } from '@capra/core';
import { ChevronDown } from '@capra/icons';
import { useRangeParam } from '@criblio/app-utils/url-state';
import DependencyGraph from '../components/DependencyGraph';
import IsometricGraph from '../components/IsometricGraph';
import StatusBanner from '../components/StatusBanner';
import ResilienceBoundary from '../components/ResilienceBoundary';
import { PartialFailureBanner } from '@criblio/app-utils/partial-failure-banner';
import { usePageLoad } from '@criblio/app-utils/page-load';
import {
  getDependencies,
  databasePeers,
  listServiceSummaries,
  getServiceTimeSeries,
  listOperationSummaries,
} from '../api/search';
import { binSecondsFor, previousWindow } from '@criblio/app-utils/time';
import { useStreamFilterEnabled } from '../hooks/useStreamFilter';
import { HEALTH, HEALTH_LEGEND, MIN_BASELINE_REQUESTS, countServicesNeedingAttention } from '../utils/health';
import type {
  DependencyEdge,
  ServiceSummary,
  ServiceBucket,
} from '../api/types';
import s from './SystemArchPage.module.css';

const LOOKBACKS = [
  { label: 'Last 15 minutes', value: '-15m' },
  { label: 'Last 1 hour', value: '-1h' },
  { label: 'Last 6 hours', value: '-6h' },
  { label: 'Last 24 hours', value: '-24h' },
];

const SpatialMap = lazy(() => import('../components/spatial/SpatialMap'));

type ViewMode = '3d' | 'graph' | 'isometric';
const VIEW_MODES: Array<{ value: ViewMode; label: string }> = [
  { value: '3d', label: '3D' },
  { value: 'graph', label: 'Graph' },
  { value: 'isometric', label: 'Isometric' },
];

// Keep service colors identical to the SVG health rings. Hosts and database
// peers have their own structural colors and no inferred service health.
const SPATIAL_LEGEND = [
  ['healthy', 'Healthy'], ['watch', 'Watch'], ['warn', 'Elevated errors'],
  ['critical', 'Critical or silent'], ['traffic_drop', 'Traffic drop'],
  ['idle', 'No samples'], ['peer', 'Database peer'],
] as const;

const LEGACY_RANGE_KEYS = { legacy: ['lookback'] } as const;

export default function SystemArchPage() {
  const link=useViewScope()?.link;
  const [searchParams, setSearchParams] = useSearchParams();
  const containerRef = useRef<HTMLDivElement>(null);

  // Unified with Home + Service Detail via ?range=. Keep reading the old
  // `?lookback=` param as a fallback so stale bookmarks don't silently
  // snap back to 1h; the setter writes only `?range=` and drops
  // `?lookback=` in the same URL update.
  const [lookback, setLookback] = useRangeParam('-1h', LEGACY_RANGE_KEYS);
  const viewParam = searchParams.get('view');
  const [gpuFailed, setGpuFailed] = useState(false);
  const onLoss = useCallback(() => setGpuFailed(true), []);
  const view: ViewMode = viewParam === 'isometric' || viewParam === 'graph'
    ? viewParam : gpuFailed ? 'graph' : '3d';
  const [peers, setPeers] = useState<DependencyEdge[]>([]);
  const [serviceEdges, setEdges] = useState<DependencyEdge[]>([]);
  const edges = useMemo(() => [...serviceEdges, ...peers], [serviceEdges, peers]);
  const [summaries, setSummaries] = useState<ServiceSummary[]>([]);
  const [prevSummaries, setPrevSummaries] = useState<ServiceSummary[]>([]);
  const [buckets, setBuckets] = useState<ServiceBucket[]>([]);
  const [dims, setDims] = useState({ w: 800, h: 600 });
  const streamFilterEnabled = useStreamFilterEnabled();

  // Track container size for the SVG
  useEffect(() => {
    if (!containerRef.current) return;
    const ro = new ResizeObserver(() => {
      const r = containerRef.current?.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) setDims({ w: r.width, h: r.height });
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  // Fetch dependencies + service stats + time-series through the framework
  // page load: a new query generation per run (cancelling the previous
  // run's reads), superseded results dropped, aborts never reported, and
  // the previous run's panel failures kept until this run settles instead
  // of blinking off at its start. The load settles when all four reads have.
  const { failures: partialFailures, retry, phase } = usePageLoad(async ({ signal, isCurrent, fail }) => {
    if (link) {
      const reader=applicationSpans(link,lookback,signal);
      const [summary,edges,trends]=await Promise.allSettled([reader.summaries(),reader.edges(),reader.buckets()]);
      if (!isCurrent()) return;
      if(summary.status==='fulfilled'){
        setSummaries(summary.value.current);
        setPrevSummaries(summary.value.previous);
      }else fail('Service health summaries',summary.reason);
      if(edges.status==='fulfilled')setEdges(edges.value);
      else fail('Dependency edges',edges.reason);
      if(trends.status==='fulfilled')setBuckets(trends.value);
      else fail('Service trends',trends.reason);
      return;
    }
    const binSeconds = binSecondsFor(lookback);

    // Fetch both periods in parallel. Commit them together so a quick
    // prior read cannot temporarily turn every service into a silent one.
    const prev = previousWindow(lookback);
    const prior = prev
      ? listServiceSummaries(prev.earliest, prev.latest)
          .catch((err: unknown) => { fail('Prior-window comparison', err); return []; })
      : Promise.resolve([]);

    // Client-only DB calls cannot be reconstructed by joining server spans.
    // Keep them separate from RED metrics and isolate failures on this panel.
    const pPeers = databasePeers(lookback)
      .then(rows => { if (isCurrent()) setPeers(rows); })
      .catch(err => fail('Database peers', err));

    // All three panels here (dependencies, summaries, time series) are
    // metric-backed — read metrics-first via the source functions, each
    // non-blocking so the graph renders as soon as edges land.
    const pDeps = getDependencies(lookback, 'now', true)
      .then((e) => {
        if (isCurrent()) setEdges(e);
      })
      .catch((err) => fail('Service dependencies', err));

    const pSummaries = Promise.all([listServiceSummaries(lookback, 'now'), prior])
      .then(([current, previous]) => {
        if (!isCurrent()) return;
        if (!current.length && previous.length) {
          fail('Service health summaries', new Error('No current samples. Service changes cannot be determined.'));
          return;
        }
        setSummaries(current);
        setPrevSummaries(previous);
      })
      .catch((err: unknown) => fail('Service health summaries', err));

    const pBuckets = getServiceTimeSeries(binSeconds, undefined, lookback, 'now')
      .then((r) => {
        if (isCurrent()) setBuckets(r);
      })
      .catch((err: unknown) => fail('Service time series', err));

    await Promise.allSettled([pDeps, pSummaries, pBuckets, pPeers]);
  }, [lookback, streamFilterEnabled,link]);

  function setView(value: ViewMode) {
    const next = new URLSearchParams(searchParams);
    setGpuFailed(false);
    if (value === '3d') next.delete('view');
    else next.set('view', value);
    setSearchParams(next, { replace: true });
  }

  // Build fast lookups used by the graph
  const servicesMap = useMemo(() => {
    const m = new Map<string, ServiceSummary>();
    for (const sv of summaries) m.set(sv.service, sv);
    return m;
  }, [summaries]);

  const prevServicesMap = useMemo(() => {
    const m = new Map<string, ServiceSummary>();
    for (const sv of prevSummaries) m.set(sv.service, sv);
    return m;
  }, [prevSummaries]);

  const bucketsByService = useMemo(() => {
    const m = new Map<string, ServiceBucket[]>();
    for (const b of buckets) {
      if (!m.has(b.service)) m.set(b.service, []);
      m.get(b.service)!.push(b);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.bucketMs - b.bucketMs);
    return m;
  }, [buckets]);

  // Summary count: current services + edge endpoints + any
  // prior-window service that crossed the ghost-node threshold and
  // will be drawn on the graph below.
  const serviceNames = new Set<string>();
  for (const sv of summaries) serviceNames.add(sv.service);
  for (const e of edges) {
    serviceNames.add(e.parent);
    serviceNames.add(e.child);
  }
  for (const sv of prevSummaries) {
    if (sv.requests >= MIN_BASELINE_REQUESTS && !servicesMap.has(sv.service)) {
      serviceNames.add(sv.service);
    }
  }

  const hasData = serviceNames.size > 0;
  const unhealthyCount = countServicesNeedingAttention(servicesMap, prevServicesMap);

  // Lazy loader passed to each NodeTooltip — fetches per-service
  // operations on hover. Pre-binds the current lookback so the
  // tooltip component doesn't need to know about time windows, and
  // its identity changes whenever the range does so the tooltip
  // cache keys stay consistent.
  const loadOperations = useCallback(
    (svc: string) => listOperationSummaries(svc, lookback, 'now'),
    [lookback],
  );

  return (
    <div className={s.page}>
      <div className={s.toolbar}>
        <div className={s.viewSwitch} role="tablist" aria-label="View mode">
          {VIEW_MODES.map((mode) => (
            <button
              key={mode.value}
              type="button"
              role="tab"
              tabIndex={mode.value === view ? 0 : -1}
              aria-controls="map-panel"
              onKeyDown={event => {
                const index = VIEW_MODES.indexOf(mode);
                const jump = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: VIEW_MODES.length - 1 };
                if (!Object.hasOwn(jump, event.key)) return;
                event.preventDefault();
                const target = (jump[event.key as keyof typeof jump] + VIEW_MODES.length) % VIEW_MODES.length;
                setView(VIEW_MODES[target].value);
                event.currentTarget.parentElement?.querySelectorAll('button')[target]?.focus();
              }}
              aria-selected={view === mode.value}
              className={`${s.viewBtn} ${view === mode.value ? s.viewBtnActive : ''}`}
              onClick={() => setView(mode.value)}
            >
              {mode.label}
            </button>
          ))}
        </div>
        <span className={s.label}>Lookback</span>
        <Menu
          trigger={
            <Button variant="secondary" size="sm" trailingIcon={ChevronDown}>
              {LOOKBACKS.find((l) => l.value === lookback)?.label ?? lookback}
            </Button>
          }
        >
          {LOOKBACKS.map((l) => (
            <Menu.Item key={l.value} label={l.label} onClick={() => setLookback(l.value)} />
          ))}
        </Menu>
        {view === '3d' ? (
          <div className={s.legend} aria-label="Service and peer colors">
            {SPATIAL_LEGEND.map(([tone, label]) => (
              <span key={tone} className={s.legendItem}>
                <span className={s.legendDot} style={{ backgroundColor: tone === 'peer' ? 'var(--map-peer)' : HEALTH[tone].color }} />
                {label}
              </span>
            ))}
          </div>
        ) : <div className={s.legend} title="Health is shown by the halo ring around each node">
          {HEALTH_LEGEND.map((h) => {
            const isHealthy = h.bucket === 'healthy';
            const isIdle = h.bucket === 'idle';
            return (
              <span key={h.bucket} className={s.legendItem} title={h.label}>
                <span className={s.legendSwatch}>
                  <span className={s.legendSwatchDisc} />
                  {!isHealthy && (
                    <span
                      className={s.legendSwatchRing}
                      style={{
                        borderColor: h.color,
                        borderStyle: isIdle ? 'dashed' : 'solid',
                      }}
                    />
                  )}
                </span>
                {h.bucket === 'traffic_drop' ? 'traffic drop' : h.bucket}
              </span>
            );
          })}
        </div>}
        <div className={s.spacer} />
        <div className={s.stats}>
          <span>
            {peers.length ? 'Services and peers' : 'Services'} <span className={s.statValue}>{serviceNames.size}</span>
          </span>
          <span>
            Edges{' '}
            <span className={s.statValue}>
              {edges.filter((e) => e.parent !== e.child).length}
            </span>
          </span>
          {unhealthyCount > 0 && (
            <span className={s.unhealthy}>
              {unhealthyCount} needing attention
            </span>
          )}
        </div>
      </div>

      {gpuFailed && <StatusBanner kind="info">WebGL 2 is unavailable. Showing Graph. Select 3D to retry.</StatusBanner>}
      {hasData && Object.keys(partialFailures).length > 0 &&
        <StatusBanner kind="info">Some results may be stale. Retry the failed reads before comparing services.</StatusBanner>}
      <PartialFailureBanner
        failures={partialFailures}
        onRetry={retry}
      />

      <div className={s.canvasWrap} ref={containerRef} id="map-panel" role="tabpanel" aria-label={view} aria-busy={phase !== 'idle'}>
        {!hasData && phase !== 'idle' && <div className={s.empty}>Loading dependency graph…</div>}
        {phase === 'idle' && !hasData && !Object.keys(partialFailures).length && (
          <div className={s.empty}>No services or peers in this time range.</div>
        )}
        {hasData && view === '3d' && (
          <ResilienceBoundary title="3D service map is unavailable" description="Try Graph or Isometric, or retry the 3D view.">
            <Suspense fallback={<div className={s.empty}>Loading 3D view…</div>}>
              <SpatialMap key={lookback + String(streamFilterEnabled)} range={lookback} edges={edges}
                services={servicesMap} previous={prevServicesMap} buckets={bucketsByService} onLoss={onLoss}/>
            </Suspense>
          </ResilienceBoundary>
        )}
        {hasData && view === 'graph' && (
          <ResilienceBoundary title="Dependency graph is unavailable">
            <DependencyGraph
              edges={edges}
              services={servicesMap}
              prevServices={prevServicesMap}
              bucketsByService={bucketsByService}
              width={dims.w}
              height={dims.h}
              loadOperations={link?undefined:loadOperations}
              lookback={lookback}
            />
          </ResilienceBoundary>
        )}
        {hasData && view === 'isometric' && (
          <ResilienceBoundary title="Isometric dependency graph is unavailable">
            <IsometricGraph
              edges={edges}
              services={servicesMap}
              prevServices={prevServicesMap}
              bucketsByService={bucketsByService}
              width={dims.w}
              height={dims.h}
              loadOperations={link?undefined:loadOperations}
              lookback={lookback}
            />
          </ResilienceBoundary>
        )}
      </div>
    </div>
  );
}
