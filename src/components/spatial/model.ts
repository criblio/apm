import type { DependencyEdge, ServiceSummary } from '../../api/types';
import { MIN_BASELINE_REQUESTS, serviceHealth, needsAttention, type HealthBucket } from '../../utils/health';
import { overlap, residents, type Instance, type Inventory } from '../../api/placement';

export interface Selection {
  id: string;
  key?: string;
  mode: 'services' | 'callers' | 'placement' | 'host' | 'pod';
  byNode?: boolean;
  position?: number;
}

export function progress(view: Selection) {
  return (
    view.position ?? (view.mode === 'host' || view.mode === 'pod' ? 100 : view.mode === 'placement' ? 50 : 0)
  );
}
export interface Entity {
  id: string;
  summary?: ServiceSummary;
  previous?: ServiceSummary;
  peer: boolean;
  bucket: HealthBucket;
  status: string;
  instances: Instance[];
}

export function catalog(
  services: ReadonlyMap<string, ServiceSummary>,
  previous: ReadonlyMap<string, ServiceSummary>,
  edges: DependencyEdge[],
  inventory?: Inventory,
) {
  const names = new Set<string>(services.keys());
  const peers = new Set<string>();
  const observed = new Set<string>(names);
  for (const [id, s] of previous)
    if (s.requests >= MIN_BASELINE_REQUESTS) {
      names.add(id);
      observed.add(id);
    }
  for (const { parent, child, kind } of edges) {
    names.add(parent);
    names.add(child);
    observed.add(parent);
    (kind === 'database' ? peers : observed).add(child);
  }
  const byService = new Map<string, Instance[]>();
  for (const item of inventory?.items ?? []) {
    names.add(item.id);
    observed.add(item.id);
    if (!byService.has(item.id)) byService.set(item.id, []);
    byService.get(item.id)!.push(item);
  }
  const all = [...names].filter(Boolean).map((id) => {
    const summary = services.get(id),
      prior = previous.get(id);
    const { bucket, label } = serviceHealth(summary, prior);
    const peer = peers.has(id) && !observed.has(id);
    const status = peer
      ? 'Client observations only'
      : !summary && bucket === 'idle'
        ? 'No service samples'
        : label;
    return { id, summary, previous: prior, peer, bucket, status, instances: byService.get(id) ?? [] };
  });
  return all.sort(
    (a, b) =>
      Number(needsAttention(b.bucket)) - Number(needsAttention(a.bucket)) ||
      Number(b.bucket === 'critical') - Number(a.bucket === 'critical') ||
      (b.summary?.requests ?? 0) - (a.summary?.requests ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

export function upstream(id: string, links: DependencyEdge[]) {
  const incoming = new Map<string, Set<string>>();
  for (const edge of links) {
    if (!incoming.has(edge.child)) incoming.set(edge.child, new Set());
    incoming.get(edge.child)!.add(edge.parent);
  }
  const visit = new Set([id]);
  for (const name of visit) for (const parent of incoming.get(name) ?? []) visit.add(parent);
  return visit;
}

// Keep each cycle in one stage. The working set is bounded, so computing
// reachability per node also lets us place disconnected services safely.
export function stages(ids: string[], links: DependencyEdge[]) {
  const ancestors = new Map(ids.map((id) => [id, upstream(id, links)]));
  const result = new Map<string, number>();
  function stage(id: string): number {
    if (result.has(id)) return result.get(id)!;
    let value = 0;
    for (const parent of ancestors.get(id) ?? []) {
      if (ancestors.has(parent) && !ancestors.get(parent)!.has(id))
        value = Math.max(value, stage(parent) + 1);
    }
    result.set(id, value);
    return value;
  }
  ids.forEach(stage);
  return result;
}

export const MAX_NODES = 32;
const MAX_LINKS = 80;
export function layout(all: Entity[], edges: DependencyEdge[], selected: Entity) {
  // Prioritize the selected neighborhood in a dense fleet. The picker always
  // offers the full inventory, even when node labels overlap or are culled.
  const incoming = upstream(selected.id, edges);
  const adjacent = new Set<string>();
  for (const e of edges) {
    if (e.parent === selected.id) adjacent.add(e.child);
    if (e.child === selected.id) adjacent.add(e.parent);
  }
  const rank = (id: string) => (id === selected.id ? 0 : adjacent.has(id) ? 1 : incoming.has(id) ? 2 : 3);
  const nodes =
    all.length > MAX_NODES ? [...all].sort((a, b) => rank(a.id) - rank(b.id)).slice(0, MAX_NODES) : [...all];
  const visible = new Set(nodes.map((n) => n.id));
  const candidates = edges.filter(
    (e) => e.child !== e.parent && visible.has(e.child) && visible.has(e.parent),
  );
  const depth = stages([...visible], candidates);
  const maxDepth = Math.max(...depth.values(), 0);
  const links = candidates
    .sort(
      (a, b) =>
        Math.min(rank(a.parent), rank(a.child)) - Math.min(rank(b.parent), rank(b.child)) ||
        b.callCount - a.callCount ||
        a.parent.localeCompare(b.parent) ||
        a.child.localeCompare(b.child),
    )
    .slice(0, MAX_LINKS);
  const route = upstream(selected.id, links);
  nodes.sort((a, b) => depth.get(a.id)! - depth.get(b.id)! || a.id.localeCompare(b.id));
  const data = spreadBranches(nodes, depth, maxDepth, candidates);
  return { data, links, route };
}

// X follows the dependency order. Branches occupy different azimuths and
// radii around that axis. Keep the initial camera oblique so depth is visible
// before the first orbit. Only the bounded, deterministic layout runs here.
export const OVERVIEW_YAW = -0.42;
export const OVERVIEW_PITCH = 0.32;
function spreadBranches(
  nodes: Entity[],
  depth: Map<string, number>,
  levels: number,
  edges: DependencyEdge[],
) {
  const degree = new Map<string, number>();
  for (const e of edges) for (const id of [e.parent, e.child]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const stages = new Map<number, Entity[]>();
  for (const n of nodes) {
    const level = depth.get(n.id)!;
    if (!stages.has(level)) stages.set(level, []);
    stages.get(level)!.push(n);
  }
  const width = Math.min(34, levels * 9 + Math.min(11, nodes.length));
  const points = nodes.map((node, i) => {
    const level = depth.get(node.id)!;
    const layer = stages.get(level)!;
    const index = layer.indexOf(node);
    const angle = 2.39996 * index + level * 1.77 + 0.6;
    const alone = !degree.has(node.id);
    const radius =
      nodes.length === 1
        ? 0
        : alone
          ? 9
          : Math.min(9, 2.4 + Math.sqrt(layer.length) * 2.2) *
            (degree.get(node.id)! > 4 ? 0.33 : layer.length === 1 ? 0.6 : 0.95);
    // Give wide fan-outs room along X too. Disconnected services belong on
    // the perimeter, with no implied upstream or downstream position.
    const x = alone
      ? nodes.length === 1
        ? 0
        : 14 * Math.cos(i * 2.4)
      : (levels ? width * (level / levels - 0.5) : 0) + Math.sin(index * 1.7) * Math.min(layer.length - 1, 4);
    const y = radius * Math.sin(angle) * 0.8;
    const z = radius * Math.cos(angle) * 1.3;
    return { ...node, x, y, z, level };
  });
  const anchors = points.map(({ x, y, z }) => ({ x, y, z }));
  const byId = new Map(points.map((p) => [p.id, p]));
  const pairs = edges
    .map((e) => [byId.get(e.parent)!, byId.get(e.child)!])
    .sort(([a, b], [c, d]) => a.id.localeCompare(c.id) || b.id.localeCompare(d.id));
  const sx = Math.sin(OVERVIEW_YAW),
    cx = Math.cos(OVERVIEW_YAW);
  const sy = Math.sin(OVERVIEW_PITCH),
    cy = Math.cos(OVERVIEW_PITCH);
  for (let pass = 0; pass < 64; pass++) {
    // Pull connected branches together without flattening their depth.
    const cooling = 1 - pass / 64;
    for (const [i, p] of points.entries()) {
      const a = anchors[i];
      p.x += (a.x - p.x) * 0.12 * cooling;
      p.y += (a.y - p.y) * 0.06 * cooling;
      p.z += (a.z - p.z) * 0.08 * cooling;
    }
    for (const [a, b] of pairs) {
      const dy = (a.y - b.y) * 0.014 * cooling,
        dz = (a.z - b.z) * 0.012 * cooling;
      a.y -= dy;
      b.y += dy;
      a.z -= dz;
      b.z += dz;
    }
    // Resolve overlaps along the initial camera's right and up axes in
    // world space. Retain the separation along the viewing direction.
    for (const [i, p] of points.entries())
      for (let j = 0; j < i; j++) {
        const q = points[j];
        const dx = p.x - q.x,
          dy = p.y - q.y,
          dz = p.z - q.z;
        const u = dx * cx - dz * sx,
          v = dy * cy - (dx * sx + dz * cx) * sy;
        const distance = Math.hypot(u, v);
        if (distance >= 5.2) continue;
        const push = (5.2 - distance) * 0.42;
        const right = distance ? (push * u) / distance : push,
          up = distance ? (push * v) / distance : 0;
        const x = right * cx - up * sx * sy,
          y = up * cy,
          z = -right * sx - up * cx * sy;
        p.x += x;
        p.y += y;
        p.z += z;
        q.x -= x;
        q.y -= y;
        q.z -= z;
      }
  }
  return points;
}

export function inside(row?: Instance): Selection['mode'] {
  if (row?.kube) return row.kube.pod ? 'pod' : 'placement';
  return row?.hostKey ? 'host' : 'placement';
}

export function processLabel(row: Instance) {
  const name = row.kube?.container || row.instance;
  return [name, row.pid ? 'PID ' + row.pid : ''].filter(Boolean).join(' · ') || 'Entry spans';
}

interface Placement {
  scope: Instance[];
  podSizes?: Map<string, number>;
  byNode?: boolean;
  active?: Instance;
  siblings: Instance[];
  groups: { main: Instance; focused: Instance[]; visible: Instance[] }[];
  members: Instance[];
}
export function placement(items: Instance[], e: Entity, key?: string, byNode = false): Placement {
  const active =
    e.instances.find((r) => r.key === key) ??
    e.instances.find((r) => r.kube?.pod) ??
    e.instances.find((r) => r.hostKey) ??
    e.instances[0];
  if (!active) return { active: undefined, scope: [], siblings: [], groups: [], members: [] };
  if (active.kube) {
    // Only this service in the chosen cluster, namespace and workload.
    // Node placement is a second way to group these same pods.
    const rows = e.instances.filter((r) => r.kube?.workloadKey === active.kube!.workloadKey);
    const pods = new Map<string, Instance[]>();
    for (const row of rows) {
      const pod = row.kube!.podKey || row.key;
      if (!pods.has(pod)) pods.set(pod, []);
      pods.get(pod)!.push(row);
    }
    const members = pods.get(active.kube.podKey || active.key)!;
    const scope = [...pods.values()].map((group) => (group === members ? active : group[0]));
    const siblings = scope.slice(0, 6);
    if (!siblings.includes(active)) siblings[5] = active;
    const groups = siblings.map((main) => {
      const observations = pods.get(main.kube!.podKey || main.key)!;
      const visible = [main, ...observations.filter((r) => r !== main)].slice(0, 12);
      return { main, focused: [main], visible };
    });
    const podSizes = new Map([...pods].map(([key, rows]) => [key, rows.length]));
    return { active, siblings, groups, members, scope, podSizes, byNode: byNode && !!active.kube.node };
  }
  const scope = e.instances.filter((r) => !r.kube);
  const unique = (item: Instance) => item.hostKey || item.key;
  // Keep one host boundary per machine, even when replicas share a node.
  const siblings = [active];
  for (const item of scope) {
    if (item === active) continue;
    // A rolling deploy can put different generations on the same host.
    // Don't draw both inside the host unless the observations overlap.
    const anchor = siblings.find((r) => unique(item) === unique(r));
    if (!anchor || overlap(anchor, item)) siblings.push(item);
    if (siblings.length === 3) break;
  }
  const members = residents(items, active);
  const groups = Array.from(new Set(siblings.map(unique)), (host) => {
    const focused = siblings.filter((s) => unique(s) === host);
    const main = focused[0];
    const others = residents(items, main).filter((r) => !focused.includes(r));
    const visible = [...focused, ...others].slice(0, 12).sort((a, b) => a.key.localeCompare(b.key));
    return { main, focused, visible };
  });
  return { active, siblings, groups, members, scope };
}

export type Layout = ReturnType<typeof layout>;
export type Positioned = Layout['data'][number];
export interface World extends Layout {
  placement: ReturnType<typeof placement>;
}
