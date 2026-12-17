import { ALERT_STATUSES, type AlertStatus } from '@criblio/app-utils/alert-state';
import { assertReadOnlyKql } from '@criblio/app-utils/kql';
import { maxRows } from '../src/api/decisionInputs.js';
import { evaluateAlert, type Observation } from '../backend/decisions.js';

type Row = Record<string, unknown>;
type Prior = Observation['prior'];

function number(value: unknown) {
  return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
}

function readCounters(row: Row): Prior | undefined {
  const status = row.alert_status as AlertStatus;
  const bad = number(row.consecutive_bad), good = number(row.consecutive_good), fires = number(row.fire_count);
  const requests = number(row.error_ref_n), errors = number(row.error_ref_errors);
  if (!ALERT_STATUSES.includes(status) || ![bad, good, fires, requests, errors].every(n => Number.isSafeInteger(n) && n >= 0)
      || errors > requests) return;
  return { status, bad, good, fires, pinned: requests ? { requests, errors } : undefined };
}

// Legacy rows retain rates. Only reconstruct counts when they round-trip.
// During an episode the reported prior rate belongs to the pinned sample,
// NOT the previous rolling window. Its counts come from our previous step.
function samples(n: number, rate: number) {
  const errors = Math.round(n * rate);
  if (!Number.isSafeInteger(n) || n < 0 || !(rate >= 0 && rate <= 1) ||
      (!n && rate) || Math.abs(n * rate - errors) > 1e-6) return;
  return { requests: n, errors, p95Us: 0 };
}

/** Chronological replay of pre-0.21.2 service events at five-minute cadence.
 * Conditioned on the absence of a reported latency signal. Legacy events
 * cannot independently verify p95 or the set of emitted service IDs.
 */
export function replayHistory(rows: Row[], lowVolume: boolean, focus: string) {
  const state = new Map<string, { prior: Prior; bucket: number }>();
  const attached = new Map<string, number>();
  const skipped = { seeds: 0, gaps: 0, latency: 0, invalid: 0, insufficient: 0 };
  const fields: Record<string, number> = {};
  const signals: Record<string, number> = {};
  const events: { at: number; status: AlertStatus; signal: string; matched: boolean }[] = [];
  let matched = 0, different = 0, fires = 0, singleLink = 0, resolved = 0, focusSteps = 0;
  const history = rows.filter(r => r.record_kind === 'evaluation').sort((a, b) => number(a._time) - number(b._time));
  for (const r of rows) {
    if (r.record_kind !== 'incident' || r.event_type !== 'attached' || !r.incident_id) continue;
    const id = String(r.alert_event_id);
    attached.set(id, (attached.get(id) ?? 0) + 1);
  }
  const seen = new Set<string>();
  for (const row of history) {
    const id = String(row.alert_id);
    const bucket = Number(/^criblapm-eval:(\d+)$/.exec(String(row.evaluation_id))?.[1]);
    const expected = readCounters(row);
    const at = number(row._time);
    if (!expected || !Number.isSafeInteger(bucket) || !(at >= bucket && at < bucket + 300) ||
        !row.svc || row.event_id !== 'criblapm:alert:' + row.evaluation_id + ':' + id || seen.has(String(row.event_id))) {
      skipped.invalid++;
      state.delete(id);
      continue;
    }
    seen.add(String(row.event_id));
    const last = state.get(id);
    // Seed once. Never advance with the observed decision after a mismatch.
    if (row.signal_type === 'latency' || id.startsWith('auto:latency:')) {
      skipped.latency++;
      state.set(id, { bucket, prior: expected });
      continue;
    }
    if (id !== 'auto:health:' + row.svc) {
      skipped.invalid++;
      continue;
    }
    if (!last || last.bucket !== bucket - 300) {
      if (last) skipped.gaps++;
      else skipped.seeds++;
      state.set(id, { bucket, prior: expected });
      continue;
    }
    const { prior } = last;
    const current = samples(number(row.curr_requests), number(row.curr_error_rate));
    const pinned = prior.status !== 'ok' && prior.pinned;
    const reference = samples(number(row.prev_requests), pinned ? 0 : number(row.prev_error_rate));
    if (!current || !reference) {
      skipped.invalid++;
      state.delete(id);
      continue;
    }
    const out = evaluateAlert({ kind: 'service', current, reference, prior, lowVolume });
    if (!out) {
      skipped.insufficient++;
      state.delete(id);
      continue;
    }
    const diff = Object.entries(out).filter(([key, value]) => String(row[key]) !== String(value));
    for (const [key] of diff) fields[key] = (fields[key] ?? 0) + 1;
    if (diff.length) different++;
    else matched++;
    state.set(id, { bucket, prior: readCounters(out)! });
    signals[out.signal_type] = (signals[out.signal_type] ?? 0) + 1;
    if (out.event_type === 'firing') {
      fires++;
      if (attached.get(String(row.event_id)) === 1) singleLink++;
    }
    if (out.event_type === 'resolved') resolved++;
    if (row.svc === focus) {
      focusSteps++;
      if (prior.status !== out.alert_status || diff.length) {
        events.push({ at, status: out.alert_status, signal: out.signal_type, matched: !diff.length });
      }
    }
  }
  return { evaluations: history.length, matched, different, fields, skipped, signals, fires, singleLink, resolved, focusSteps, events };
}

/** Simulate the next observation even if the scheduler has already committed
 * this bucket. Refuse an unexpected terminal stage. The removed dataset
 * assignment is an export column that would look like another source. */
export function previewQuery(evaluator: string, dataset: string) {
  const commit = '| export tee=true to search "' + dataset + '"';
  const retry = '| where not(is_retry)';
  if (!evaluator.endsWith(commit) || evaluator.split(retry).length !== 2) {
    throw Error('Unexpected evaluator. No preview issued.');
  }
  const read = evaluator.slice(0, -commit.length).replace(retry, '')
    .replace('_time=now(), dataset="' + dataset + '",', '_time=now(),')
    .replace(/^\s*\/\/.*$/gm, '');
  return assertReadOnlyKql(read + '| limit ' + (maxRows + 1), [dataset]);
}
