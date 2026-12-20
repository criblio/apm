import type { SavedSearchRow } from '@criblio/app-utils/provisioner';
import type { AlertPolicy } from './alertAuthority.js';
import { sources } from './decisionInputs.js';
import { eventDatasetSetting } from './eventDataset.js';
import { eventSearches } from './eventStorage.js';

export type DatasetPair = { dataset: string; eventDataset: string };
type Binding = { id: string; target?: string; source?: string };

// Only carry verified dataset identifiers to the UI. Never include query
// text, arbitrary export expressions or creator details in the error.
function datasetId(value?: string) {
  if (!value || value.trim() !== value) return;
  try { return eventDatasetSetting(value); } catch { return; }
}

export class EventBindingConflict extends Error {
  readonly destination: string;
  readonly bindings: Binding[];
  readonly recovery?: DatasetPair;

  constructor(destination: string, bindings: Binding[], recovery?: DatasetPair) {
    const details = bindings.map(b => b.id + ' → ' + (b.target ?? 'unverified')).join(', ');
    super(recovery?.eventDataset === destination
      ? 'Installed searches use ' + recovery.dataset + '. Review the telemetry dataset in Configuration before starting over.'
      : 'Event destination changed. APM expects ' + destination + '. ' + details + '. Review event history in Configuration before provisioning.');
    this.destination = destination;
    this.bindings = bindings;
    this.recovery = recovery;
  }
}

/** Always stop provisioning on a different output, even if only one writer
 * is visible. A settings-only recovery requires agreement across all three.
 * The backend publication view reads events and carries telemetry in its
 * verified policy. Ordinary alert and deployment searches read spans. */
export function inspectEventBindings(rows: SavedSearchRow[], backend: AlertPolicy | undefined, destination: string, telemetry: string) {
  let mismatch = false;
  const bindings = eventSearches.map((id): Binding => {
    const row = rows.find(r => r.id === id);
    if (!row) return { id };
    const query = row.query ?? '';
    const input = /^dataset="([^"]+)"/.exec(query)?.[1];
    const view = backend && id === sources.alerts;
    const output = view ? input : /\| export tee=true to search "([^"]+)"\s*$/.exec(query)?.[1];
    if (output && output !== destination) mismatch = true;
    const source = view ? backend.dataset : input;
    return { id, target: datasetId(output), source: datasetId(source) };
  });
  const alerts = bindings.find(b => b.id === sources.alerts);
  const dataset = alerts?.source;
  const eventDataset = alerts?.target;
  const consistent = dataset && eventDataset && bindings.every(b =>
    b.target === eventDataset && b.source === (b.id === sources.attachments ? eventDataset : dataset));
  const installed = consistent ? { dataset, eventDataset } : undefined;
  if (installed && installed.dataset !== telemetry) mismatch = true;
  return mismatch ? new EventBindingConflict(destination, bindings, installed) : undefined;
}
