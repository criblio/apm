import LinkedSources from './LinkedSources';
import { useViewScope, viewService } from '../hooks/useViewScope';
import { applicationSpans } from '../api/applicationSpans';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button, Menu } from '@capra/core';
import { ChevronDown } from '@capra/icons';
import TimeRangePicker from '../components/TimeRangePicker';
import { binSecondsFor, previousWindow, relativeTimeMs } from '@criblio/app-utils/time';
import Sparkline from '../components/Sparkline';
import StatusBanner from '../components/StatusBanner';
import { PartialFailureBanner } from '@criblio/app-utils/partial-failure-banner';
import TraceClassList, { type ClassItem } from '../components/TraceClassList';
import OperationAnomalyList from '../components/OperationAnomalyList';
import {
  listServiceSummaries,
  listServiceCounts,
  listServiceLatencies,
  getServiceTimeSeries,
  listSlowTraceClasses,
  listErrorClasses,
  listOperationAnomalies,
  getDependencies,
} from '../api/search';
import { listCachedHomePanels } from '../api/panelCache';
import { entityColor } from '@criblio/app-utils/viz';
import { getMetricsRead } from '../api/metricsRead';
import { clearMetricsCache } from '../api/metricsCache';
import { serviceHealth, type HealthBucket } from '../utils/health';
import { useRangeParam } from '@criblio/app-utils/url-state';
import { usePageLoad } from '@criblio/app-utils/page-load';
import { panelMessage } from '../hooks/usePanelRead';
import { useStreamFilterEnabled } from '../hooks/useStreamFilter';
import DeltaChip from '../components/DeltaChip';
import InvestigateButton from '../components/InvestigateButton';
import type { InvestigationSeed } from '../api/agentContext';
import type {
  ServiceSummary,
  ServiceBucket,
  SlowTraceClass,
  ErrorClass,
  OperationAnomaly,
  DependencyEdge,
} from '../api/types';
import s from './HomePage.module.css';

type SortKey =
  | 'health'
  | 'service'
  | 'requests'
  | 'errorRate'
  | 'p50Us'
  | 'p95Us'
  | 'p99Us';

interface SortState {
  key: SortKey;
  dir: 'asc' | 'desc';
}

const DEFAULT_RANGE = '-1h';
/** Duration of DEFAULT_RANGE: the rate-normalization fallback when ?range= is unparseable. */
const DEFAULT_RANGE_MS = 3_600_000;
const MIN_PREV_SAMPLES = 10;

const REFRESH_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: 'Off', ms: 0 },
  { label: '15s', ms: 15_000 },
  { label: '30s', ms: 30_000 },
  { label: '1m', ms: 60_000 },
  { label: '2m', ms: 120_000 },
  { label: '5m', ms: 300_000 },
];
const DEFAULT_REFRESH_MS = 60_000;
const PANEL_CACHE_STALE_THRESHOLD_MS = 15 * 60_000;

function fmtRate(requestsPerMin: number): string {
  if (requestsPerMin >= 1000) return `${(requestsPerMin / 1000).toFixed(1)}k/min`;
  if (requestsPerMin >= 10) return `${requestsPerMin.toFixed(0)}/min`;
  return `${requestsPerMin.toFixed(1)}/min`;
}

function fmtUs(us: number): string {
  if (!Number.isFinite(us) || us === 0) return '—';
  if (us < 1000) return `${us.toFixed(0)} μs`;
  if (us < 1_000_000) return `${(us / 1000).toFixed(1)} ms`;
  return `${(us / 1_000_000).toFixed(2)} s`;
}

function fmtErrorRate(rate: number, elevated: boolean): { text: string; className: string } {
  if (rate === 0) return { text: '0.00%', className: s.errZero };
  const pct = rate * 100;
  const cls = elevated ? s.errHigh : s.errLow;
  return { text: `${pct.toFixed(2)}%`, className: cls };
}

