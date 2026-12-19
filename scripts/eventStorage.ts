/** Operator-only storage migration. Only --switch can change routing. */
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient, isSameAsPlan } from '@criblio/app-utils/provisioner';
import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { DEFAULT_EVENT_DATASET } from '../src/api/eventDataset.js';
import { inspectEventStorage, prepareEventDataset } from '../src/api/eventStorage.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { installedGroups } from '../src/api/scheduleOptions.js';
import { legacySeries, planForInventory, planOnly } from '../src/api/provisioner.js';
import { getProvisioningPlan } from '../src/api/provisionedSearches.js';
import { desiredPolicy } from '../src/api/alertAuthority.js';
import { sources } from '../src/api/decisionInputs.js';
import { kqlDatasetId } from '../src/api/kqlSafety.js';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { bindEventStorage, readSettings, restoreEventStorage } from './readSettings.js';
import { activeInstallation, applyRouting, prepareRouting, reviewedHistory, settledWindow } from './eventRouting.js';
import { MigrationError, checkEventAccess, checkStagedEvents, checkStagedIds, checkWindow, historyBatches, transferWindow, verifyStagedMembership } from './eventHistory.js';

const [action, source, target, ...args] = process.argv.slice(2);
const switching = action === '--switch';
const archived = action === '--backfill-retries' || action === '--audit-retries';
const batch = archived || action === '--backfill' || action === '--audit-history';
const range = batch || action === '--compare' || action === '--copy';
if ((!range && !switching && !['--review', '--prepare', '--canary', '--verify-state', '--preview-switch'].includes(action)) || !source ||
    target !== DEFAULT_EVENT_DATASET || source === target || args.length !== (range ? 2 : switching ? 1 : 0) ||
    (range && !args.every(value => /^\d{10}$/.test(value)))) {
  console.error('Usage: npm run provision:events -- (--review|--prepare|--canary|--compare|--copy|--audit-history|--backfill|--audit-retries|--backfill-retries|--verify-state|--preview-switch|--switch) SOURCE apm_events [START_SEC END_SEC | RECEIPTS.json]');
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
  const candidate = planForInventory(getProvisioningPlan(), installed.current.some(row => row.id === legacySeries),
    installed.backend ? desiredPolicy() : undefined, installedGroups(installed.current));
  const changed = candidate.filter(row => {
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
    if (range && !batch) checkWindow(window, current.retentionDays);
  }
  await verifyDestination();
  if (action === '--preview-switch' || switching) {
    if (!installed.backend || initial.eventDataset !== undefined || desiredPolicy().cadence !== '5m') {
      throw new MigrationError('Require the original five-minute backend policy before switching.');
    }
    if (switching) {
      const receipts = JSON.parse(await readFile(args[0], 'utf8'));
      const { minimum, repeats } = reviewedHistory(receipts, source, plan.retentionDays, Math.floor(Date.now() / 1000));
      console.log('Verified distinct staged event IDs', await checkStagedIds(http, minimum, plan.retentionDays, repeats));
    }
    if (!switching) {
      const changes = await prepareRouting(http, await activeInstallation(http), installed.plan, candidate);
      console.log('Verified installation, routing, schedules, owners and notification bindings', changes.length);
      return;
    }
  }
  if (action === '--verify-state' || switching) {
    const status = await http.get('/apps/apm/backend/status') as {
      items: { state: string; installationId: string }[];
    };
    const fold = installed.plan.find(row => row.id === sources.members);
    if (!fold || status?.items?.length !== 1 || status.items[0].state !== 'succeeded') {
      throw new MigrationError('Check backend readiness and the scheduled incident fold.');
    }
    const end = Math.floor(Date.now() / 1000);
    const recent = await transferWindow(http, source, { start: end - (switching ? 3600 : 900), end });
    if (recent.missing || !recent.source) {
      throw new MigrationError('Recent events are missing or incomplete. Keep the original writer.');
    }
    configureProvisioning({ ...initial, eventDataset: target });
    const state = await verifyStagedMembership(http, status.items[0].installationId, fold.query);
    await verifyDestination();
    console.log('Matched recent events and rebuilt incident state', { events: recent.source, ...state });
    if (switching) {
      const changes = await prepareRouting(http, status.items[0].installationId, installed.plan, candidate);
      const deadline = await settledWindow(http, changes, status.items[0].installationId);
      if (Math.floor(Date.now() / 300_000) !== Math.floor(end / 300)) {
        throw new MigrationError('Verification crossed an alert cycle. Refresh the tail.');
      }
      const bound = { ...initial, eventDataset: target };
      await applyRouting(http, changes, {
        bind: () => bindEventStorage(credentials, initial, target),
        restore: () => restoreEventStorage(credentials, initial, target),
        async verify() {
          const saved = await readSettings(credentials);
          if (!isDeepStrictEqual(saved, bound)) throw new MigrationError('Changed settings.');
          configureProvisioning(saved);
          const after = await planOnly(http);
          if (!after.backend || after.actions.some(a => a.kind !== 'noop') ||
              await activeInstallation(http) !== status.items[0].installationId) {
            throw new MigrationError('Check the active backend and search inventory.');
          }
        },
      }, deadline);
      console.log('Verified the six changes and settings/app. Check consecutive scheduled publications.');
      return;
    }
  }
  if (action === '--canary') console.log('Verified marked events', await checkStagedEvents(http, source));
  if (batch) {
    const seen = new Set<string>();
    for (const part of historyBatches(window, plan.retentionDays)) {
      const guard = async () => {
        await verifyDestination();
        checkWindow({ start: part.start, end: part.start + 1 }, plan.retentionDays);
      };
      console.log('Checking', part.start, part.end);
      const previous = seen.size;
      const result = await transferWindow(http, source, part,
        action === '--backfill' || action === '--backfill-retries' ? guard : undefined, seen, archived);
      const repeats = result.source - (seen.size - previous);
      console.log('Compared', part.start, part.end, result.source, 'missing', result.missing, 'cumulative', seen.size);
      if (result.missing) throw new MigrationError('Incomplete history range.');
      console.log(JSON.stringify({ source, target, ...part, events: result.source, missing: result.missing, repeats }));
    }
  } else if (range) {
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
