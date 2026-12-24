import { getMetricInfo, getMetricSeries, listDatasetMetrics, listMetricServices } from './search';
import { nativeCatalog, nativeDimensions, type ExplorerMetric } from './metricExplorer';
import { verifyLink, type SignalLink } from './mappedSignals';
import { kqlStringLiteral, kqlInteger } from './kqlSafety';
import { datasetQuery, serviceKey } from './telemetryMapping';
import { runQuery } from './cribl';
import type { MetricSeriesParams } from './queries';
import type { MetricAgg, MetricSeries } from './types';

export type MetricSource = 'dataset' | 'native' | SignalLink;
const samples: MetricAgg[] = ['avg', 'min', 'max', 'count'];
const counters: MetricAgg[] = ['min', 'max', 'count'];
export const mappedAggregations = (metric: ExplorerMetric) =>
  metric.type === 'counter' ? counters : samples;
const invalid = 'Incomplete metric identity or ambiguous units. Check the Dataset View.';

// Sharing the explorer must never enable fallback to a different source's
// catalog, Cribl Metrics, scheduled data or the installed application's jobs.
export function applicationMetrics(source: MetricSource, range: string) {
  const mapped = typeof source === 'object' ? source : undefined;
  async function read(body: string, limit: number, signal: AbortSignal) {
    if (mapped?.type !== 'metrics') throw Error(invalid);
    await verifyLink(mapped, signal);
    signal.throwIfAborted();
    const rows = await runQuery(
      datasetQuery(mapped.view) + ' | ' + body + ' | limit ' + (limit + 1),
      range,
      'now',
      limit + 1,
      signal,
    );
    if (rows.length > limit) throw Error('Too many metric results. Narrow the time range or service filter.');
    return rows;
  }
  async function catalog(signal: AbortSignal): Promise<ExplorerMetric[]> {
    if (source === 'native') return nativeCatalog(signal);
    if (!mapped)
      return (await listDatasetMetrics(range, 'now', signal)).map((m) => ({
        ...m,
        type: m.type ?? 'unknown',
      }));
    const rows = await read(
      'summarize samples=count() by metric_name, metric_kind, metric_unit',
      500,
      signal,
    );
    const seen = new Set<string>();
    return rows.map(({ metric_name: name, metric_kind: type, metric_unit: unit, samples }) => {
      if (
        typeof name !== 'string' ||
        !name ||
        seen.has(name) ||
        typeof unit !== 'string' ||
        !unit ||
        (type !== 'gauge' && type !== 'counter') ||
        !Number.isSafeInteger(Number(samples)) ||
        Number(samples) <= 0
      )
        throw Error(invalid);
      seen.add(name);
      return {
        name,
        unit,
        type,
        samples: Number(samples),
        help: type === 'counter' ? 'Cumulative values. Rates require a stable series identity.' : undefined,
      };
    });
  }
  function where(metric: ExplorerMetric) {
    if (!metric.unit || !metric.name || !['gauge', 'counter'].includes(metric.type)) throw Error(invalid);
    return (
      'where metric_name==' +
      kqlStringLiteral(metric.name) +
      ' and metric_kind==' +
      kqlStringLiteral(metric.type) +
      ' and metric_unit==' +
      kqlStringLiteral(metric.unit)
    );
  }
  async function describe(metric: ExplorerMetric, signal: AbortSignal) {
    if (source === 'native') return { ...(await nativeDimensions(metric.name, signal)), type: metric.type };
    if (mapped) {
      const rows = await read(
        where(metric) + ' | extend svc=' + serviceKey + ' | summarize by svc',
        500,
        signal,
      );
      const services = rows
        .map(({ svc }) => {
          if (typeof svc !== 'string' || !svc) throw Error(invalid);
          return svc;
        })
        .sort();
      return { services, dimensions: ['service.name'], serviceLabel: 'service.name', type: metric.type };
    }
    const [info, services] = await Promise.all([
      getMetricInfo(metric.name, range, 'now', signal),
      listMetricServices(metric.name, range, 'now', signal),
    ]);
    return { ...info, services, serviceLabel: 'service.name' };
  }
  async function series(
    metric: ExplorerMetric,
    p: MetricSeriesParams,
    label: string | undefined,
    signal: AbortSignal,
  ): Promise<MetricSeries> {
    if (!mapped)
      return getMetricSeries(p, range, 'now', {
        signal,
        nativeType: source === 'native' ? metric.type : undefined,
        serviceLabel: label,
      });
    if (!mappedAggregations(metric).includes(p.agg) || (p.groupBy && p.groupBy !== 'service.name'))
      throw Error(invalid);
    const agg = p.agg === 'count' ? 'count()' : p.agg + '(metric_value)';
    const rows = await read(
      where(metric) +
        (p.service ? ' and ' + serviceKey + '==' + kqlStringLiteral(p.service) : '') +
        (p.groupBy ? ' | extend svc=' + serviceKey : '') +
        ' | summarize reading=' +
        agg +
        ' by bucket=bin(_time, ' +
        kqlInteger(p.binSeconds, { min: 1, max: 86400 }) +
        's)' +
        (p.groupBy ? ', svc' : '') +
        ' | sort by bucket asc',
      2000,
      signal,
    );
    const groups = new Map<string, { t: number; v: number }[]>();
    for (const row of rows) {
      const key = p.groupBy ? row.svc : '';
      const t = Number(row.bucket) * 1000,
        v = Number(row.reading);
      if (
        typeof key !== 'string' ||
        (p.groupBy && !key) ||
        row.reading == null ||
        row.reading === '' ||
        !(t > 0) ||
        !Number.isFinite(t) ||
        !Number.isFinite(v)
      )
        throw Error(invalid);
      const list = groups.get(key) ?? [];
      list.push({ t, v });
      groups.set(key, list);
    }
    return {
      metric: metric.name,
      agg: p.agg,
      groupBy: p.groupBy,
      groups: Array.from(groups, ([key, points]) => ({ key, points })),
    };
  }
  return { catalog, describe, series };
}
