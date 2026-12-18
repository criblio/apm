#!/usr/bin/env tsx
/**
 * Reconcile scheduled searches against the provisioning plan.
 *
 * Wires the framework's reconcile() / planOnly() to a Node fetch
 * + Bearer token via createNodeHttpClient. Used by `npm run deploy`
 * after pack install, and runnable standalone.
 *
 * Usage:
 *   npx tsx scripts/provision.ts          # reconcile (create/update/delete)
 *   npx tsx scripts/provision.ts --dry    # show plan without applying
 *
 * APM_ALLOW_OFFLINE_DATAGEN=true temporarily waives only the
 * telemetry-dependent post-reconcile checks. The event contract remains
 * mandatory, and the waiver expires in code.
 */
import { criblCredentialsFromEnv, loadTestEnv } from '@criblio/app-tooling/playwright';
import { parseArgs } from 'node:util';
import { bindEventStorage, firstInstallSettings, readSettings } from './readSettings.js';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createNodeHttpClient,
  type HttpClient,
  type PlanAction,
} from '@criblio/app-utils/provisioner';
import { ProvisionPlanError } from '@criblio/app-utils/provision-guard';
import { inspectLegacyAlert } from '../src/api/legacyAlert.js';
import { reconcile, planOnly, verifySavedSearches } from '../src/api/provisioner.js';
import { runCanary, EVENT_CONTRACT_PROBE_NAME } from '../src/api/postReconcileCanary.js';
import {
  apply as applyDatasetProvisioning,
  getStatus as getDatasetStatus,
} from '../src/api/datasetProvisioner.js';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { eventDatasetStore, getEventDataset } from '../src/api/eventDataset.js';
import { inspectEventStorage, provisionEventStorage } from '../src/api/eventStorage.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { getMetricsEmit } from '../src/api/metricsEmit.js';
import { getMetricEmitters } from '../src/api/provisionedSearches.js';
import { runMetricsBackfill } from '../src/api/metricsBackfill.js';
import { makeNodeBackfillDeps } from './metricsBackfillDeps.js';
import type { OAuthConfig } from '@criblio/app-utils/auth';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const OFFLINE_DATAGEN_WAIVER_EXPIRES = Date.parse('2026-08-31T23:59:59Z');

function actionLabel(a: PlanAction): string {
  if (a.kind === 'create') return `  + create ${a.want.id}`;
  if (a.kind === 'update') return `  ~ update ${a.want.id}`;
  if (a.kind === 'delete') return `  - delete ${a.current.id}`;
  if (a.kind === 'noop') return `  · noop   ${a.want.id}`;
  return `  · noop`;
}

