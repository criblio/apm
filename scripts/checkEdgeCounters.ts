import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { runMetricsQuery } from '@criblio/app-utils/metrics';
import { createNodeHttpClient, createNodeMetricsTransport } from '@criblio/app-utils/provisioner';
import { readSettings } from './readSettings.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { metricExport } from '../src/api/scheduledResults.js';
import { metricEdgeCallsExport } from '../src/api/queries.js';
import { METRIC_EDGE_CALLS_TOTAL } from '../src/api/metricNames.js';
import { compareEdges, edgeReferenceQuery } from './edgeComparison.js';
import { historyJob } from './eventHistory.js';

async function main() {
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  configureProvisioning(await readSettings(credentials));
  const jobs = await recentScheduledJobs(http);
  const job = jobs.find(j => j.id.startsWith('criblapm__metric_edge_calls.') && j.status === 'completed');
  if (!job || job.query !== metricEdgeCallsExport()) throw Error('No current export.');
  const start = Number(job.earliestEpoch) / 1000, end = Number(job.latestEpoch) / 1000;
  if (![start, end].every(n => Number.isSafeInteger(n) && n % 60 === 0) || start >= end ||
      end - start > 600 || end * 1000 > Date.now() || Date.now() - end * 1000 > 1_800_000) {
    throw Error('Old or unbounded interval.');
  }
  const stats = await metricExport(http, job.id);
  const raw = await historyJob(http, edgeReferenceQuery(), { start, end });
  const metrics = await runMetricsQuery('sum(sum_over_time(' + METRIC_EDGE_CALLS_TOTAL + '[1m])) by (parent,child,outcome)',
    { earliest: start, latest: end, step: 60, transport: createNodeMetricsTransport(credentials) });
  const result = compareEdges(raw, metrics, start, end);
  console.log(JSON.stringify({ start, end, stats, ...result }));
  if (stats.dropped || stats.out !== result.sourceRows || result.mismatches) {
    console.error('Edge counts differ. Check ingestion lag, missing exports and duplicate points before acting.');
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error('Edge coverage unverified. Check the installed definition, recent completed jobs and Metrics access.');
  process.exitCode = 1;
});
