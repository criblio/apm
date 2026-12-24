import LinkedSources from './LinkedSources';
import { useViewScope, viewService } from '../hooks/useViewScope';
import { applicationSpans } from '../api/applicationSpans';
import { mappedPath } from './paths';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Tag, type TagColor } from '@capra/core';
import TimeRangePicker from '../components/TimeRangePicker';
import StatusBanner from '../components/StatusBanner';
import DetectedIssuesPanel from '../components/DetectedIssuesPanel';
import ResilienceBoundary from '../components/ResilienceBoundary';
import { PartialFailureBanner } from '@criblio/app-utils/partial-failure-banner';
import {
  listServiceSummaries,
  listServiceCounts,
  listServiceLatencies,
  listOperationAnomalies,
  getDependencies,
} from '../api/search';
import { listCurrentAlerts } from '../api/panelCache';
import { useAlertHistory } from '../hooks/useAlertHistory';
import { entityColor } from '@criblio/app-utils/viz';
import { serviceHealth, healthRowBg, needsAttention } from '../utils/health';
import { buildDetectedIssues, buildDetectedIssuesFromCache, mergeDetectedIssues } from '../utils/detectedIssues';
import InvestigateButton from '../components/InvestigateButton';
import { previousWindow, relativeTimeMs } from '@criblio/app-utils/time';
import { useRangeParam } from '@criblio/app-utils/url-state';
import { usePageLoad } from '@criblio/app-utils/page-load';
import { useStreamFilterEnabled } from '../hooks/useStreamFilter';
import type {
  ServiceSummary,
  OperationAnomaly,
  DependencyEdge,
} from '../api/types';
import s from './OverviewPage.module.css';

const DEFAULT_RANGE = '-1h';
/** Duration of DEFAULT_RANGE: the rate-normalization fallback when ?range= is unparseable. */
const DEFAULT_RANGE_MS = 3_600_000;

/** Health-bucket → Capra Tag color. Matches the SIGNAL_TAG_COLOR
 *  map in DetectedIssuesPanel so the home table + the issues panel
 *  speak the same color vocabulary for the same conditions. */
const HEALTH_TAG_COLOR: Record<string, TagColor> = {
  healthy: 'success',
  watch: 'warning',
  warn: 'warning',
  critical: 'danger',
  idle: 'default',
  silent: 'danger',
  traffic_drop: 'purple',
  latency_anomaly: 'cyan',
};

/** Alert event-type → Tag color. Recent alerts table on the home. */
const ALERT_EVENT_TAG_COLOR: Record<string, TagColor> = {
  firing: 'danger',
  resolved: 'success',
  pending: 'warning',
  resolving: 'info',
};

function fmtRate(rpm: number): string {
  if (rpm >= 1000) return `${(rpm / 1000).toFixed(1)}k/min`;
  if (rpm >= 10) return `${rpm.toFixed(0)}/min`;
  return `${rpm.toFixed(1)}/min`;
}

