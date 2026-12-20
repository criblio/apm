import { cadenceToCron, getSearchCadence, offsetCron } from '@criblio/app-utils/cadence';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { isSameAsPlan, type ProvisionedSearch, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { maxRows, sources } from './decisionInputs.js';
import { ALERT_EVENT_DATATYPE, generatedDatatypePredicate } from './generatedEventContract.js';
import { kqlDatasetId } from './kqlSafety.js';
import { getEventDataset } from './eventDataset.js';
import { getLowVolumeMode } from './lowVolumeMode.js';

const marker = 'Cribl APM - backend alert results';
export const earlyMarker = marker + ' - early evaluation';
type Definition = SavedSearchRow & {
  appOwner?: { appId: string; installationId: string }; isPrivate?: boolean;
};
export type AlertPolicy = { dataset: string; eventDataset?: string; cadence: '5m' | '10m'; lowVolume: boolean; early?: true };

export function desiredPolicy(): AlertPolicy {
  const cadence = getSearchCadence();
  if (cadence !== '5m' && cadence !== '10m') throw Error('Backend alerts require a 5m or 10m cadence.');
  const dataset = kqlDatasetId(getCurrentDataset());
  const eventDataset = getEventDataset();
  return { dataset, ...(eventDataset !== dataset && { eventDataset }), cadence, lowVolume: getLowVolumeMode() };
}

export function publicationQuery(dataset: string, bucket?: number) {
  if (bucket !== undefined && (!Number.isSafeInteger(bucket) || bucket <= 0 || bucket % 300)) throw Error('Invalid alert bucket');
  const evaluation = bucket === undefined ? 'strcat("criblapm-eval:", tostring(bin(now(), 5m)))' : '"criblapm-eval:' + bucket + '"';
  return `dataset="${kqlDatasetId(dataset)}"
    | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where record_kind == "evaluation" and producer == "${sources.alerts}"
    | where isnull(is_canary) or tostring(is_canary) != "true"
    | where evaluation_id == ${evaluation}
    | where isnotempty(event_id)`;
}

/** The old writer ID is also the UI and incident pipeline's public result
 * contract. One minute after evaluation, expose only this bucket's commits. */
export function alertView({ dataset, eventDataset, cadence, lowVolume, early }: AlertPolicy): ProvisionedSearch {
  if (early && cadence !== '5m') throw Error('Restore standard evaluation before changing the alert cadence.');
  const source = eventDataset ? ', telemetry=' + kqlDatasetId(dataset) : '';
  return {
    id: sources.alerts, name: early ? earlyMarker : marker,
    description: 'Cribl APM: read-only backend alert snapshots (' + cadence + ', lowVolume=' + lowVolume + source + ').',
    query: publicationQuery(eventDataset ?? dataset),
    earliest: '-5m', latest: 'now', sampleRate: 1,
    schedule: { enabled: true, cronSchedule: offsetCron(cadenceToCron(cadence), 2), tz: 'UTC', keepLastN: 2 },
  };
}

// Only a deliberate operator change to the exact native, private definition
// authorizes this installation. Never take a destination or policy from KV,
// an incoming request, or a syntactically similar search.
export function installedPolicy(row: Definition, installationId: string): AlertPolicy | undefined {
  const target = /^dataset="([A-Za-z0-9_-]{1,128})"/.exec(row.query ?? '')?.[1];
  const telemetry = /, telemetry=([A-Za-z0-9_-]{1,128})\)\.$/.exec(row.description ?? '')?.[1];
  if (!target || telemetry === target || row.id !== sources.alerts || !installationId?.trim() ||
      (row.isPrivate !== undefined && row.isPrivate !== true) ||
      row.appOwner?.appId !== 'apm' || row.appOwner.installationId !== installationId) return;
  const early = row.name === earlyMarker;
  for (const cadence of ['5m', '10m'] as const) {
    if (early && cadence !== '5m') continue;
    for (const lowVolume of [true, false]) {
      const policy: AlertPolicy = { ...(early && { early: true }), dataset: telemetry ?? target, ...(telemetry && { eventDataset: target }), cadence, lowVolume };
      if (isSameAsPlan(alertView(policy), row)) return policy;
    }
  }
}

/** Ordinary provisioning must preserve the selected writer in either mode.
 * A drifted view requires operator review, never an automatic rollback. */
export function backendAlertPolicy(rows: Definition[]) {
  const row = rows.find(s => s.id === sources.alerts);
  if (!row || (row.name !== marker && row.name !== earlyMarker && !row.description?.startsWith('Cribl APM: read-only backend alert'))) return;
  const policy = installedPolicy(row, row.appOwner?.installationId ?? '');
  if (!policy) {
    throw Error('Review the backend alert results search and its owner before provisioning.');
  }
  return policy;
}

type Row = Record<string, unknown>;

/** A completed saved job can precede the arrival of the exported records.
 * Compare the entire key set with a later, independent dataset read. */
export function verifyPublication(published: Row[], durable: Row[], bucket: number) {
  const evaluation = 'criblapm-eval:' + bucket;
  const stored = new Map(durable.map(row => [row.event_id, row]));
  if (durable.some(r => r.snapshot_size != null) &&
      (durable.some(r => Number(r.snapshot_size) !== stored.size) || published.some(r => Number(r.snapshot_size) !== stored.size))) {
    throw Error('Incomplete sized alert publication.');
  }
  if (!published.length || published.length > maxRows || stored.size !== durable.length ||
      published.length !== stored.size) throw Error('Empty, incomplete or duplicate alert publication.');
  for (const row of published) {
    const event = stored.get(row.event_id);
    if (!event || row.evaluation_id !== evaluation || typeof row.alert_id !== 'string' ||
        row.event_id !== 'criblapm:alert:' + evaluation + ':' + row.alert_id ||
        ['evaluation_id', 'alert_id', 'alert_status', 'event_type', 'fire_count', 'consecutive_bad',
          'consecutive_good', 'signal_type', 'curr_requests', 'curr_errors', 'is_bad']
          .some(key => row[key] == null || event[key] !== row[key])) throw Error('Alert publication mismatch.');
    stored.delete(row.event_id);
  }
}
