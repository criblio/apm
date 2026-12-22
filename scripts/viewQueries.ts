import * as Q from '../src/api/queries.js';
import { assertReadOnlyKql, kqlDatasetId, kqlSpanId, kqlTraceId } from '../src/api/kqlSafety.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { getProvisioningPlan, splitLatencySchedules } from '../src/api/provisionedSearches.js';

export type Fixture = { service: string; trace: string; span: string; metric?: string };
export type Probe = { name: string; query: string; comparison: 'rows' | 'count' | 'sample' };

// CLI only. Build the real queries with the source already bound. No KQL
// from the CLI, the view definition or saved searches enters this plan.
export function viewQueries(dataset: string, events: string, fixture: Fixture) {
  if (dataset === events || kqlDatasetId(dataset) !== dataset || kqlDatasetId(events) !== events) {
    throw Error('Invalid benchmark sources.');
  }
  configureProvisioning({ dataset, eventDataset: events });
  const { service } = fixture;
  // A span-only source can still exercise parsing and field access. The
  // report must never claim a metric fixture from this placeholder.
  const metric = fixture.metric ?? 'apm.compatibility.missing';
  const trace = kqlTraceId(fixture.trace), span = kqlSpanId(fixture.span);
  const probes: Probe[] = [];
  function add(name: string, original: string, comparison: Probe['comparison'] = 'count', emitter = false) {
    const parts = emitter ? original.split(/\|\s*export\b/i) : [original];
    if (parts.length > 2 || (parts[1] !== undefined && /[|;]/.test(parts[1]))) throw Error('Unexpected export.');
    // Omit generated full-line comments and indentation from the large
    // evaluator before applying the same read-only guard as Investigator.
    const source = emitter ? parts[0].replace('dataset="' + events + '",', 'dataset="' + events + '" ,') : parts[0];
    const read = emitter ? source.replace(/^\s*\/\/.*$/gm, '').replace(/\n\s+/g, '\n').trim() : source;
    if (!read.includes('dataset="' + dataset + '"')) throw Error('Missing source for ' + name);
    const bound = comparison === 'rows' ? '| limit 1001' : '| summarize matches=count() | limit 1';
    const query = assertReadOnlyKql(read + '\n' + bound, [dataset, events]);
    probes.push({ name, query, comparison });
  }

  const independent: string[] = [];
  for (const { id, query } of getProvisioningPlan()) {
    if (!query.includes('dataset="' + dataset + '"')) { independent.push(id); continue; }
    // Counting after mv-expand can return zero for a populated latency
    // series. Compare the actual per-minute percentile rows instead.
    const comparison = /__(?:home_service_summary|home_service_time_series|svc_operations|metric_requests|metric_status_class|metric_edge_calls|metric_(?:op|req)_lat_p95)$/.test(id)
      ? 'rows' : /__attr_catalog$/.test(id) ? 'sample' : 'count';
    add(id, query, comparison, true);
  }
  for (const { id, query } of splitLatencySchedules()) add('split/' + id, query, 'count', true);
  const interactive = {
    activity: Q.previewActivity(dataset),
    waterfall: Q.reviewTraceTemplate(dataset, true).replace('{trace_id}', trace).replace('{span_id}', span),
    services: Q.services(), operations: Q.operations(service), findTraces: Q.findTraces({ service }),
    traceSpans: Q.traceSpans([trace]), requestSample: Q.serviceRequestSample(service),
    serviceSummary: Q.serviceSummary(service), timeSeries: Q.serviceTimeSeries(60, service),
    statusMix: Q.serviceStatusCodeMix(60, service), serviceOperations: Q.serviceOperations(service),
    instances: Q.serviceInstances(service), placement: Q.servicePlacement(), utilization: Q.placementUtilization(),
    allOperations: Q.allOperationsSummary(), slowest: Q.slowestTraces(service),
    podUptime: Q.podUptime(service), databases: Q.databaseDependencies(), inventory: Q.serviceInventory(),
    errorTraces: Q.recentErrorTraces(service), logs: Q.searchLogs({ service }), logServices: Q.logServices(),
    traceLogs: Q.traceLogs(trace), dependencies: Q.dependencies(), messaging: Q.messagingDependencies(),
    attributes: Q.attrValueDistribution('http.request.method', ''),
    spotlight: Q.spotlightAttrDiff('http.request.method', 'tostring(status.code) == "2"'),
    anomalies: Q.operationAnomaliesFromLookup(2, 1000, 1, 10), backfill: Q.backfillSpanCounts(60),
    serviceMetrics: Q.serviceMetricSampleRecords(service), metricNames: Q.listMetricNames(),
    metricServices: Q.metricServices(metric), metricSeries: Q.metricTimeSeries({ metric, agg: 'avg', binSeconds: 60 }),
    sample: Q.metricSampleRow(metric), latest: Q.serviceMetricLatest(service, metric),
    delta: Q.serviceMetricDelta(service, metric), serviceSeries: Q.serviceMetricTimeSeries(service, metric, 60),
    batch: Q.serviceMetricsBatch(service, [metric], 60),
  };
  for (const [name, query] of Object.entries(interactive)) {
    add('interactive/' + name, query, ['waterfall', 'services', 'operations', 'serviceSummary', 'timeSeries', 'statusMix'].includes(name)
      ? 'rows' : 'count');
  }
  return { probes, independent };
}
