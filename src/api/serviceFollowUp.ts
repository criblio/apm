import { getCurrentDataset } from '@criblio/app-utils/dataset';
import type { InvestigatorToolCallEntry } from '@criblio/app-utils/investigator';
import { executeToolCall, type RunSearchUi } from './agentTools';
import { metricReads, serviceMetricPlan } from './serviceMetricPlan';
import { verifyScope, type ReviewGaps } from './serverInvestigator';
import { traceEvidence, toolEntry } from './serverEvidence';
import { getMetricsRead } from './metricsRead';
import { currentQuerySignal } from './queryGeneration';
import { serviceRequestSample, traceSpans } from './queries';
import { isProbeOperation } from './telemetry';

// Explicit local recovery only. Rebuild every query from the original
// scope. Never execute stored KQL, PromQL or tools from a transcript.
export async function loadServiceFollowUp(gap: ReviewGaps, cancel: AbortSignal,
  show: (entry: InvestigatorToolCallEntry) => void) {
  const signal = AbortSignal.any([cancel, currentQuerySignal()]);
  const { service, dataset, start, end, missingMetrics, missingTrace } = gap;
  const legacy = gap.metricCount === 6;
  const plan = serviceMetricPlan(service, String(start), String(end), gap.metricVersion);
  if (!gap.canLoad || !plan) throw new Error('The original time range could not be verified.');
  await verifyScope(dataset, signal);
  let id = 0;
  async function run(name: 'run_metrics_query' | 'run_search', args: object) {
    signal.throwIfAborted();
    if (getCurrentDataset() !== dataset) throw new Error('The selected dataset changed. Reload APM.');
    const call = { id: 'follow-up-' + ++id, name, arguments: JSON.stringify(args) };
    const { ui } = await executeToolCall(call, signal);
    signal.throwIfAborted();
    if (!ui || ui.error) throw new Error('APM could not load the missing evidence. Check Search access and availability.');
    return toolEntry(call.id, name, ui);
  }
  if (missingMetrics.length && getMetricsRead()) {
    const labels = ['Requests by outcome', 'Operation p95 (ms)', 'Dependency calls', 'Dependency p95 (ms)',
      ...legacy ? [] : ['Selected requests by outcome', 'Selected average operation p95 (ms)'],
      'Previous requests by outcome', legacy ? 'Previous service p95 (ms)' : 'Previous average operation p95 (ms)'];
    for (const [i, read] of metricReads(plan).entries()) {
      if (!missingMetrics.includes(i)) continue;
      show(await run('run_metrics_query', { ...read, description: labels[i] }));
    }
  }
  if (!missingTrace) return;
  const earliest = Math.max(start, end - 900);
  const sample = await run('run_search', {
    description: 'Inbound request sample', query: serviceRequestSample(service, gap.preferredOperation),
    earliest: String(earliest), latest: String(end), limit: 5,
  });
  const rows = (sample.result?.ui as RunSearchUi).rows;
  const request = rows.find(r => typeof r.name === 'string' && !isProbeOperation(r.name) &&
    typeof r.span_id === 'string' && /^[\da-f]{16}$/i.test(r.span_id) &&
    typeof r.trace_id === 'string' && /^(?:[\da-f]{16}|[\da-f]{32})$/i.test(r.trace_id) &&
    Number(r._time) >= earliest && Number(r._time) <= end);
  if (!request) throw new Error('No representative application request was available in the final sample window.');
  const time = Math.floor(Number(request._time));
  const trace = await run('run_search', {
    description: 'Request path', query: traceSpans([String(request.trace_id)], {
      waterfallOnly: true, focus: {
        spanId: String(request.span_id),
        parentId: typeof request.parent_span_id === 'string' ? request.parent_span_id : undefined,
      },
    }),
    earliest: String(Math.max(start, time - 60)), latest: String(Math.min(end, time + 60)), limit: 25,
  });
  const ui = trace.result?.ui;
  const path = ui && traceEvidence(ui);
  if (!path || path.traceId !== request.trace_id ||
      !path.spans.some(row => row.service_name === service && row.name === request.name && row.span_id === request.span_id)) {
    throw new Error('The trace did not return the sampled request. Check the trace in Search.');
  }
  show(trace);
}
