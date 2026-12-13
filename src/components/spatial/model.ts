import { forceSimulation, forceX, forceY, forceLink, forceCollide, forceManyBody } from 'd3-force';
import type { DependencyEdge, ServiceSummary } from '../../api/types';
import { MIN_BASELINE_REQUESTS, serviceHealth, needsAttention, type HealthBucket } from '../../utils/health';
import { overlap, residents, type Instance, type Inventory } from '../../api/placement';

export interface Selection {
  id: string;
  key?: string;
  mode: 'services' | 'callers' | 'placement' | 'host';
  position?: number;
}

export function progress(view: Selection) {
  return view.position ?? (view.mode === 'host' ? 100 : view.mode === 'placement' ? 50 : 0);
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
  const max = maxDepth || 1;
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
  // Seed in dependency order and relax once. Paint and camera changes
  // never restart the simulation. Keep the layout independent of edge order.
  const points = nodes.map((e, i) => ({
    id: e.id,
    x: (depth.get(e.id)! / max - 0.5) * 20,
    y: Math.sin(2.4 * i) * 7,
  }));
  const pairs = candidates
    .map((e) => ({ source: e.parent, target: e.child }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  forceSimulation(points)
    .force('x', forceX<(typeof points)[number]>((p) => (depth.get(p.id)! / max - 0.5) * 20).strength(0.22))
    .force('y', forceY(0).strength(0.1))
    .force(
      'calls',
      forceLink<(typeof points)[number], (typeof pairs)[number]>(pairs)
        .id((p) => p.id)
        .distance(5.2)
        .strength(0.22),
    )
    .force('charge', forceManyBody().strength(-2))
    .force('spacing', forceCollide(2.35).iterations(3))
    .stop()
    .tick(110);
  function fit(axis: 'x' | 'y', limit: number) {
    const values = points.map((p) => p[axis]);
    const lo = Math.min(...values),
      hi = Math.max(...values);
    return (n: number) => (n - (hi + lo) / 2) * Math.min(1.35, limit / Math.max(1, hi - lo));
  }
  const fx = fit('x', 23),
    fy = fit('y', 14);
  // Normalizing a tall or wide layout can undo collision spacing. Separate
  // projected centers again inside the initial camera's safe area for labels.
  const projected = points.map((p) => ({ x: fx(p.x), y: fy(p.y) }));
  for (let pass = 0; pass < 24; pass++) {
    for (const [i, p] of projected.entries()) {
      for (let j = 0; j < i; j++) {
        const q = projected[j];
        const dx = p.x - q.x,
          dy = p.y - q.y;
        const distance = Math.hypot(dx, dy);
        if (distance >= 4.4) continue;
        const push = (4.4 - distance) / 2;
        const x = distance ? (push * dx) / distance : push,
          y = distance ? (push * dy) / distance : 0;
        p.x += x;
        p.y += y;
        q.x -= x;
        q.y -= y;
      }
    }
    for (const p of projected) {
      p.x = Math.max(-12, Math.min(12, p.x));
      p.y = Math.max(-7.6, Math.min(7.6, p.y));
    }
  }
  const data = nodes.map((node, i) => {
    const level = depth.get(node.id)!;
    const z = maxDepth ? (level / max - 0.5) * Math.min(10, maxDepth * 3.2) : 0;
    const perspective = 1 - z / 29;
    return { ...node, x: projected[i].x * perspective, y: projected[i].y * perspective, z, level };
  });
  return { data, links, route };
}

interface Placement {
  active?: Instance;
  siblings: Instance[];
  groups: { main: Instance; focused: Instance[]; visible: Instance[] }[];
  members: Instance[];
}
export function placement(items: Instance[], e: Entity, key?: string): Placement {
  const active =
    e.instances.find((r) => r.key === key) ?? e.instances.find((r) => r.hostKey) ?? e.instances[0];
  if (!active) return { active: undefined, siblings: [], groups: [], members: [] };
  const unique = (item: Instance) => item.hostKey || item.key;
  // Keep one host boundary per machine, even when replicas share a node.
  const siblings = [active];
  for (const item of e.instances) {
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
  return { active, siblings, groups, members };
}

export type Layout = ReturnType<typeof layout>;
export type Positioned = Layout['data'][number];
export interface World extends Layout {
  placement: ReturnType<typeof placement>;
}
