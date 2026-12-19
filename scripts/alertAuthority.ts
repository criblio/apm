import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient, isSameAsPlan, savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { changeTiming, timingChanges, TimingError } from './earlyAlerts.js';
import { alertView, desiredPolicy, verifyPublication } from '../src/api/alertAuthority.js';
import { getHandoffPlan, ownership, type SearchRow } from '../src/api/handoffPlan.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { checkBindings } from '../src/api/searchHandoff.js';
import { maxRows, sources } from '../src/api/decisionInputs.js';
import { planOnly } from '../src/api/provisioner.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { readSettings } from './readSettings.js';
import { version } from '../package.json';
import { runQuery } from '../tests/helpers/apmApp.js';

class HandoffError extends Error {}

const [action, id, ...extra] = process.argv.slice(2);
if (id !== sources.alerts || extra.length || !['--preview', '--verify', '--enable-backend', '--restore-search', '--align-publication', '--restore-jitter', '--early', '--standard'].includes(action)) {
  console.error('Specify --preview, --verify, --enable-backend, --restore-search, --align-publication, --restore-jitter, --early or --standard and ' + sources.alerts);
  process.exit(1);
}
const credentials = criblCredentialsFromEnv();
const http = await createNodeHttpClient(credentials);
const restore = action === '--restore-search';
const detection = action === '--early' || action === '--standard';
const timing = detection || action === '--align-publication' || action === '--restore-jitter';

async function installation() {
  const app = await http.get('/apps/apm') as { items: {version: string}[] };
  const status = await http.get('/apps/apm/backend/status') as { items: {state: string; installationId: string}[] };
  if (app.items?.length !== 1 || (action !== '--verify' && app.items[0].version !== version) || status.items?.length !== 1 ||
      status.items[0].state !== 'succeeded' || !status.items[0].installationId) throw new HandoffError('Check deployed version and backend readiness.');
  return status.items[0].installationId;
}