export default function OverviewPage() {
  const scope = useViewScope();
  const link = scope?.link;

  const [range, setRange] = useRangeParam(DEFAULT_RANGE);
  const [summaries, setSummaries] = useState<ServiceSummary[]>([]);
  const [prevSummaries, setPrevSummaries] = useState<ServiceSummary[]>([]);
  const [edges, setEdges] = useState<DependencyEdge[]>([]);
  const [anomalies, setAnomalies] = useState<OperationAnomaly[]>([]);
  const history = useAlertHistory('-24h',5,undefined,0,!link);
  const recentAlerts = history.events ?? [];
  const [cachedIssues, setCachedIssues] = useState<import('../api/types').DetectedIssue[] | null>();
  const [error, setError] = useState<string | null>(null);
  const streamFilterEnabled = useStreamFilterEnabled();

  // usePageLoad owns the generation (newQueryGeneration + stale-write
  // guard), the first-load vs refresh phase, and the per-panel failures.
  // The load settles when the primary counts read does — exactly when
  // the old code cleared `loading`/`refreshing` — and the secondary panels
  // keep filling (and reporting failures) around it.
  const { phase, failures, retry } = usePageLoad(async ({ signal, isCurrent, fail }) => {
    if (link) {
      try {
        const {current,previous}=await applicationSpans(link,range,signal).summaries();
        if(isCurrent()){setError(null);setSummaries(current);setPrevSummaries(previous);}
      } catch(err) {
        if(isCurrent())setError(err instanceof Error?err.message:'Could not read the selected view.');
      }
      return;
    }
    setError(null);

    // An unparseable ?range= has no defined prior window: compare
    // against nothing rather than a guessed 1h (the old helper's fallback).
    const prev = previousWindow(range);
    const prior = prev
      ? listServiceSummaries(prev.earliest, prev.latest)
          .catch((err: unknown) => { fail('Previous-window comparison', err); return []; })
      : Promise.resolve([]);

    getDependencies(range, 'now')
      .then((r) => { if (isCurrent()) setEdges(r); })
      .catch((e: unknown) => fail('Dependencies', e));

    listOperationAnomalies(range, 'now')
      .then((r) => { if (isCurrent()) setAnomalies(r); })
      .catch((e: unknown) => fail('Latency anomalies', e));

    // Alert state is independent of the dashboard window. Keep the
    // previous snapshot visible on a failed refresh and surface the error.
    listCurrentAlerts()
      .then(rows => {
        if (isCurrent()) setCachedIssues(rows.length ? buildDetectedIssuesFromCache(rows) : null);
      })
      .catch((err: unknown) => {
        if (!isCurrent()) return;
        setCachedIssues(previous => previous ?? null);
        fail('Scheduled alerts', err);
      });

    // PRIMARY fast panel: per-service RED via metrics (off the worker
    // pool). Counts-first — render from the ~114ms counter read, then fill
    // p50/p95/p99 from the ~700ms histogram reads without blocking. First
    // content waits ONLY on the counts; everything else fills in around it.
    await listServiceCounts(range, 'now')
      .then((r) => {
        if (!isCurrent()) return;
        // A prior response alone cannot establish that the fleet vanished.
        // Pair the comparison with this load without blocking first paint.
        setSummaries(r);
        setPrevSummaries([]);
        void prior.then(previous => {
          if (!isCurrent()) return;
          if (r.length) setPrevSummaries(previous);
          else if (previous.length) fail('Service health', new Error('No current samples. Service changes cannot be determined.'));
        });
        void listServiceLatencies(range, 'now')
          .then((lat) => {
            if (!lat || !isCurrent()) return;
            setSummaries((prev) =>
              prev.map((sv) => {
                const l = lat.get(sv.service);
                return l ? { ...sv, ...l } : sv;
              }),
            );
          })
          .catch(() => { /* best-effort latency */ });
      })
      .catch((e: unknown) => {
        if (!isCurrent()) return;
        setError(e instanceof Error ? e.message : String(e));
        // Keep the last successful pair visible alongside the error.
      });
  }, [range, streamFilterEnabled,link]);
  const refresh = () => { retry(); history.refresh(); };
  const loading = phase === 'initial';
  const refreshing = phase !== 'idle';

  const prevByService = useMemo(() => {
    const m = new Map<string, ServiceSummary>();
    for (const svc of prevSummaries) m.set(svc.service, svc);
    return m;
  }, [prevSummaries]);

  const anomalousServices = useMemo(() => {
    const set = new Set<string>();
    for (const a of anomalies) set.add(a.service);
    return set;
  }, [anomalies]);

  const rangeMs = relativeTimeMs(range) || DEFAULT_RANGE_MS;
  const rangeMinutes = rangeMs / 60_000;

  const detectedIssues = useMemo(() => {
    const anomalyIssues: import('../api/types').DetectedIssue[] = anomalies.map((a) => ({
      service: a.service,
      signalType: 'latency_anomaly' as const,
      severity: 'warn' as const,
      detail: `${a.operation} p95 ${a.currP95Us < 1_000_000 ? (a.currP95Us / 1000).toFixed(1) + 'ms' : (a.currP95Us / 1_000_000).toFixed(2) + 's'} (${a.ratio.toFixed(0)}x baseline)`,
      operation: a.operation,
    }));
    if (cachedIssues && range === DEFAULT_RANGE && streamFilterEnabled) {
      return mergeDetectedIssues(cachedIssues, anomalyIssues);
    }
    const live = buildDetectedIssues(summaries, prevByService, edges, anomalies, anomalousServices, rangeMinutes);
    return mergeDetectedIssues(cachedIssues ?? [], live);
  }, [cachedIssues, range, streamFilterEnabled, summaries, prevByService, edges, anomalies, anomalousServices, rangeMinutes]);

  // Key metrics
  const totalServices = summaries.length;
  const totalRequests = summaries.reduce((s, v) => s + v.requests, 0);
  const totalErrors = summaries.reduce((s, v) => s + v.errors, 0);
  const globalErrorRate = totalRequests > 0 ? totalErrors / totalRequests : 0;
  const globalReqPerMin = rangeMinutes > 0 ? totalRequests / rangeMinutes : 0;

  // Services with issues only
  const issueServices = useMemo(() => {
    return summaries
      .map((svc) => {
        const prev = prevByService.get(svc.service);
        const health = serviceHealth(svc, prev, anomalousServices);
        return { svc, health };
      })
      .filter(({ health }) => needsAttention(health.bucket))
      .sort((a, b) => {
        const order: Record<string, number> = { critical: 0, silent: 1, warn: 2, traffic_drop: 3, latency_anomaly: 4 };
        return (order[a.health.bucket] ?? 6) - (order[b.health.bucket] ?? 6);
      });
  }, [summaries, prevByService, anomalousServices]);

  return (
    <div className={s.page}>
      <div className={s.header}>
        <div>
          <h1 className={s.title}>Overview</h1>
          <p className={s.subtitle}>{scope?'Observed server spans in the selected view':'System health at a glance'}</p>
        </div>
        <div className={s.controls}>
          <TimeRangePicker value={range} onChange={setRange} />
          <Button variant="secondary" size="sm" pending={refreshing} onClick={refresh}>
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </Button>
        </div>
      </div>

      {refreshing && <div className={s.refreshBar} />}
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {!scope && <LinkedSources range={range} />}
      <PartialFailureBanner failures={history.error ? { ...failures, 'Recent alert history': history.error } : failures} onRetry={refresh} />

      {!scope && <ResilienceBoundary title="Detected Issues panel is unavailable">
        <DetectedIssuesPanel
          issues={detectedIssues}
          loading={loading || cachedIssues === undefined}
          lookback={range}
        />
      </ResilienceBoundary>}

      {/* Key metrics */}
      {scope && !loading && !summaries.length && !error && <p role="status">No observed server spans. Request health is unknown.</p>}
      {!loading && (!scope || !!summaries.length) && (
        <div className={s.metricsRow}>
          <div className={s.metricCard}>
            <span className={s.metricValue}>{totalServices}</span>
            <span className={s.metricLabel}>Services</span>
          </div>
          <div className={s.metricCard}>
            <span className={s.metricValue}>{fmtRate(globalReqPerMin)}</span>
            <span className={s.metricLabel}>Request Rate</span>
          </div>
          <div className={s.metricCard}>
            <span className={`${s.metricValue} ${globalErrorRate > 0.01 ? s.metricValueError : ''}`}>
              {(globalErrorRate * 100).toFixed(2)}%
            </span>
            <span className={s.metricLabel}>Error Rate</span>
          </div>
          <div className={s.metricCard}>
            <span className={s.metricValue}>{detectedIssues.length}</span>
            <span className={s.metricLabel}>Active Issues</span>
          </div>
        </div>
      )}

      {/* Services with issues */}
      {issueServices.length > 0 && (
        <Card className={s.card}>
          <div className={s.cardHeader}>
            <span className={s.cardTitle}>Services Needing Attention ({issueServices.length})</span>
            <Link to={scope?mappedPath(scope.id,scope.link.view,'services')+'?'+new URLSearchParams({range}):'/services'} className={s.cardLink}>View all services →</Link>
          </div>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Service</th>
                <th>Status</th>
                <th className={s.num}>Error Rate</th>
                <th className={s.num}>Requests</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {issueServices.map(({ svc, health }) => (
                <tr key={svc.service} style={{ background: healthRowBg(health.bucket) }}>
                  <td>
                    <Link to={scope?viewService(scope,svc.service,range):`/service/${encodeURIComponent(svc.service)}?range=${range}`} className={s.svcLink} style={{ color: entityColor(svc.service) }}>
                      {svc.service}
                    </Link>
                  </td>
                  <td>
                    <Tag color={HEALTH_TAG_COLOR[health.bucket] ?? 'default'}>
                      {health.bucket.replace('_', ' ')}
                    </Tag>
                  </td>
                  <td className={s.num}>{(svc.errorRate * 100).toFixed(2)}%</td>
                  <td className={s.num}>{svc.requests.toLocaleString()}</td>
                  <td>
                    {!scope && <InvestigateButton
                      seed={{
                        question: `The ${svc.service} service is ${health.bucket.replace('_', ' ')}. Investigate the root cause.`,
                        service: svc.service,
                        knownSignals: [`Health: ${health.bucket}`, `Error rate: ${(svc.errorRate * 100).toFixed(2)}%`],
                        earliest: range,
                        latest: 'now',
                      }}
                      title={`Investigate ${svc.service}`}
                    />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* Recent alert events */}
      {history.notice && <StatusBanner kind="info">{history.notice}</StatusBanner>}
      {recentAlerts.length > 0 && (
        <Card className={s.card}>
          <div className={s.cardHeader}>
            <span className={s.cardTitle}>Recent Alert Events</span>
            <Link to="/alerts" className={s.cardLink}>View all alerts →</Link>
          </div>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Service</th>
                <th>Signal</th>
              </tr>
            </thead>
            <tbody>
              {recentAlerts.map((a, i) => (
                <tr key={i}>
                  <td style={{ whiteSpace: 'nowrap' }}>{new Date(a.time).toLocaleString()}</td>
                  <td>
                    <Tag color={ALERT_EVENT_TAG_COLOR[a.eventType] ?? 'default'}>
                      {a.eventType}
                    </Tag>
                  </td>
                  <td>
                    <Link to={`/service/${encodeURIComponent(a.service)}?range=-1h`} className={s.svcLink} style={{ color: entityColor(a.service) }}>
                      {a.service}
                    </Link>
                  </td>
                  <td>{a.signalType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* Quick links */}
      {!loading && (
        <div className={s.quickLinks}>
          <Link to={scope?mappedPath(scope.id,scope.link.view,'services')+'?'+new URLSearchParams({range}):'/services'} className={s.quickLink}>
            <span className={s.quickLinkIcon}>📋</span>
            <span>Service Catalog</span>
          </Link>
          <Link to={scope?mappedPath(scope.id,scope.link.view,'map')+'?'+new URLSearchParams({range}):'/map'} className={s.quickLink}>
            <span className={s.quickLinkIcon}>🗺️</span>
            <span>Service Map</span>
          </Link>
          <Link to={scope?mappedPath(scope.id,scope.link.view,'traces')+'?'+new URLSearchParams({range}):'/traces'} className={s.quickLink}>
            <span className={s.quickLinkIcon}>🔍</span>
            <span>Search Traces</span>
          </Link>
          {!scope && <Link to="/investigate" className={s.quickLink}>
            <span className={s.quickLinkIcon}>🤖</span>
            <span>Investigate</span>
          </Link>}
        </div>
      )}
    </div>
  );
}
