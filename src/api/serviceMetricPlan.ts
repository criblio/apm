import { activeId } from './applicationScope';
import { metricInScope } from './eventDataset';
import {
  promEdgeLatencyGauge, promEdgeReqErr, promOpLatencyGauge, promOpReqErr, promServiceLatencyGauge, promServiceReqErr,
} from './metricNames';
import type { MetricsQueryUi } from '@criblio/app-utils/agent-tools';

export function seconds(time: string, now: number): number {
  if (/^\d{10}$/.test(time)) return Number(time);
  if (time === 'now') return now;
  const match = /^-(\d{1,8})(s|m|h|d)$/.exec(time);
  if (!match) return NaN;
  return now - Number(match[1]) * (match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3600 : 86400);
}

export type MetricPlanVersion = 'sixReads' | 'eightReads' | 'completeMinutes';
export const metricWindowGuide = 'Keep offset 1m on all supplied selectors. Compare minute rollups by end time. Bounds between minutes round down, so report approximate counts and use spans for exact timing.';

function selectors(bucket: string, service: string, completeMinutes: boolean) {
  return [
    promOpReqErr(bucket, service, completeMinutes), promOpLatencyGauge(95, bucket, service, completeMinutes),
    promEdgeReqErr(bucket, service, completeMinutes), promEdgeLatencyGauge(95, bucket, service, completeMinutes),
  ];
}

// Share the same selectors as the Services and Map panels. Keep enough
// resolution for trends without overflowing the agent's inline tool results.
export function serviceMetricPlan(service: string, earliest: string, latest: string,
  version: MetricPlanVersion = 'completeMinutes') {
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
  const complete = version === 'completeMinutes';
  const legacy = version === 'sixReads';
  const totals = selectors(span + 's', service, complete).slice(0, 2);
  return {
    version,
    current: { earliest, latest, step, range: bucket, queries: selectors(bucket, service, complete) },
    totals: { earliest, latest, range: span + 's', queries: legacy ? [] : totals },
    baseline: { earliest: previous, latest: earliest, range: span + 's', queries: legacy ? [
      promServiceReqErr(span + 's', service), promServiceLatencyGauge(95, span + 's', service),
    ] : totals },
  };
}

// Additional applications use only selectors we can reconstruct byte for
// byte from the same builders as Services. Never accept a bare selector,
// a joined expression or a series from another registration.
export function scopedMetricQuery(query: unknown) {
  if (typeof query !== 'string') return false;
  if (!activeId) {
    // A bare label selector could include every registration. Require an
    // explicit series and check each operand, including a previous primary.
    const selectors = query.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    if (/\b__name__\b|(?:^|[^\w])\{/.test(selectors)) return false;
    return (selectors.match(/\bcriblapm_\w+/g) ?? []).every(metricInScope);
  }
  const label = /\{(?:svc|parent)=("(?:[^"\\]|\\.)*")/.exec(query)?.[1];
  const bucket = /\[(\d{1,7}s)\](?: offset 1m)?\)\) by \([^()]*\)$/.exec(query)?.[1];
  if (!label || !bucket) return false;
  let service: string;
  try { service = JSON.parse(label); } catch { return false; }
  return [...selectors(bucket, service, true), ...selectors(bucket, service, false),
    promServiceReqErr(bucket, service), promServiceLatencyGauge(95, bucket, service)].includes(query);
}

export function metricReads(plan: NonNullable<ReturnType<typeof serviceMetricPlan>>) {
  return [plan.current, plan.totals, plan.baseline].flatMap(group =>
    group.queries.map(query => ({
      query, earliest: group.earliest, latest: group.latest,
      step: group === plan.current ? plan.current.step : undefined,
    })));
}

// Copilot receives individual outcome rows. A missing failure series in
// an otherwise complete count is easy to mistake for missing coverage.
// Summarize only a canonical, unfiltered instant read over the exact
// window. Never infer a zero from an absent operation or a trend bucket.
export function operationTotals(ui: MetricsQueryUi) {
  const { query, earliest, latest, rows } = ui;
  if (ui.step != null || ui.error || !rows?.length || rows.length > 50 || query.length > 1500) return;
  const label = /\{svc=("(?:[^"\\]|\\.)*")/.exec(query)?.[1];
  if (!label) return;
  let service: string;
  try { service = JSON.parse(label); } catch { return; }
  if (serviceMetricPlan(service, earliest, latest)?.totals.queries[0] !== query) return;
  const groups = new Map<string, { ok?: number; error?: number }>();
  for (const { operation, outcome, _value } of rows) {
    if (typeof operation !== 'string' || !operation.trim() || operation.length > 200 ||
        (outcome !== 'ok' && outcome !== 'error') || typeof _value !== 'number' ||
        !Number.isSafeInteger(_value) || _value < 0) return;
    const group = groups.get(operation) ?? {};
    if (group[outcome] !== undefined) return;
    group[outcome] = _value;
    groups.set(operation, group);
  }
  const observations = [];
  for (const [operation, group] of groups) {
    const failures = group.error ?? 0;
    const requests = (group.ok ?? 0) + failures;
    if (!requests || !Number.isSafeInteger(requests)) return;
    observations.push({ operation, failures, requests, failurePercent: 100 * failures / requests });
  }
  const result = JSON.stringify({ earliest, latest, observations });
  if (result.length <= 2400) return result;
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
        .replace(/%5B(\d+s)%5D(?=(?:%20offset%201m)?\)\)%20by%20\([^()]*\)$)/, '[$1]');
      return { method: 'GET' as const, path: '/m/default_search/search/query?' + params + '&query=' + selector };
    });
    // An instant PromQL evaluation still needs a range vector inside
    // *_over_time. Show the exact token next to each group for ARE.
    return { earliest, latest, step, requiredRangeToken, calls };
  }
  return { version: plan.version, current: group(plan.current), totals: group(plan.totals), baseline: group(plan.baseline) };
}
