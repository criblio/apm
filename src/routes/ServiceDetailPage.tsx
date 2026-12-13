import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { errorRateIncreased } from '../api/errorBaseline';
import { getLowVolumeMode } from '../api/lowVolumeMode';
import TimeRangePicker from '../components/TimeRangePicker';
import { binSecondsFor, previousWindow, relativeTimeMs } from '@criblio/app-utils/time';
import LineChart, { type LineSeries } from '../components/LineChart';
import { StackedColumnChart, type StackedSeries } from '@criblio/app-utils/viz';
import TraceBriefList from '../components/TraceBriefList';
import StatusBanner from '../components/StatusBanner';
import ResilienceBoundary from '../components/ResilienceBoundary';
import { PartialFailureBanner } from '@criblio/app-utils/partial-failure-banner';
import { usePageLoad } from '@criblio/app-utils/page-load';
import MetricsCard, { type MetricsCardRow } from '../components/MetricsCard';
import SpotlightSection from '../components/SpotlightSection';

import {
  listServiceSummaries,
  listServiceCounts,
  getServiceTimeSeries,
  getServiceStatusCodeMix,
  listOperationSummaries,
  listPodUptime,
  type PodUptime,
  listServiceInstances,
  listRecentErrorTraces,
  getDependencies,
  listServiceMetricNames,
  getServiceMetricsBatch,
} from '../api/search';
import { runQuery } from '../api/cribl';
import * as Q from '../api/queries';
import { kqlStringLiteral } from '../api/kqlSafety';
import { entityColor } from '@criblio/app-utils/viz';
import { useRangeParam } from '@criblio/app-utils/url-state';
import DeltaChip from '../components/DeltaChip';
import InvestigateButton from '../components/InvestigateButton';
import type { InvestigationSeed } from '../api/agentContext';
import type {
  ServiceSummary,
  ServiceBucket,
  StatusCodeClass,
  StatusCodeMixBucket,
  OperationSummary,
  InstanceSummary,
  TraceBrief,
  DependencyEdge,
} from '../api/types';
import { STATUS_CODE_CLASSES } from '../api/types';
import s from './ServiceDetailPage.module.css';

const DEFAULT_RANGE = '-1h';
/** Duration of DEFAULT_RANGE: the rate-normalization fallback when ?range= is unparseable. */
const DEFAULT_RANGE_MS = 3_600_000;

interface AlertHistoryEntry {
  time: number;
  eventType: string;
  signalType: string;
  detail: string;
}

const ALERT_STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  firing: { bg: 'rgba(220,38,38,0.12)', fg: '#dc2626' },
  pending: { bg: 'rgba(245,158,11,0.12)', fg: '#f59e0b' },
  resolving: { bg: 'rgba(6,182,212,0.12)', fg: '#06b6d4' },
};

/** Minimum prior-window samples before we'll compute a delta chip;
 *  fewer samples make the comparison too noisy to be useful. */
const MIN_PREV_SAMPLES = 10;

/**
 * Static union of every candidate metric that any card might show.
 * Used to issue a single batched series query at page load time
 * in parallel with the catalog lookup — accepting a small amount
 * of over-fetch for metrics the service doesn't actually emit, in
 * exchange for firing both round trips concurrently. Keep in sync
 * with the row configs below.
 */
const ALL_CARD_METRICS: string[] = [
  // Protocol
  'http.client.request.duration',
  'http.client.duration',
  'http.server.request.duration',
  'http.server.duration',
  'rpc.client.duration',
  'rpc.server.duration',
  'db.client.operation.duration',
  'db.client.connection.count',
  // Runtime
  'jvm.memory.used',
  'jvm.gc.duration',
  'jvm.thread.count',
  'jvm.cpu.recent_utilization',
  'process.runtime.cpython.memory',
  'process.runtime.cpython.cpu.utilization',
  'process.runtime.cpython.gc_count',
  'process.runtime.cpython.thread_count',
  'process.cpu.utilization',
  'process.memory.usage',
  // Infrastructure
  'k8s.container.restarts',
  'k8s.container.ready',
  'k8s.pod.phase',
  'k8s.container.memory_limit',
  'k8s.container.memory_request',
  'k8s.container.cpu_limit',
];

function fmtUs(us: number): string {
  if (!Number.isFinite(us) || us === 0) return '—';
  if (us < 1000) return `${us.toFixed(0)} μs`;
  if (us < 1_000_000) return `${(us / 1000).toFixed(1)} ms`;
  return `${(us / 1_000_000).toFixed(2)} s`;
}

function fmtUsAxis(us: number): string {
  if (us === 0) return '0';
  if (us < 1000) return `${us.toFixed(0)}μs`;
  if (us < 1_000_000) return `${(us / 1000).toFixed(0)}ms`;
  return `${(us / 1_000_000).toFixed(1)}s`;
}

function fmtRate(requestsPerMin: number): string {
  if (requestsPerMin >= 1000) return `${(requestsPerMin / 1000).toFixed(1)}k/min`;
  if (requestsPerMin >= 10) return `${requestsPerMin.toFixed(0)}/min`;
  return `${requestsPerMin.toFixed(1)}/min`;
}

function errClass(rate: number): string {
  if (rate === 0) return s.errZero;
  return rate * 100 >= 1 ? s.errHigh : s.errLow;
}

/**
 * Build an InvestigationSeed for the Service Detail page. Threads
 * the service's current error rate, p95 delta, and top anomalous
 * operations so the agent starts with specific evidence instead of
 * a generic "investigate this service".
 */
function buildServiceSeed(
  serviceName: string,
  summary: ServiceSummary | null,
  prev: ServiceSummary | null,
  operations: OperationSummary[],
  range: string,
  podUptimes: PodUptime[],
): InvestigationSeed {
  const signals: string[] = [];
  if (summary) {
    signals.push(`Error rate: ${(summary.errorRate * 100).toFixed(2)}%`);
    signals.push(`p95: ${fmtUs(summary.p95Us)}, p99: ${fmtUs(summary.p99Us)}`);
    signals.push(`Total requests: ${summary.requests.toLocaleString()}`);
  }
  if (prev && summary) {
    const deltaPct = (summary.errorRate - prev.errorRate) * 100;
    if (Math.abs(deltaPct) >= 0.5) {
      signals.push(
        `Error rate delta: ${deltaPct >= 0 ? '▲' : '▼'}${Math.abs(deltaPct).toFixed(2)}pp vs prior window`,
      );
    }
    if (prev.p95Us > 0) {
      const ratio = summary.p95Us / prev.p95Us;
      if (ratio >= 1.3 || ratio <= 0.7) {
        signals.push(
          `p95 delta: ${ratio >= 1 ? '▲' : '▼'}${(ratio * 100 - 100).toFixed(0)}% vs prior window`,
        );
      }
    }
  }
  // Top erroring operations
  const erroring = operations
    .filter((o) => o.errorRate > 0)
    .sort((a, b) => b.errors - a.errors)
    .slice(0, 3);
  if (erroring.length > 0) {
    const list = erroring
      .map((o) => `${o.operation} (${(o.errorRate * 100).toFixed(1)}% errors)`)
      .join(', ');
    signals.push(`Top erroring operations: ${list}`);
  }
  // Top slow operations (by p95)
  const slow = [...operations].sort((a, b) => b.p95Us - a.p95Us).slice(0, 3);
  if (slow.length > 0) {
    const list = slow
      .map((o) => `${o.operation} (p95=${fmtUs(o.p95Us)})`)
      .join(', ');
    signals.push(`Slowest operations by p95: ${list}`);
  }

  // Pod uptimes — leak-fingerprint signal. Emit the per-pod uptime
  // values verbatim so the Investigator can read "is any pod up >
  // 7 days?" without an extra query. The playbook handles the
  // threshold check + recommendation.
  if (podUptimes.length > 0) {
    const lines = podUptimes
      .map((p) => `${p.pod} up ${p.uptimeHours.toFixed(0)}h (started ${p.startIso})`)
      .join('; ');
    signals.push(`Pod uptime: ${lines}`);
    const longRunning = podUptimes.filter((p) => p.uptimeHours >= 168);
    if (longRunning.length > 0) {
      signals.push(
        `⚠ ${longRunning.length} pod(s) up >7d — leak-fingerprint ingredient. Slope-check the error rate over the same window.`,
      );
    }
  }

  const elevated = summary && errorRateIncreased(summary, prev ?? undefined, getLowVolumeMode());
  const question = elevated
    ? `The ${serviceName} service has an error rate of ${((summary?.errorRate ?? 0) * 100).toFixed(2)}%. Investigate the root cause and identify which operations and downstream dependencies are involved.`
    : `Investigate the current behavior of the ${serviceName} service. Look for any anomalies in latency, error patterns, or traffic compared to baseline.`;

  return {
    question,
    service: serviceName,
    knownSignals: signals,
    earliest: range,
    latest: 'now',
  };
}

