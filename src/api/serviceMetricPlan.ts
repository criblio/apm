import {
  promEdgeLatencyGauge, promEdgeReqErr, promOpLatencyGauge, promOpReqErr, promServiceLatencyGauge, promServiceReqErr,
} from './metricNames';

export function seconds(time: string, now: number): number {
  if (/^\d{10}$/.test(time)) return Number(time);
  if (time === 'now') return now;
  const match = /^-(\d{1,8})(s|m|h|d)$/.exec(time);
  if (!match) return NaN;
  return now - Number(match[1]) * (match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3600 : 86400);
}

// Share the same selectors as the Services and Map panels. Keep enough
// resolution for trends without overflowing the agent's inline tool results.
export function serviceMetricPlan(service: string, earliest: string, latest: string, legacy = false) {
  if (!service || service.length > 200 || /[\r\n]/.test(service)) return;
  const now = Math.floor(Date.now() / 1000);
  const start = seconds(earliest, now);
  const span = seconds(latest, now) - start;
  if (!(span > 0 && span <= 30 * 86400)) return;
  const step = Math.max(60, Math.ceil(span / 24));
  const bucket = step + 's';
  const previous = /^\d+$/.test(earliest) ? String(start - span) : '-' + (now - start + span) + 's';
  // Grid-aligned trends can overlap a boundary or omit the last bucket.
  // Read both windows at their actual endpoints with identical dimensions.
  const totals = [promOpReqErr(span + 's', service), promOpLatencyGauge(95, span + 's', service)];
  return {
    current: { earliest, latest, step, range: bucket, queries: [
      promOpReqErr(bucket, service), promOpLatencyGauge(95, bucket, service),
      promEdgeReqErr(bucket, service), promEdgeLatencyGauge(95, bucket, service),
    ] },
    totals: { earliest, latest, range: span + 's', queries: legacy ? [] : totals },
    baseline: { earliest: previous, latest: earliest, range: span + 's', queries: legacy ? [
      promServiceReqErr(span + 's', service), promServiceLatencyGauge(95, span + 's', service),
    ] : totals },
  };
}

export function metricReads(plan: NonNullable<ReturnType<typeof serviceMetricPlan>>) {
  return [plan.current, plan.totals, plan.baseline].flatMap(group =>
    group.queries.map(query => ({
      query, earliest: group.earliest, latest: group.latest,
      step: group === plan.current ? plan.current.step : undefined,
    })));
}

// Keep the whole tool argument object together. Reconstructing GET calls
// from a list of paths lost the range on dependency latency in live ARE.
// Use only the agent's documented parameters. The browser metrics transport
// also includes a datasetId, which isn't part of the agent's contract.
export function metricCalls(plan: NonNullable<ReturnType<typeof serviceMetricPlan>>) {
  function group({ earliest, latest, queries, step, range }: {
    earliest: string; latest: string; queries: string[]; step?: number; range: string;
  }) {
    const requiredRangeToken = '[' + range + ']';
    const calls = queries.map(query => {
      const params = new URLSearchParams({ searchJobSource: 'metrics', earliest, latest });
      if (step) params.set('step', String(step));
      // Keep PromQL punctuation visible to ARE. Fully escaped functions
      // led to copying avg_over_time without its required range vector.
      // Only unescape the generated range. Keep URL delimiters encoded.
      const selector = encodeURIComponent(query)
        .replace(/%5B(\d+s)%5D(?=\)\)%20by%20\([^()]*\)$)/, '[$1]');
      return { method: 'GET' as const, path: '/m/default_search/search/query?' + params + '&query=' + selector };
    });
    // An instant PromQL evaluation still needs a range vector inside
    // *_over_time. Show the exact token next to each group for ARE.
    return { earliest, latest, step, requiredRangeToken, calls };
  }
  return { current: group(plan.current), totals: group(plan.totals), baseline: group(plan.baseline) };
}
