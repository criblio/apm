import { kqlDatasetId, kqlStringLiteral } from '../src/api/kqlSafety.js';
import { ALERT_EVENT_DATATYPE, generatedDatatypePredicate } from '../src/api/generatedEventContract.js';
import type { AlertSnapshot } from './alertBatch.js';

// A single bounded job transports the whole batch. No KQL identifiers or
// expressions come from telemetry, and measurements never travel in a URL.
export const alertSnapshotFields = [
  'schema_version', 'producer', 'datatype', 'record_kind', 'evaluation_id', 'evaluated_at',
  'alert_id', 'event_id', 'svc', 'low_volume', 'curr_requests', 'curr_errors', 'curr_p95_us',
  'prev_requests', 'prev_errors', 'prev_p95_us', 'curr_error_rate', 'prev_error_rate',
  'prev_status', 'prev_bad', 'prev_good', 'prev_fire_count', 'prior_ref_n', 'prior_ref_errors',
  'is_persistent', 'alert_status', 'signal_type', 'is_bad', 'consecutive_bad', 'consecutive_good',
  'fire_count', 'error_ref_n', 'error_ref_errors', 'event_type',
] as const satisfies readonly (keyof AlertSnapshot)[];

export function batchQuery(dataset: string, events: AlertSnapshot[], write: boolean) {
  if (!events.length) throw Error('Empty batch');
  const target = kqlDatasetId(dataset);
  const json = JSON.stringify(events.map(row => alertSnapshotFields.map(key => row[key])));
  if (json.length > 256_000) throw Error('Oversized batch');
  const parts = json.match(/.{1,8000}/gsu)!.map(kqlStringLiteral);
  const literal = parts.length === 1 ? parts[0] : 'strcat(' + parts.join(',') + ')';
  const projection = alertSnapshotFields.map((key, i) => key + '=entry[' + i + ']').join(', ');
  const data = `print batch=parse_json(${literal})
    | mv-expand entry=batch
    | project _time=now(), dataset="${target}", ${projection}`;
  if (!write) return data;
  // Count before the anti-join. Partial visibility or a suppressed retry
  // must never yield a smaller batch that appears complete in the UI.
  return `${data}
    | extend snapshot_size=${events.length}
    | join kind=leftanti (
        dataset="${target}"
        | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)} and record_kind == "evaluation"
        | project event_id=tostring(event_id)
      ) on event_id
    | export tee=true to search "${target}"`;
}

export function checkBatch(events: AlertSnapshot[], rows: Record<string, unknown>[]) {
  const expected = new Map(events.map(event => [event.event_id, event]));
  if (rows.length !== events.length) throw Error('Incomplete batch');
  for (const row of rows) {
    const event = expected.get(String(row.event_id));
    if (!event || alertSnapshotFields.some(key => row[key] !== event[key])) throw Error('Unexpected batch result');
    expected.delete(event.event_id);
  }
}
