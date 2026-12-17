import { isSameAsPlan, type ProvisionedSearch, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { sources } from './decisionInputs.js';
import { TRACE_ORIGINATORS_LOOKUP, getProvisioningPlan } from './provisionedSearches.js';

// Explicit opt-in per definition. No arbitrary prefix, caller-supplied KQL or stored query text.
// Search checks export permission at creation. Keep writers and their private
// consumers with the operator until both creation and execution are verified.
const summary = 'criblapm__home_service_summary';
export const handoffIds = [sources.edges, summary, 'criblapm__svc_operations'];

export function requiredLookups(id: string) {
  return id === summary ? [TRACE_ORIGINATORS_LOOKUP] : [];
}

export function getHandoffPlan() {
  const plan = getProvisioningPlan();
  return handoffIds.map(id => {
    const search = plan.find(s => s.id === id);
    if (!search) throw Error('Missing APM plan entry.');
    return search;
  });
}

export type SearchRow = SavedSearchRow & {
  user?: string;
  appId?: string;
  isPrivate?: boolean;
  appOwner?: { appId: string; installationId: string };
};

const fields = new Set(['id', 'name', 'description', 'query', 'earliest', 'latest', 'sampleRate',
  'schedule', 'appId', 'displayUsername', 'user', 'isPrivate', 'appOwner']);
const scheduleFields = new Set(['enabled', 'cronSchedule', 'tz', 'keepLastN']);

export function ownership(want: ProvisionedSearch, row: SearchRow, installationId: string) {
  if (!installationId || row.id !== want.id || !isSameAsPlan(want, row) ||
      (row.isPrivate !== undefined && row.isPrivate !== true)) return 'review';
  if (row.appOwner !== undefined) {
    return row.appOwner?.appId === 'apm' && row.appOwner.installationId === installationId
      ? 'owned' : 'review';
  }
  // UI-originated requests can carry app attribution even if a user owns them.
  if (row.appId !== undefined && row.appId !== 'apm') return 'review';
  // Unknown fields can carry custom configuration that a recreate would discard.
  if (typeof row.user !== 'string' || !row.user.trim() || Object.keys(row).some(k => !fields.has(k)) ||
      Object.keys(row.schedule ?? {}).some(k => !scheduleFields.has(k))) return 'review';
  return 'legacy';
}
