import { isSameAsPlan, type ProvisionedSearch, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { decisionInputs, sources } from './decisionInputs.js';
import { ALERT_PREV_LOOKUP, INCIDENTS_LOOKUP, OP_BASELINES_LOOKUP, TRACE_ORIGINATORS_LOOKUP, getProvisioningPlan } from './provisionedSearches.js';

// Explicit opt-in per definition. No arbitrary prefix, caller-supplied KQL or stored query text.
// Never migrate a signal producer simply because its results feed the comparison.
const summary = 'criblapm__home_service_summary';
const operations = 'criblapm__svc_operations';
export const handoffIds = [decisionInputs.id, sources.edges, summary, operations,
  sources.alerts, sources.attachments, sources.members];
export function prerequisites(id: string) {
  if (id === sources.alerts) return [summary, operations];
  if (id === sources.attachments) return [sources.edges, sources.alerts];
  if (id === sources.members) return [sources.alerts, sources.attachments];
  return [];
}

export function requiredLookups(id: string) {
  if (id === summary) return [TRACE_ORIGINATORS_LOOKUP];
  if (id === sources.alerts) return [TRACE_ORIGINATORS_LOOKUP, ALERT_PREV_LOOKUP, OP_BASELINES_LOOKUP];
  if (id === sources.attachments) return [INCIDENTS_LOOKUP];
  return [];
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
