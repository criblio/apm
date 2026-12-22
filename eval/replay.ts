// Standalone, bounded read. No provisioning, injections, closures or agent calls.
import { isDeepStrictEqual } from 'node:util';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { alertSnapshotFields } from '../backend/alertTransport.js';
import { compareCached } from '../backend/compareDecisions.js';
import { kqlDatasetId } from '@criblio/app-utils/kql';
import { readSettings } from '../scripts/readSettings.js';
import { applicationIdPattern } from '../src/api/applicationScope.js';
import { getEventDataset } from '../src/api/eventDataset.js';
import { DEFAULT_DATASET } from '../src/datasetDefault.js';
import { generatedDatatypePredicate, ALERT_EVENT_DATATYPE, INCIDENT_GROUPER_PRODUCER } from '../src/api/generatedEventContract.js';
import { runQuery } from '../tests/helpers/apmApp.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { maxRows, sources } from '../src/api/decisionInputs.js';
import { alertEvaluator } from '../src/api/queries.js';
import { compareDecisions } from '../backend/compare.js';
import { historyJob } from '../scripts/eventHistory.js';
import { replayMonitors } from './monitorReplay.js';
import { historyCoverage, previewQuery, replayHistory } from './alertReplay.js';

class UsageError extends Error {}

async function preview() {
  const settings = await readSettings(criblCredentialsFromEnv());
  configureProvisioning(settings);
  const query = previewQuery(alertEvaluator(), getEventDataset(), kqlDatasetId(settings.dataset || DEFAULT_DATASET));
  const start = Date.now();
  const rows = await runQuery(query, '-15m', 'now', maxRows + 1);
  // Simulated run metadata is for the alerts-only preview. Never mix this
  // with committed incidents, cache timestamps or historical decisions.
  const result = compareDecisions(rows.map(r => ({
    ...r, source_time: r._time, source_job: sources.alerts, source_run: start + '.preview',
  })), Date.now());
  if (!result.alerts) throw new UsageError('Incomplete preview: ' + result.state);
  const { alerts, differingFields } = result;
  console.log(JSON.stringify({ preview: true, start, alerts, differingFields }));
  if (!alerts.matched || alerts.different || alerts.unknown) process.exitCode = 1;
}

async function main() {
  const episode = process.argv[2] === '--episode';
  const [from, to, focus, control, ...extra] = process.argv.slice(episode ? 3 : 2);
  if (extra.length || (episode && from?.startsWith('--')) || (control !== undefined && (!episode || !applicationIdPattern.test(control)))) {
    throw new UsageError('Use --episode start end service [control-application-id] for an error-rate exercise.');
  }
  if (from === '--cached') {
    if (process.argv.length > 4 || (to !== undefined && to !== '--compare-app')) {
      throw new UsageError('Use --cached alone or with --compare-app.');
    }
    const http = await createNodeHttpClient(criblCredentialsFromEnv());
    const report = await compareCached(path => http.get(path));
    console.log(JSON.stringify({ identity: 'operator', ...report }));
    if (to === '--compare-app') {
      if (!('alerts' in report) || !report.alerts?.matched) {
        throw new UsageError('No scored operator alert decisions to compare.');
      }
      // This installed handler only reads the cache. Never print an unverified response.
      const app = await http.post('/a/apm/endpoints/compareDecisions', {}).catch(() => {
        throw new UsageError('APM could not read the comparison. Check deployment and private results access.');
      });
      if (!isDeepStrictEqual(app, report)) {
        throw new UsageError('Reports differ. Check for a new scheduled evaluation between reads, then verify ownership.');
      }
      console.log(JSON.stringify({ identity: 'app', sameReport: true, evaluatedAt: report.evaluatedAt }));
    }
    if (!('alerts' in report) || report.state !== 'compared' || !report.alerts?.matched ||
        report.alerts.different || report.incidents.different || report.correlation.different) process.exitCode = 1;
    return;
  }
  if (from === '--preview') return preview();
  const start = Date.parse(from) / 1000;
  const end = Date.parse(to) / 1000;
  if (!focus || !(start < end && end - start <= 6 * 3600 && end <= Date.now() / 1000)) {
    throw new UsageError('Expected start, end and focus service. Choose up to six completed hours.');
  }
  const settings = await readSettings(criblCredentialsFromEnv());
  if ((settings.searchCadence ?? '5m') !== '5m') throw new UsageError('This replay needs the five-minute cadence.');
  configureProvisioning(settings);
  const dataset = getEventDataset();
  if (episode) {
    if (start % 300 || end % 300) throw new UsageError('Use complete UTC five-minute buckets.');
    const http = await createNodeHttpClient(criblCredentialsFromEnv());
    const report = await replayMonitors(query => historyJob(http, query, { start, end }), dataset, focus, { start, end }, control);
    console.log(JSON.stringify(report, null, 2));
    if (report.affected.failures.length || report.isolation === 'failed') process.exitCode = 1;
    return;
  }
  const rows = await runQuery(`dataset="${dataset}"
    | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where isnull(is_canary) or tostring(is_canary) != "true"
    | where (record_kind == "evaluation" and producer == "criblapm__home_alerts")
         or (record_kind == "incident" and producer == "${INCIDENT_GROUPER_PRODUCER}" and event_type == "attached")
    | project _time, ${alertSnapshotFields.join(', ')}, services, incident_id, alert_event_id, author
    | limit 2001`, String(start), String(end), 2001);
  if (rows.length >= 2001) throw new UsageError('Result capped. Shorten the window.');
  const report = replayHistory(rows, settings.lowVolumeMode === true, focus);
  const cycles = historyCoverage(rows, start, end, focus);
  console.log(JSON.stringify({ start, end, lowVolume: settings.lowVolumeMode === true, cycles, ...report }, null, 2));
  const { skipped, different, matched, focusSteps, fires, singleLink } = report;
  if (cycles.focused !== cycles.expected || !matched || !focusSteps || different || skipped.invalid || skipped.gaps || skipped.insufficient ||
      skipped.latency || singleLink !== fires) process.exitCode = 1;
}

main().catch(error => {
  // Transport errors can include the full URL and query.
  console.error(error instanceof UsageError ? error.message : 'Replay could not read the requested history.');
  process.exitCode = 1;
});
