import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Menu, Tag, type TagColor } from '@capra/core';
import { ChevronDown } from '@capra/icons';
import StatusBanner from '../components/StatusBanner';
import AlertTimeline from '../components/AlertTimeline';
import InvestigateButton from '../components/InvestigateButton';
import { buildAlertSeed, eventWindow } from '../api/agentContext';
import { usePageLoad } from '@criblio/app-utils/page-load';
import { useAlertHistory } from '../hooks/useAlertHistory';
import { entityColor } from '@criblio/app-utils/viz';
import { listCurrentAlerts, listCachedIncidents, type CachedAlertRow } from '../api/panelCache';
import IncidentsSection from '../components/IncidentsSection';
import type { IncidentSummary } from '../api/types';
import { useServerInvestigations } from '../hooks/useServerInvestigations';
import {
  indexInvestigations,
  badgeForIncident,
  type InvestigationEventRow,
} from '../utils/investigationBadges';
import { buildEpisodes } from '../utils/alertEpisodes';
import s from './AlertsPage.module.css';

const STATUS_STYLE: Record<string, { label: string; color: TagColor }> = {
  ok: { label: 'OK', color: 'success' },
  pending: { label: 'Pending', color: 'warning' },
  firing: { label: 'Firing', color: 'danger' },
  resolving: { label: 'Resolving', color: 'info' },
};

const SIGNAL_LABELS: Record<string, string> = {
  error_rate: 'Error Rate',
  traffic_drop: 'Traffic Drop',
  silent: 'Service Silent',
  latency: 'Latency Anomaly',
  none: '—',
};

function fmtDuration(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  const rm = min % 60;
  return rm > 0 ? `${hr}h ${rm}m` : `${hr}h`;
}

/** The page-load failure key for the primary Active-alerts read. */
const ALERTS_ERROR_KEY = 'Active alerts';

