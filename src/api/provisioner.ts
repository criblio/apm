import { activeId, scheduledId } from './applicationScope.js';
/**
 * APM-specific binding for the framework provisioner.
 *
 * The reconciliation logic itself lives in @criblio/app-utils. This
 * module supplies APM's prefix, plan, and lookup seeds as ONE config
 * object that the CLI (`scripts/provision.ts`), the Settings
 * `<ProvisioningPanel>` and the plan-guard CI test all share.
 *
 * The plan guard is the framework's (`@criblio/app-utils/provision-guard`),
 * on by default on every apply path: `reconcile()`, `planOnly()` and the
 * panel's Apply (`applyProvisioningActions`) all refuse a bad plan with a
 * `ProvisionPlanError` before anything is written. APM has no rules beyond
 * the built-ins (dataset-missing/-empty, `(?i)` or mv-expand before an
 * export, overwrite without a leading sentinel, empty lookup name, invalid
 * name, duplicate id, id prefix), so there is no `validate`.
 */
import {
  applyProvisioningActions,
  diffProvisioned,
  listProvisioned,
  validateProvisionerPlan,
  unprovisionAll as fwUnprovisionAll,
  type HttpClient,
  type PlanAction,
  type ProvisionerConfig,
} from '@criblio/app-utils/provisioner';
import {
  CRIBLAPM_PREFIX,
  SEED_LOOKUPS,
  getProvisioningPlan,
  getMetricEmitters,
  splitLatencySchedules,
} from './provisionedSearches';

import { groupedLatency, latencyFamilies, selectLatencySchedules } from './latencySchedules';
import { detachLegacyAlert } from './legacyAlert';
import { ProvisionPlanError } from '@criblio/app-utils/provision-guard';
import { getSearchCadence } from '@criblio/app-utils/cadence';
import { alertView, desiredPolicy, backendAlertPolicy } from './alertAuthority';
import { inspectEventBindings } from './eventBinding';
import { derivedName, getEventDataset } from './eventDataset';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { includeSchedule, installedGroups } from './scheduleOptions';
import { sources } from './decisionInputs';

export const APM_PROVISIONER_CONFIG: ProvisionerConfig = {
  prefix: CRIBLAPM_PREFIX,
  plan: getProvisioningPlan,
  get seedLookups() {
    return SEED_LOOKUPS.map(({ name, seedQuery }) => ({
      name: derivedName(name), seedQuery: seedQuery.replace(name, derivedName(name)),
    }));
  },
};

// Services reads its chart from Metrics or directly from telemetry. Keep
// managing an installed cache for external readers, never create a new one.
// Use inventory on every preview so a reload needs no extra KV flag.
export const legacySeries = scheduledId('home_service_time_series');
export function planForInventory(definitions: ReturnType<typeof getProvisioningPlan>, keepSeries: boolean,
  policy?: ReturnType<typeof desiredPolicy>, installed = installedGroups([]), split = splitLatencySchedules()) {
  return selectLatencySchedules(definitions, split, installed.latency).filter(row => (keepSeries || row.id !== legacySeries) && includeSchedule(row.id, installed))
    .map(row => policy && row.id === sources.alerts ? alertView(installed.early ? { ...policy, early: true } : policy) : row);
}

export function panelConfig(keepSeries: boolean, backend: boolean, installed = installedGroups([])): ProvisionerConfig {
  return {
    ...APM_PROVISIONER_CONFIG,
    plan: () => planForInventory(getProvisioningPlan(), keepSeries, backend ? desiredPolicy() : undefined, installed),
  };
}

export async function readInstalledBindings(http: HttpClient, destination: string) {
  const telemetry = getCurrentDataset();
  const current = await listProvisioned(http, CRIBLAPM_PREFIX, { requireComplete: true });
  const policy = backendAlertPolicy(current);
  if (activeId) {
    const known = new Set([...getProvisioningPlan(true), ...splitLatencySchedules(true)].map(row => row.id));
    if (policy || current.some(row => !known.has(row.id) || !row.name?.startsWith('Cribl APM - '))) {
      throw Error('Review the saved search inventory for this application before provisioning.');
    }
  }
  return { current, backend: !!policy, conflict: inspectEventBindings(current, policy, destination, telemetry) };
}

