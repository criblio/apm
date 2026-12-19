import type { MetricSample } from '@criblio/app-utils/metrics';
import { LATENCY_QUANTILES } from '../src/api/metricNames.js';

type Row = Record<string, unknown>;

// Search uses [start, end) but PromQL may return the right endpoint too.
// A mean alone can hide duplicate samples, even at exactly the right value.
export function compareLatency(raw: Row[], means: MetricSample[], counts: MetricSample[],
  start: number, end: number, byOperation: boolean) {
  const expected = new Map<string, number>();
  const key = (time: number, labels: Row) => {
    if (!Number.isSafeInteger(time) || time < start || time >= end || time % 60 ||
        typeof labels.svc !== 'string' || !labels.svc ||
        (byOperation && typeof labels.operation !== 'string') ||
        !LATENCY_QUANTILES.some(q => q.label === labels.quantile)) throw Error('Invalid latency labels or minute.');
    return JSON.stringify([time, labels.svc, byOperation ? labels.operation : null, labels.quantile]);
  };
  if (!raw.length) throw Error('No reference points.');
  for (const row of raw) {
    const id = key(Number(row._time), row);
    if (expected.has(id) || typeof row.value !== 'number' || !Number.isFinite(row.value) ||
        row.value < 0) throw Error('Invalid or duplicate latency reference.');
    expected.set(id, row.value);
  }
  function index(points: MetricSample[]) {
    const result = new Map<string, number>();
    for (const point of points) {
      if (point._time === end) continue;
      const id = key(point._time, point.labels);
      if (result.has(id) || !Number.isFinite(point._value)) throw Error('Ambiguous latency sample.');
      result.set(id, point._value);
    }
    return result;
  }
  const values = index(means), samples = index(counts);
  let mismatches = 0;
  for (const id of new Set([...expected.keys(), ...values.keys(), ...samples.keys()])) {
    const want = expected.get(id), actual = values.get(id);
    if (samples.get(id) !== 1 || want === undefined || actual === undefined ||
        Math.abs(want - actual) > Math.max(1, want) * 1e-10) mismatches++;
  }
  return { expected: expected.size, stored: values.size, mismatches };
}
