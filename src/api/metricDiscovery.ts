import type { MetricSummary } from './types';

/**
 * Keys on metric records that are never metric values — metadata,
 * infrastructure, or deprecated columns from the old schema.
 */
export const METRIC_EXCLUDE_KEYS = new Set([
  '_time', 'source', 'datatype', '_raw', 'dataset',
  '_metric_type', '_datatype_detection', '_metric', '_value',
  // Numeric OTel attributes that are NOT metrics — status codes,
  // port numbers, PIDs, etc. Aggregating these produces nonsense.
  'http.status_code', 'http.flavor',
  'net.host.port', 'net.peer.port', 'net.sock.peer.port', 'net.sock.host.port',
  'process.pid',
  'rpc.grpc.status_code',
  'http.response.status_code',
  'cpu', 'partition',
]);

/**
 * Client-side metric-name discovery from a set of raw wide-column
 * sample records. Each numeric key that isn't in METRIC_EXCLUDE_KEYS
 * is treated as a metric name. Returns MetricSummary[] sorted by
 * sample count descending.
 */
export function discoverMetricNames(rows: Record<string, unknown>[]): MetricSummary[] {
  const metrics = new Map<string, { count: number; services: Set<string> }>();
  for (const row of rows) {
    const svc = String(row['service.name'] ?? '');
    const normalizedName = typeof row._metric === 'string' ? row._metric : '';
    if (normalizedName && Number.isFinite(Number(row._value))) {
      let entry = metrics.get(normalizedName);
      if (!entry) {
        entry = { count: 0, services: new Set() };
        metrics.set(normalizedName, entry);
      }
      entry.count++;
      if (svc) entry.services.add(svc);
    }
    for (const [key, val] of Object.entries(row)) {
      if (METRIC_EXCLUDE_KEYS.has(key)) continue;
      if (typeof val !== 'number') continue;
      let entry = metrics.get(key);
      if (!entry) {
        entry = { count: 0, services: new Set() };
        metrics.set(key, entry);
      }
      entry.count++;
      if (svc) entry.services.add(svc);
    }
  }
  return Array.from(metrics.entries())
    .map(([name, { count, services }]) => ({
      name,
      samples: count,
      services: services.size,
    }))
    .sort((a, b) => b.samples - a.samples);
}
