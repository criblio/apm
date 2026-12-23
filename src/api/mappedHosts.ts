import type { MetricSeries } from './metrics';
import { kqlStringLiteral } from './kqlSafety';
import { datasetQuery, serviceKey } from './telemetryMapping';

export interface Placement {
  id: string;
  name: string;
  first: number;
  last: number;
}
export const hostLimit = 20;
export function hostsQuery(view: string, service: string) {
  return (
    datasetQuery(view) +
    ' | where ' +
    serviceKey +
    '==' +
    kqlStringLiteral(service) +
    " | extend machine=tostring(resource.attributes['host.id']), label=tostring(resource.attributes['host.name'])" +
    ' | where isnotempty(machine) or isnotempty(label)' +
    ' | summarize first_seen=min(_time), last_seen=max(_time) by machine, label' +
    ' | sort by last_seen desc | limit ' +
    (hostLimit + 1)
  );
}

export function placements(rows: Record<string, unknown>[]) {
  const field = (s: unknown) => (typeof s === 'string' && s !== '-' && s.trim() ? s : '');
  return rows.slice(0, hostLimit).map((row) => {
    const first = Number(row.first_seen),
      last = Number(row.last_seen);
    const id = field(row.machine),
      name = field(row.label);
    if ((!id && !name) || !(first > 0 && last >= first && Number.isFinite(last)))
      throw Error('Incomplete host evidence.');
    return { first, last, id, name };
  });
}

export function hostQuery(id: string, cpu: boolean) {
  // Never issue a query for an empty, untrusted or pattern-based label.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.:_/-]{0,159}$/.test(id) || /^(?:unknown|null|none|undefined)$/i.test(id)) return;
  const selector = cpu
    ? 'system_cpu_utilization_ratio{state="idle"'
    : 'system_memory_utilization_ratio{state="used"';
  return selector + ',host_id=' + JSON.stringify(id) + '}';
}

// A result is usable only if all returned series describe one machine.
// CPU idle is averaged over cores per timestamp before converting to busy.
export function utilization(host: Placement, series: MetricSeries[], cpu: boolean) {
  if (
    !host.id ||
    !series.length ||
    series.some(
      ({ labels }) =>
        labels.host_id !== host.id ||
        labels.state !== (cpu ? 'idle' : 'used') ||
        (host.name && labels.host_name !== host.name),
    )
  )
    return;
  const keys = new Set(
    series.map(({ labels }) =>
      JSON.stringify(
        Object.entries(labels)
          .filter(([key]) => !cpu || key !== 'cpu')
          .sort(),
      ),
    ),
  );
  if (
    keys.size !== 1 ||
    new Set(series.map((s) => s.labels.cpu ?? '')).size !== series.length ||
    (!cpu && series.length !== 1)
  )
    return;
  const samples = new Map<number, number[]>();
  for (const row of series) {
    const seen = new Set<number>();
    for (const { t, v } of row.points) {
      if (t < host.first || t > host.last || !Number.isFinite(t) || !Number.isFinite(v) || v < 0 || v > 1)
        continue;
      if (seen.has(t)) return;
      seen.add(t);
      const values = samples.get(t) ?? [];
      values.push(v);
      samples.set(t, values);
    }
  }
  const means = Array.from(samples.values())
    .filter((v) => v.length === series.length)
    .map((v) => v.reduce((a, b) => a + b, 0) / v.length);
  if (!means.length) return;
  const ratio = means.reduce((a, b) => a + b, 0) / means.length;
  return Math.round((cpu ? 1 - ratio : ratio) * 1000) / 10;
}
