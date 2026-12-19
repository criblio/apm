import { maxRows, sources } from '../src/api/decisionInputs.js';
import { ALERT_EVENT_DATATYPE, GENERATED_EVENT_SCHEMA_VERSION, type AlertEvaluationEvent } from '../src/api/generatedEventContract.js';
import { readObservation } from './compare.js';
import { evaluateAlert } from './decisions.js';
import { runStartedMs } from '@criblio/app-utils/vt-results';
import type { AlertPolicy } from '../src/api/alertAuthority.js';

type Row = Record<string, unknown>;

/** Inputs are untrusted query results. Construct each field of the durable
 * event explicitly. Extra fields (including someone else's verdict) are ignored. */
function snapshot(row: Row, bucket: number) {
  const observation = readObservation(row);
  const { kind, current, reference, prior, lowVolume } = observation;
  const decision = evaluateAlert(observation);
  // No baseline is not evidence of recovery. Carry an open service through a
  // lookup outage without changing its counters. An unseen service can wait.
  if (!decision && (kind === 'operation' || prior.status === 'ok')) return;
  const pinned = prior.status !== 'ok' ? prior.pinned : undefined;
  const base = pinned ?? reference;
  const currRate = current.requests ? current.errors / current.requests : 0;
  const prevRate = base.requests ? base.errors / base.requests : 0;
  const alertId = row.alert_id as string;
  const evaluation = 'criblapm-eval:' + bucket;
  const event = {
    schema_version: GENERATED_EVENT_SCHEMA_VERSION, producer: sources.alerts,
    datatype: ALERT_EVENT_DATATYPE, record_kind: 'evaluation',
    evaluation_id: evaluation, evaluated_at: bucket, alert_id: alertId,
    event_id: 'criblapm:alert:' + evaluation + ':' + alertId,
    svc: row.svc as string, low_volume: lowVolume,
    curr_requests: current.requests, curr_errors: current.errors, curr_p95_us: current.p95Us,
    prev_requests: reference.requests, prev_errors: reference.errors, prev_p95_us: reference.p95Us,
    curr_error_rate: currRate, prev_error_rate: prevRate,
    prev_status: prior.status, prev_bad: prior.bad, prev_good: prior.good, prev_fire_count: prior.fires,
    prior_ref_n: pinned?.requests ?? 0, prior_ref_errors: pinned?.errors ?? 0,
    is_persistent: !!decision && kind === 'service' && prevRate >= 0.01 &&
      currRate - prevRate < 0.02 && decision.signal_type !== 'error_rate',
    ...(decision ?? {
      alert_status: prior.status, signal_type: 'unknown', is_bad: prior.bad > 0,
      consecutive_bad: prior.bad, consecutive_good: prior.good, fire_count: prior.fires,
      error_ref_n: pinned?.requests ?? 0, error_ref_errors: pinned?.errors ?? 0, event_type: 'evaluated' as const,
    }),
  } satisfies AlertEvaluationEvent & Row;
  return event;
}

export type AlertSnapshot = NonNullable<ReturnType<typeof snapshot>>;

// A well-formed previous result can still be visible while its replacement
// finishes. It is not an independent sample for the debounce counters.
export class PreviousCycleError extends Error {}

export function decideBatch(rows: Row[], bucket: number, { lowVolume, cadence, early }: AlertPolicy, preview = false) {
  if (!rows.length || rows.length > maxRows) throw Error('Missing or truncated observations');
  const required = ['criblapm__home_service_summary', 'criblapm__svc_operations'];
  const inputs = new Set(required);
  const seen = new Set<unknown>();
  const events: AlertSnapshot[] = [];
  let services = 0, retries = 0, unknown = 0;
  let previousCycle = false;
  for (const row of rows) {
    if (typeof row.source_job === 'string') {
      const run = typeof row.source_run === 'string' && runStartedMs(row.source_run);
      if (!inputs.delete(row.source_job) || !run || run > (bucket + 120) * 1000 ||
          run < (bucket - parseInt(cadence, 10) * 60) * 1000) throw Error('Stale upstream data');
      if (run < bucket * 1000) previousCycle = true;
      continue;
    }
    if (row.evaluation_id !== 'criblapm-eval:' + bucket || row.low_volume !== lowVolume ||
        typeof row.is_retry !== 'boolean' || seen.has(row.alert_id)) throw Error('Inconsistent observations');
    seen.add(row.alert_id);
    const event = snapshot(row, bucket);
    if (row.alert_id === 'auto:health:' + row.svc) {
      services++;
      // The lookup can still contain the previous run after both panels
      // finish. A pinned reference does not certify a fresh lookup.
      if (early && !preview && Number(row.prev_requests) > 0) {
        const stamp = Number(row.reference_at);
        if (!Number.isFinite(stamp) || stamp <= 0 || stamp > bucket + 110) throw Error('Invalid reference time');
        if (stamp < bucket) previousCycle = true;
      }
      if (!event || event.signal_type === 'unknown') unknown++;
    }
    if (row.is_retry) retries++;
    if (event && (!row.is_retry || preview)) events.push(event);
  }
  if (!services || inputs.size) throw Error('Missing upstream measurements');
  // The 10m schedule may legitimately start its inputs two minutes late,
  // beyond the writer slot. Retain its original age bound until that
  // schedule has a separate, validated timing contract.
  if (cadence === '5m' && previousCycle && !preview && !retries) throw new PreviousCycleError('Waiting for current measurements');
  // Never publish a second, disjoint fragment of a partially visible commit.
  return { services, operations: rows.length - services - required.length, retries, unknown, events: retries && !preview ? [] : events };
}
