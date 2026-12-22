import { ALERT_STATUSES, type AlertStatus } from '@criblio/app-utils/alert-state';
import { assertReadOnlyKql } from '@criblio/app-utils/kql';
import { INCIDENT_GROUPER_PRODUCER } from '../src/api/generatedEventContract.js';
import { maxRows } from '../src/api/decisionInputs.js';
import { evaluateAlert, type Observation } from '../backend/decisions.js';
import { readObservation } from '../backend/compare.js';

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

const inputFields = ['curr_errors', 'prev_errors', 'curr_p95_us', 'prev_p95_us',
  'prev_bad', 'prev_good', 'prev_fire_count', 'prior_ref_n', 'prior_ref_errors'];

// The event store returns strings while scheduled results are typed.
// Validate the same observations through the backend's decoder. Never
// substitute the current settings for a missing or corrupt recorded policy.
function recorded(row: Row) {
  if (![...inputFields, 'prev_status', 'low_volume'].some(key => row[key] != null)) return;
  const parsed = { ...row };
  for (const key of [...inputFields, 'curr_requests', 'prev_requests']) parsed[key] = number(row[key]);
  if (row.low_volume === 'true' || row.low_volume === 'false') parsed.low_volume = row.low_volume === 'true';
  return readObservation(parsed);
}

function samePrior(a: Prior, b: Prior) {
  // An ok row may still carry the old episode reference at the resolution
  // boundary. The next evaluation intentionally unpins it.
  return a.status === b.status && a.bad === b.bad && a.good === b.good && a.fires === b.fires &&
    (a.status === 'ok' || a.pinned?.requests === b.pinned?.requests && a.pinned?.errors === b.pinned?.errors);
}

// A step-by-step replay alone cannot see a missing first or last cycle.
// Check complete UTC buckets only. An operation-only row cannot certify
// the service evaluation and a partial bucket at either end may be empty.
export function historyCoverage(rows: Row[], start: number, end: number, focus: string) {
  const first = Math.ceil(start / 300) * 300;
  const stop = Math.floor(end / 300) * 300;
  const expected = Math.max(0, (stop - first) / 300);
  const observed = new Set<number>();
  const focused = new Set<number>();
  for (const row of rows) {
    if (row.record_kind !== 'evaluation' || !row.svc || row.alert_id !== 'auto:health:' + row.svc) continue;
    const at = number(row._time);
    const bucket = Math.floor(at / 300) * 300;
    if (!(bucket >= first && bucket < stop) || row.evaluation_id !== 'criblapm-eval:' + bucket) continue;
    observed.add(bucket);
    if (row.svc === focus) focused.add(bucket);
  }
  return { expected, observed: observed.size, focused: focused.size };
}

// The grouper copies the fire time into the attachment. This is an identity
// check only. That timestamp cannot measure time spent waiting for grouping.
export function linksFire(link: Row, fire: Row) {
  return fire.event_type === 'firing' && link.record_kind === 'incident' && link.event_type === 'attached' &&
    link.producer === INCIDENT_GROUPER_PRODUCER && link.author === 'system' &&
    typeof link.incident_id === 'string' && !!link.incident_id && link.services === fire.svc &&
    link.alert_event_id === fire.event_id && number(link._time) === number(fire._time) &&
    link.event_id === link.incident_id + ':attach:' + link.alert_event_id;
}

/** Replay five-minute events in order. Complete pre-commit inputs support
 * service and sparse operation latency. Older events only support counts. */
