import { createStore } from '@criblio/app-utils/backend-state';
import { latencyInventory } from './latencySchedules.js';
import { earlyMarker } from './alertAuthority.js';
import { decisionInputs, sources } from './decisionInputs.js';

export const groups = {
  messaging: ['criblapm__sysarch_messaging_deps', 'criblapm__metric_messaging', 'criblapm__metric_msg_lat_p95'],
  comparison: [decisionInputs.id],
};

export function scheduleOptions(settings?: { omitMessaging?: unknown; omitComparison?: unknown } | null) {
  return { omitMessaging: settings?.omitMessaging === true, omitComparison: settings?.omitComparison === true };
}

export const optionsStore = createStore(scheduleOptions());

export function installedGroups(rows: { id: string; name?: string }[]) {
  const exists = (ids: string[]) => rows.some(row => ids.includes(row.id));
  const early = rows.some(row => row.id === sources.alerts && row.name === earlyMarker);
  return { early, latency: latencyInventory(rows), messaging: exists(groups.messaging), comparison: exists(groups.comparison) };
}

// Skipping a group only affects creation. A partially installed group must
// always be repaired, even after an interrupted Apply or a settings restore.
export function includeSchedule(id: string, installed: ReturnType<typeof installedGroups>, options = optionsStore.get()) {
  if (groups.messaging.includes(id)) return installed.messaging || !options.omitMessaging;
  if (groups.comparison.includes(id)) return installed.comparison || !options.omitComparison;
  return true;
}
