import { kvGetJson, kvPutJson } from '@criblio/app-utils/kv';
import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { apiUrl } from './cribl';
import { loadInstallationSettings } from './storedSettings';
import { activeId, applicationIdPattern as generated } from './applicationScope';
import { viewId } from './viewCoverage';
import { validSource } from './setupPreview';
import { DEFAULT_EVENT_DATASET } from './eventDataset';
import { DEFAULT_DATASET } from '../datasetDefault';

export const REGISTRY_KEY = 'applications/registry';

export type Application = {
  id: string;
  name: string;
  dataset: string;
  kind: 'dataset' | 'view';
  monitoring?: true;
};
export type Registry = { version: 1 | 2; applications: Application[] };
export type Binding = { dataset: string; eventDataset?: string };
const installedId = /^primary(?:-r[0-9a-f]{16})?$/;
const history = /^apm_events_(r[0-9a-f]{16})$/;
const invalid = 'The application registry is invalid or uses an unsupported version. Ask an administrator to review it.';

// No identity write on upgrade. A deliberate start-over already issues a
// new event namespace, so links to that earlier installation expire.
export function installedApplication(binding: Binding): Application {
  const generation = history.exec(binding.eventDataset ?? '')?.[1];
  return { id: generation ? 'primary-' + generation : 'primary', name: binding.dataset,
    kind: 'dataset', dataset: binding.dataset };
}

function validName(name: string) {
  return !!name && name === name.trim() && name.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(name);
}

export function validDataset(id: string, kind: Application['kind'], existing = false) {
  return validSource(id) && id !== DEFAULT_EVENT_DATASET && !history.test(id) && !/^apm_events_a[0-9a-f]{32}$/.test(id) &&
    (kind === 'dataset' || viewId(id) || (existing && /^[a-zA-Z0-9_]+$/.test(id)));
}

// Never cast arbitrary shared KV into a route, a query or an installed
// binding. A primary entry is only a display name for the live binding.
export function parseRegistry(raw: unknown): Registry {
  if (!raw || typeof raw !== 'object' || !('version' in raw) || (raw.version !== 1 && raw.version !== 2) ||
      !('applications' in raw) || !Array.isArray(raw.applications) || Object.keys(raw).length !== 2) throw Error(invalid);
  const ids = new Set<string>();
  const sources = new Set<string>();
  const names = new Set<string>();
  const applications = raw.applications.map((row: unknown): Application => {
    if (!row || typeof row !== 'object' ||
        !('id' in row) || !('name' in row) || !('dataset' in row) || !('kind' in row)) throw Error(invalid);
    const { id, name, dataset, kind } = row;
    const monitored = 'monitoring' in row && row.monitoring === true;
    if (Object.keys(row).length !== (monitored ? 5 : 4) ||
        (monitored && (raw.version !== 2 || typeof id !== 'string' || !generated.test(id) || kind !== 'dataset'))) throw Error(invalid);
    if (typeof id !== 'string' || (!generated.test(id) && !installedId.test(id)) ||
        typeof name !== 'string' || !validName(name) || typeof dataset !== 'string' ||
        (kind !== 'dataset' && kind !== 'view') || (installedId.test(id) && kind !== 'dataset') || !validDataset(dataset, kind, true) ||
        ids.has(id) || sources.has(dataset) || names.has(name.toLowerCase())) throw Error(invalid);
    ids.add(id);
    sources.add(dataset);
    names.add(name.toLowerCase());
    return { id, name, dataset, kind, ...(monitored && { monitoring: true }) };
  });
  return { version: raw.version, applications };
}

export function applicationList(registry: Registry, binding: Binding) {
  const primary = installedApplication(binding);
  const alias = registry.applications.find(row => row.id === primary.id && row.dataset === primary.dataset);
  if (alias) primary.name = alias.name;
  return [primary, ...registry.applications.filter(row => generated.test(row.id))];
}

export function registration(registry: Registry, binding: Binding, draft: Omit<Application, 'id'>, renameId?: string) {
  const apps = applicationList(registry, binding);
  const name = draft.name.trim();
  const dataset = draft.dataset.trim();
  if (!validName(name)) throw Error('Enter a display name of up to 80 characters.');
  if (!validDataset(dataset, draft.kind, !!renameId) || dataset === binding.eventDataset) throw Error('Enter a valid telemetry source ID.');
  if (apps.some(row => row.name.toLowerCase() === name.toLowerCase() && row.id !== renameId)) {
    throw Error('Choose a different application name.');
  }
  if (apps.some(row => row.dataset === dataset && row.id !== renameId)) {
    throw Error('This source already belongs to an application.');
  }
  if (renameId && !apps.some(row => row.id === renameId && row.dataset === dataset && row.kind === draft.kind)) {
    throw Error('The application changed. Reload before renaming it.');
  }
  const monitored = apps.find(a => a.id === renameId)?.monitoring;
  const row: Application = { id: renameId ?? 'app-' + crypto.randomUUID().replaceAll('-', ''), name, dataset, kind: draft.kind,
    ...(monitored && { monitoring: true }) };
  // Drop a retired primary alias only on a confirmed registry update.
  const keep = registry.applications.filter(item => item.id !== row.id &&
    (generated.test(item.id) || (item.id === apps[0].id && item.dataset === binding.dataset)));
  return { row, next: parseRegistry({ version: registry.version, applications: [...keep, row] }) };
}