export function replayHistory(rows: Row[], lowVolume: boolean, focus: string) {
  const state = new Map<string, { prior: Prior; bucket: number }>();
  const attached = new Map<string, Row | null>();
  const skipped = { seeds: 0, gaps: 0, latency: 0, invalid: 0, insufficient: 0 };
  const fields: Record<string, number> = {};
  const signals: Record<string, number> = {};
  const events: { at: number; status: AlertStatus; signal: string; matched: boolean }[] = [];
  let matched = 0, different = 0, fires = 0, singleLink = 0, resolved = 0, focusSteps = 0;
  let completeInputs = 0, operations = 0;
  let lastBucket = 0;
  const history = rows.filter(r => r.record_kind === 'evaluation').sort((a, b) => number(a._time) - number(b._time));
  for (const r of rows) {
    if (r.record_kind !== 'incident' || r.event_type !== 'attached') continue;
    const id = String(r.alert_event_id);
    attached.set(id, attached.has(id) ? null : r);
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
    lastBucket = Math.max(lastBucket, bucket);
    const last = state.get(id);
    let input: Observation | undefined;
    try { input = recorded(row); } catch {
      skipped.invalid++;
      state.delete(id);
      continue;
    }
    if (!input && (row.signal_type === 'latency' || id.startsWith('auto:latency:'))) {
      skipped.latency++;
      state.set(id, { bucket, prior: expected });
      continue;
    }
    if (!input && id !== 'auto:health:' + row.svc) {
      skipped.invalid++;
      continue;
    }
    const consecutive = last?.bucket === bucket - 300;
    // Healthy operations emit nothing until they regress again. A gap
    // while an operation was active is still a failed continuity check.
    if (last && !consecutive && !(input?.kind === 'operation' && last.prior.status === 'ok' &&
        input.prior.status === 'ok')) skipped.gaps++;
    const inconsistentPrior = input && consecutive && !samePrior(input.prior, last.prior);
    if (input) {
      completeInputs++;
      if (input.kind === 'operation') operations++;
      // Carry our own predicted counters across consecutive observations.
      // Only the first observation after a gap needs its recorded prior.
      if (consecutive) input.prior = last.prior;
    } else {
      if (!consecutive) {
        if (!last) skipped.seeds++;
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
      input = { kind: 'service', current, reference, prior, lowVolume };
    }
    const { prior } = input;
    const out = evaluateAlert(input);
    if (!out) {
      skipped.insufficient++;
      state.delete(id);
      continue;
    }
    const diff = Object.entries(out).filter(([key, value]) => String(row[key]) !== String(value));
    if (inconsistentPrior) fields.prior = (fields.prior ?? 0) + 1;
    for (const [key] of diff) fields[key] = (fields[key] ?? 0) + 1;
    const matches = !inconsistentPrior && !diff.length;
    if (!matches) different++;
    else matched++;
    state.set(id, { bucket, prior: readCounters(out)! });
    signals[out.signal_type] = (signals[out.signal_type] ?? 0) + 1;
    if (out.event_type === 'firing') {
      fires++;
      const link = attached.get(String(row.event_id));
      if (link && linksFire(link, row)) singleLink++;
    }
    if (out.event_type === 'resolved') resolved++;
    if (row.svc === focus) {
      focusSteps++;
      if (prior.status !== out.alert_status || !matches) {
        events.push({ at, status: out.alert_status, signal: out.signal_type, matched: matches });
      }
    }
  }
  // An active alert must be evaluated until it recovers. An operation
  // disappearing entirely would evade the check for gaps between rows.
  for (const { prior, bucket } of state.values()) {
    if (prior.status !== 'ok' && bucket < lastBucket) skipped.gaps++;
  }
  return { evaluations: history.length, completeInputs, operations, matched, different, fields, skipped, signals,
    fires, singleLink, resolved, focusSteps, events };
}

/** Simulate the next observation even if the scheduler has already committed
 * this bucket. Refuse an unexpected terminal stage. The removed dataset
 * assignment is an export column that would look like another source. */
export function previewQuery(evaluator: string, dataset: string, telemetry = dataset) {
  const commit = '| export tee=true to search "' + dataset + '"';
  const retry = '| where not(is_retry)';
  if (!evaluator.endsWith(commit) || evaluator.split(retry).length !== 2) {
    throw Error('Unexpected evaluator. No preview issued.');
  }
  const read = evaluator.slice(0, -commit.length).replace(retry, '')
    .replace('_time=now(), dataset="' + dataset + '",', '_time=now(),')
    .replace(/^\s*\/\/.*$/gm, '');
  return assertReadOnlyKql(read + '| limit ' + (maxRows + 1), [dataset, telemetry]);
}
