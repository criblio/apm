import type { MetricSample } from '@criblio/app-utils/metrics';
import { metricEdgeCallsExport } from '../src/api/queries.js';

type Row = Record<string, unknown>;

export function edgeReferenceQuery() {
  const parts = metricEdgeCallsExport().split('| export to metrics');
  const expression = 'value=countif(isnotempty(parent_sid))';
  if (parts.length !== 2 || !parts[0].includes(expression) || /\|\s*(export|send)\b/i.test(parts[0])) {
    throw Error('Review the edge counter definition.');
  }
  // The plain count is valid when returned as a finished read. Do not
  // send these rows through the export operator or replay a sampled job.
  return parts[0].replace(expression, 'value=count()') + '| limit 5001';
}

export function compareEdges(raw: Row[], metrics: MetricSample[], start: number, end: number) {
  const source = new Map<string, number>(), stored = new Map<string, number>();
  function add(index: Map<string, number>, time: number, row: Row, n: number) {
    const key = JSON.stringify([time, row.parent, row.child, row.outcome]);
    if (!Number.isSafeInteger(time) || time < start || time >= end || time % 60 || index.has(key) ||
        typeof row.parent !== 'string' || typeof row.child !== 'string' ||
        (row.outcome !== 'ok' && row.outcome !== 'error') || !Number.isSafeInteger(n) || n <= 0) {
      throw Error('Invalid or ambiguous edge samples.');
    }
    index.set(key, n);
  }
  if (!raw.length || raw.length > 5000) throw Error('Missing or truncated source evidence.');
  for (const row of raw) add(source, Number(row._time), row, Number(row.value));
  for (const point of metrics) {
    // PromQL can include its right endpoint. Search uses [start, end).
    if (point._time !== end) add(stored, point._time, point.labels, point._value);
  }
  let sourceCalls = 0, storedCalls = 0, mismatches = 0;
  for (const key of new Set([...source.keys(), ...stored.keys()])) {
    sourceCalls += source.get(key) ?? 0;
    storedCalls += stored.get(key) ?? 0;
    if (source.get(key) !== stored.get(key)) mismatches++;
  }
  return { sourceRows: source.size, storedRows: stored.size, sourceCalls, storedCalls, mismatches };
}