async function main() {
  const installationId = await installation();
  configureProvisioning(await readSettings(credentials));
  const { backend, actions, current, plan } = await planOnly(http);
  if (actions.some(a => a.kind !== 'noop')) throw new HandoffError('Review provisioning drift before switching.');
  const policy = desiredPolicy();
  const legacy = getHandoffPlan().find(row => row.id === id)!;
  const view = backend ? plan.find(s => s.id === id)! : alertView(policy);
  if (restore && backend && view.name !== alertView(policy).name) throw new HandoffError('Restore standard timing first.');
  const path = savedSearchesPath(id);
  async function verify(expectBackend: boolean) {
    const definition = expectBackend ? view : legacy;
    const page = await http.get(path) as { count: number; items: SearchRow[] };
    const row = page.items?.[0];
    if (page.count !== 1 || page.items.length !== 1 || row.id !== id || !isSameAsPlan(definition, row) ||
        ownership(definition, row, installationId) !== 'owned') throw new HandoffError('Definition or native ownership changed.');
    return row;
  }
  await verify(backend);
  console.log('Current authority', backend ? 'backend' : 'Search', policy.cadence);
  if (timing && (!backend || policy.cadence !== '5m')) throw new HandoffError('Require the five-minute backend publication.');
  if (action === '--verify' || (timing && action !== '--standard')) {
    const interval = parseInt(policy.cadence, 10) * 60_000;
    const bucket = Math.floor(Date.now() / interval) * interval;
    const last = (await recentScheduledJobs(http)).find(job => job.id.startsWith(id + '.'));
    if (!last || last.timeCreated < bucket || last.status !== 'completed' ||
        last.query !== (backend ? view : legacy).query || last.appOwner?.installationId !== installationId) {
      throw new HandoffError('Current alert publication is missing or late.');
    }
    const result = await http.get('/m/default_search/search/jobs/' + encodeURIComponent(last.id) +
      '/results?offset=0&limit=' + (maxRows + 1));
    const [header, ...published] = typeof result === 'string' ? result.trim().split('\n').map(line => JSON.parse(line)) : [result];
    if (header.totalEventCount !== published.length || header.persistedEventCount !== published.length) {
      throw new HandoffError('Truncated alert publication.');
    }
    const durable = await runQuery(view.query + ' | limit ' + (maxRows + 1), view.earliest, 'now', maxRows + 1);
    verifyPublication(published, durable, bucket / 1000);
    console.log('Verified scheduled and durable snapshots', published.length);
    if (!timing) return;
  }
  if ((!restore && !timing) || action === '--early') {
    const report = await http.post('/a/apm/endpoints/evaluateAlerts', { action: 'preview' }) as {
      earlySupported?: boolean; state: string; snapshots: number; services: number; operations: number; unknown: number;
    };
    if (report?.state !== 'preview' || !(report.services > 0 && report.snapshots >= report.services) ||
        report.unknown !== 0 || (action === '--early' && !report.earlySupported)) throw new HandoffError('Backend preview incomplete. Keep current writer.');
    console.log('Preview verified', { services: report.services, operations: report.operations, snapshots: report.snapshots });
  }
  if (!timing && (action === '--preview' || backend === !restore)) return;
  await checkBindings(http, id);
  const runs = (await recentScheduledJobs(http)).filter(job => job.id.startsWith(id + '.'));
  const last = runs[0];
  const interval = parseInt(policy.cadence, 10) * 60_000;
  const bucket = Math.floor(Date.now() / interval) * interval;
  if (!last || last.timeCreated < bucket || last.appOwner?.installationId !== installationId ||
      last.query !== (backend ? view : legacy).query || !last.isPrivate ||
      !['completed', ...(restore ? ['failed', 'canceled'] : [])].includes(last.status) ||
      runs.some(run => !['completed', 'failed', 'canceled'].includes(run.status))) {
    throw new HandoffError('Wait for the current schedule to settle and verify its owner.');
  }
  const original = await verify(backend);
  if (await installation() !== installationId || Date.now() < bucket + 150_000 || Date.now() >= bucket + interval - 30_000) {
    throw new HandoffError('Use the quiet interval after minute 2:30 and before the final 30 seconds of this cycle.');
  }
  // The Leader expects a complete replacement. Retain the native owner and
  // all inventory fields. An ambiguous PATCH must be read back, never replayed.
  if (detection) {
    const changes = timingChanges(plan, current, policy, installationId, action === '--early');
    await changeTiming(http, changes, installationId, bucket);
    const after = await planOnly(http);
    if (!after.backend || after.actions.some(a => a.kind !== 'noop')) throw new HandoffError('Check the timing change.');
    console.log('Verified new timing. Check the next two publications.');
    return;
  }
  if (timing) {
    const schedule = original.schedule as Record<string, unknown>;
    const jitter = action === '--align-publication' ? 0 : undefined;
    if (schedule.jitterPercent === jitter) return;
    if (schedule.jitterPercent !== undefined && schedule.jitterPercent !== 0) {
      throw new HandoffError('Preserve the custom jitter setting.');
    }
    const adjusted = { ...schedule, jitterPercent: jitter };
    console.log('Adjusting only', id, 'publication jitter to', jitter ?? 'workspace default');
    await http.patch(path, { ...original, schedule: adjusted });
    const updated = await verify(true);
    if ((updated.schedule as Record<string, unknown>).jitterPercent !== jitter) throw new HandoffError('Check publication jitter.');
    console.log('Verified definition, ownership and jitter. Check the next publication.');
    return;
  }
  const next = restore ? legacy : view;
  console.log('Replacing', id, 'with', next.name);
  await http.patch(path, { ...original, ...savedSearchBody(next) });
  await verify(!backend);
  console.log('Definition and ownership verified. Check the next scheduled result and durable event IDs.');
}
main().catch(error => {
  console.error('Alert handoff stopped. Verify the current definition before retrying.',
    error instanceof HandoffError || error instanceof TimingError ? error.message : 'Check access and Search history.');
  process.exitCode = 1;
});
