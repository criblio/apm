import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';

export const latencyFamilies = ['criblapm__metric_req_lat_', 'criblapm__metric_op_lat_'];
type InventoryRow = { id: string; name?: string; query?: string; schedule?: unknown };

export function groupedLatency(row: InventoryRow) {
  return latencyFamilies.some(prefix => row.id === prefix + 'p95') &&
    (row.name?.endsWith(' latency percentile gauges') || row.query?.includes('| mv-expand quantile'));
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
    return { prefix, split: !!existing.length && !grouped, disabled };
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
      ? { ...s, schedule: { ...s.schedule, enabled: false } } : s)];
  });
}
