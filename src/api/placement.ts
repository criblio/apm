import { kubernetes } from './kubernetes';
import { runQuery } from './cribl';
import { servicePlacement, placementUtilization } from './queries';
import { withGenerationSignal } from './queryGeneration';

type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
function numeric(v: unknown) {
  return text(v) && Number.isFinite(Number(v)) ? Number(v) : undefined;
}
function percent(v: unknown) {
  const n = numeric(v);
  return n !== undefined && n >= 0 && n <= 1 ? Math.round(n * 1000) / 10 : undefined;
}
function identity(row: Row) {
  const env = text(row.scope_env) || text(row.legacy_env);
  const cluster = text(row.cluster_uid);
  const node = text(row.node_name);
  const host = node || text(row.host_name) || text(row.host_id) || text(row.node_uid);
  // host.name is frequently a pod name. Never merge machines by display
  // name, PID, or unqualified node name.
  const machine = text(row.node_uid)
    ? ['node', text(row.node_uid)]
    : cluster && node
      ? ['cluster-node', cluster, node]
      : text(row.host_id)
        ? ['host', text(row.host_id)]
        : null;
  const hostKey = machine ? JSON.stringify([env, ...machine]) : undefined;
  const id = text(row.svc);
  const instance = text(row.instance_id);
  const pod = text(row.pod_uid);
  const pid = text(row.pid);
  const started = text(row.started);
  const scope = [env, cluster || text(row.cluster_name), text(row.scope_ns), id];
  const kube = kubernetes((key) => text(row[key]));
  const key = JSON.stringify([...scope, instance, pod, pid, started, hostKey, host, kube]);
  const metricKey = instance ? JSON.stringify([...scope, instance]) : undefined;
  return {
    id,
    kube,
    key,
    host,
    hostKey,
    metricKey,
    pid,
    instance,
    pod,
    started,
    env,
    namespace: text(row.scope_ns),
    first: numeric(row.first_seen),
    last: numeric(row.last_seen),
  };
}

export interface Instance extends ReturnType<typeof identity> {
  label: string;
  requests: number;
  errors: number;
  p95?: number;
  cpu?: number;
  hostCPU?: number;
  memory?: number;
}
export interface Inventory {
  items: Instance[];
  truncated: boolean;
  missing: Set<string>;
  metricError?: string;
}

export function overlap(a: ReturnType<typeof identity>, b: ReturnType<typeof identity>) {
  return (
    a.first !== undefined &&
    a.last !== undefined &&
    b.first !== undefined &&
    b.last !== undefined &&
    a.first <= b.last &&
    b.first <= a.last
  );
}
export function residents(items: Instance[], focus: Instance) {
  return items.filter(
    (item) =>
      item.key === focus.key ||
      (!focus.kube && !item.kube && focus.hostKey && item.hostKey === focus.hostKey && overlap(focus, item)),
  );
}
export function toInventory(rows: Row[], metrics: Row[] = []): Inventory {
  const missing = new Set<string>();
  const items: Instance[] = [];
  const samples = metrics.slice(0, 1000).map((m) => ({
    ...identity(m),
    hostCPU: percent(m.cpu),
    memory: percent(m.memory),
    cpu: percent(m.process_cpu),
  }));
  for (const row of rows.slice(0, 1000)) {
    const ident = identity(row);
    const { id, instance, pod, hostKey, pid, started } = ident;
    if (!id) continue;
    if (!instance && !pod && !ident.kube?.pod && !(pid && started && hostKey)) {
      missing.add(id);
      continue;
    }
    const label = (text(row.pod_name) || instance || pod || id) + (pid ? ' · PID ' + pid : '');
    const us = numeric(row.p95_us);
    items.push({
      ...ident,
      label,
      requests: numeric(row.requests) ?? 0,
      errors: numeric(row.errors) ?? 0,
      p95: us === undefined ? undefined : us / 1000,
    });
  }
  // Do not average aggregates or pick an arbitrary series on an ambiguous join.
  for (const item of items) {
    const matched = samples.filter((m) => overlap(m, item));
    const machine = matched.filter((m) => item.hostKey && item.hostKey === m.hostKey);
    const cpu = machine.filter((m) => m.hostCPU !== undefined);
    const mem = machine.filter((m) => m.memory !== undefined);
    if (cpu.length === 1) item.hostCPU = cpu[0].hostCPU;
    if (mem.length === 1) item.memory = mem[0].memory;
    const proc = matched.filter(
      (m) =>
        m.cpu !== undefined &&
        item.metricKey &&
        item.metricKey === m.metricKey &&
        (!m.hostKey || m.hostKey === item.hostKey) &&
        (!m.pid || m.pid === item.pid) &&
        (!m.pod || m.pod === item.pod),
    );
    if (proc.length === 1 && items.filter((r) => r.metricKey === item.metricKey).length === 1)
      item.cpu = proc[0].cpu;
  }
  items.sort((a, b) => (b.p95 ?? -1) - (a.p95 ?? -1) || a.key.localeCompare(b.key));
  return { items, missing, truncated: rows.length > 1000 || metrics.length > 1000 };
}

export async function loadPlacement(range: string, signal: AbortSignal): Promise<Inventory> {
  const scoped = withGenerationSignal(signal);
  const [spans, gauges] = await Promise.allSettled([
    runQuery(servicePlacement(), range, 'now', 1001, scoped),
    runQuery(placementUtilization(), range, 'now', 1001, scoped),
  ]);
  scoped.throwIfAborted();
  if (spans.status === 'rejected') throw spans.reason;
  const inventory = toInventory(spans.value, gauges.status === 'fulfilled' ? gauges.value : []);
  if (gauges.status === 'rejected')
    inventory.metricError = 'Utilization search failed. Check dataset access and retry.';
  return inventory;
}
