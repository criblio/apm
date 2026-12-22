import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { savedSearchesPath, type HttpClient } from '@criblio/app-utils/provisioner';
import { DEFAULT_EVENT_DATASET, eventDatasetSetting } from './eventDataset.js';
import { sources } from './decisionInputs.js';
import { kqlDatasetId } from './kqlSafety.js';
import { scheduledId, scope } from './applicationScope.js';

export const EVENT_RETENTION_DAYS = 30;
const description = 'Cribl APM - alert, incident and deployment history';
const collection = '/m/default_search/search/datasets';
type Dataset = {
  id: string; type: string; provider?: string; engine?: string; description?: string;
  managedBy?: string; engineDeleted?: boolean; retentionPeriod?: number;
};
export type StoragePlan = { id: string; engine: string; provider: string; retentionDays: number; action: 'create' | 'reuse' };

export const eventSearches: readonly string[] = [sources.alerts, sources.attachments, scheduledId('deploy_events')];

function missingItem(error: unknown, path: string, message: string) {
  const prefix = 'GET ' + path + ' failed (404): ';
  if (!(error instanceof Error) || !error.message.startsWith(prefix)) return false;
  try {
    const body = JSON.parse(error.message.slice(prefix.length));
    return body?.status === 'error' && body.message === message;
  } catch { return false; }
}

async function read(http: HttpClient, id: string, optional = false) {
  const path = datasetPath(id);
  let result: { items?: Dataset[] };
  try {
    result = await http.get(path) as typeof result;
  } catch (error) {
    // Both framework transports include the HTTP status and body. A missing
    // endpoint or a hidden/denied dataset is never permission to create.
    if (optional && missingItem(error, path, "Item '" + id + "' not found")) return;
    throw Error('Could not read ' + id + '. Check Search dataset access in App Settings → Permissions.', { cause: error });
  }
  if (result?.items?.length !== 1 || result.items[0]?.id !== id) {
    throw Error('Could not verify the Search dataset ' + id + '.');
  }
  return result.items[0];
}

/** Only new installations can request a create. An existing binding must
 * remain available. Recreating a lost history would mask a recovery problem. */
export async function inspectEventStorage(http: HttpClient, telemetry: string, configured?: string, proposed?: string): Promise<StoragePlan> {
  const id = eventDatasetSetting(configured ?? proposed) ?? scope.events ?? DEFAULT_EVENT_DATASET;
  const source = await read(http, kqlDatasetId(telemetry), true);
  if (!source) throw Error('Could not find ' + telemetry + '. Enter the existing dataset containing your spans and logs.');
  if (!source.type || source.managedBy === 'lhe_metrics' || source.engineDeleted || (configured === undefined && id === telemetry)) {
    throw Error('Choose a separate telemetry dataset containing spans and logs.');
  }
  const metrics = await read(http, 'metrics');
  if (!metrics || metrics.type !== 'cribl_search' || metrics.managedBy !== 'lhe_metrics' ||
      typeof metrics.engine !== 'string' || !metrics.engine.trim() ||
      typeof metrics.provider !== 'string' || !metrics.provider.trim() || metrics.engineDeleted) {
    throw Error('Check the metrics dataset and its lakehouse engine in Search.');
  }
  const target = await read(http, id, configured === undefined);
  if (!target) {
    // The runtime validator requires engine and retentionPeriod even where
    // the generic DatasetCriblSearch schema omits them. Resolve the exact ID.
    const path = '/m/default_search/search/local_search/engines/' + encodeURIComponent(metrics.engine);
    const engines = await http.get(path)
      .catch(() => { throw Error('Could not check the metrics engine. Check Search permissions.'); }) as {
        items?: { id: string; effectiveStatus?: string; metricsDatasetId?: string }[];
      };
    const engine = engines?.items?.[0];
    if (!engine || engines.items?.length !== 1 || engine.id !== metrics.engine ||
        engine.metricsDatasetId !== metrics.id || engine.effectiveStatus !== 'ready') {
      throw Error('Automatic creation requires a ready lakehouse engine serving metrics. Review engines in Search.');
    }
  }
  if (target && (target.type !== 'cribl_search' || target.managedBy || target.engineDeleted ||
      target.engine !== metrics.engine || target.provider !== metrics.provider ||
      (configured === undefined && target.description !== description))) {
    throw Error('Cannot use ' + id + '. Verify the APM log dataset and its metrics engine before provisioning.');
  }
  const retentionDays = target ? target.retentionPeriod : EVENT_RETENTION_DAYS;
  if (!retentionDays || !Number.isSafeInteger(retentionDays) || retentionDays < 7) {
    throw Error('Check log retention in Search. APM needs at least seven days of incident history.');
  }
  return { id, engine: metrics.engine, provider: metrics.provider, retentionDays, action: target ? 'reuse' : 'create' };
}

/** Operator path only. Never patch, delete, or automatically retry a POST.
 * Inspect again at confirmation, including the metrics engine and provider. */
export async function provisionEventStorage(http: HttpClient, telemetry: string, approved: StoragePlan) {
  await checkMissingWriters(http);
  return prepareEventDataset(http, telemetry, approved);
}

export async function checkMissingWriters(http: HttpClient, visible: string[] = []) {
  // Collection access alone can hide saved searches. Check each known
  // writer through the item route before changing storage or settings.
  for (const id of eventSearches) {
    if (visible.includes(id)) continue;
    const path = savedSearchesPath(id);
    try {
      await http.get(path);
    } catch (err) {
      if (missingItem(err, path, 'Item not found')) continue;
    }
    throw Error('Could not confirm a new installation. Review ' + id + ' and Search permissions.');
  }
}

// Staging a destination for an existing installation does not rebind KV or
// touch any existing definition. Only an explicit operator request may call it.
export async function prepareEventDataset(http: HttpClient, telemetry: string, approved: StoragePlan, proposed?: string) {
  const plan = await inspectEventStorage(http, telemetry, undefined, proposed);
  if (plan.id !== approved.id || plan.action !== approved.action || plan.engine !== approved.engine ||
      plan.provider !== approved.provider || plan.retentionDays !== approved.retentionDays) throw Error('Event storage changed. Review a fresh preview.');
  if (plan.action === 'create') {
    try {
      await http.post(collection, { id: plan.id, type: 'cribl_search', provider: plan.provider, description,
        engine: plan.engine, retentionPeriod: plan.retentionDays,
        expectedRelativeTimeRange: { earliest: '-' + plan.retentionDays + 'd', latest: '1d' },
      });
    } catch {
      throw Error('Could not confirm creation of ' + plan.id + '. Check Search permissions and the dataset before retrying.');
    }
    const verified = await inspectEventStorage(http, telemetry, undefined, proposed);
    if (verified.action !== 'reuse' || verified.engine !== plan.engine || verified.provider !== plan.provider ||
        verified.retentionDays !== plan.retentionDays) {
      throw Error('Could not verify the new event dataset. Check Search before retrying.');
    }
  }
  return plan.id;
}
