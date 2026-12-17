import { isSameAsPlan, type ProvisionedSearch, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { decisionInputs } from './decisionInputs.js';

// Explicit opt-in per definition. No arbitrary prefix, caller-supplied KQL or mutable KV plan.
// Never migrate a signal producer simply because its results feed the comparison.
export const handoffPlan: readonly ProvisionedSearch[] = [decisionInputs];

export type SearchRow = SavedSearchRow & {
  user?: string;
  isPrivate?: boolean;
  appOwner?: { appId: string; installationId: string };
};

const fields = new Set(['id', 'name', 'description', 'query', 'earliest', 'latest', 'sampleRate',
  'schedule', 'displayUsername', 'user', 'isPrivate', 'appOwner']);
const scheduleFields = new Set(['enabled', 'cronSchedule', 'tz', 'keepLastN']);

export function ownership(want: ProvisionedSearch, row: SearchRow, installationId: string) {
  if (!installationId || row.id !== want.id || !isSameAsPlan(want, row) ||
      (row.isPrivate !== undefined && row.isPrivate !== true)) return 'review';
  if (row.appOwner !== undefined) {
    return row.appOwner?.appId === 'apm' && row.appOwner.installationId === installationId
      ? 'owned' : 'review';
  }
  // Unknown fields can carry custom configuration that a recreate would discard.
  if (typeof row.user !== 'string' || !row.user.trim() || Object.keys(row).some(k => !fields.has(k)) ||
      Object.keys(row.schedule ?? {}).some(k => !scheduleFields.has(k))) return 'review';
  return 'legacy';
}