async function main(): Promise<void> {
  loadTestEnv(resolve(REPO_ROOT, '.env'));
  const credentials = criblCredentialsFromEnv();
  const { values: { dry: dryRun, 'first-install': firstInstall, telemetry: requested } } = parseArgs({
    options: {
      dry: { type: 'boolean', default: false },
      'first-install': { type: 'boolean', default: false },
      telemetry: { type: 'string' },
    },
  });
  const http = await createNodeHttpClient(credentials);

  const saved = await readSettings(credentials);
  const settings = firstInstallSettings(saved, firstInstall, requested);
  configureProvisioning(settings);
  const telemetry = getCurrentDataset();
  const initial = await planOnly(http);
  const configured = eventDatasetStore.get();
  if (firstInstall && initial.current.length) {
    throw Error('Existing searches found. First install cannot replace their event history.');
  }
  if (configured) {
    await inspectEventStorage(http, telemetry, configured);
  } else if (!initial.current.length) {
    if (!firstInstall && !dryRun && Object.keys(settings).length) {
      throw Error('APM settings exist without scheduled searches. Review storage in Settings or use --first-install for a new installation.');
    }
    const storage = await inspectEventStorage(http, telemetry);
    console.log('First install:', storage.action, storage.id, 'on the metrics engine and bind settings/app.');
    if (storage.action === 'reuse' && !firstInstall && !dryRun) {
      throw Error('Review the existing APM dataset. Use --first-install to explicitly reuse it.');
    }
    if (!dryRun) {
      const id = await provisionEventStorage(http, telemetry, storage);
      await bindEventStorage(credentials, saved, id, requested);
    }
    configureProvisioning({ ...settings, eventDataset: storage.id });
  }
  console.log('Telemetry:', telemetry, 'APM events:', getEventDataset());

  // P0.1 tripwire: the framework's plan guard runs inside planOnly() and
  // reconcile() and throws ProvisionPlanError before anything is written
  // (reported by the catch at the bottom). The June 2026 outage chain
  // (dataset="" in 17 searches, unjoinable lookup CSVs) shipped through a
  // reconcile that reported success.

  if (dryRun) {
    const { actions } = await planOnly(http);
    if (await inspectLegacyAlert(http, actions)) console.log('Would detach the legacy investigation notification.');
    console.log('▶ Provision guard: plan OK');
    if (actions.length === 0) {
      console.log('▶ Provision: nothing to do (all searches up to date)');
    } else {
      console.log(`▶ Provision dry-run: ${actions.length} action(s)`);
      for (const a of actions) console.log(actionLabel(a));
    }
    // Dataset acceleration dry-run
    const status = await getDatasetStatus(http);
    console.log('▶ Dataset acceleration:');
    if (status.kind !== 'managed') {
      console.log(`   ${status.detail}`);
      return;
    }
    console.log(`   ruleset: ${status.ruleset.ok ? 'configured' : 'NOT configured'}`);
    console.log(
      `   acceleratedFields: ${status.acceleratedFields.ok ? 'all present' : `missing ${status.acceleratedFields.missing.join(', ')}`}`,
    );
    return;
  }

  const { actions, results } = await reconcile(http);
  console.log('▶ Provision guard: plan OK');
  if (actions.length === 0) {
    console.log('▶ Provision: nothing to do (all searches up to date)');
  } else {
    console.log(`▶ Provision: ${actions.length} action(s)`);
    for (let i = 0; i < actions.length; i++) {
      const r = results[i];
      const ok = r.ok ? '✓' : '✗';
      console.log(`${ok}${actionLabel(actions[i])}`);
      if (!r.ok) console.log(`    error: ${r.error}`);
    }
    const failed = results.filter((r) => !r.ok).length;
    if (failed > 0) {
      console.error(`▶ Provision: ${failed} action(s) failed`);
      process.exit(1);
    }
  }

  const [verification] = await verifySavedSearches(http);
  if (!verification.ok) throw new Error(verification.detail);

  const dsResult = await applyDatasetProvisioning(http);
  console.log('▶ Dataset acceleration:');
  if ('detail' in dsResult) {
    console.log(`   ${dsResult.detail}`);
  } else {
    console.log(`   ${dsResult.ruleset.action} dataset-ruleset.opentelemetry_demo`);
    console.log(`   ${dsResult.acceleratedFields.action} dataset.acceleratedFields`, dsResult.acceleratedFields.added);
  }

  // P0.2 post-reconcile canary: verify a sentinel saved search
  // produces $vt_results rows and a workspace lookup is still
  // joinable. Catches the runtime equivalents of what the P0.1
  // guard catches statically (dataset="" wipeouts, unjoinable
  // lookup CSVs from the June (?i)-export bug).
  console.log('▶ Post-reconcile canary …');
  const canary = await runCanary(http, { firstInstall: firstInstall || initial.current.length === 0 });
  for (const p of canary.probes) {
    console.log(`${p.ok ? '✓' : '✗'}   ${p.name}${p.tolerated ? ' (tolerated)' : ''}: ${p.message}`);
  }
  if (!canary.ok) {
    // The waiver covers only the telemetry-dependent probes (sentinel,
    // lookup join); the event contract must still pass.
    const offlineDatagenWaiver = process.env.APM_ALLOW_OFFLINE_DATAGEN === 'true';
    const eventContractOk = canary.probes.some((p) => p.name === EVENT_CONTRACT_PROBE_NAME && p.ok);
    const waiverValid = offlineDatagenWaiver
      && Date.now() <= OFFLINE_DATAGEN_WAIVER_EXPIRES
      && eventContractOk;

    if (waiverValid) {
      console.warn(
        '⚠ Telemetry-dependent canary failures temporarily waived: datagen is offline. ' +
        'Waiver expires 2026-08-31T23:59:59Z.',
      );
    } else {
      if (offlineDatagenWaiver && Date.now() > OFFLINE_DATAGEN_WAIVER_EXPIRES) {
        console.error('▶ Offline-datagen canary waiver expired 2026-08-31T23:59:59Z.');
      }
      console.error('▶ Canary FAILED — reconcile applied but workspace is unhealthy.');
      process.exit(1);
    }
  }

  await maybeBackfillMetrics(http, credentials);
}

