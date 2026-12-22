import { scheduledId } from './applicationScope.js';
import { derivedName } from './eventDataset.js';
import { isSameAsPlan, type ProvisionedSearch, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { decisionInputs, sources } from './decisionInputs.js';
import { installedPolicy } from './alertAuthority.js';
import { ALERT_PREV_LOOKUP, INCIDENTS_LOOKUP, OP_BASELINES_LOOKUP, TRACE_ORIGINATORS_LOOKUP, getProvisioningPlan } from './provisionedSearches.js';

// Explicit opt-in per definition. No arbitrary prefix, caller-supplied KQL or stored query text.
// Incident migration needs a long-lived operator process to verify recovery.
const summary = scheduledId('home_service_summary');
const operations = scheduledId('svc_operations');
export const handoffIds = [sources.edges, summary, operations, sources.alerts, decisionInputs.id];
export const incidentExport = scheduledId('incidents_export');
export const operatorIds = [...handoffIds, sources.attachments, sources.members, incidentExport];

export function prerequisites(id: string): string[] {
  if (id === sources.alerts) return [summary, operations];
  if (id === decisionInputs.id) return [sources.alerts, sources.edges];
  if (id === sources.attachments) return [sources.alerts, sources.edges];
  if (id === sources.members) return [sources.alerts, sources.attachments];
  if (id === incidentExport) return [sources.members];
  return [];
}

export function requiredLookups(id: string) {
  if (id === sources.attachments || id === incidentExport) return [INCIDENTS_LOOKUP].map(derivedName);
  if (id === sources.alerts) return [TRACE_ORIGINATORS_LOOKUP, ALERT_PREV_LOOKUP, OP_BASELINES_LOOKUP].map(derivedName);
  return id === summary ? [derivedName(TRACE_ORIGINATORS_LOOKUP)] : [];
}

export function getHandoffPlan(operator = false) {
  const plan = getProvisioningPlan();
  return (operator ? operatorIds : handoffIds).map(id => {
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
  if (want.id === sources.alerts && installedPolicy(row, installationId)) return 'owned';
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