const HISTORY_RANGES = [
  { label: 'Last 1 hour', value: '-1h' },
  { label: 'Last 6 hours', value: '-6h' },
  { label: 'Last 24 hours', value: '-24h' },
  { label: 'Last 3 days', value: '-3d' },
  { label: 'Last 7 days', value: '-7d' },
  { label: 'Last 30 days', value: '-30d' },
];

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<CachedAlertRow[]>([]);
  const [incidents, setIncidents] = useState<IncidentSummary[] | null>(null);
  const [historyRange, setHistoryRange] = useState('-24h');
  const history = useAlertHistory(historyRange);
  const [timelineSelection, setTimelineSelection] = useState<[number, number] | null>(null);
  const [investigations, setInvestigations] = useState<InvestigationEventRow[]>([]);
  const serverInvestigations = useServerInvestigations();

  // One load per page through the framework lifecycle: it starts a new
  // query generation (cancelling the previous load's or poll's in-flight
  // KQL), drops superseded results, never reports an abort, and shows
  // `refreshing` only for a non-silent run. The load settles when the
  // PRIMARY read does, which is when the Refresh button stops spinning;
  // the secondary reads below keep running, guarded by `isCurrent`.
  //
  // `silentFailures: 'keep'`: the 30s poll runs silently and can neither
  // show the error banner nor clear it — only mount, a deps change or
  // Refresh changes it, as before.
  const { phase, failures, retry, refresh } = usePageLoad(async ({ isCurrent }) => {
    // PRIMARY: the Active-alerts table. Paint this first. A failure
    // rejects the load and becomes the page error (ALERTS_ERROR_KEY).
    const alertRows = await listCurrentAlerts();
    if (!isCurrent()) return;
    setAlerts(alertRows);

    // Incidents — the drill-in layer above alerts (P4.4). One cached
    // $vt_results read; best-effort, never blocks the alert tables.
    listCachedIncidents()
      .then((incs) => { if (isCurrent()) setIncidents(incs ?? []); })
      .catch(() => { /* incidents are best-effort */ });

    if (serverInvestigations) {
      serverInvestigations.listRecentInvestigations(500)
        .then((rows) => {
          if (!isCurrent()) return;
          const eventType: Record<string, string> = {
            queued: 'started',
            running: 'started',
            concluded: 'investigated',
            failed: 'investigation_failed',
            cancelled: 'investigation_failed',
          };
          setInvestigations(rows.map((r) => ({
            timeMs: r.concludedAt ?? r.startedAt ?? r.createdAt,
            eventType: eventType[r.status] ?? 'started',
            alertId: r.alertId,
            investigationId: r.id,
            svc: r.incidentKey.startsWith('apm:')
              ? (r.incidentKey.split(':')[1] ?? '')
              : (r.incidentKey.split(':')[0] ?? ''),
            conclusion: '',
          })));
        })
        .catch(() => { /* badges are best-effort */ });
    } else {
      setInvestigations([]);
    }
  }, [serverInvestigations], { errorKey: ALERTS_ERROR_KEY, silentFailures: 'keep' });
  const loading = phase !== 'idle';
  const error = failures[ALERTS_ERROR_KEY] ?? null;

  useEffect(() => {
    const id = setInterval(() => refresh({ silent: true }), 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  const nonOk = alerts.filter((a) => a.alertStatus !== 'ok' || a.isBad);

  const episodes = useMemo(() => buildEpisodes(history.events ?? []), [history.events]);

  const investigationsByAlert = useMemo(
    () => indexInvestigations(investigations),
    [investigations],
  );

  const filteredEpisodes = useMemo(() => {
    if (!timelineSelection) return episodes;
    return episodes.filter((inc) => {
      // eslint-disable-next-line react-hooks/purity -- live "now" for open incidents
      const end = inc.endTime ?? Date.now();
      return inc.startTime <= timelineSelection[1] && end >= timelineSelection[0];
    });
  }, [episodes, timelineSelection]);

  const timelineIntervals = useMemo(() =>
    episodes.map((inc) => ({
      service: inc.service,
      startTime: inc.startTime,
      endTime: inc.endTime,
    })),
  [episodes]);

  return (
    <div className={s.page}>
      <div className={s.header}>
        <div>
          <h1 className={s.title}>Alerts</h1>
          <p className={s.subtitle}>
            {(() => {
              const openIncidents = incidents?.filter((i) => i.status !== 'closed' && i.status !== 'resolved').length ?? 0;
              return openIncidents > 0 ? `${openIncidents} open incidents` : 'No open incidents';
            })()}
            {' · '}
            {nonOk.length > 0 ? `${nonOk.length} active alerts` : 'no active alerts'}
            {history.events && ` · ${episodes.length} episodes in the selected range`}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className={s.subtitle}>History</span>
          <Menu
            trigger={
              <Button variant="secondary" size="sm" trailingIcon={ChevronDown}>
                {HISTORY_RANGES.find((r) => r.value === historyRange)?.label ?? historyRange}
              </Button>
            }
          >
            {HISTORY_RANGES.map((r) => (
              <Menu.Item key={r.value} label={r.label} onClick={() => { setTimelineSelection(null); setHistoryRange(r.value); }} />
            ))}
          </Menu>
          <Button variant="secondary" size="sm" pending={loading} onClick={() => { retry(); history.refresh(); }}>
            {loading ? 'Loading...' : 'Refresh'}
          </Button>
        </div>
      </div>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}

      {/* Incidents — the drill-in layer ABOVE alerts (P4.4 Phase 2).
          Alerts stay the signal layer below (timeline + episodes). */}
      <IncidentsSection incidents={incidents} />

      {history.error && <StatusBanner kind="error">Could not load alert history. {history.error}</StatusBanner>}
      {history.notice && <StatusBanner kind="info">{history.notice}</StatusBanner>}
      {history.loading && <div role="status">{history.events ? 'Refreshing' : 'Loading'} alert history…</div>}

      {/* Alert signal layer: episode timeline + tables */}
      {history.events && <AlertTimeline
        intervals={timelineIntervals}
        onRangeSelect={(start, end) => setTimelineSelection([start, end])}
        onRangeClear={() => setTimelineSelection(null)}
      />}

      {/* Alert incidents — paired firing→resolved with duration */}
      {history.events && <Card className={s.card}>
        <h2 className={s.sectionTitle}>
          {timelineSelection
            ? `Episodes in selection (${filteredEpisodes.length})`
            : `Alert Episodes (${episodes.length})`}
        </h2>
        {filteredEpisodes.length === 0 ? (
          <div className={s.empty}>No alert episodes (firing→resolved pairs) in this time range.</div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Service</th>
                <th>Signal</th>
                <th>Started</th>
                <th>Ended</th>
                <th>Duration</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filteredEpisodes.map((inc, i) => (
                <tr key={i}>
                  <td>
                    <Link
                      to={`/service/${encodeURIComponent(inc.service)}?range=-1h`}
                      className={s.svcLink}
                      style={{ color: entityColor(inc.service) }}
                    >
                      {inc.service}
                    </Link>
                  </td>
                  <td>{SIGNAL_LABELS[inc.signalType] ?? inc.signalType}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{new Date(inc.startTime).toLocaleString()}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {inc.endTime ? new Date(inc.endTime).toLocaleString() : (
                      <Tag color="danger">Active</Tag>
                    )}
                  </td>
                  <td>
                    {inc.duration != null ? fmtDuration(inc.duration) : (
                      <span style={{ color: 'var(--cds-color-danger)' }}>
                        {/* eslint-disable-next-line react-hooks/purity -- live "so far" duration */}
                        {fmtDuration(Date.now() - inc.startTime)} so far
                      </span>
                    )}
                  </td>
                  <td>
                    {(() => {
                      const badge = serverInvestigations
                        ? badgeForIncident(inc, investigationsByAlert)
                        : null;
                      if (badge?.state === 'investigated') {
                        return (
                          <Link
                            to={`/investigate?investigation=${encodeURIComponent(badge.investigationId)}`}
                            title={badge.conclusion || 'View the server-side investigation'}
                          >
                            <Tag color="success">Investigated</Tag>
                          </Link>
                        );
                      }
                      if (badge?.state === 'investigating') {
                        return (
                          <Link
                            to={`/investigate?investigation=${encodeURIComponent(badge.investigationId)}`}
                            title="A server-side investigation is running"
                          >
                            <Tag color="info">Investigating…</Tag>
                          </Link>
                        );
                      }
                      if (badge?.state === 'failed') {
                        return (
                          <Link
                            to={`/investigate?investigation=${encodeURIComponent(badge.investigationId)}`}
                            title="The server-side investigation did not complete"
                          >
                            <Tag color="warning">Investigation failed</Tag>
                          </Link>
                        );
                      }
                      return (
                        <InvestigateButton
                          seed={buildAlertSeed({
                            service: inc.service,
                            signalType: inc.signalType,
                            errorRate: inc.errorRate,
                            ...eventWindow(...(timelineSelection ?? [inc.startTime, inc.endTime] as const)),
                          })}
                          title={`Investigate ${inc.service}`}
                        />
                      );
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>}

      {/* Currently active alerts */}
      {nonOk.length > 0 && (
        <Card className={s.card}>
          <h2 className={s.sectionTitle}>Currently Active ({nonOk.length})</h2>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Status</th>
                <th>Service</th>
                <th>Signal</th>
                <th>Error Rate</th>
                <th>Prev Error Rate</th>
              </tr>
            </thead>
            <tbody>
              {nonOk.map((a) => {
                const ss = STATUS_STYLE[a.alertStatus] ?? STATUS_STYLE.ok;
                return (
                  <tr key={a.alertId}>
                    <td><Tag color={ss.color}>{ss.label}</Tag></td>
                    <td>
                      <Link to={`/service/${encodeURIComponent(a.service)}?range=-1h`} className={s.svcLink} style={{ color: entityColor(a.service) }}>
                        {a.service}
                      </Link>
                    </td>
                    <td>{SIGNAL_LABELS[a.signalType] ?? a.signalType}</td>
                    <td>{(a.currErrorRate * 100).toFixed(2)}%</td>
                    <td>{(a.prevErrorRate * 100).toFixed(2)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