/**
 * Backfill the metrics store from raw spans so panels work across all
 * time ranges immediately, not just from emitter-start forward. Runs only
 * when metric emitters are provisioned (metricsEmit on).
 *
 * Shared core (src/api/metricsBackfill.ts → framework runMetricsBackfill —
 * same as the Settings UI): per-metric idempotency (each family probes its
 * own coverage and backfills only its uncovered gap, so adding a NEW metric
 * backfills ONLY that one), newest→oldest, zero-drop. An emitter whose
 * export drops EVERY event is a broken query, not a dense window: it is
 * stopped and reported rather than split down to the minute. See
 * docs/sessions/backfill-v2-design.md.
 */
async function maybeBackfillMetrics(http: HttpClient, oauth: OAuthConfig): Promise<void> {
  if (!getMetricsEmit()) return;
  const horizonSec = Number(process.env.METRICS_BACKFILL_HORIZON_SEC ?? 86_400); // 24h default
  const nowSec = Math.floor(Date.now() / 1000);

  console.log(`▶ Metrics backfill (horizon ${Math.round(horizonSec / 3600)}h, per-metric idempotent, reverse) …`);
  const deps = makeNodeBackfillDeps(http, oauth, (m) => console.log(`  ${m}`));
  const res = await runMetricsBackfill(getMetricEmitters(), deps, { horizonSec, nowSec });

  let failed = 0;
  let unreported = 0;
  for (const e of res.emitters) {
    unreported += e.unreportedExports;
    if (e.status === 'skipped') {
      console.log(`✓  · ${e.id}: already covered`);
    } else if (e.status === 'failed') {
      failed += 1;
      console.error(`✗  ! ${e.id}: ${e.error ?? 'failed'}`);
    } else {
      const drop = e.eventsDropped ? `, ${e.eventsDropped} DROPPED` : '';
      const unrep = e.unreportedExports ? `, ${e.unreportedExports} export(s) returned no stats` : '';
      console.log(`✓  ~ ${e.id}: ${e.exportsRun} exports, ${e.eventsOut} out${drop}${unrep}`);
    }
  }
  const icon = res.eventsDropped === 0 && failed === 0 ? '✓' : '✗';
  console.log(`${icon}  backfill: ${res.exportsRun} exports total, ${res.eventsOut} events out, ${res.eventsDropped} dropped`);
  if (failed > 0) {
    console.error(`▶ Backfill stopped ${failed} emitter(s) whose export dropped every event — fix the emitter query.`);
  } else if (res.eventsDropped > 0) {
    console.error('▶ Backfill had dropped events in dense minutes — history is incomplete for those.');
  }
  if (unreported > 0) {
    console.error(`▶ ${unreported} backfill export(s) returned no stats row — counted as clean but unverified.`);
  }
}

main().catch((err) => {
  if (err instanceof ProvisionPlanError) {
    console.error(`✗ Provision guard: ${err.problems.length} violation(s) — refusing to reconcile`);
    for (const p of err.problems) console.error(`    ${p.searchId} [${p.rule}]: ${p.message}`);
    process.exit(1);
  }
  console.error('Provision failed:', err.message);
  process.exit(1);
});