type SvcTab = 'overview' | 'traces' | 'logs' | 'errors' | 'dependencies';
const SVC_TABS: Array<{ id: SvcTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'traces', label: 'Traces' },
  { id: 'logs', label: 'Logs' },
  { id: 'errors', label: 'Errors' },
  { id: 'dependencies', label: 'Dependencies' },
];

export default function ServiceDetailPage() {
  const { serviceName = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = (searchParams.get('tab') as SvcTab) || 'overview';
  const setTab = (tab: SvcTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'overview') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };
  const [range, setRange] = useRangeParam(DEFAULT_RANGE);
  const [summary, setSummary] = useState<ServiceSummary | null>(null);
  const [prevSummary, setPrevSummary] = useState<ServiceSummary | null>(null);
  const [buckets, setBuckets] = useState<ServiceBucket[]>([]);
  const [statusMix, setStatusMix] = useState<StatusCodeMixBucket[]>([]);
  const [loadingStatusMix, setLoadingStatusMix] = useState(true);
  const [operations, setOperations] = useState<OperationSummary[]>([]);
  const [expandedOps, setExpandedOps] = useState<Set<string>>(new Set());
  const [podUptimes, setPodUptimes] = useState<PodUptime[]>([]);
  const [opSort, setOpSort] = useState<{
    key: 'operation' | 'requests' | 'errorRate' | 'p50Us' | 'p95Us' | 'p99Us';
    dir: 'asc' | 'desc';
  }>({ key: 'requests', dir: 'desc' });
  const [errorTraces, setErrorTraces] = useState<TraceBrief[]>([]);
  const [instances, setInstances] = useState<InstanceSummary[]>([]);
  const [edges, setEdges] = useState<DependencyEdge[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [loadingBuckets, setLoadingBuckets] = useState(true);
  // Latency (duration chart) lands after the request/error counts —
  // tracked separately so the rate + error charts render from the fast
  // counter while the slow histogram_quantile series is still loading.
  const [loadingLatency, setLoadingLatency] = useState(true);
  const [loadingOps, setLoadingOps] = useState(true);
  const [loadingErrors, setLoadingErrors] = useState(true);
  const [loadingInstances, setLoadingInstances] = useState(true);
  const [loadingDeps, setLoadingDeps] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [notFound, setNotFound] = useState(false);
  const [alertStatus, setAlertStatus] = useState<'ok' | 'pending' | 'firing' | 'resolving'>('ok');
  const [alertHistory, setAlertHistory] = useState<AlertHistoryEntry[]>([]);
  // Trigger a re-fetch when the Settings stream-filter toggle changes,
  // so the Recent errors panel doesn't keep stale server-filtered data.
  // Catalog of metrics this service emits (by name). Used by the
  // Protocol / Runtime / Infrastructure cards to hide sections the
  // service doesn't actually have data for, and to pick between old
  // and new semconv metric names.
  const [serviceMetricSet, setServiceMetricSet] = useState<
    Set<string> | undefined
  >(undefined);
  // Pre-fetched series data for every metric the cards might show,
  // loaded in a single batched query (instead of one query per row,
  // which saturated the Cribl search worker pool and queued page
  // loads for 30+ seconds).
  const [cardSeriesByMetric, setCardSeriesByMetric] = useState<
    Map<string, Array<{ t: number; v: number }>> | undefined
  >(undefined);

  // The metric cards (runtime/container gauges) sit below the fold and
  // fire ~20 live KQL lakehouse probes — measured as the dominant chunk
  // of Service Detail's initial load (10.6s, 31 jobs). Gate their fetch
  // on scroll-into-view so they're off the first-paint critical path;
  // the metric-backed panels above render immediately. (Data-store
  // migration to the fast PromQL store is tracked separately.)
  const metricCardsRef = useRef<HTMLDivElement | null>(null);
  const [metricCardsVisible, setMetricCardsVisible] = useState(false);
  useEffect(() => {
    const el = metricCardsRef.current;
    if (!el || metricCardsVisible) return;
    if (typeof IntersectionObserver === 'undefined') { setMetricCardsVisible(true); return; }
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setMetricCardsVisible(true); obs.disconnect(); }
    }, { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [metricCardsVisible]);

  // The page's one load (framework `usePageLoad`): a new query generation
  // per run (cancelling the previous run's in-flight reads), superseded
  // results dropped, aborts never reported. It owns the panels below and
  // settles once every one of them has, so its failure keys are replaced
  // only by this run's outcomes. `retryNonce` is a dep so the banner's
  // Retry re-runs it together with the sibling effects further down,
  // which report their own panels' failures through `report`.
  const { failures: partialFailures, report, token } = usePageLoad(async ({ isCurrent, fail, ok }) => {
    setError(null);
    setNotFound(false);
    setLoadingSummary(true);
    setLoadingBuckets(true);
    setLoadingLatency(true);
    setLoadingStatusMix(true);
    setLoadingOps(true);
    setLoadingErrors(true);
    setLoadingInstances(true);
    setLoadingDeps(true);
    const binSeconds = binSecondsFor(range);

    // Previous-window (delta chips) is computed in the deferred group
    // below so its quantile queries don't contend with the hero charts.
    const prev = previousWindow(range);

    // ── PHASE 1: metric-backed panels fire FIRST ──────────────────
    // Summary, time series, operations, and dependencies read
    // metrics-first (fast cached GETs, off the worker pool). Fire them
    // immediately and un-gated so the page paints from metrics right
    // away. The heavy live-KQL panels (status mix, error traces,
    // instances, uptime) are deferred to PHASE 2 below so they don't
    // contend with these for the browser's ~6 connections on first paint.
    // RED cards: COUNTS-only read (fast counter, no latency quantiles). The
    // cards' current p50/p95/p99 are DERIVED from the duration chart's
    // latest bucket below — reusing those quantiles instead of firing three
    // more histogram_quantile reads. On this engine each quantile is
    // ~0.8–3s and firing cards + charts + prev + ops at once (~12 of them)
    // was the real cause of the ~15s Service Detail load.
    const pSummary = listServiceCounts(range, 'now', serviceName)
      .then((all) => {
        if (!isCurrent()) return;
        const mine = all.find((x) => x.service === serviceName);
        setSummary(mine ?? null);
        setNotFound(!mine);
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (isCurrent()) setLoadingSummary(false); });

    const pBuckets = getServiceTimeSeries(binSeconds, serviceName, range, 'now', (partial) => {
      // Counts-first: rate + error-rate charts render from the ~600ms
      // counter without waiting on the ~1–2s latency quantile series.
      if (!isCurrent()) return;
      setBuckets(partial);
      setLoadingBuckets(false);
    })
      .then((rows) => {
        if (!isCurrent()) return;
        setBuckets(rows); // latency merged in — duration chart fills
        // Derive the RED cards' current latency from the latest chart bucket
        // that has data (avoids 3 separate card histogram_quantile reads).
        const withLat = rows.filter((b) => b.p95Us > 0);
        const latest = withLat[withLat.length - 1];
        if (latest) {
          setSummary((prevS) => (prevS
            ? { ...prevS, p50Us: latest.p50Us, p95Us: latest.p95Us, p99Us: latest.p99Us }
            : prevS));
        }
        ok('Service time series');
      })
      .catch((err: unknown) => { fail('Service time series', err); })
      .finally(() => { if (isCurrent()) { setLoadingBuckets(false); setLoadingLatency(false); } });

    // ── PHASE 1.5: secondary metric reads, deferred behind the hero ──
    // The RED cards (summary) + RED charts (buckets) each fire 3
    // histogram_quantile queries; so do the ops table and the prev-window
    // delta. Firing all of them at once saturates the metrics engine and
    // pushed the Duration chart to ~3.7s. Defer the ops table, prev-window
    // delta, and dependency edges until the hero reads resolve so the
    // charts' quantiles aren't contended. These panels render below /
    // around the RED row, so filling slightly later is invisible.
    const pSecondary = Promise.allSettled([pSummary, pBuckets]).then(async () => {
      if (!isCurrent()) return;

      // An unparseable ?range= has no defined prior window: show no
      // delta chips rather than compare against a guessed 1h (old helper).
      let pPrev: Promise<void> = Promise.resolve();
      if (!prev) {
        setPrevSummary(null);
        ok('Prior-window comparison');
      } else {
        pPrev = listServiceSummaries(prev.earliest, prev.latest, serviceName)
          .then((all) => {
            if (!isCurrent()) return;
            setPrevSummary(all.find((x) => x.service === serviceName) ?? null);
            ok('Prior-window comparison');
          })
          .catch((err: unknown) => {
            if (!isCurrent()) return;
            setPrevSummary(null);
            fail('Prior-window comparison', err);
          });
      }

      const pOps = listOperationSummaries(serviceName, range, 'now')
        .then((ops) => {
          if (!isCurrent()) return;
          setOperations(ops);
          ok('Operation summaries');
        })
        .catch((err: unknown) => { fail('Operation summaries', err); })
        .finally(() => { if (isCurrent()) setLoadingOps(false); });

      const pDeps = getDependencies(range, 'now')
        .then((e) => {
          if (!isCurrent()) return;
          setEdges(e);
          ok('Service dependencies');
        })
        .catch((err: unknown) => { fail('Service dependencies', err); })
        .finally(() => { if (isCurrent()) setLoadingDeps(false); });
      await Promise.allSettled([pPrev, pOps, pDeps]);
    });

    // ── PHASE 2: heavy live-KQL panels, deferred ──────────────────
    // Wait for the fast metric summary to land before firing the KQL
    // search jobs (status mix, error traces, instances, pod uptime).
    // These are non-metric-shaped and each spawns a worker-pool job;
    // firing them up front starved the metric GETs and pushed first
    // paint out. They still render independently the moment their own
    // data arrives — they're just no longer on the critical path.
    await pSummary.catch(() => {});
    if (!isCurrent()) return;

    // Status-code mix breaks the flat error rate apart into 503
    // (capacity) vs 504 (upstream timeout) vs 500 (upstream bug). See
    // docs/sessions/2026-05-20-smooth-climb-misdiagnosis.md.
    const pStatusMix = getServiceStatusCodeMix(binSeconds, serviceName, range, 'now')
      .then((rows) => {
        if (!isCurrent()) return;
        setStatusMix(rows);
        ok('HTTP status mix');
      })
      .catch((err: unknown) => {
        if (!isCurrent()) return;
        setStatusMix([]);
        fail('HTTP status mix', err);
      })
      .finally(() => { if (isCurrent()) setLoadingStatusMix(false); });

    // Recent error traces, per-instance RED, and pod uptime are heavy live
    // KQL search jobs that sit BELOW the RED hero. They're deferred to a
    // scroll-into-view effect (see below) so they don't run on load — they
    // were the bulk of the ~13s settle once the latency reads moved to
    // gauges.

    await Promise.allSettled([pBuckets, pSecondary, pStatusMix]);
  }, [serviceName, range, retryNonce]);

  // LAZY: the below-the-fold KQL panels fire only once their section
  // scrolls into view. Keyed on serviceName/range/retryNonce so a range
  // change re-fetches them (when already visible).
  const deferredRef = useRef<HTMLDivElement | null>(null);
  const [deferredVisible, setDeferredVisible] = useState(false);
  useEffect(() => {
    const el = deferredRef.current;
    if (!el || deferredVisible) return;
    if (typeof IntersectionObserver === 'undefined') { setDeferredVisible(true); return; }
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setDeferredVisible(true); obs.disconnect(); }
    }, { rootMargin: '0px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [deferredVisible]);

  useEffect(() => {
    if (!deferredVisible || !serviceName) return;
    let cancelled = false;
    // Re-runs with every page dep, so the deps generation can drop a
    // report that lands after a range/service change or Retry.
    const t = token();
    setLoadingErrors(true);
    setLoadingInstances(true);
    listPodUptime(serviceName, '-30m', 'now')
      .then((rows) => { if (!cancelled) { setPodUptimes(rows); report('Pod uptime', null, t); } })
      .catch((err: unknown) => { if (!cancelled) report('Pod uptime', err, t); });
    listRecentErrorTraces(serviceName, range, 'now')
      .then((et) => { if (!cancelled) { setErrorTraces(et); report('Recent error traces', null, t); } })
      .catch((err: unknown) => { if (!cancelled) report('Recent error traces', err, t); })
      .finally(() => { if (!cancelled) setLoadingErrors(false); });
    listServiceInstances(serviceName, range, 'now')
      .then((inst) => { if (!cancelled) { setInstances(inst); report('Service instances', null, t); } })
      .catch((err: unknown) => { if (!cancelled) report('Service instances', err, t); })
      .finally(() => { if (!cancelled) setLoadingInstances(false); });
    return () => { cancelled = true; };
  }, [deferredVisible, serviceName, range, retryNonce, report, token]);

  // Alert queries — independent of the time range picker since they
  // use fixed windows. Polled every 30s so the badge picks up a
  // state transition while the user is on the page; without the
  // poll, a service that became 'firing' after navigation never
  // updates the badge until reload (item 1h, the 2026-05-31 eval
  // saw svcDetailAlertBadge timeouts in 5+ scenarios as a result).
  useEffect(() => {
    if (!serviceName) return;
    const svcLiteral = kqlStringLiteral(serviceName);
    // No deps token: this effect does not re-run on a range change, so a
    // token captured here would go stale and drop every later poll's
    // report. Its own `cancelled` flag guards it instead.
    let cancelled = false;

    const refreshAlertStatus = () => {
      runQuery(
        `dataset="$vt_results" | where jobName == "criblapm__home_alerts" and svc == ${svcLiteral} | sort by _time desc | limit 1 | project alert_status`,
        '-1h', 'now', 1,
      )
        .then((rows) => {
          if (cancelled) return;
          const status = String(rows[0]?.alert_status ?? 'ok');
          if (['ok', 'pending', 'firing', 'resolving'].includes(status)) {
            setAlertStatus(status as typeof alertStatus);
          }
          report('Alert status', null);
        })
        .catch((err: unknown) => {
          if (!cancelled) report('Alert status', err);
        });
    };

    const refreshAlertHistory = () => {
      runQuery(
        Q.alertHistory(20, serviceName),
        '-24h', 'now', 20,
      )
        .then((rows) => {
          if (cancelled) return;
          setAlertHistory(rows.map((r) => ({
            time: Number(r._time) * 1000,
            eventType: String(r.event_type ?? ''),
            signalType: String(r.signal_type ?? ''),
            detail: r.curr_error_rate != null
              ? `Error rate ${(Number(r.curr_error_rate) * 100).toFixed(1)}% (was ${(Number(r.prev_error_rate ?? 0) * 100).toFixed(1)}%)`
              : '',
          })));
          report('Alert history', null);
        })
        .catch((err: unknown) => {
          if (!cancelled) report('Alert history', err);
        });
    };

    refreshAlertStatus();
    refreshAlertHistory();
    const id = window.setInterval(() => {
      refreshAlertStatus();
      refreshAlertHistory();
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [report, retryNonce, serviceName]);

  // Metric cards fire TWO queries in parallel: the catalog (which
  // tells us which rows to render) and a single batched series
  // fetch for every candidate metric (which feeds all sparklines).
  // The batch query over-fetches a bit — it asks for metrics that
  // may not exist for this service — but running both round trips
  // concurrently cuts Service Detail load time meaningfully, and
  // `_metric in (...)` is an indexed filter in Cribl so the over-
  // fetch costs little. Client-side, we filter the resulting Map
  // down to metrics that are also in the catalog.
  useEffect(() => {
    if (!serviceName) return;
    if (!metricCardsVisible) return; // lazy: only fetch once cards scroll in
    let cancelled = false;
    const t = token(); // re-runs with every page dep (see the deferred panels)
    setServiceMetricSet(undefined);
    setCardSeriesByMetric(undefined);
    const binSeconds = binSecondsFor(range);
    Promise.all([
      listServiceMetricNames(serviceName, range, 'now')
        .then((list) => {
          report('Metric catalog', null, t);
          return list;
        })
        .catch((err: unknown) => {
          report('Metric catalog', err, t);
          return [] as string[];
        }),
      getServiceMetricsBatch(
        serviceName,
        ALL_CARD_METRICS,
        binSeconds,
        range,
        'now',
      )
        .then((map) => {
          report('Metric card series', null, t);
          return map;
        })
        .catch((err: unknown) => {
          report('Metric card series', err, t);
          return new Map<string, Array<{ t: number; v: number }>>();
        }),
    ]).then(([list, map]) => {
      if (cancelled) return;
      setServiceMetricSet(new Set(list));
      setCardSeriesByMetric(map);
    });
    return () => {
      cancelled = true;
    };
  }, [metricCardsVisible, range, report, retryNonce, serviceName, token]);

  const color = entityColor(serviceName);
  // Rate normalization keeps the old 1h assumption for an unparseable
  // range (framework returns null and leaves the fallback to callers).
  const rangeMinutes = (relativeTimeMs(range) || DEFAULT_RANGE_MS) / 60_000;

  // ─────────────────────────────────────────────────────────────
  // Metrics card row configs (P2 / P3 / P4)
  //
  // Each card is declarative — the config lists every candidate
  // metric the card might show. The MetricsCard component hides
  // rows whose metrics don't exist in serviceMetricSet, so one
  // config works across different runtimes and deployment targets.
  //
  // Formatters duplicate a little logic from MetricsPage's unit
  // inference to keep this file self-contained. They could be
  // lifted into utils/metrics if more callers need them.
  // ─────────────────────────────────────────────────────────────

  const fmtMs = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(1)} ms`);
  const fmtBytes = (v: number) => {
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)} GB`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)} MB`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)} KB`;
    return `${v.toFixed(0)} B`;
  };
  const fmtPct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const fmtInt = (v: number) => v.toFixed(0);

  /**
   * P2: downstream dependency latencies. Picks up the OTel semconv
   * HTTP / gRPC / DB client histograms emitted by instrumentation
   * libraries. Old and new semconv names are grouped into one row
   * (first match wins). A service only shows the subset of
   * protocols it actually talks — e.g., a service with only RPC
   * downstream shows one row, while a service with HTTP + DB shows
   * two.
   */
  const protocolRows: MetricsCardRow[] = [
    {
      label: 'HTTP client p95',
      metric: [
        'http_client_duration_milliseconds',
        'http_client_request_duration_seconds',
        'http.client.request.duration',
        'http.client.duration',
      ],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'HTTP server p95',
      metric: [
        'http_server_duration_milliseconds',
        'http_server_request_duration_seconds',
        'http.server.request.duration',
        'http.server.duration',
      ],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'gRPC client p95',
      metric: ['rpc_client_duration_milliseconds', 'rpc_client_duration_seconds', 'rpc.client.duration'],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'gRPC server p95',
      metric: ['rpc_server_duration_milliseconds', 'rpc_server_duration_seconds', 'rpc.server.duration'],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'DB query p95',
      metric: ['db_client_operation_duration_seconds', 'db.client.operation.duration'],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'DB connections',
      metric: ['db_client_connection_count', 'db.client.connection.count'],
      fetch: 'latest',
      agg: 'max',
      format: fmtInt,
      noSparkline: true,
    },
  ];

  /**
   * P3: runtime health. JVM, Python (cpython), and generic process
   * metrics all coexist in one config — the card picks whichever
   * the service actually emits. Services running on the Node SDK
   * wouldn't emit any of these, and the card would hide itself.
   */
  const runtimeRows: MetricsCardRow[] = [
    // JVM
    {
      label: 'JVM memory used',
      metric: ['jvm_memory_used_bytes', 'jvm.memory.used'],
      fetch: 'latest',
      agg: 'max',
      format: fmtBytes,
    },
    {
      label: 'JVM GC duration p95',
      metric: ['jvm_gc_duration_seconds', 'jvm.gc.duration'],
      fetch: 'latest',
      agg: 'p95',
      format: fmtMs,
    },
    {
      label: 'JVM threads',
      metric: ['jvm_thread_count', 'jvm.thread.count'],
      fetch: 'latest',
      agg: 'max',
      format: fmtInt,
    },
    {
      label: 'JVM CPU',
      metric: ['jvm_cpu_recent_utilization_ratio', 'jvm.cpu.recent_utilization'],
      fetch: 'latest',
      agg: 'max',
      format: fmtPct,
      warn: (v) => v > 0.8,
    },
    // Python cpython runtime
    {
      label: 'Python memory',
      metric: ['process_runtime_cpython_memory_bytes', 'process.runtime.cpython.memory'],
      fetch: 'latest',
      agg: 'max',
      format: fmtBytes,
    },
    {
      label: 'Python CPU',
      metric: [
        'process_runtime_cpython_cpu_utilization_ratio',
        'process.runtime.cpython.cpu.utilization',
      ],
      fetch: 'latest',
      agg: 'max',
      format: fmtPct,
      warn: (v) => v > 0.8,
    },
    {
      label: 'Python GC cycles',
      metric: ['process_runtime_cpython_gc_count_total', 'process.runtime.cpython.gc_count'],
      fetch: 'delta',
      agg: 'max',
      format: fmtInt,
    },
    {
      label: 'Python threads',
      metric: ['process_runtime_cpython_thread_count', 'process.runtime.cpython.thread_count'],
      fetch: 'latest',
      agg: 'max',
      format: fmtInt,
    },
    // Generic process (covers Go / Node / anything that sets these)
    {
      label: 'Process CPU',
      metric: ['process_cpu_utilization_ratio', 'process.cpu.utilization'],
      fetch: 'latest',
      agg: 'max',
      format: fmtPct,
      warn: (v) => v > 0.8,
    },
    {
      label: 'Process memory',
      metric: ['process_memory_usage_bytes', 'process.memory.usage'],
      fetch: 'latest',
      agg: 'max',
      format: fmtBytes,
    },
  ];

  /**
   * P4: k8s / host infrastructure context. Only appears when the
   * k8s cluster receiver or host metrics are feeding the dataset.
   * Restarts fetch the delta in the window — the lifetime count is
   * misleading; what matters is "did this number change". Memory
   * limits/requests are gauges so we show the latest value.
   */
  const infraRows: MetricsCardRow[] = [
    {
      label: 'Restarts in window',
      metric: ['k8s_container_restarts', 'k8s.container.restarts'],
      fetch: 'delta',
      agg: 'max',
      format: fmtInt,
      warn: (v) => v > 0,
      noSparkline: true,
    },
    {
      label: 'Container ready',
      metric: ['k8s_container_ready', 'k8s.container.ready'],
      fetch: 'latest',
      agg: 'avg',
      format: (v) => (v >= 1 ? 'yes' : 'no'),
      warn: (v) => v < 1,
      noSparkline: true,
    },
    {
      label: 'Pod phase',
      metric: ['k8s_pod_phase', 'k8s.pod.phase'],
      fetch: 'latest',
      agg: 'max',
      // OTel k8s pod phase values: 1=pending, 2=running, 3=succeeded,
      // 4=failed, 5=unknown. Treat anything other than running as warn.
      format: (v) => {
        if (v === 2) return 'running';
        if (v === 1) return 'pending';
        if (v === 4) return 'failed';
        if (v === 3) return 'succeeded';
        if (v === 5) return 'unknown';
        return String(v);
      },
      warn: (v) => v !== 2,
      noSparkline: true,
    },
    {
      label: 'Memory limit',
      metric: ['k8s_container_memory_limit_bytes', 'k8s.container.memory_limit'],
      fetch: 'latest',
      agg: 'max',
      format: fmtBytes,
      noSparkline: true,
    },
    {
      label: 'Memory request',
      metric: ['k8s_container_memory_request_bytes', 'k8s.container.memory_request'],
      fetch: 'latest',
      agg: 'max',
      format: fmtBytes,
      noSparkline: true,
    },
    {
      label: 'CPU limit',
      metric: ['k8s_container_cpu_limit', 'k8s.container.cpu_limit'],
      fetch: 'latest',
      agg: 'max',
      format: (v) => `${v.toFixed(2)} cores`,
      noSparkline: true,
    },
  ];

  // Prepare chart series from buckets
  const chartSeries = useMemo(() => {
    const sorted = [...buckets].sort((a, b) => a.bucketMs - b.bucketMs);
    const binMs = binSecondsFor(range) * 1000;
    const ratePoints = sorted.map((b) => ({
      t: b.bucketMs,
      // Express as req/min regardless of bin width for a stable y-axis unit
      v: (b.requests * 60_000) / binMs,
    }));
    const errorPoints = sorted.map((b) => ({
      t: b.bucketMs,
      v: b.requests > 0 ? (b.errors / b.requests) * 100 : 0,
    }));
    const p50Points = sorted.map((b) => ({ t: b.bucketMs, v: b.p50Us }));
    const p95Points = sorted.map((b) => ({ t: b.bucketMs, v: b.p95Us }));
    const p99Points = sorted.map((b) => ({ t: b.bucketMs, v: b.p99Us }));
    return { ratePoints, errorPoints, p50Points, p95Points, p99Points };
  }, [buckets, range]);

  const rateSeries: LineSeries[] = [
    {
      name: 'Requests/min',
      color,
      data: chartSeries.ratePoints,
      format: (v) => fmtRate(v),
    },
  ];
  const errorsSeries: LineSeries[] = [
    {
      name: 'Error rate',
      color: 'var(--cds-color-danger)',
      data: chartSeries.errorPoints,
      format: (v) => `${v.toFixed(2)}%`,
    },
  ];
  // While latency is still loading (counts already rendered), pass empty
  // data so the chart shows its "Loading…" state rather than flat 0-lines.
  const durSeries: LineSeries[] = [
    {
      name: 'p50',
      color: '#60a5fa',
      data: loadingLatency ? [] : chartSeries.p50Points,
      format: fmtUs,
    },
    {
      name: 'p95',
      color: '#f59e0b',
      data: loadingLatency ? [] : chartSeries.p95Points,
      format: fmtUs,
    },
    {
      name: 'p99',
      color: '#ef4444',
      data: loadingLatency ? [] : chartSeries.p99Points,
      format: fmtUs,
    },
  ];

  // Pivot the long-format status-mix rows (one per bucket × class)
  // into one stacked-column series per status class. Series order
  // follows STATUS_CODE_CLASSES — that defines bottom-to-top stack
  // order (ok at bottom in slate as the volume baseline, errors
  // stacked on top in saturated colors so a mix shift is obvious
  // at a glance). Classes with no observations get dropped from the
  // legend so a service with only 503s + ok shows two entries, not
  // eight.
  const statusMixSeries: StackedSeries[] = useMemo(() => {
    const colors: Record<StatusCodeClass, string> = {
      ok: '#cbd5e1',         // slate-300 — neutral baseline; errors pop against it
      '4xx': '#eab308',      // yellow — client error
      '500': '#9f1239',      // dark red — upstream bug
      '502': '#a855f7',      // purple — bad gateway
      '503': '#ef4444',      // red — capacity / no healthy upstream
      '504': '#3b82f6',      // blue — upstream timeout
      other_5xx: '#737373',  // gray — uncommon 5xx
      grpc_err: '#10b981',   // green — gRPC non-OK
    };
    const byClass = new Map<StatusCodeClass, Array<{ t: number; v: number }>>();
    for (const b of statusMix) {
      const arr = byClass.get(b.statusClass) ?? [];
      arr.push({ t: b.bucketMs, v: b.count });
      byClass.set(b.statusClass, arr);
    }
    const result: StackedSeries[] = [];
    for (const cls of STATUS_CODE_CLASSES) {
      const data = byClass.get(cls);
      if (!data || data.length === 0) continue;
      result.push({
        name: cls,
        color: colors[cls],
        data: [...data].sort((a, b) => a.t - b.t),
        format: (v) => v.toFixed(0),
      });
    }
    return result;
  }, [statusMix]);

  // Sort the operations table according to the user's click state.
  // Default (requests desc) preserves the prior behavior — the
  // sortable headers just *extend* the existing table with new orderings,
  // notably p95/p99 which makes imageSlowLoad-style "one slow endpoint"
  // failures easy to find.
  const sortedOperations = useMemo(() => {
    const arr = [...operations];
    const { key, dir } = opSort;
    arr.sort((a, b) => {
      let av: number | string = 0;
      let bv: number | string = 0;
      if (key === 'operation') {
        av = a.operation;
        bv = b.operation;
      } else {
        av = a[key] ?? 0;
        bv = b[key] ?? 0;
      }
      if (av < bv) return dir === 'asc' ? -1 : 1;
      if (av > bv) return dir === 'asc' ? 1 : -1;
      return 0;
    });
    return arr;
  }, [operations, opSort]);

  function toggleOpSort(key: typeof opSort.key) {
    setOpSort((cur) =>
      cur.key === key
        ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'operation' ? 'asc' : 'desc' },
    );
  }
  function opSortIndicator(key: typeof opSort.key): string {
    if (opSort.key !== key) return '';
    return opSort.dir === 'desc' ? ' ▼' : ' ▲';
  }

  // Significance-gated previous summary — used as the delta-chip baseline.
  // We drop the prev comparison when the window had too few samples; its
  // percentiles would be too noisy to flag anything meaningfully.
  const prevSig =
    prevSummary && prevSummary.requests >= MIN_PREV_SAMPLES ? prevSummary : null;

  // Derive upstream / downstream from dependencies
  const { upstream, downstream } = useMemo(() => {
    const up = edges
      .filter((e) => e.child === serviceName && e.parent !== serviceName)
      .sort((a, b) => b.callCount - a.callCount);
    const down = edges
      .filter((e) => e.parent === serviceName && e.child !== serviceName)
      .sort((a, b) => b.callCount - a.callCount);
    return { upstream: up, downstream: down };
  }, [edges, serviceName]);

  if (notFound && !loadingSummary) {
    return (
      <div className={s.page}>
        <div className={s.crumbs}>
          <Link to="/">Home</Link>
          <span className={s.crumbSep}>/</span>
          <span>{serviceName}</span>
        </div>
        <div className={s.notFound}>
          <strong>{serviceName}</strong> has no traces in this time range. Try a wider
          lookback or <Link to="/">return to Home</Link>.
        </div>
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <TimeRangePicker value={range} onChange={setRange} />
        </div>
      </div>
    );
  }

  return (
    <div className={s.page}>
      <div className={s.crumbs}>
        <Link to="/">Home</Link>
        <span className={s.crumbSep}>/</span>
        <span>Service</span>
        <span className={s.crumbSep}>/</span>
        <span>{serviceName}</span>
      </div>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <PartialFailureBanner
        failures={partialFailures}
        onRetry={() => setRetryNonce((value) => value + 1)}
      />

      <div className={s.hero} style={
        ALERT_STATUS_COLORS[alertStatus]
          ? { borderLeft: `4px solid ${ALERT_STATUS_COLORS[alertStatus].fg}` }
          : undefined
      }>
        <div className={s.heroSwatch} style={{ background: color }} />
        <div className={s.heroMain}>
          <h1 className={s.heroName}>
            {serviceName}
            {alertStatus !== 'ok' && ALERT_STATUS_COLORS[alertStatus] && (
              <span data-testid="alert-badge" className={s.alertBadge} style={{ background: ALERT_STATUS_COLORS[alertStatus].bg, color: ALERT_STATUS_COLORS[alertStatus].fg }}>
                {alertStatus}
              </span>
            )}
          </h1>
          <div className={s.heroSubtitle}>
            {loadingSummary
              ? 'Loading…'
              : summary
                ? `${summary.requests.toLocaleString()} requests · ${operations.length} operations · ${upstream.length} upstream / ${downstream.length} downstream`
                : 'No data'}
          </div>
        </div>
        <div className={s.heroStats}>
          <div className={s.stat}>
            <span className={s.statLabel}>Rate</span>
            <span className={s.statValue}>
              {summary ? fmtRate(summary.requests / rangeMinutes) : '—'}
              <DeltaChip
                curr={summary ? summary.requests / rangeMinutes : undefined}
                prev={prevSig ? prevSig.requests / rangeMinutes : undefined}
                mode="relNeutral"
                threshold={25}
              />
            </span>
          </div>
          <div className={s.stat}>
            <span className={s.statLabel}>Error rate</span>
            <span
              className={`${s.statValue} ${summary && summary.errorRate > 0 ? s.statValueError : ''}`}
            >
              {summary ? `${(summary.errorRate * 100).toFixed(2)}%` : '—'}
              <DeltaChip
                curr={summary?.errorRate}
                prev={prevSig?.errorRate}
                mode="points"
                threshold={0.5}
              />
            </span>
          </div>
          <div className={s.stat}>
            <span className={s.statLabel}>p95</span>
            <span className={s.statValue}>
              {summary ? fmtUs(summary.p95Us) : '—'}
              <DeltaChip
                curr={summary?.p95Us}
                prev={prevSig?.p95Us}
                mode="rel"
                threshold={30}
              />
            </span>
          </div>
          <div className={s.stat}>
            <span className={s.statLabel}>p99</span>
            <span className={s.statValue}>
              {summary ? fmtUs(summary.p99Us) : '—'}
              <DeltaChip
                curr={summary?.p99Us}
                prev={prevSig?.p99Us}
                mode="rel"
                threshold={30}
              />
            </span>
          </div>
          <TimeRangePicker value={range} onChange={setRange} />
          <InvestigateButton
            seed={buildServiceSeed(serviceName, summary, prevSig, operations, range, podUptimes)}
            variant="primary"
            title={`Investigate ${serviceName}`}
          />
        </div>
      </div>

      {/* Tab bar */}
      <div className={s.tabBar}>
        {SVC_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`${s.tab} ${activeTab === tab.id ? s.tabActive : ''}`}
            onClick={() => setTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === 'traces' && (
        <div className={s.tabContent}>
          <div className={s.tabPlaceholder}>
            <p>Trace search filtered to <strong>{serviceName}</strong></p>
            <Link to={`/traces?service=${encodeURIComponent(serviceName)}&lookback=${range}`} className={s.tabLink}>
              Open in full Traces view →
            </Link>
          </div>
        </div>
      )}

      {activeTab === 'logs' && (
        <div className={s.tabContent}>
          <div className={s.tabPlaceholder}>
            <p>Log search filtered to <strong>{serviceName}</strong></p>
            <Link to={`/logs?service=${encodeURIComponent(serviceName)}&lookback=${range}`} className={s.tabLink}>
              Open in full Logs view →
            </Link>
          </div>
        </div>
      )}

      {activeTab === 'errors' && (
        <div className={s.tabContent}>
          <div className={s.tabPlaceholder}>
            <p>Error classes for <strong>{serviceName}</strong></p>
            <Link to={`/errors`} className={s.tabLink}>
              Open in full Errors view →
            </Link>
          </div>
        </div>
      )}

      {activeTab === 'dependencies' && (
        <div className={s.tabContent}>
          {/* Dependencies section from the overview — render inline */}
        </div>
      )}

      {activeTab === 'overview' && (
      <>
      {/* ── Health ─────────────────────────────────────────────
          The standard RED triplet plus a status-code mix chart
          for diagnosing 5xx subtypes (capacity vs timeout vs
          upstream bug). */}
      <section className={s.section}>
        <div className={s.sectionHeader}>
          <h2 className={s.sectionTitle}>Health</h2>
          <span className={s.sectionSubtitle}>
            Request rate, error rate, latency, and HTTP status mix
          </span>
        </div>
        <ResilienceBoundary title="Service health charts are unavailable">
        <div className={s.charts}>
          <LineChart
            title="Rate"
            subtitle="Requests per minute"
            series={rateSeries}
            yFormat={(v) => (v >= 1 ? v.toFixed(0) : v.toFixed(1))}
            emptyMessage={loadingBuckets ? 'Loading…' : 'No data'}
          />
          <LineChart
            title="Errors"
            subtitle="Error rate (%)"
            series={errorsSeries}
            yFormat={(v) => `${v.toFixed(1)}%`}
            emptyMessage={loadingBuckets ? 'Loading…' : 'No data'}
          />
          <LineChart
            title="Duration"
            subtitle="Latency p50 / p95 / p99"
            series={durSeries}
            yFormat={fmtUsAxis}
            emptyMessage={loadingLatency ? 'Loading…' : 'No data'}
          />
        </div>
        </ResilienceBoundary>
        {/* Status-code mix — stacked column chart with ok as the
            baseline (slate) and 4xx / 5xx classes stacked on top
            in distinct colors. Total column height = absolute
            request volume; segment heights = per-class counts.
            See docs/sessions/2026-05-20-smooth-climb-misdiagnosis.md
            for the diagnostic intent. Full-width because the
            legend doesn't fit alongside the RED row's 3-col grid. */}
        <div className={s.chartRow}>
          <StackedColumnChart
            title="Status mix"
            subtitle="HTTP status classes per minute (ok baseline + errors stacked above)"
            series={statusMixSeries}
            yFormat={(v) => (v >= 1 ? v.toFixed(0) : v.toFixed(1))}
            emptyMessage={loadingStatusMix ? 'Loading…' : 'No requests'}
            height={180}
          />
        </div>
      </section>

      {/* ── Service Spotlight ───────────────────────────────────
       * What's distinct about THIS service's error spans vs the rest
       * of the time window. Answers "why is this service unhealthy?"
       * in one glance — surfaces overrepresented operations, k8s pods,
       * HTTP routes, RPC methods, etc.
       */}
      <section className={s.section}>
        <div className={s.sectionHeader}>
          <h2 className={s.sectionTitle}>Spotlight</h2>
          <span className={s.sectionSubtitle}>
            What stands out about errors on this service compared to
            the rest of the time window. Click any value to drill in.
          </span>
        </div>
        <SpotlightSection
          // Scope = THIS service. Selection inside the scope = the
          // failing spans. Spotlight surfaces per-attribute-value
          // error rate: values whose error rate stands out (high or
          // low) vs the service average point at WHERE errors are
          // coming from.
          scopeKql={`tostring(resource.attributes['service.name'])==${kqlStringLiteral(serviceName)}`}
          selectionKql={`tostring(status.code)=="2"`}
          earliest={range}
          attributes={Q.SPOTLIGHT_ATTRIBUTES_SERVICE_DETAIL}
          selectionNoun="errors"
          caption="For each attribute, the bar shows what percentage of spans with that value are errors. Attributes are sorted by how much that rate varies across values — uniform attributes get dropped (no signal); values with an unusually high or low error rate are highlighted. Click Search next to a value to drill into its spans."
          onPickValue={(attr, value) => {
            const params = new URLSearchParams();
            params.set('service', serviceName);
            params.append(
              'f',
              [attr, '=', value].map(encodeURIComponent).join(':'),
            );
            params.set('lookback', range);
            navigate(`/traces?${params.toString()}`);
          }}
        />
      </section>

      {/* Scroll sentinel: sits below the RED hero + Spotlight, so it's
          off-screen on load. When it nears the viewport (user scrolls to
          Operations), the below-fold KQL panels — Recent errors, Instances,
          Pod uptime — fire. Keeps their search jobs off page load. */}
      <div ref={deferredRef} aria-hidden style={{ height: 1 }} />

      {/* ── Operations ───────────────────────────────────────── */}
      <section className={s.section}>
        <div className={s.sectionHeader}>
          <h2 className={s.sectionTitle}>Operations</h2>
          {!loadingOps && operations.length > 0 && (
            <span className={s.sectionSubtitle}>
              {operations.length} operation{operations.length === 1 ? '' : 's'}
              {' · '}click a row to search matching traces
            </span>
          )}
        </div>
        <div className={s.grid}>
        <div className={s.opsCard}>
          <div className={s.cardHeader}>
            <span className={s.cardTitle}>
              Top operations{' '}
              {!loadingOps && (
                <span className={s.cardSubtitle}>({operations.length})</span>
              )}
            </span>
            <span className={s.cardSubtitle}>Click a row to search for matching traces</span>
          </div>
          {loadingOps ? (
            <div className={s.skeletonRows}>
              {[85, 72, 90, 65, 78, 82, 60].map((w, i) => (
                <div key={i} style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : operations.length === 0 ? (
            <div className={s.emptyState}>No operations in this range.</div>
          ) : (
            <table className={s.opsTable}>
              <thead>
                <tr>
                  <th style={{ width: '24px' }} />
                  <th
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('operation')}
                  >
                    Operation{opSortIndicator('operation')}
                  </th>
                  <th
                    className={s.num}
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('requests')}
                  >
                    Requests{opSortIndicator('requests')}
                  </th>
                  <th
                    className={s.num}
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('errorRate')}
                  >
                    Errors{opSortIndicator('errorRate')}
                  </th>
                  <th
                    className={s.num}
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('p50Us')}
                  >
                    p50{opSortIndicator('p50Us')}
                  </th>
                  <th
                    className={s.num}
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('p95Us')}
                  >
                    p95{opSortIndicator('p95Us')}
                  </th>
                  <th
                    className={s.num}
                    style={{ cursor: 'pointer' }}
                    onClick={() => toggleOpSort('p99Us')}
                  >
                    p99{opSortIndicator('p99Us')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedOperations.map((op) => {
                  const isOpen = expandedOps.has(op.operation);
                  return (
                    <Fragment key={op.operation}>
                      <tr
                        onClick={() =>
                          navigate(
                            `/traces?service=${encodeURIComponent(serviceName)}&operation=${encodeURIComponent(op.operation)}&lookback=${range}`,
                          )
                        }
                      >
                        <td
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedOps((prev) => {
                              const next = new Set(prev);
                              if (next.has(op.operation)) next.delete(op.operation);
                              else next.add(op.operation);
                              return next;
                            });
                          }}
                          style={{ cursor: 'pointer', textAlign: 'center', color: 'var(--cds-color-fg-subtle)' }}
                          title={isOpen ? 'Hide Spotlight' : 'Show Spotlight for this operation'}
                        >
                          <span
                            style={{
                              display: 'inline-block',
                              fontSize: '9px',
                              transform: isOpen ? 'rotate(90deg)' : 'rotate(0)',
                              transition: 'transform 120ms ease',
                              color: isOpen ? 'var(--cds-color-accent)' : undefined,
                            }}
                            aria-label={isOpen ? 'Collapse' : 'Expand'}
                          >
                            ▶
                          </span>
                        </td>
                        <td>
                          <div className={s.opName}>{op.operation}</div>
                        </td>
                        <td className={s.num}>{op.requests.toLocaleString()}</td>
                        <td className={`${s.num} ${errClass(op.errorRate)}`}>
                          {op.errorRate === 0 ? '0' : `${(op.errorRate * 100).toFixed(1)}%`}
                        </td>
                        <td className={s.num}>{fmtUs(op.p50Us)}</td>
                        <td className={s.num}>{fmtUs(op.p95Us)}</td>
                        <td className={s.num}>{fmtUs(op.p99Us)}</td>
                      </tr>
                      {isOpen && (
                        <tr
                          style={{
                            background: 'var(--cds-color-bg-subtle)',
                          }}
                        >
                          <td
                            colSpan={7}
                            style={{
                              padding: 'var(--cds-space-md) var(--cds-space-lg)',
                            }}
                          >
                            <SpotlightSection
                              // Scope = this service + this operation.
                              // Selection = failing calls. Per-attr
                              // error rate shows which input dimension
                              // (pod, caller, peer) is correlated with
                              // the failures.
                              scopeKql={
                                `tostring(resource.attributes['service.name'])==${kqlStringLiteral(serviceName)}` +
                                ` and name==${kqlStringLiteral(op.operation)}`
                              }
                              selectionKql={`tostring(status.code)=="2"`}
                              earliest={range}
                              attributes={Q.SPOTLIGHT_ATTRIBUTES_SERVICE_DETAIL}
                              selectionNoun="errors"
                              title={`Spotlight — error rate per attribute for ${op.operation}`}
                              caption="For each attribute, what percentage of this operation's calls with that value failed? Values with an unusually high error rate point at the source of the failures. Click Search to see the matching spans."
                              onPickValue={(attr, value) => {
                                const params = new URLSearchParams();
                                params.set('service', serviceName);
                                params.set('operation', op.operation);
                                params.append(
                                  'f',
                                  [attr, '=', value]
                                    .map(encodeURIComponent)
                                    .join(':'),
                                );
                                params.set('lookback', range);
                                navigate(`/traces?${params.toString()}`);
                              }}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className={s.sideCol}>
          <TraceBriefList
            title="Recent errors"
            subtitle={`Error traces touching ${serviceName}`}
            traces={errorTraces}
            loading={loadingErrors}
            mode="errors"
            emptyMessage="No error traces in this range — all clear."
          />

          <div className={s.depsCard}>
            <div className={s.cardHeader}>
              <span className={s.cardTitle}>
                Dependencies{' '}
                {!loadingDeps && (
                  <span className={s.cardSubtitle}>
                    ({upstream.length} ↑ · {downstream.length} ↓)
                  </span>
                )}
              </span>
            </div>
            {loadingDeps ? (
              <div className={s.skeletonRows}>
                {[75, 60, 80, 55].map((w, i) => (
                  <div key={i} style={{ width: `${w}%` }} />
                ))}
              </div>
            ) : upstream.length + downstream.length === 0 ? (
              <div className={s.depsEmpty}>No edges involving {serviceName}.</div>
            ) : (
              <>
                {upstream.length > 0 && (
                  <div>
                    <div
                      style={{
                        padding: '6px 16px',
                        fontSize: '11px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.4px',
                        color: 'var(--cds-color-fg-muted)',
                        background: 'var(--cds-color-bg-subtle)',
                      }}
                    >
                      Upstream ({upstream.length})
                    </div>
                    <ul className={s.depsList}>
                      {upstream.map((e) => (
                        <li key={`up-${e.parent}`}>
                          <Link
                            to={`/service/${encodeURIComponent(e.parent)}`}
                            className={s.depsItem}
                          >
                            <div className={s.depsLeft}>
                              <span
                                className={s.depsSvcDot}
                                style={{ background: entityColor(e.parent) }}
                              />
                              <span className={s.depsSvc}>{e.parent}</span>
                            </div>
                            <span className={s.depsCount}>
                              {e.callCount.toLocaleString()} calls
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {downstream.length > 0 && (
                  <div>
                    <div
                      style={{
                        padding: '6px 16px',
                        fontSize: '11px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.4px',
                        color: 'var(--cds-color-fg-muted)',
                        background: 'var(--cds-color-bg-subtle)',
                      }}
                    >
                      Downstream ({downstream.length})
                    </div>
                    <ul className={s.depsList}>
                      {downstream.map((e) => (
                        <li key={`down-${e.child}`}>
                          <Link
                            to={`/service/${encodeURIComponent(e.child)}`}
                            className={s.depsItem}
                          >
                            <div className={s.depsLeft}>
                              <span
                                className={s.depsSvcDot}
                                style={{ background: entityColor(e.child) }}
                              />
                              <span className={s.depsSvc}>{e.child}</span>
                            </div>
                            <span className={s.depsCount}>
                              {e.callCount.toLocaleString()} calls
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      </section>

      {/* ── Instances ───────────────────────────────────────── */}
      <section className={s.section}>
        <div className={s.sectionHeader}>
          <h2 className={s.sectionTitle}>Instances</h2>
          {!loadingInstances && instances.length > 0 && (
            <span className={s.sectionSubtitle}>
              {instances.length} pod{instances.length === 1 ? '' : 's'}
              {' · '}per-pod metrics via service.instance.id
            </span>
          )}
        </div>
        <div className={s.instancesCard}>
        <div className={s.cardHeader}>
          <span className={s.cardTitle}>
            Pods
          </span>
        </div>
        {loadingInstances ? (
          <div className={s.skeletonRows}>
            {[85, 72, 60].map((w, i) => (
              <div key={i} style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : instances.length <= 1 ? (
          <div className={s.emptyState}>
            {instances.length === 1
              ? 'Single instance — per-pod breakdown is only useful with multiple replicas.'
              : 'No instance data in this range.'}
          </div>
        ) : (
          <table className={s.opsTable}>
            <thead>
              <tr>
                <th>Instance</th>
                <th className={s.num}>Requests</th>
                <th className={s.num}>Errors</th>
                <th className={s.num}>p50</th>
                <th className={s.num}>p95</th>
                <th className={s.num}>p99</th>
              </tr>
            </thead>
            <tbody>
              {instances.map((inst) => (
                <tr key={inst.instanceId}>
                  <td>
                    <div className={s.opName}>{inst.instanceId}</div>
                  </td>
                  <td className={s.num}>{inst.requests.toLocaleString()}</td>
                  <td className={`${s.num} ${errClass(inst.errorRate)}`}>
                    {inst.errorRate === 0
                      ? '0'
                      : `${(inst.errorRate * 100).toFixed(1)}%`}
                  </td>
                  <td className={s.num}>{fmtUs(inst.p50Us)}</td>
                  <td className={s.num}>{fmtUs(inst.p95Us)}</td>
                  <td className={s.num}>{fmtUs(inst.p99Us)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      </section>

      {/* ── Infrastructure ────────────────────────────────────
          Metric-backed cards: dependency latencies, runtime, k8s.
          MetricsCard always renders its shell now (with a "Not
          instrumented" empty state if the service lacks the
          relevant metric family), so the 3-col grid stays 3-col
          even for services without k8s telemetry. */}
      <section className={s.section}>
        <div className={s.sectionHeader}>
          <h2 className={s.sectionTitle}>Infrastructure</h2>
          <span className={s.sectionSubtitle}>
            Dependency latencies, runtime, and platform metrics
          </span>
        </div>
        <ResilienceBoundary title="Infrastructure metric cards are unavailable">
        {/* The observed div stays mounted as the scroll sentinel; the
            cards themselves mount only once visible, so their per-row
            `delta` KQL probes don't fire on initial page load. */}
        <div className={s.metricCards} ref={metricCardsRef}>
          {metricCardsVisible && (
            <>
              <MetricsCard
                title="Dependency latencies"
                subtitle="p95 of outgoing calls by protocol"
                rows={protocolRows}
                service={serviceName}
                range={range}
                availableMetrics={serviceMetricSet}
                seriesByMetric={cardSeriesByMetric}
              />
              <MetricsCard
                title="Runtime health"
                subtitle="Process / VM metrics from the instrumentation SDK"
                rows={runtimeRows}
                service={serviceName}
                range={range}
                availableMetrics={serviceMetricSet}
                seriesByMetric={cardSeriesByMetric}
              />
              <MetricsCard
                title="Infrastructure"
                subtitle="Container + pod metrics from the k8s cluster receiver"
                rows={infraRows}
                service={serviceName}
                range={range}
                availableMetrics={serviceMetricSet}
                seriesByMetric={cardSeriesByMetric}
              />
            </>
          )}
        </div>
        </ResilienceBoundary>
      </section>

      </>
      )}

      {alertHistory.length > 0 && (
        <section className={s.section}>
          <div className={s.sectionHeader}>
            <h2 className={s.sectionTitle}>Alert history</h2>
            <span className={s.sectionSubtitle}>
              Last {alertHistory.length} state transition{alertHistory.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className={s.opsCard}>
            <table className={s.opsTable}>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Signal</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {alertHistory.map((h, i) => {
                  const colors = ALERT_STATUS_COLORS[h.eventType] ?? { bg: 'rgba(16,185,129,0.12)', fg: '#059669' };
                  return (
                    <tr key={i}>
                      <td>{new Date(h.time).toLocaleString()}</td>
                      <td>
                        <span style={{ padding: '2px 6px', borderRadius: '4px', fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', background: colors.bg, color: colors.fg }}>
                          {h.eventType}
                        </span>
                      </td>
                      <td>{h.signalType}</td>
                      <td>{h.detail}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
