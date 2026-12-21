import { derivedName } from './eventDataset.js';
import { browserMetricsCatalog } from '@criblio/app-utils/metrics-catalog';
import { listMetricMetadata, listSeries } from './metrics';
import { METRIC_REQUESTS_TOTAL, METRIC_EDGE_CALLS_TOTAL, METRIC_MESSAGING_TOTAL, METRIC_STATUS_CLASS_TOTAL } from './metricNames';
import type { MetricSeriesParams } from './queries';
import type { MetricAgg, MetricType } from './types';

export interface ExplorerMetric {
  name: string;
  type: MetricType;
  unit?: string;
  help?: string;
  activeSeries?: number;
  samplesPerMinute?: number;
  samples?: number;
}

export const PROM_METRIC_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const labelPattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const serviceLabels = ['service_name', 'svc', 'service', 'k8s_deployment_name'];
// These APM counters contain independent minute bins. Applying rate() to
// them treats each smaller bin as a reset and invents traffic.
const deltas = [METRIC_REQUESTS_TOTAL, METRIC_EDGE_CALLS_TOTAL, METRIC_MESSAGING_TOTAL, METRIC_STATUS_CLASS_TOTAL];

export function parseMetricType(raw: string): MetricType {
  if (raw === 'counter' || raw === 'gauge') return raw;
  if (['histogram', 'hist_counter', 'hist_default'].includes(raw)) return 'histogram';
  return 'unknown';
}

export async function nativeCatalog(signal: AbortSignal): Promise<ExplorerMetric[]> {
  // The summary lists active series. Metadata also covers idle metrics a
  // user may be investigating over a longer window.
  const [summary, metadata] = await Promise.allSettled([
    browserMetricsCatalog().summary({ signal, limit: Number.MAX_SAFE_INTEGER }),
    listMetricMetadata(undefined, { signal }),
  ]);
  signal.throwIfAborted();
  const metrics = new Map<string, ExplorerMetric>();
  if (metadata.status === 'fulfilled') {
    for (const row of metadata.value) {
      if (row.name) metrics.set(row.name, { ...row, type: parseMetricType(row.type) });
    }
  }
  if (summary.status === 'fulfilled') {
    for (const row of summary.value.rows) {
      if (!row.name) continue;
      const meta = metrics.get(row.name);
      const type = parseMetricType(row.type);
      metrics.set(row.name, { ...meta, ...row, unit: row.unit || meta?.unit, type: type === 'unknown' && meta ? meta.type : type });
    }
  }
  if (!metrics.size) {
    if (metadata.status === 'rejected') throw metadata.reason;
    if (summary.status === 'rejected' && /403|denied|forbidden/i.test(String(summary.reason))) throw summary.reason;
  }
  return [...metrics.values()].filter(({ name }) => {
    if (!name.startsWith('criblapm_')) return true;
    return name === derivedName(name.replace(/_r[a-f0-9]{16}$/, ''));
  });
}

export function describeLabels(rows: Record<string, string>[]) {
  const dimensions = new Set<string>();
  for (const row of rows) {
    for (const label of Object.keys(row)) {
      if (labelPattern.test(label) && !label.startsWith('__') && label !== 'le') dimensions.add(label);
    }
  }
  const serviceLabel = serviceLabels.find(label => rows.some(row => row[label]));
  const services = serviceLabel ? [...new Set(rows.map(row => row[serviceLabel]).filter(Boolean))].sort() : [];
  return { dimensions: [...dimensions].sort(), services, serviceLabel };
}

export async function nativeDimensions(name: string, signal: AbortSignal) {
  if (!PROM_METRIC_RE.test(name)) throw new Error('Unsupported PromQL metric name.');
  return describeLabels(await listSeries(name, { signal }));
}

export function promSelector(metric: string, service?: string, serviceLabel = 'service_name') {
  if (!PROM_METRIC_RE.test(metric) || !serviceLabels.includes(serviceLabel)) throw new Error('Invalid metric selector.');
  return metric + (service ? '{' + serviceLabel + '=' + JSON.stringify(service) + '}' : '');
}

const quantiles = { p50: 0.5, p75: 0.75, p95: 0.95, p99: 0.99 };
export function promAggQuery(params: MetricSeriesParams, type: MetricType = 'unknown', serviceLabel?: string): string | null {
  const { metric, groupBy, agg, binSeconds } = params;
  if (!PROM_METRIC_RE.test(metric) || (groupBy && !labelPattern.test(groupBy)) ||
      !Number.isSafeInteger(binSeconds) || binSeconds <= 0) return null;
  const selector = promSelector(metric, params.service, serviceLabel);
  const by = groupBy ? ` by (${groupBy})` : '';
  const q = quantiles[agg as keyof typeof quantiles];
  if (type === 'histogram') {
    const labels = groupBy ? `le, ${groupBy}` : 'le';
    return `histogram_quantile(${q ?? 0.5}, sum(rate(${selector}[${Math.max(300, binSeconds * 2)}s])) by (${labels}))`;
  }
  if (agg === 'rate') {
    if (deltas.some(name => derivedName(name) === metric)) {
      const seconds = Math.max(60, binSeconds);
      return `sum(sum_over_time(${selector}[${seconds}s]))${by} / ${seconds}`;
    }
    return `sum(rate(${selector}[${Math.max(60, binSeconds * 2)}s]))${by}`;
  }
  if (q) return `quantile(${q}, ${selector})${by}`;
  return `${agg}(${selector})${by}`;
}

export function aggregations(type: MetricType): MetricAgg[] {
  const percentiles: MetricAgg[] = ['p95', 'p50', 'p75', 'p99'];
  if (type === 'histogram') return percentiles;
  const basic: MetricAgg[] = ['avg', 'sum', 'min', 'max', 'count', ...percentiles];
  return type === 'counter' || type === 'unknown' ? ['rate', ...basic] : basic;
}

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });

export function formatMetric(metric: ExplorerMetric, agg: MetricAgg, v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (agg === 'count') return number.format(v);
  const unit = metric.unit || metric.name.match(/(?:^|[_.])(milliseconds|seconds|bytes|ms)(?:_total)?(?:_r[a-f0-9]{16})?$/)?.[1];
  const suffix = agg === 'rate' ? '/s' : '';
  if (unit === 'bytes' || unit === 'By' || unit === 'B') {
    const power = Math.min(4, Math.max(0, Math.floor(Math.log10(Math.abs(v) || 1) / 3)));
    return number.format(v / 1000 ** power) + ' ' + ['B', 'kB', 'MB', 'GB', 'TB'][power] + suffix;
  }
  if (unit === 's' || unit === 'seconds') {
    return (Math.abs(v) < 1 ? number.format(v * 1000) + ' ms' : number.format(v) + ' s') + suffix;
  }
  const label = unit === 'milliseconds' ? 'ms' : unit;
  return number.format(v) + (label && label !== '1' ? ' ' + label : '') + suffix;
}