function fmtAgo(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return `${hr}h ago`;
}

function staleAge(
  lastSeenMs: number | undefined,
  rangeMs: number,
  now: number,
): { ageMs: number } | null {
  if (!lastSeenMs || !Number.isFinite(lastSeenMs)) return null;
  const ageMs = now - lastSeenMs;
  if (ageMs <= 0) return null;
  if (ageMs < rangeMs * 0.25) return null;
  return { ageMs };
}

function buildHomeRowSeed(
  svc: ServiceSummary,
  bucket: string,
  prev: ServiceSummary | undefined,
  range: string,
): InvestigationSeed {
  const signals: string[] = [];
  if (bucket === 'silent' && prev) {
    return {
      service: svc.service,
      question: `Why did ${svc.service} stop reporting requests? Check its callers and telemetry coverage.`,
      knownSignals: [`No requests observed in ${range}. The prior window had ${prev.requests.toLocaleString()} requests.`],
      serviceReview: {},
      earliest: range,
      latest: 'now',
    };
  }
  const errPct = svc.errorRate * 100;
  signals.push(`Error rate: ${errPct.toFixed(2)}%`);
  if (prev) {
    const prevPct = prev.errorRate * 100;
    const delta = errPct - prevPct;
    if (Math.abs(delta) >= 0.5) {
      signals.push(
        `Error rate ${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(2)}pp vs prior window (was ${prevPct.toFixed(2)}%)`,
      );
    }
  }
  signals.push(`p95 latency: ${fmtUs(svc.p95Us)}`);
  if (prev && prev.p95Us > 0 && svc.p95Us > 0) {
    const ratio = svc.p95Us / prev.p95Us;
    if (ratio >= 1.3 || ratio <= 0.7) {
      signals.push(
        `p95 ${ratio >= 1 ? '▲' : '▼'} ${(ratio * 100 - 100).toFixed(0)}% vs prior window (was ${fmtUs(prev.p95Us)})`,
      );
    }
  }
  signals.push(`Traffic: ${svc.requests.toLocaleString()} requests in ${range}`);
  if (bucket && bucket !== 'healthy' && bucket !== 'idle') {
    signals.push(`Health bucket: ${bucket}`);
  }

  const hypothesis =
    bucket === 'critical' || bucket === 'warn'
      ? `The ${svc.service} service has an error rate of ${errPct.toFixed(2)}%. Investigate the root cause.`
      : bucket === 'latency_anomaly'
        ? `The ${svc.service} service has a latency anomaly (p95=${fmtUs(svc.p95Us)}). Investigate what's driving it.`
        : bucket === 'traffic_drop'
          ? `The ${svc.service} service's traffic dropped compared to the prior window. Investigate why.`
          : `Investigate the current state and recent behavior of the ${svc.service} service.`;

  return {
    question: hypothesis,
    service: svc.service,
    serviceReview: {},
    knownSignals: signals,
    earliest: range,
    latest: 'now',
  };
}

const status: Record<HealthBucket, [number, string]> = {
  silent: [6, 'Silent'], critical: [5, 'Errors up'], warn: [4, 'Errors up'],
  traffic_drop: [3, 'Traffic down'], latency_anomaly: [2, 'Latency up'],
  watch: [1, 'Errors observed'], healthy: [0, 'No errors'], idle: [0, 'Idle'],
};
type Filter = 'all' | 'changes' | 'watch' | 'quiet';
function group(bucket: HealthBucket): Filter {
  return status[bucket][0] > 1 ? 'changes' : bucket === 'watch' ? 'watch' : 'quiet';
}

export default function ServicesListPage() {
  const [range] = useRangeParam(DEFAULT_RANGE);
  return <ServiceCatalog key={range} />;
}

