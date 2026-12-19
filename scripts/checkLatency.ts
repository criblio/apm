import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { runMetricsQuery } from '@criblio/app-utils/metrics';
import { createNodeHttpClient, createNodeMetricsTransport } from '@criblio/app-utils/provisioner';
import { readSettings } from './readSettings.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { metricExport } from '../src/api/scheduledResults.js';
import { metricLatencyPercentileExport } from '../src/api/queries.js';
import { LATENCY_QUANTILES, METRIC_OP_LATENCY_MS, METRIC_REQUEST_LATENCY_MS } from '../src/api/metricNames.js';
import { latencyQuerySince, firstLatencyMinute } from '../src/api/latencySchedules.js';
import { historyJob } from './eventHistory.js';
import { compareLatency } from './latencyComparison.js';

async function main() {
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  configureProvisioning(await readSettings(credentials));
  const jobs = await recentScheduledJobs(http);
  const transport = createNodeMetricsTransport(credentials);
  for (const byOperation of [false, true]) {
    const name = byOperation ? METRIC_OP_LATENCY_MS : METRIC_REQUEST_LATENCY_MS;
    const id = byOperation ? 'criblapm__metric_op_lat_p95' : 'criblapm__metric_req_lat_p95';
    const job = jobs.find(j => j.id.startsWith(id + '.'));
    const expected = latencyQuerySince(metricLatencyPercentileExport('all', { byOperation }), firstLatencyMinute(job?.query));
    if (job?.status !== 'completed' || job.query !== expected) {
      throw Error('Wait for the grouped export.');
    }
    const start = Number(job.earliestEpoch) / 1000, end = Number(job.latestEpoch) / 1000;
    if (![start, end].every(n => Number.isSafeInteger(n) && n % 60 === 0) || start >= end ||
        end - start > 600 || end * 1000 > Date.now() || Date.now() - end * 1000 > 1_800_000) throw Error('Invalid interval.');
    const stats = await metricExport(http, job.id);
    const raw = [];
    for (const { q } of LATENCY_QUANTILES) {
      const [query, destination] = metricLatencyPercentileExport(q, { byOperation }).split('| export to metrics');
      if (!destination || /\|\s*(export|send)\b/i.test(query)) throw Error('Unexpected reference query.');
      const rows = await historyJob(http, query + '| limit 5000', { start, end });
      if (!rows.length || rows.length >= 5000) throw Error('Empty or truncated reference.');
      raw.push(...rows);
    }
    const options = { earliest: start, latest: end, step: 60, transport };
    const means = await runMetricsQuery('avg_over_time(' + name + '[1m])', options);
    const counts = await runMetricsQuery('count_over_time(' + name + '[1m])', options);
    const check = compareLatency(raw, means, counts, start, end, byOperation);
    console.log(JSON.stringify({ id, start, end, ...stats, ...check }));
    if (stats.dropped || stats.out !== check.expected || check.mismatches) {
      console.error('Check late arrivals, dropped labels, duplicate samples and export statistics.');
      process.exitCode = 1;
    }
  }
}

main().catch(() => {
  console.error('Latency verification incomplete. Check the latest grouped runs, raw and Metrics access, and result size.');
  process.exitCode = 1;
});
