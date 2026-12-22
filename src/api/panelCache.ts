import { scheduledId } from './applicationScope.js';
import { latestRunRows, readVtResults, runStartedMs } from '@criblio/app-utils/vt-results';
import { getSearchCadence } from '@criblio/app-utils/cadence';
import { alertReadPlan, newestAlertRows } from './alertFreshness';
import { eventDatasetStore } from './eventDataset';
import { runQuery } from './cribl';
import { groupSlowTraceClasses, groupErrorClasses } from './search';
import { applyFilterRulesToRaw, DEFAULT_FILTER_RULES } from './errorFilter';
import type { ErrorClass } from './types';

/** Per-service health + alert state from the alerts scheduled search.
 *  Includes both the health metrics and the state machine output. */
export interface CachedAlertRow {
  service: string;
  currRequests: number;
  currErrors: number;
  currErrorRate: number;
  prevRequests: number;
  prevErrors: number;
  prevErrorRate: number;
  alertId: string;
  signalType: string;
  isBad: boolean;
  isPersistent: boolean;
  alertStatus: string;
  consecutiveBad: number;
  consecutiveGood: number;
  fireCount: number;
  transitionedTo: string;
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * One batched `$vt_results` read for `jobNames`, partitioned by jobName
 * (the framework's `readVtResults`: `where jobName in (...)`, -1h,
 * 10 000-row limit). A job with no rows is absent — a cache miss, and
 * the caller falls back to its live query.
 *
 * `latestRunOnly: false` keeps every retained run, as this reader always
 * has: the readers that need "current state" (alerts, incidents) narrow
 * with `latestRunRows` themselves. `runQuery` is passed explicitly so
 * APM's search client (and any test double of it) stays in the path.
 */
function readCachedPanelsRaw(
  jobNames: string[],
): Promise<Map<string, Record<string, unknown>[]>> {
  return readVtResults(jobNames, { latestRunOnly: false, runQuery });
}

// Services loads RED and alert state independently. Only retrieve examples
// here so unrelated retained runs cannot crowd them out of the row cap.
export async function listCachedHomePanels(
  rules: import('./errorFilter').ErrorFilterRule[] = DEFAULT_FILTER_RULES,
) {
  const slow = scheduledId('home_slow_traces');
  const errors = scheduledId('home_error_spans');
  const partitions = await readCachedPanelsRaw([slow, errors]);
  const slowRows = partitions.get(slow);
  const errorRows = partitions.get(errors);
  return {
    slowClasses: slowRows?.length ? groupSlowTraceClasses(slowRows) : null,
    errorClasses: errorRows?.length ? groupErrorClasses(applyFilterRulesToRaw(errorRows, rules).kept) : null,
    lastUpdatedMs: newestSample(partitions.values()),
  };
}

function newestSample(groups: Iterable<Record<string, unknown>[]>) {
  let latest = 0;
  for (const rows of groups) {
    for (const row of rows) latest = Math.max(latest, toNum(row._time) * 1000);
  }
  return latest || null;
}

// A dashboard's selected lookback must not replace the scheduled alert's
// pinned baseline. Read just the latest evaluator run on every time range.
async function latestAlerts(service?: string) {
  const cap = 10_000;
  const plan = alertReadPlan(Date.now(), parseInt(getSearchCadence(), 10), eventDatasetStore.get(), service);
  let rows;
  try {
    rows = await runQuery(plan.query, '-1h', 'now', cap);
  } catch (error) {
    // Readers with only cached-result access can still see the scheduled
    // snapshot. Never retry a canceled, timed-out or ambiguous request.
    if (plan.query === plan.cache || !(error instanceof Error) || !/\b403\b|forbidden|access denied/i.test(error.message)) throw error;
    rows = await runQuery(plan.cache, '-1h', 'now', cap);
  }
  if (rows.length >= cap) throw Error('The alert snapshot reached the row limit. Check the saved search.');
  const latest = newestAlertRows(rows, plan.bucket, service);
  const at = runStartedMs(latest[0]?.jobId);
  // Faster schedules still commit at most one event per five-minute bucket.
  const cadenceMinutes = Math.max(5, parseInt(getSearchCadence(), 10));
  if (at && Date.now() - at > 2 * cadenceMinutes * 60_000) {
    throw Error('Scheduled alert data is stale. Check the last successful evaluation.');
  }
  return latest;
}

export async function listCurrentAlerts() {
  return parseAlertRows(await latestAlerts());
}

export async function serviceAlertStatus(service: string) {
  const rows = await latestAlerts(service);
  // All operations and the service share an evaluation timestamp. A limit
  // of one arbitrarily hid a firing operation behind a healthy service.
  const priority = ['firing', 'pending', 'resolving', 'ok'] as const;
  return priority.find(status => rows.some(r => r.alert_status === status)) ?? 'ok';
}

function parseAlertRows(rows: Record<string, unknown>[]): CachedAlertRow[] {
  return rows.map((r) => ({
    service: String(r.svc ?? 'unknown'),
    currRequests: toNum(r.curr_requests),
    currErrors: toNum(r.curr_errors),
    currErrorRate: toNum(r.curr_error_rate),
    prevRequests: toNum(r.prev_requests),
    prevErrors: toNum(r.prev_errors),
    prevErrorRate: toNum(r.prev_error_rate),
    alertId: String(r.alert_id ?? ''),
    signalType: String(r.signal_type ?? 'none'),
    isBad: r.is_bad === true || r.is_bad === 'true',
    isPersistent: r.is_persistent === true || r.is_persistent === 'true',
    alertStatus: String(r.alert_status ?? 'ok'),
    consecutiveBad: toNum(r.consecutive_bad),
    consecutiveGood: toNum(r.consecutive_good),
    fireCount: toNum(r.fire_count),
    transitionedTo: String(r.transitioned_to ?? ''),
  }));
}

export interface CachedErrorClasses {
  classes: ErrorClass[];
  unfilteredClasses: ErrorClass[];
  droppedBy: Record<string, number>;
  lastUpdatedMs: number | null;
}

export async function listCachedErrorClasses(
  rules: import('./errorFilter').ErrorFilterRule[] = DEFAULT_FILTER_RULES,
): Promise<CachedErrorClasses | null> {
  const partitions = await readCachedPanelsRaw([scheduledId('home_error_spans')]);
  const rows = partitions.get(scheduledId('home_error_spans'));
  if (!rows || rows.length === 0) return null;
  const lastUpdatedMs = newestSample([rows]);
  const { kept, droppedBy } = applyFilterRulesToRaw(rows, rules);
  return {
    classes: groupErrorClasses(kept),
    unfilteredClasses: groupErrorClasses(rows),
    droppedBy,
    lastUpdatedMs,
  };
}

/** Read the most recent retained seven-day rollup. An absent partition
 * cannot distinguish a fresh installation from a quiet week. Never turn
 * that into a raw telemetry scan from a background refresh. */
export async function readCachedAlertHistory(signal?: AbortSignal): Promise<Record<string, unknown>[] | null> {
  const name = scheduledId('alert_history');
  const partitions = await readVtResults([name], { runQuery, signal });
  return partitions.get(name) ?? null;
}

// ── Incidents cache (P4.4) ───────────────────────────────────

/**
 * Read the incident state fold (`criblapm__incidents_state`) from
 * $vt_results and assemble one IncidentSummary per incident from its
 * per-(incident, service) rows. Returns null when the fold hasn't run
 * yet. keepLastN retains two runs, so rows are first narrowed to the
 * newest jobId (fixed-width epoch-millis prefix makes the string max
 * the latest run).
 */
export async function listCachedIncidents(): Promise<
  import('./types').IncidentSummary[] | null
> {
  const partitions = await readCachedPanelsRaw([scheduledId('incidents_state')]);
  const rows = partitions.get(scheduledId('incidents_state'));
  if (!rows || rows.length === 0) return null;

  const latest = latestRunRows(rows);

  // Member rows can briefly disagree on status (per-row liveness is
  // fresh, the incident-level rollup lags one run), so the incident
  // takes the MOST-OPEN status across its members.
  const statusRank: Record<string, number> = {
    open: 0, investigating: 1, identified: 2, mitigated: 3, resolved: 4, closed: 5,
  };
  const byIncident = new Map<string, import('./types').IncidentSummary>();
  for (const r of latest) {
    const incidentId = String(r.incident_id ?? '');
    const service = String(r.svc ?? '');
    if (!incidentId || !service || incidentId === '__init__') continue;
    const member = {
      service,
      firstSeenMs: toNum(r.first_seen) * 1000,
      lastFireMs: toNum(r.last_fire_at) * 1000,
      fireCount: toNum(r.fire_n),
    };
    const rowStatus = String(r.status ?? 'open') as import('./types').IncidentSummary['status'];
    let inc = byIncident.get(incidentId);
    if (!inc) {
      inc = {
        incidentId,
        title: String(r.title ?? incidentId),
        status: rowStatus,
        severity: String(r.severity ?? 'sev4') as import('./types').IncidentSummary['severity'],
        services: [],
        rootService: '',
        openedAtMs: toNum(r.opened_at) * 1000,
        lastFireMs: toNum(r.inc_last_fire) * 1000,
      };
      byIncident.set(incidentId, inc);
    } else {
      if ((statusRank[rowStatus] ?? 9) < (statusRank[inc.status] ?? 9)) {
        inc.status = rowStatus;
      }
      // Incident-level fields defensively reduce across member rows —
      // the fold inherits carried state, but a freshly-attached row can
      // briefly carry its own first fire / fallback title.
      const rowOpened = toNum(r.opened_at) * 1000;
      // Min across rows; a 0 initial value counts as missing, not
      // smallest (it can never be repaired by `<` alone).
      if (rowOpened > 0 && (inc.openedAtMs === 0 || rowOpened < inc.openedAtMs)) {
        inc.openedAtMs = rowOpened;
      }
      const rowTitle = String(r.title ?? '');
      if (inc.title === `Incident ${incidentId}` && rowTitle && rowTitle !== inc.title) {
        inc.title = rowTitle;
      }
    }
    inc.services.push(member);
  }

  const incidents = Array.from(byIncident.values());
  for (const inc of incidents) {
    inc.services.sort((a, b) => a.firstSeenMs - b.firstSeenMs);
    inc.rootService = inc.services[0]?.service ?? '';
  }
  incidents.sort((a, b) => b.lastFireMs - a.lastFireMs);
  return incidents;
}

// ── Metric catalog cache ──────────────────────────────────

/**
 * Read the cached metric sample records from $vt_results. Returns
 * the raw rows so the caller can run discoverMetricNames(). Returns
 * null if the scheduled search hasn't run yet.
 */
export async function listCachedMetricCatalog(): Promise<Record<string, unknown>[] | null> {
  const partitions = await readCachedPanelsRaw([scheduledId('metric_catalog')]);
  const rows = partitions.get(scheduledId('metric_catalog'));
  return rows && rows.length > 0 ? rows : null;
}
