/** Operator-only storage preparation. This command cannot change routing. */
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient, isSameAsPlan } from '@criblio/app-utils/provisioner';
import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { DEFAULT_EVENT_DATASET } from '../src/api/eventDataset.js';
import { inspectEventStorage, prepareEventDataset } from '../src/api/eventStorage.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { planOnly } from '../src/api/provisioner.js';
import { getProvisioningPlan } from '../src/api/provisionedSearches.js';
import { alertView, desiredPolicy } from '../src/api/alertAuthority.js';
import { sources } from '../src/api/decisionInputs.js';
import { kqlDatasetId } from '../src/api/kqlSafety.js';
import { readSettings } from './readSettings.js';
import { MigrationError, checkEventAccess, checkStagedEvents, checkWindow, transferWindow, verifyStagedMembership } from './eventHistory.js';

const [action, source, target, ...args] = process.argv.slice(2);
const range = action === '--compare' || action === '--copy';
if ((!range && !['--review', '--prepare', '--canary', '--verify-state'].includes(action)) || !source ||
    target !== DEFAULT_EVENT_DATASET || source === target || args.length !== (range ? 2 : 0) ||
    !args.every(value => /^\d{10}$/.test(value))) {
  console.error('Usage: npm run provision:events -- (--review|--prepare|--canary|--compare|--copy|--verify-state) SOURCE apm_events [START_SEC END_SEC]');
  process.exit(1);
}

async function main() {
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  const window = { start: Number(args[0]), end: Number(args[1]) };
  const initial = await readSettings(credentials);
  const previous = initial.eventDataset ?? initial.dataset ?? 'otel';
  if (source !== kqlDatasetId(previous) || initial.dataset === target) {
    throw new MigrationError('Confirm the source is the current event dataset and the destination is separate.');
  }
  async function review() {
    const settings = await readSettings(credentials);
    if (JSON.stringify(settings) !== JSON.stringify(initial)) throw new MigrationError('Settings changed.');
    configureProvisioning(settings);
    const installed = await planOnly(http);
    if (installed.actions.some(row => row.kind !== 'noop') || !installed.current.length) {
      throw new MigrationError('Resolve existing provisioning drift before staging a migration.');
    }
    const plan = await inspectEventStorage(http, source);
    if (plan.id !== target) throw new MigrationError('Wrong destination.');
    return { installed, plan };
  }

  const { installed, plan } = await review();
  configureProvisioning({ ...initial, eventDataset: target });
  const changed = getProvisioningPlan().map(row => installed.backend && row.id === sources.alerts
    ? alertView(desiredPolicy()) : row).filter(row => {
      const current = installed.current.find(s => s.id === row.id);
      return !current || !isSameAsPlan(row, current);
    }).map(row => row.id);
  console.log({ source, target, retentionDays: plan.retentionDays, action: plan.action,
    backend: installed.backend, affectedAfterMigration: changed });
  if (action === '--prepare') {
    await prepareEventDataset(http, source, plan);
    console.log('Verified the destination. Settings and searches are unchanged.');
    return;
  }
  if (plan.action === 'create') {
    if (action !== '--review') throw new MigrationError('Prepare the destination before comparing history.');
    return;
  }

  async function verifyDestination() {
    const current = (await review()).plan;
    if (current.action !== 'reuse' || current.engine !== plan.engine || current.provider !== plan.provider ||
        current.retentionDays !== plan.retentionDays) throw new MigrationError('Event storage changed.');
    await checkEventAccess(http, source);
    const page = await http.get(datasetPath(target)) as {
      items: { id: string; expectedRelativeTimeRange?: { earliest?: string; latest?: string } }[];
    };
    const row = page.items[0];
    if (page.items.length !== 1 || row.id !== target ||
        row.expectedRelativeTimeRange?.earliest !== '-' + current.retentionDays + 'd' ||
        row.expectedRelativeTimeRange.latest !== '1d') throw new MigrationError('Review the timestamp acceptance window.');
    if (range) checkWindow(window, current.retentionDays);
  }
  await verifyDestination();
  if (action === '--verify-state') {
    const status = await http.get('/apps/apm/backend/status') as {
      items: { state: string; installationId: string }[];
    };
    const fold = installed.plan.find(row => row.id === sources.members);
    if (!fold || status?.items?.length !== 1 || status.items[0].state !== 'succeeded') {
      throw new MigrationError('Check backend readiness and the scheduled incident fold.');
    }
    const end = Math.floor(Date.now() / 1000);
    const recent = await transferWindow(http, source, { start: end - 900, end });
    if (recent.missing || !recent.source) {
      throw new MigrationError('Latest 15 minutes are missing or incomplete. Keep the original writer.');
    }
    configureProvisioning({ ...initial, eventDataset: target });
    const state = await verifyStagedMembership(http, status.items[0].installationId, fold.query);
    await verifyDestination();
    console.log('Matched recent events and rebuilt incident state', { events: recent.source, ...state });
  }
  if (action === '--canary') console.log('Verified marked events', await checkStagedEvents(http, source));
  if (range) {
    const report = await transferWindow(http, source, window, action === '--copy' ? verifyDestination : undefined);
    console.log({ ...window, ...report });
  }
  console.log('Routing and original history are unchanged.');
}

main().catch(err => {
  // Tool errors may include telemetry, request bodies or credentials.
  console.error('Stopped.', err instanceof MigrationError ? err.message :
    'Check access, retention, drift and private job status before retrying.',
    err?.jobId && /^[0-9]+\.[a-zA-Z0-9_-]+$/.test(err.jobId) ? err.jobId : '');
  process.exitCode = 1;
});
