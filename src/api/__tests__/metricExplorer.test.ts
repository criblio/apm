import { describe, expect, it } from 'vitest';
import { aggregations, describeLabels, formatMetric, parseMetricType, promAggQuery } from '../metricExplorer';
import { METRIC_REQUESTS_TOTAL } from '../metricNames';
import { rawRecentErrorSpans } from '../queries';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';

describe('native metric semantics', () => {
  const query = { metric: METRIC_REQUESTS_TOTAL, service: 'a"b', binSeconds: 60, agg: 'rate' } as const;
  it('distinguishes per-minute APM counts from cumulative counters and escapes label values', () => {
    expect(promAggQuery({ ...query, groupBy: 'outcome' }, 'counter', 'svc')).toBe(
      'sum(sum_over_time(criblapm_requests_total{svc="a\\"b"}[60s])) by (outcome) / 60');
    expect(promAggQuery({ ...query, metric: 'calls_total' }, 'counter')).toContain('sum(rate(calls_total{service_name=');
    expect(promAggQuery({ ...query, groupBy: 'svc) or (1' })).toBeNull();
    expect(promAggQuery({ ...query, metric: 'a.b' })).toBeNull();
    expect(() => promAggQuery(query, 'counter', 'broken!')).toThrow();
  });

  it.each(['histogram','hist_default','hist_counter'])('keeps %s on bucket quantiles', raw => {
    const type = parseMetricType(raw);
    expect(aggregations(type)).toEqual(['p95', 'p50', 'p75', 'p99']);
    expect(promAggQuery({ metric: 'latency', binSeconds: 60, agg: 'p99', groupBy: 'zone' }, type))
      .toBe('histogram_quantile(0.99, sum(rate(latency[300s])) by (le, zone))');
  });

  it('preserves service label identity without treating an instance as a service', () => {
    expect(describeLabels([{ svc: 'one', le: '1', __name__: 'm' }, { svc: 'two', zone: 'b' }])).toEqual({
      dimensions: ['svc', 'zone'], serviceLabel: 'svc', services: ['one', 'two'],
    });
    expect(describeLabels([{ host_name: 'x' }]).services).toEqual([]);
    expect(describeLabels([{ service_name: 'edge', k8s_deployment_name: 'app' }]).services).toEqual(['edge']);
  });

  it('keeps seconds, milliseconds, counters and sample counts distinct', () => {
    const m = { type: 'gauge', name: 'duration_seconds' } as const;
    expect(formatMetric(m, 'p95', 0.45)).toBe('450 ms');
    expect(formatMetric({ ...m, unit: 'ms' }, 'avg', 15)).toBe('15 ms');
    expect(formatMetric({ ...m, unit: 'bytes' }, 'rate', 3000)).toBe('3 kB/s');
    expect(formatMetric(m, 'count', 45)).toBe('45');
  });

  it('scopes errors before sampling and escapes service names', () => {
    setCurrentDataset('telemetry');
    const q = rawRecentErrorSpans(300, {}, 'web"one');
    expect(q.indexOf('where svc == "web\\"one"')).toBeGreaterThan(0);
    expect(q.indexOf('where svc ==')).toBeLessThan(q.indexOf('limit 300'));
  });
});
