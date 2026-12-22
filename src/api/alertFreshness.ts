import { activeId, scheduledId } from './applicationScope.js';
import { latestRunRows, runStartedMs } from '@criblio/app-utils/vt-results';
import { publicationQuery } from './alertAuthority';
import { EARLY_MEASURE_SECONDS, evaluationBucket } from './decisionPolicy';
import { maxRows } from './decisionInputs';
import { kqlStringLiteral } from './kqlSafety';

type Row = Record<string, unknown>;
const fields = 'alert_status, svc, alert_id, curr_requests, curr_errors, curr_error_rate, prev_requests, prev_errors, prev_error_rate, signal_type, is_bad, is_persistent, consecutive_bad, consecutive_good, fire_count, transitioned_to, event_type, evaluation_id, event_id, snapshot_size';

// Only bridge the interval between a possible early commit and the
// scheduled publication at +2 (plus the scheduler's usual jitter).
// No polling, extra job or raw telemetry scan on the normal path.
export function alertReadPlan(now: number, cadence: number, events?: string, service?: string) {
  const bucket = evaluationBucket(now);
  const age = now / 1000 - bucket;
  const scoped = !events && service !== undefined;
  const where = !scoped ? '' : ' and svc == ' + kqlStringLiteral(service);
  const cache = `dataset="$vt_results" | where jobName == "${scheduledId('home_alerts')}"` + where +
    (scoped ? ' | project alert_status, jobId' : '');
  // Allow the scheduled read its regular 20% jitter plus one refresh.
  const cutoff = 120 + 0.2 * cadence * 60 + 30;
  if (activeId || !events || ![5, 10].includes(cadence) || bucket % (60 * cadence) || age < (cadence === 5 ? EARLY_MEASURE_SECONDS : 60) || age >= cutoff) {
    return { query: cache, cache };
  }
  // Keep the entire candidate batch even for a single badge. Filtering by
  // service before validation could make a partial write look complete.
  const query = cache + ' | extend apm_direct=false | union (' +
    publicationQuery(events, bucket) + ' | where isnotnull(snapshot_size) and _time >= ' + bucket + ' | project ' +
    fields + ' | extend apm_direct=true )';
  return { query, cache, bucket };
}

// Search can return event-store numbers as text after a union.
function count(value: unknown) {
  const n = typeof value === 'string' && /^\d+(?:\.0+)?$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : NaN;
}

function complete(rows: Row[], bucket: number) {
  const evaluation = 'criblapm-eval:' + bucket;
  const ids = new Set<unknown>();
  if (!rows.length || rows.length > maxRows) return false;
  for (const row of rows) {
    if (count(row.snapshot_size) !== rows.length || row.evaluation_id !== evaluation ||
        typeof row.svc !== 'string' || !row.svc || typeof row.alert_id !== 'string' || ids.has(row.alert_id) ||
        row.event_id !== 'criblapm:alert:' + evaluation + ':' + row.alert_id ||
        (row.alert_id !== 'auto:health:' + row.svc && !row.alert_id.startsWith('auto:latency:' + row.svc + ':')) ||
        typeof row.alert_status !== 'string' || !['ok', 'pending', 'firing', 'resolving'].includes(row.alert_status) ||
        typeof row.event_type !== 'string' || !['evaluated', 'firing', 'resolved'].includes(row.event_type) ||
        !(count(row.curr_errors) <= count(row.curr_requests))) return false;
    ids.add(row.alert_id);
  }
  return true;
}

export function newestAlertRows(rows: Row[], bucket?: number, service?: string) {
  const cached = latestRunRows(rows.filter(r => r.apm_direct === false || r.apm_direct == null));
  const direct = rows.filter(r => r.apm_direct === true);
  const published = runStartedMs(cached[0]?.jobId);
  const sized = cached.some(r => r.snapshot_size != null);
  const cacheValid = !sized || (!!published && complete(cached, evaluationBucket(published)));
  // The same completeness guard applies when the saved job caught only
  // part of a batch. Never turn an incomplete refresh into an all-clear.
  let selected = cached;
  if (bucket !== undefined && (!cacheValid || !published || published < bucket * 1000) && complete(direct, bucket)) {
    selected = direct;
  } else if (!cacheValid || (!cached.length && rows.length)) {
    throw Error('Incomplete alert snapshot. Refresh after the next evaluation.');
  }
  // Legacy service queries already scope by service and omit svc.
  return service === undefined ? selected : selected.filter(r => r.svc === service || r.svc === undefined);
}
