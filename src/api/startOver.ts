import { DEFAULT_DATASET } from '../datasetDefault';
import { listProvisioned, savedSearchesPath, type HttpClient } from '@criblio/app-utils/provisioner';
import { sources } from './decisionInputs';
import { newEventDataset } from './eventDataset';
import { checkMissingWriters, inspectEventStorage, prepareEventDataset } from './eventStorage';
import { CRIBLAPM_PREFIX, getProvisioningPlan, splitLatencySchedules } from './provisionedSearches';
import { notificationCounts } from './searchHandoff';
import { loadAppSettings, saveDatasetPair } from './appSettings';
import type { SearchRow } from './handoffPlan';
import { activeId, resources, scope } from './applicationScope';
import { loadInstallationSettings } from './storedSettings';
import { readRegistry, validDataset, registration, reserveMonitoring, writeRegistry } from './applications';

export type PreviousSource = { dataset: string; eventDataset?: string };

async function verifySettings(previous: PreviousSource, dataset: string) {
  if (!validDataset(dataset, 'dataset') || previous.eventDataset === dataset) throw Error('Choose a valid telemetry dataset.');
  const registry = await readRegistry().catch(() => { throw Error('Could not verify the application registry. Check KV access.'); });
  if (registry.applications.some(row => row.id.startsWith('app-') && row.dataset === dataset)) {
    throw Error('This source already belongs to another application. Review Manage applications.');
  }
  const latest = await loadAppSettings().catch(() => { throw Error('Could not read ' + scope.settings + '. Check permissions before starting over.'); });
  if ((latest.dataset ?? DEFAULT_DATASET) !== previous.dataset || latest.eventDataset !== previous.eventDataset) {
    throw Error('Dataset settings changed. Reload Configuration before starting over.');
  }
  if (!activeId) return;
  const current = registry.applications.find(row => row.id === activeId && row.monitoring);
  const installed = await loadInstallationSettings();
  const primary = { dataset: installed.dataset ?? DEFAULT_DATASET, eventDataset: installed.eventDataset };
  if (!current || current.dataset !== previous.dataset ||
      [primary.dataset, primary.eventDataset].includes(dataset) || current.dataset === primary.dataset) {
    throw Error('Check the current registration and choose a separate dataset.');
  }
  return { registry, primary, current };
}

function fingerprint(row: SearchRow) {
  // A collection and an item response can serialize the same keys in a different order.
  return JSON.stringify(row, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

// Preview and commit use the same inventory. Never delete by prefix or use
// the old source's storage as proof that a new source can be provisioned.
async function inventory(http: HttpClient) {
  const rows: SearchRow[] = await listProvisioned(http, CRIBLAPM_PREFIX, { requireComplete: true });
  // Include previously enabled emitters even if KV now has metricsEmit off.
  const known = new Set([...getProvisioningPlan(true), ...splitLatencySchedules(true)].map(r => r.id));
  const unrecognized = rows.find(r => !known.has(r.id) || !r.name?.startsWith('Cribl APM - ') ||
    (r.appOwner && r.appOwner.appId !== 'apm') || (r.appId && r.appId !== 'apm'));
  if (unrecognized) throw Error('Review unrecognized saved search ' + unrecognized.id + ' in Search before starting over.');
  await checkMissingWriters(http, rows.map(row => row.id));
  if (rows.length) {
    try {
      await notificationCounts(http, rows.map(r => r.id), true);
    } catch {
      throw Error('Check Notifications in Search. Remove attached bindings separately or ask an administrator to verify notification access.');
    }
  }
  // Stop the alert schedule first, before removing its inputs.
  return rows.sort((a, b) => Number(b.id === sources.alerts) - Number(a.id === sources.alerts) || a.id.localeCompare(b.id));
}

export async function previewStartOver(http: HttpClient, previous: PreviousSource, dataset: string) {
  const before = await verifySettings(previous, dataset);
  const replacement = before && (() => {
    const { registry, primary, current } = before;
    const change = registration({ ...registry, applications: registry.applications.filter(app => app.id !== current.id) },
      primary, { name: current.name, kind: 'dataset', dataset });
    return reserveMonitoring(change.next, change.row);
  })();
  const rows = await inventory(http);
  const storage = await inspectEventStorage(http, dataset, undefined, replacement ? resources(replacement.row.id).events : newEventDataset());
  if (storage.action !== 'create') throw Error('The proposed event dataset already exists. Review again.');
  return { previous, dataset, storage, rows, before, replacement };
}

export type StartOverPlan = Awaited<ReturnType<typeof previewStartOver>>;

export async function startOver(http: HttpClient, plan: StartOverPlan, progress: (message: string) => void) {
  const { previous, rows, dataset, storage } = plan;
  const checkSettings = async () => {
    if (JSON.stringify(await verifySettings(previous, dataset)) !== JSON.stringify(plan.before)) {
      throw Error('Applications changed. Reload Configuration and review again.');
    }
  };
  const check = async () => {
    await checkSettings();
    const current = await inventory(http);
    if (current.length !== rows.length || current.some((row, i) => fingerprint(row) !== fingerprint(rows[i]))) {
      throw Error('The saved searches changed. Reload and review the new list.');
    }
  };
  await check();
  progress('Preparing fresh event storage…');
  await prepareEventDataset(http, dataset, storage, storage.id);
  await check();
  for (const [index, row] of rows.entries()) {
    progress('Removing ' + row.id + ' (' + (index + 1) + ' of ' + rows.length + ')…');
    const path = savedSearchesPath(row.id);
    const detail = await http.get(path).catch(() => undefined) as { items?: SearchRow[] } | undefined;
    if (detail?.items?.length !== 1 || fingerprint(detail.items[0]) !== fingerprint(row)) {
      throw Error('Could not verify ' + row.id + '. Check the definition and permissions in Search.');
    }
    try {
      await http.del(path);
    } catch {
      throw Error('Could not confirm removal of ' + row.id + '. Check delete access and the remaining searches before retrying.');
    }
  }
  progress('Verifying removal and saving the selected dataset…');
  if ((await inventory(http)).length) {
    throw Error('Saved searches remain. Check Search before continuing.');
  }
  await checkSettings();
  if (plan.replacement) await writeRegistry(plan.replacement.next);
  else await saveDatasetPair(previous, { dataset, eventDataset: storage.id });
}