function ServiceCatalog() {
  const scope = useViewScope();
  const link = scope?.link;
  const [range, setRange] = useRangeParam(DEFAULT_RANGE);
  const navigate = useNavigate();
  const location = useLocation();
  const drillSuffix = location.search;
  const [current, setCurrent] = useState<ServiceSummary[]>([]);
  const [prevSummaries, setPrevSummaries] = useState<ServiceSummary[]>([]);
  const [edges, setEdges] = useState<DependencyEdge[]>([]);
  const [buckets, setBuckets] = useState<ServiceBucket[]>([]);
  const [slowClasses, setSlowClasses] = useState<SlowTraceClass[]>([]);
  const [errorClasses, setErrorClasses] = useState<ErrorClass[]>([]);
  const [anomalies, setAnomalies] = useState<OperationAnomaly[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState(true);
  const [comparing, setComparing] = useState(true);
  const [enriching, setEnriching] = useState(false);
  const [loadingSlow, setLoadingSlow] = useState(true);
  const [loadingErrors, setLoadingErrors] = useState(true);
  const [loadingAnomalies, setLoadingAnomalies] = useState(true);
  const [panelCacheUpdatedMs, setPanelCacheUpdatedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshMs, setRefreshMs] = useState<number>(link ? 0 : DEFAULT_REFRESH_MS);
  const [sort, setSort] = useState<SortState>({ key: 'health', dir: 'desc' });
  const [filter, setFilter] = useState<Filter>('all');
  const [term, setTerm] = useState('');
  const [lastRefresh, setLastRefresh] = useState<number>(() => Date.now());
  const streamFilterEnabled = useStreamFilterEnabled();

  // usePageLoad owns the query generation, the stale-write guard and the
  // per-panel failures (kept on screen until the next load settles, so the
  // banner no longer blinks off at the start of every poll). This page has
  // its own per-panel loading flags, so `phase` is unused.
  const { failures, refresh } = usePageLoad(async ({ signal, isCurrent, fail: recordFailure }) => {
    if (link) {
      setLoadingSummaries(true);
      try {
        const reader=applicationSpans(link,range,signal);
        const {current,previous}=await reader.summaries();
        if (!isCurrent()) return;
        setError(null);
        setCurrent(current);
        setPrevSummaries(previous);
        setLastRefresh(Date.now());
        setLoadingSummaries(false);
        setComparing(false);
        if(!current.length){setBuckets([]);return;}
        await reader.buckets().then(rows=>{if(isCurrent())setBuckets(rows);}).catch(err=>recordFailure('Service trends',err));
      } catch(e) {
        if (isCurrent()) setError(panelMessage(e));
      } finally {
        if (isCurrent()) { setLoadingSummaries(false);setComparing(false); }
      }
      return;
    }
    const binSeconds = binSecondsFor(range);
    setLoadingSummaries(true);
    setComparing(true);
    setEnriching(false);
    setLoadingSlow(true);
    setLoadingErrors(true);
    setLoadingAnomalies(true);
    setPanelCacheUpdatedMs(null);

    // PRIORITY: render the catalog from the ~114ms counter read FIRST and
    // await it, BEFORE firing anything else. The slow reads below —
    // prev-window / anomalies / slow+error cache are KQL *search jobs*
    // (create→poll→…→results, many round-trips) — hog the browser's ~6
    // connections; firing them first starves the counter and the whole
    // catalog waits seconds. Counts-first + this ordering = counter-speed
    // table. Latency (p50/p95/p99) enriches asynchronously.
    const pSummaries = listServiceCounts(range, 'now')
      .then((r) => {
        if (!isCurrent()) return;
        setError(null);
        setCurrent(previous => {
          if (!previous.length || !getMetricsRead()) return r;
          // Preserve percentiles while the slower latency read refreshes.
          const before = new Map(previous.map(row => [row.service, row]));
          return r.map(row => {
            const last = before.get(row.service);
            return last ? { ...row, p50Us: last.p50Us, p95Us: last.p95Us, p99Us: last.p99Us } : row;
          });
        });
        setLastRefresh(Date.now());
        setEnriching(true);
        void listServiceLatencies(range, 'now')
          .then((lat) => {
            if (!lat || !isCurrent()) return;
            setCurrent((prevS) =>
              prevS.map((sv) => {
                const l = lat.get(sv.service);
                return l ? { ...sv, ...l } : { ...sv, p50Us: 0, p95Us: 0, p99Us: 0 };
              }),
            );
          })
          .catch(() => { /* latency enrichment is best-effort */ })
          .finally(() => { if (isCurrent()) setEnriching(false); });
      })
      .catch((e: unknown) => {
        if (!isCurrent()) return;
        setError(panelMessage(e));
      })
      .finally(() => { if (isCurrent()) setLoadingSummaries(false); });
    await pSummaries;
    if (!isCurrent()) return;

    // Secondary panels — fired only AFTER the catalog counter resolves so
    // they don't contend for connections during first paint.
    // An unparseable ?range= has no defined prior window: compare against
    // nothing rather than a guessed 1h (the old helper's fallback).
    const prev = previousWindow(range);
    let pPrev;
    if (!prev) {
      setPrevSummaries([]);
      setComparing(false);
    } else {
      pPrev = listServiceSummaries(prev.earliest, prev.latest)
        .then((r) => { if (isCurrent()) setPrevSummaries(r); })
        .catch((err: unknown) => recordFailure('Prior-window comparison', err))
        .finally(() => { if (isCurrent()) setComparing(false); });
    }

    const pEdges = getDependencies(range, 'now', true)
      .then((r) => { if (isCurrent()) setEdges(r); })
      .catch((err: unknown) => recordFailure('Service dependencies', err));

    const pAnomalies = listOperationAnomalies(range, 'now')
      .then((r) => { if (isCurrent()) setAnomalies(r); })
      .catch((err: unknown) => recordFailure('Operation anomalies', err))
      .finally(() => { if (isCurrent()) setLoadingAnomalies(false); });

    const pBuckets = getServiceTimeSeries(binSeconds, undefined, range, 'now')
      .then((r) => { if (isCurrent()) setBuckets(r); })
      .catch((err: unknown) => recordFailure('Service time series', err));

    // $vt_results panels (slow trace classes, error classes) are NOT
    // metric-shaped. Load them NON-BLOCKING from the precomputed cache at
    // -1h (fast), else live — either way they never gate the RED panels.
    const pSlowErrors = (async () => {
      let slowDone = false;
      let errorsDone = false;
      if (range === '-1h' && streamFilterEnabled) {
        try {
          const cached = await listCachedHomePanels();
          if (!isCurrent()) return;
          setPanelCacheUpdatedMs(cached.lastUpdatedMs);
          if (cached.slowClasses) {
            setSlowClasses(cached.slowClasses);
            setLoadingSlow(false);
            slowDone = true;
          }
          if (cached.errorClasses && cached.errorClasses.length > 0) {
            setErrorClasses(cached.errorClasses);
            setLoadingErrors(false);
            errorsDone = true;
          }
        } catch { /* fall through to live */ }
      }
      const live: Promise<unknown>[] = [];
      if (!slowDone) {
        live.push(listSlowTraceClasses(range, 'now')
          .then((r) => { if (isCurrent()) setSlowClasses(r); })
          .catch((err: unknown) => recordFailure('Slow trace classes', err))
          .finally(() => { if (isCurrent()) setLoadingSlow(false); }));
      }
      if (!errorsDone) {
        live.push(listErrorClasses(range, 'now')
          .then((r) => { if (isCurrent()) setErrorClasses(r); })
          .catch((err: unknown) => recordFailure('Error trace classes', err))
          .finally(() => { if (isCurrent()) setLoadingErrors(false); }));
      }
      await Promise.allSettled(live);
    })();

    await Promise.allSettled([pPrev, pEdges, pAnomalies, pBuckets, pSlowErrors]);
  }, [range, streamFilterEnabled, link]);

  // Auto-refresh. Re-armed when the load's deps change (as before, when
  // the interval keyed on fetchAll's identity) so a poll doesn't fire
  // right after — and abort — the load a range change just started.
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    if (refreshMs <= 0) return;
    timerRef.current = window.setInterval(() => { refresh({ silent: true }); }, refreshMs);
    return () => { if (timerRef.current != null) window.clearInterval(timerRef.current); };
  }, [refreshMs, refresh, range, streamFilterEnabled]);

  const prevByService = useMemo(() => {
    const m = new Map<string, ServiceSummary>();
    for (const svc of prevSummaries) m.set(svc.service, svc);
    return m;
  }, [prevSummaries]);

  // A counter series can disappear entirely when traffic stops. Use the
  // same silence rule as the map, but never infer a fleet-wide outage from
  // an empty read. Don't carry prior latency or error samples into this row.
  const summaries = useMemo(() => {
    if (!current.some(row => row.requests > 0)) return current;
    const present = new Set(current.map(row => row.service));
    const rows = [...current];
    for (const [service, previous] of prevByService) {
      if (!present.has(service) && serviceHealth(undefined, previous).bucket === 'silent') {
        rows.push({ service, requests: 0, errors: 0, errorRate: 0, p50Us: 0, p95Us: 0, p99Us: 0 });
      }
    }
    return rows;
  }, [current, prevByService]);

  const anomalousServices = useMemo(() => {
    const set = new Set<string>();
    for (const a of anomalies) set.add(a.service);
    return set;
  }, [anomalies]);

  const rootCauseHints = useMemo(() => {
    const out = new Map<string, { child: string; errorRate: number }>();
    const byParent = new Map<string, Array<{ child: string; calls: number; errors: number }>>();
    for (const e of edges) {
      if ((e.kind ?? 'rpc') !== 'rpc' || e.parent === e.child || e.callCount < 5) continue;
      const list = byParent.get(e.parent) ?? [];
      list.push({ child: e.child, calls: e.callCount, errors: e.errorCount });
      byParent.set(e.parent, list);
    }
    for (const [parent, edgeList] of byParent) {
      let best: { child: string; errorRate: number } | null = null;
      for (const ed of edgeList) {
        if (ed.errors === 0) continue;
        const rate = ed.errors / ed.calls;
        if (rate < 0.005) continue;
        if (!best || rate > best.errorRate) best = { child: ed.child, errorRate: rate };
      }
      if (best) out.set(parent, best);
    }
    return out;
  }, [edges]);

  const sparksByService = useMemo(() => {
    const byService = new Map<string, { t: number; v: number }[]>();
    const p95ByService = new Map<string, { t: number; v: number }[]>();
    for (const b of buckets) {
      if (!byService.has(b.service)) byService.set(b.service, []);
      if (!p95ByService.has(b.service)) p95ByService.set(b.service, []);
      byService.get(b.service)!.push({ t: b.bucketMs, v: b.requests });
      // Request buckets carry a zero sentinel until the latency gauge arrives.
      if (b.p95Us > 0) p95ByService.get(b.service)!.push({ t: b.bucketMs, v: b.p95Us });
    }
    for (const arr of byService.values()) arr.sort((a, b) => a.t - b.t);
    for (const arr of p95ByService.values()) arr.sort((a, b) => a.t - b.t);
    return { requests: byService, p95: p95ByService };
  }, [buckets]);

  const healthByService = useMemo(() => new Map(summaries.map(row =>
    [row.service, serviceHealth(row, prevByService.get(row.service), anomalousServices)])),
  [summaries, prevByService, anomalousServices]);
  const counts = { all: summaries.length, changes: 0, watch: 0, quiet: 0 };
  for (const health of healthByService.values()) counts[group(health.bucket)]++;

  const sortedSummaries = useMemo(() => {
    const query = term.trim().toLowerCase();
    const arr = summaries.filter(row => row.service.toLowerCase().includes(query)
      && (filter === 'all' || group(healthByService.get(row.service)!.bucket) === filter));
    const { key, dir } = sort;
    arr.sort((a, b) => {
      let av: number | string, bv: number | string;
      if (key === 'health') {
        av = status[healthByService.get(a.service)!.bucket][0];
        bv = status[healthByService.get(b.service)!.bucket][0];
        if (av === bv) return b.requests - a.requests || a.service.localeCompare(b.service);
      } else if (key === 'service') { av = a.service; bv = b.service; }
      else { av = a[key] ?? 0; bv = b[key] ?? 0; }
      if (av < bv) return dir === 'asc' ? -1 : 1;
      if (av > bv) return dir === 'asc' ? 1 : -1;
      return 0;
    });
    return arr;
  }, [summaries, sort, healthByService, filter, term]);

  const rangeMs = relativeTimeMs(range) || DEFAULT_RANGE_MS;
  const rangeMinutes = rangeMs / 60_000;
  function reqPerMin(totalRequests: number): number {
    return rangeMinutes > 0 ? totalRequests / rangeMinutes : 0;
  }

  const panelCacheStaleAgeMs = useMemo(() => {
    if (panelCacheUpdatedMs == null) return null;
    const age = lastRefresh - panelCacheUpdatedMs;
    if (age < PANEL_CACHE_STALE_THRESHOLD_MS) return null;
    return age;
  }, [panelCacheUpdatedMs, lastRefresh]);

  function toggleSort(key: SortKey) {
    setSort((cur) => {
      if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
      return { key, dir: key === 'service' ? 'asc' : 'desc' };
    });
  }

  function sortIndicator(key: SortKey): string {
    if (sort.key !== key) return '';
    return sort.dir === 'desc' ? '▼' : '▲';
  }

  const servicePath=(service:string)=>scope?viewService(scope,service,range):'/service/'+encodeURIComponent(service)+drillSuffix;
  const lastRefreshText = new Date(lastRefresh).toLocaleTimeString();

  return (
    <div className={s.page}>
      <div className={s.hero}>
        <div>
          <h1 className={s.heroTitle}>Services</h1>
          <div className={s.heroSubtitle}>
            Changes compare the selected range with the prior window. {scope?'Showing observed server spans.':'Alerts use a separate 15-minute window.'}
          </div>
        </div>
        <div className={s.heroControls}>
          <TimeRangePicker value={range} onChange={setRange} />
          {!scope && <div className={s.refreshPicker}>
            <span
              className={`${s.refreshStatusDot} ${refreshMs > 0 ? s.refreshStatusDotLive : ''}`}
              title={refreshMs > 0 ? `Auto-refresh every ${refreshMs / 1000}s — last: ${lastRefreshText}` : `Auto-refresh off — last: ${lastRefreshText}`}
            />
            <span className={s.refreshLabel}>Refresh</span>
            <Menu
              trigger={
                <Button variant="secondary" size="sm" trailingIcon={ChevronDown} aria-label="Auto-refresh interval">
                  {REFRESH_OPTIONS.find((o) => o.ms === refreshMs)?.label ?? `${refreshMs}ms`}
                </Button>
              }
            >
              {REFRESH_OPTIONS.map((opt) => (
                <Menu.Item key={opt.ms} label={opt.label} onClick={() => setRefreshMs(opt.ms)} />
              ))}
            </Menu>
          </div>}
          <Button variant="secondary" size="sm" onClick={() => {
            // A deliberate refresh should see a recovery immediately. The
            // framework still deduplicates in-flight reads and navigation.
            if (!scope && getMetricsRead()) clearMetricsCache();
            refresh();
          }}>Refresh now</Button>
        </div>
      </div>

      {error && <StatusBanner kind="error">Service data failed to load. {error} {summaries.length > 0 && 'Showing previous results.'}</StatusBanner>}
      {!scope && <LinkedSources range={range} />}
      <PartialFailureBanner failures={failures} onRetry={() => refresh()} />

      <div className={s.filters} role="group" aria-label="Filter by health"
        aria-busy={loadingSummaries || comparing || (!scope && (loadingAnomalies || enriching))}>
        {([['all', 'All services'], ['changes', 'Regressions'], ['watch', 'Other errors'], ['quiet', 'No errors']] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            <span>{label}</span>
            <strong>{(!summaries.length && (loadingSummaries || error)) || (key !== 'all' && comparing && !prevSummaries.length) ? '—' : counts[key]}</strong>
          </button>
        ))}
      </div>
      <div className={s.catalog}>
        <div className={s.catalogHeader}>
          <input type="search" value={term} aria-label="Find a service" placeholder="Find a service…" onChange={e => setTerm(e.target.value)} />
          <span className={s.catalogCount} role="status">
            {sortedSummaries.length} of {summaries.length} · {scope ? 'Mapped server spans' : getMetricsRead() ? 'Cribl Metrics' : 'Search spans'}
            {loadingSummaries ? ' · Refreshing…' : comparing ? ' · Comparing…' : !error && ' · Updated ' + lastRefreshText}
          </span>
        </div>
        {loadingSummaries && !summaries.length ? (
          <div className={s.tableSkeleton}>
            {[82, 75, 88, 70, 94, 66, 80].map((w, i) => (
              <div key={i} style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : sortedSummaries.length === 0 ? (
          <div className={s.empty}>{summaries.length ? <>
            No services match these filters. <button onClick={() => { setTerm(''); setFilter('all'); }}>Clear filters</button>
          </> : error ? 'Service data unavailable.' : 'No service samples in this range. Try a wider range or check scheduled searches in Configuration.'}</div>
        ) : (
          <div className={s.scroll}><table className={s.table} aria-label="Service health">
            <thead>
              <tr>
                {([['service', 'Service'], ['health', 'Health'], ['requests', 'Rate'], ['errorRate', 'Errors'],
                  ['p50Us', 'p50'], ['p95Us', 'p95'], ['p99Us', 'p99']] as const).map(([key, label]) => (
                  <th key={key} scope="col" className={key === 'service' || key === 'health' ? '' : s.num}
                    aria-sort={sort.key !== key ? undefined : sort.dir === 'asc' ? 'ascending' : 'descending'}>
                    <button onClick={() => toggleSort(key)}>{label}<span aria-hidden className={s.sortChip}>{sortIndicator(key)}</span></button>
                  </th>
                ))}
                <th className={s.trend}>Requests</th>
                <th className={s.trend}>Latency p95</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sortedSummaries.map((svc) => {
                const color = entityColor(svc.service);
                const health = healthByService.get(svc.service)!;
                const err = fmtErrorRate(svc.errorRate, health.bucket === 'warn' || health.bucket === 'critical');
                const reqSpark = sparksByService.requests.get(svc.service) ?? [];
                const p95Spark = sparksByService.p95.get(svc.service) ?? [];
                const prevRaw = prevByService.get(svc.service);
                const prev = prevRaw && prevRaw.requests >= MIN_PREV_SAMPLES ? prevRaw : undefined;
                const hint = group(health.bucket) === 'changes' ? rootCauseHints.get(svc.service) : null;
                const prevReqPerMin = prev ? reqPerMin(prev.requests) : undefined;
                return (
                  <tr key={svc.service} onClick={() => navigate(servicePath(svc.service))}>
                    <td>
                      <Link to={servicePath(svc.service)} className={s.svcCell} onClick={(e) => e.stopPropagation()} style={{ textDecoration: 'none', color: 'inherit' }}>
                        <span className={s.svcDot} style={{ background: color }} />
                        <span className={s.svcName}>{svc.service}</span>
                        {(() => {
                          const stale = staleAge(svc.lastSeenMs, rangeMs, lastRefresh);
                          if (!stale) return null;
                          return <span className={s.stalePill} title="This service has not emitted a span recently.">last seen {fmtAgo(stale.ageMs)}</span>;
                        })()}
                      </Link>
                      {hint && hint.child !== svc.service &&
                        <Link className={s.rootCauseHint} onClick={e => e.stopPropagation()}
                          to={servicePath(hint.child)}>
                          {hint.child} · {(hint.errorRate * 100).toFixed(1)}% failed calls
                        </Link>}
                    </td>
                    <td><span className={s.health} data-group={group(health.bucket)} title={health.label}>
                      {status[health.bucket][1]}
                    </span></td>
                    <td className={s.num}><strong>{fmtRate(reqPerMin(svc.requests))}</strong><DeltaChip curr={reqPerMin(svc.requests)} prev={prevReqPerMin} mode="rateDrop" threshold={25} /></td>
                    <td className={`${s.num} ${err.className}`}>{svc.requests > 0 ? (
                      <>{err.text}<DeltaChip curr={svc.errorRate} prev={prev?.errorRate} mode="points" threshold={0.5} /></>
                    ) : '—'}</td>
                    <td className={s.num}>{fmtUs(svc.p50Us)}</td>
                    <td className={s.num}><strong>{fmtUs(svc.p95Us)}</strong><DeltaChip curr={svc.p95Us || undefined} prev={prev?.p95Us} mode="rel" threshold={30} /></td>
                    <td className={s.num}>{fmtUs(svc.p99Us)}<DeltaChip curr={svc.p99Us || undefined} prev={prev?.p99Us} mode="rel" threshold={30} /></td>
                    <td className={s.sparkCell}><Sparkline data={reqSpark} width={110} height={24} color={color} fill ariaLabel={`Request rate sparkline for ${svc.service}`} /></td>
                    <td className={s.sparkCell}><Sparkline data={p95Spark} width={110} height={24} color={color} strokeWidth={1.5}
                      ariaLabel={p95Spark.length ? `p95 latency sparkline for ${svc.service}` : `No p95 samples for ${svc.service}`} /></td>
                    <td className={s.actionCell}>{!scope && <InvestigateButton seed={buildHomeRowSeed(svc, health.bucket, prev, range)} title={`Investigate ${svc.service}`} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </div>

      {!scope && <><div className={s.panelsFull}>
        <OperationAnomalyList items={anomalies} loading={loadingAnomalies && !anomalies.length} lookback={range} />
      </div>

      <div className={s.panels}>
        <TraceClassList
          title="Slowest trace classes"
          subtitle="Grouped by root (service, operation) — click to view the worst example"
          items={slowClasses.map<ClassItem>((c) => ({ key: `${c.rootService}\u0000${c.rootOperation}`, service: c.rootService, operation: c.rootOperation, count: c.count, sampleTraceID: c.sampleTraceIDs[0] ?? '', maxDurationUs: c.maxDurationUs, p95DurationUs: c.p95DurationUs, p50DurationUs: c.p50DurationUs }))}
          loading={loadingSlow && !slowClasses.length}
          mode="duration"
          emptyMessage="No traces in this range."
          staleCacheAgeMs={panelCacheStaleAgeMs}
        />
        <TraceClassList
          title="Error classes"
          subtitle="Grouped by (service, operation, message) — click to view a sample"
          items={errorClasses.map<ClassItem>((c) => ({ key: `${c.service}\u0000${c.operation}\u0000${c.message}`, service: c.service, operation: c.operation, count: c.count, message: c.message, sampleTraceID: c.sampleTraceIDs[0] ?? '', lastSeenMs: c.lastSeenMs }))}
          loading={loadingErrors && !errorClasses.length}
          mode="errors"
          emptyMessage="No errors in this range — all clear."
          staleCacheAgeMs={panelCacheStaleAgeMs}
        />
      </div></>}
    </div>
  );
}
