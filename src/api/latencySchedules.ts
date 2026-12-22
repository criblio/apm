import { scheduledId, scheduledName } from './applicationScope.js';
import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';

export const latencyFamilies = [scheduledId('metric_req_lat_'), scheduledId('metric_op_lat_')];
type InventoryRow = { id: string; name?: string; query?: string; schedule?: unknown };

// Cribl can catch up an earlier slot immediately after changing cron.
// Pin the first eligible minute in migrated definitions. Carry forward
// only a validated integer, never text from an installed query.
function checkedMinute(seconds: number) {
  if (!Number.isSafeInteger(seconds) || seconds < 1_000_000_000 || seconds % 60 ||
      seconds > Date.now() / 1000) throw Error('Invalid latency schedule boundary.');
  return seconds;
}

export function firstLatencyMinute(query?: string) {
  const match = query?.match(/\n {4}\| where _time >= (\d+)\n {4}\| export to metrics /);
  return match ? checkedMinute(Number(match[1])) : undefined;
}

export function latencyQuerySince(query: string, seconds?: number) {
  if (seconds === undefined) return query;
  const exportLine = '\n    | export to metrics ';
  const split = query.split(exportLine);
  if (split.length !== 2 || firstLatencyMinute(query) !== undefined) throw Error('Unexpected latency query.');
  return split[0] + '\n    | where _time >= ' + checkedMinute(seconds) + exportLine + split[1];
}

export function groupedLatency(row: InventoryRow) {
  return latencyFamilies.some(prefix => row.id === prefix + 'p95') &&
    (row.name?.endsWith(' latency percentile gauges') || row.name?.endsWith(scheduledName(' latency percentile gauges')) ||
      row.query?.includes('| mv-expand quantile'));
}

export function latencyInventory(rows: InventoryRow[]) {
  return latencyFamilies.map(prefix => {
    const ids = ['p50', 'p95', 'p99'].map(label => prefix + label);
    const existing = rows.filter(row => ids.includes(row.id));
    const primary = existing.find(row => row.id === prefix + 'p95');
    const grouped = primary && groupedLatency(primary);
    const disabled = existing.filter(row =>
      (row.schedule as { enabled?: boolean } | undefined)?.enabled === false).map(row => row.id);
    const siblings = existing.filter(row => row !== primary);
    if (grouped && siblings.some(row => !disabled.includes(row.id))) {
      throw Error('Overlapping latency writers. Check ' + prefix + 'p50 and p99 in Search before applying.');
    }
    // A missing p95 with enabled siblings is an interrupted old install.
    // Keep existing disabled siblings for rollback and never recreate them
    // on a clean install. Never activate grouped writes by app upgrade.
    const bounds = new Map(existing.map(row => [row.id, firstLatencyMinute(row.query)]));
    return { prefix, split: !!existing.length && !grouped, disabled, bounds };
  });
}

export function selectLatencySchedules(plan: ProvisionedSearch[], split: ProvisionedSearch[],
  inventory: ReturnType<typeof latencyInventory>) {
  return plan.flatMap(row => {
    const family = inventory.find(item => row.id === item.prefix + 'p95');
    if (!family) return [row];
    const retained = split.filter(s => s.id.startsWith(family.prefix) &&
      (family.split || family.disabled.includes(s.id) && s.id !== row.id));
    return [...(family.split ? [] : [row]), ...retained.map(s => family.disabled.includes(s.id)
      ? { ...s, schedule: { ...s.schedule, enabled: false } } : s)]
      .map(s => ({ ...s, query: latencyQuerySince(s.query, family.bounds.get(s.id)) }));
  });
}