export async function planOnly(http: HttpClient) {
  // Snapshot the settings before the first await. Reading the installed
  // definition determines which writer to preserve, never which to enable.
  const destination = getEventDataset();
  const definitions = getProvisioningPlan();
  const split = splitLatencySchedules();
  const cadence = getSearchCadence();
  const policy = cadence === '5m' || cadence === '10m' ? desiredPolicy() : undefined;
  const { current, backend, conflict } = await readInstalledBindings(http, destination);
  // A settings edit must never silently start an empty alert history.
  if (conflict) throw conflict;
  if (backend && !policy) throw Error('Backend alerts require a 5m or 10m cadence.');
  const plan = planForInventory(definitions, current.some(row => row.id === legacySeries), backend ? policy : undefined, installedGroups(current), split);
  const validation = validateProvisionerPlan(APM_PROVISIONER_CONFIG, plan);
  if (!validation.ok) throw new ProvisionPlanError(validation.problems);
  return { plan, current, actions: diffProvisioned(plan, current), backend };
}

export async function plannedEmitters(http: HttpClient, requireInstalled = false) {
  const { plan, actions } = await planOnly(http);
  if (requireInstalled && actions.some(action => action.kind !== 'noop')) {
    throw Error('Scheduled searches changed. Review Configuration before backfilling.');
  }
  return getMetricEmitters().filter(e => {
    // A grouped p95 schedule supplies all three independent coverage keys.
    const family = latencyFamilies.find(prefix => e.id.startsWith(prefix));
    return plan.some(row => row.schedule.enabled && (row.id === e.id ||
      (family && row.id === family + 'p95' && groupedLatency(row))));
  });
}

export async function reconcile(http: HttpClient) {
  const preview = await planOnly(http);
  await detachLegacyAlert(http, preview.actions);
  const applied = await applyProvisioningActions(http, { ...APM_PROVISIONER_CONFIG, plan: preview.plan }, preview.actions);
  return { ...preview, ...applied };
}

/** A successful PATCH response alone doesn't establish what the scheduler
 * will run. Re-read the inventory once, without retrying any writes. */
export async function verifySavedSearches(http: HttpClient): Promise<{ label: string; ok: boolean; detail?: string }[]> {
  const label = 'Verify scheduled searches';
  try {
    const { actions } = await planOnly(http);
    const pending = actions.flatMap(action =>
      action.kind === 'create' || action.kind === 'update' ? [action.want.id] : []);
    if (!pending.length) return [{ label, ok: true }];
    return [{ label, ok: false, detail: `Missing or different searches: ${pending.join(', ')}. Review the preview and access in Search before applying again.` }];
  } catch {
    return [{ label, ok: false, detail: 'Could not verify saved searches. Check Search permissions and run Preview again.' }];
  }
}

/** Tie pending metric definitions to the affected panels without displaying
 * any query text from the workspace. */
export function pendingMetrics(actions: PlanAction[]): string[] {
  const panels = new Set<string>();
  for (const action of actions) {
    if (action.kind !== 'create' && action.kind !== 'update') continue;
    const id = action.want.id;
    if (id.startsWith(scheduledId('metric_req_lat_'))) panels.add('service latency');
    else if (id.startsWith(scheduledId('metric_op_lat_'))) panels.add('operation latency');
    else if (id === scheduledId('metric_requests')) panels.add('requests and errors');
    else if (id === scheduledId('metric_status_class')) panels.add('status mix');
    else if (id.startsWith(scheduledId('metric_edge_'))) panels.add('service dependencies');
    else if (id === scheduledId('metric_messaging') || id === scheduledId('metric_msg_lat_p95')) panels.add('messaging dependencies');
  }
  return [...panels];
}

export const unprovisionAll = (http: HttpClient) =>
  fwUnprovisionAll(http, CRIBLAPM_PREFIX);

export {
  applyProvisioningPlan,
  createBrowserHttpClient,
  validateProvisionerPlan,
} from '@criblio/app-utils/provisioner';
export type {
  HttpClient,
  PlanAction,
  ActionResult,
  SavedSearchRow,
  ProvisionedSearch,
} from '@criblio/app-utils/provisioner';