export function reserveMonitoring(registry: Registry, app: Application) {
  if (registry.applications.filter(row => row.monitoring).length >= 9) {
    throw Error('This pilot supports up to ten monitored applications including the installed source.');
  }
  if (!generated.test(app.id) || app.kind !== 'dataset' || app.monitoring ||
      !registry.applications.some(row => row.id === app.id && row.dataset === app.dataset && row.kind === 'dataset' && !row.monitoring)) {
    throw Error('Review the current dataset registration before starting setup.');
  }
  const row: Application = { ...app, monitoring: true };
  return { row, next: parseRegistry({ version: 2, applications: registry.applications.map(item => item.id === app.id ? row : item) }) };
}

// Replacing a preview retires its old ID. Never let a previously shared
// link start reading another source or treat a monitored app as a preview.
export function replacePreview(registry: Registry, binding: Binding, current: Application, draft: Omit<Application, 'id'>) {
  if (!generated.test(current.id) || current.dataset === draft.dataset.trim() ||
      !registry.applications.some(row => !row.monitoring && row.id === current.id && row.kind === current.kind &&
        row.dataset === current.dataset && row.name === current.name)) {
    throw Error('Check the application and select a different source before starting over.');
  }
  const other = registry.applications.filter(row => row.id !== current.id);
  return registration({ ...registry, applications: other }, binding, draft);
}

export async function readRegistry(signal?: AbortSignal): Promise<Registry> {
  const result = await kvGetJson<unknown>(REGISTRY_KEY, signal);
  return result.found ? parseRegistry(result.value) : { version: 1, applications: [] };
}

export async function monitoringSource(signal: AbortSignal) {
  const [registry, primary] = await Promise.all([readRegistry(signal), loadInstallationSettings({ signal })]);
  const row = registry.applications.find(item => item.id === activeId && item.monitoring);
  if (!row || row.dataset === (primary.dataset ?? DEFAULT_DATASET) || row.dataset === primary.eventDataset) {
    throw Error('Monitoring is unavailable for this application.');
  }
  return row;
}

export function sourceCollection(kind: Application['kind']) {
  return '/m/default_search/search/' + (kind === 'view' ? 'dataset/views' : 'datasets');
}

// An item lookup needs only the selected resource. Never request the
// definition of a view as a prerequisite for using it with read-only access.
export async function verifySource(row: Application, signal: AbortSignal) {
  if (!validDataset(row.dataset, row.kind)) throw Error('Invalid telemetry source ID.');
  const path = row.kind === 'view' ? sourceCollection(row.kind) + '/' + encodeURIComponent(row.dataset)
    : datasetPath(row.dataset);
  const response = await fetch(apiUrl().replace(/\/$/, '') + path, { signal });
  if (response.status === 403) throw Error('Access denied. Check read access to this source in Search and App Settings → Permissions.');
  if (!response.ok) throw Error('Could not read this source. Check the ID, source type and Search availability.');
  const { items } = await response.json();
  if (!Array.isArray(items) || items.length !== 1 || items[0]?.id !== row.dataset ||
      items[0].engineDeleted || items[0].managedBy === 'lhe_metrics') {
    throw Error('Search did not confirm a usable telemetry source.');
  }
  return { restrictedTime: row.kind === 'view' && [items[0].earliest, items[0].latest].some(v => v != null && v !== '') };
}

export async function confirmRegistration(previous: Registry, binding: Binding, change: ReturnType<typeof registration>,
  signal: AbortSignal) {
  const { row, next } = change;
  if (activeId) throw Error('Edit registrations from Manage applications.');
  if (!previous.applications.some(app => app.id === row.id && app.monitoring === row.monitoring) && generated.test(row.id)) {
    await verifySource(row, signal);
  }
  const settings = await loadInstallationSettings({ signal });
  if ((settings.dataset ?? DEFAULT_DATASET) !== binding.dataset || settings.eventDataset !== binding.eventDataset ||
      JSON.stringify(await readRegistry(signal)) !== JSON.stringify(previous)) {
    throw Error('Applications or the installed source changed. Reload Applications and review again.');
  }
  signal.throwIfAborted();
  return writeRegistry(next);
}

export async function writeRegistry(next: Registry) {
  // A timeout may arrive after the PUT committed. Read back once, never
  // replay a write or mistake an unchanged catalog for success.
  try { await kvPutJson(REGISTRY_KEY, next, AbortSignal.timeout(12_000)); } catch { /* read back */ }
  const result = await readRegistry(AbortSignal.timeout(10_000)).catch(() => undefined);
  if (JSON.stringify(result) !== JSON.stringify(next)) {
    throw Error('Could not confirm the registry update. Check KV write permissions and reload Applications before retrying.');
  }
  return next;
}
