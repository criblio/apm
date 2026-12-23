import { kvGetJson, kvPutJson } from '@criblio/app-utils/kv';
import { apiUrl } from './cribl';
import {
  applicationList, confirmRegistration, readRegistry, registration, sourceCollection, validDataset,
  type Application, type Binding, type Registry,
} from './applications';
import { activeId, applicationIdPattern } from './applicationScope';
import { loadInstallationSettings } from './storedSettings';
import { DEFAULT_DATASET } from '../datasetDefault';
import { measureMapping, type MappingPreview } from './mappingPreview';
import { datasetQuery, signals, type Signal } from './telemetryMapping';

export type SignalLink = { type: Signal; view: string; digest: string };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const base = (kind: Application['kind']) => apiUrl().replace(/\/$/, '') + sourceCollection(kind);
const denied = 'Access denied. Check your Search Dataset View permissions and App Settings → Permissions.';
const changed = 'The view definition is hidden, time-limited or changed. Ask its maintainer to verify it in Search.';

async function digest(query: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(query));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

async function item(kind: Application['kind'], id: string, signal: AbortSignal) {
  if (!validDataset(id, 'view')) throw Error('Enter a valid new Dataset View ID.');
  const response = await fetch(base(kind) + '/' + encodeURIComponent(id), { signal });
  if (response.status === 403 || response.status === 401) throw Error(denied);
  const body = await response.json().catch(() => null);
  if (response.status === 404 && body?.status === 'error' && body.message === "Item '" + id + "' not found") return;
  if (!response.ok || !Array.isArray(body?.items) || body.items.length !== 1 || body.items[0]?.id !== id) {
    throw Error('Could not verify the ' + kind + ' ID in Search. Check access and availability.');
  }
  return body.items[0] as Record<string, unknown>;
}

export async function checkAvailable(view: string, signal: AbortSignal) {
  for (const kind of ['dataset','view'] as const) {
    if (await item(kind, view, signal)) throw Error('This ID is already in use. Choose a new ID.');
  }
}

export async function verifyLink(link: SignalLink, signal: AbortSignal) {
  const row = await item('view', link.view, signal);
  if (!row) throw Error('Dataset View unavailable. Check the view ID and access in Search.');
  if (typeof row.query !== 'string' || !row.query || [row.earliest, row.latest].some(v => v != null && v !== '') ||
      await digest(row.query) !== link.digest) throw Error(changed);
  return row;
}

export type Publication = { view: string; preview: MappingPreview; description: string };

export async function verifyPublication({ view, preview, description }: Publication, signal: AbortSignal) {
  const link = { view, type: preview.type, digest: await digest(preview.query) };
  const row = await verifyLink(link, signal);
  if (row.description !== description) throw Error('Could not confirm this creation. Review the view in Search.');
  const measured = await measureMapping(datasetQuery(view), preview.type, preview.range, signal);
  if (!same(measured, preview.measured)) throw Error('View counts, signal checks or times differ from preview. Check again after data settles.');
  await verifyLink(link, signal);
  return link;
}

// Stop after one POST, even if its receipt is lost. Only this review's
// nonce, exact query and measurements can recover an ambiguous receipt.
export async function publishView(publication: Publication, signal: AbortSignal) {
  const { view: id, preview, description } = publication;
  await checkAvailable(id, signal);
  signal.throwIfAborted();
  let response: Response | undefined;
  try {
    response = await fetch(base('view'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, query: preview.query, description }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
  } catch { signal.throwIfAborted(); }
  if (response?.status === 403 || response?.status === 401) throw Error(denied);
  if (response?.status === 400) throw Error('Search rejected this source or projection. Check Dataset View support for this dataset and its version.');
  if (response?.status === 409) throw Error('This ID is already in use. Choose a new ID.');
  return verifyPublication(publication, signal);
}

export function signalKey(app: Application) {
  if (!applicationIdPattern.test(app.id) && !/^primary(?:-r[0-9a-f]{16})?$/.test(app.id)) throw Error('Invalid application ID.');
  return 'applications/' + app.id + '/signals';
}

export async function readSignals(app: Application, signal: AbortSignal): Promise<SignalLink[]> {
  const result = await kvGetJson<unknown>(signalKey(app), signal);
  if (!result.found) return [];
  const raw = result.value;
  const ids = new Set<string>();
  const invalid = 'Invalid signal links. Ask an administrator to check ' + signalKey(app) + '.';
  if (!raw || typeof raw !== 'object' || !('version' in raw) || raw.version !== 1 ||
      !('dataset' in raw) || raw.dataset !== app.dataset || !('applicationId' in raw) || raw.applicationId !== app.id ||
      !('links' in raw) || !Array.isArray(raw.links) || Object.keys(raw).length !== 4) throw Error(invalid);
  for (const link of raw.links) {
    if (!link || !signals.includes(link.type) || typeof link.view !== 'string' || !validDataset(link.view, 'view') ||
        ids.has(link.view) || typeof link.digest !== 'string' || !/^[0-9a-f]{64}$/.test(link.digest) ||
        Object.keys(link).length !== 3) throw Error(invalid);
    ids.add(link.view);
  }
  return raw.links;
}

export async function reviewLink(registry: Registry, binding: Binding, target: string, name: string,
    link: SignalLink, signal: AbortSignal) {
  const change = target ? undefined : registration(registry, binding, { name, dataset: link.view, kind: 'view' });
  const app = change?.row ?? applicationList(registry, binding).find(a => a.id === target);
  if (!app) throw Error('Choose a current application.');
  const before = await readSignals(app, signal);
  if ((change && before.length) || before.some(l => l.view === link.view)) throw Error('This mapping already exists. Reload Applications.');
  return { app, change, before, registry, binding, link };
}

export type LinkReview = Awaited<ReturnType<typeof reviewLink>>;

export async function attachSignal({ registry, binding, app, change, link, before }: LinkReview, signal: AbortSignal) {
  await verifyLink(link, signal);
  const settings = await loadInstallationSettings({ signal });
  if (activeId || (settings.dataset ?? DEFAULT_DATASET) !== binding.dataset || settings.eventDataset !== binding.eventDataset ||
      !same(await readRegistry(signal), registry) || !same(await readSignals(app, signal), before)) {
    throw Error('Applications or signals changed. Reload and review the current settings.');
  }
  const links = [...before, link];
  signal.throwIfAborted();
  // For a new preview, commit its signal first. If registration fails, the
  // unreferenced key cannot point another application at the wrong view.
  try {
    await kvPutJson(signalKey(app), { version: 1, applicationId: app.id, dataset: app.dataset, links }, AbortSignal.timeout(12_000));
  } catch { /* verify once without replaying */ }
  const confirmed = await readSignals(app, AbortSignal.timeout(10_000)).catch(() => undefined);
  if (!same(confirmed, links)) throw Error('Could not confirm the signal link. Reload Applications and check the application before retrying.');
  return change ? confirmRegistration(registry, binding, change, signal) : registry;
}
