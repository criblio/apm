import { describe, it, expect } from 'vitest';
import type { DependencyEdge, ServiceSummary } from '../../../api/types';
import { toInventory, residents } from '../../../api/placement';
import { layout, catalog, stages, MAX_NODES, inside, placement, upstream } from '../model';

const edge = (parent: string, child: string, kind: DependencyEdge['kind'] = 'rpc'): DependencyEdge => ({
  parent,
  child,
  kind,
  callCount: 50,
  errorCount: 0,
  p95DurUs: 128,
});
const summary = (service: string): ServiceSummary => ({
  service,
  requests: 2000,
  errors: 80,
  errorRate: 0.04,
  p50Us: 80,
  p95Us: 180,
  p99Us: 490,
});
const services = (...ids: string[]) => new Map(ids.map((id) => [id, summary(id)]));
const item = (svc: string, n = 0) => ({
  svc,
  instance_id: svc + '-' + n,
  host_id: 'machine',
  first_seen: 4,
  last_seen: 30,
  p95_us: 3000,
  requests: 10,
  pid: '1',
});

describe('3D service map', () => {
  it('keeps cycles together and computes upstream depth without counting duplicate edges', () => {
    const ids = ['a', 'b', 'c', 'd', 'alone'];
    const links = [
      edge('a', 'b'),
      edge('b', 'c'),
      edge('c', 'b'),
      edge('c', 'd'),
      edge('c', 'd', 'messaging'),
      edge('d', 'd'),
    ];
    const depth = stages(ids, links);
    expect(ids.map((k) => depth.get(k))).toEqual([0, 1, 1, 2, 0]);
    expect([...upstream('d', links)]).toEqual(['d', 'c', 'b', 'a']);
  });
  it('includes disconnected and disappeared services and keeps steady errors out of alerts', () => {
    const all = catalog(services('a', 'b'), services('a', 'b', 'old'), [edge('a', 'store', 'database')]);
    expect(all.find((n) => n.id === 'store')?.peer).toBe(true);
    expect(all.find((n) => n.id === 'old')?.bucket).toBe('silent');
    expect(all.find((n) => n.id === 'b')?.bucket).toBe('watch');
    expect(
      catalog(services('store'), services(), [edge('a', 'store', 'database')]).find((e) => e.id === 'store')
        ?.peer,
    ).toBe(false);
  });
  it('keeps a selected long-tail service visible, caps work and lays out deterministically', () => {
    const ids = Array.from({ length: 300 }, (_, i) => 'name-' + i);
    const links = ids.slice(1).map((id, i) => edge(ids[i], id));
    const all = catalog(services(...ids), services(), links);
    const target = all.find((e) => e.id === ids.at(-1))!;
    const first = layout(all, links, target);
    expect(first.data).toHaveLength(MAX_NODES);
    expect(first.data.some((p) => p.id === target.id)).toBe(true);
    expect(first.data.every((p) => Number.isFinite(p.x + p.y + p.z))).toBe(true);
    expect(layout(all, [...links].reverse(), target).data).toEqual(first.data);
    expect(layout([target], [], target).data[0]).toMatchObject({ x: 0, y: 0, z: 0 });
  });
  it('does not join a PID or bare hostname across services, lifetimes or clusters', () => {
    const rows = [
      item('one'),
      item('two'),
      { ...item('three'), cluster_uid: 'another', node_name: 'machine' },
      { ...item('four'), first_seen: 40, last_seen: 60 },
      { ...item('five'), host_id: '', host_name: 'machine' },
      { ...item('six'), instance_id: '' },
      { ...item('seven'), scope_env: 'other' },
    ];
    const { items, missing } = toInventory(rows);
    expect(missing.has('six')).toBe(true);
    const anchor = items.find((r) => r.id === 'one')!;
    expect(residents(items, anchor).map((r) => r.id)).toEqual(['one', 'two']);
    expect(items.find((r) => r.id === 'five')?.hostKey).toBeUndefined();
    expect(anchor.cpu).toBeUndefined();
  });
  it('groups colocated replicas and reports absent, ambiguous and invalid utilization honestly', () => {
    const rows = [item('api'), item('api', 1), item('other')];
    const inv = toInventory(rows, [{ ...item('api'), cpu: 0, process_cpu: 0.47, memory: 10 }]);
    const e = catalog(services('api'), services(), [], inv).find((r) => r.id === 'api')!;
    const p = placement(inv.items, e, e.instances[0].key);
    expect(p.groups).toHaveLength(1);
    expect(p.groups[0].focused).toHaveLength(2);
    expect(p.members).toHaveLength(3);
    expect(p.active?.hostCPU).toBe(0);
    expect(p.active?.cpu).toBe(47);
    expect(p.active?.memory).toBeUndefined();
    const ambiguous = toInventory(rows, [
      { ...item('api'), cpu: 0.4 },
      { ...item('api'), cpu: 0.5 },
    ]);
    expect(ambiguous.items[0].hostCPU).toBeUndefined();
  });
  it('keeps replacements on the same host out of the active instance group', () => {
    const inventory = toInventory([item('api'), { ...item('api', 1), first_seen: 50, last_seen: 90 }]);
    const entity = catalog(services('api'), services(), [], inventory)[0];
    const p = placement(inventory.items, entity, inventory.items[0].key);
    expect(p.groups[0].visible).toEqual([p.active]);
    expect(entity.instances).toHaveLength(2);
  });
  it('uses a wide three-dimensional volume even for a single branching stage', () => {
    const branches = Array.from({ length: 12 }, (_, i) => 'branch' + i);
    const edges = branches.map((name) => edge('gateway', name));
    const all = catalog(services('gateway', ...branches), services(), edges);
    const { data } = layout(all, edges, all[0]);
    const layer = data.filter((p) => p.id !== 'gateway');
    const extent = (d: 'x' | 'y' | 'z') =>
      Math.max(...layer.map((p) => p[d])) - Math.min(...layer.map((p) => p[d]));
    expect(extent('x')).toBeGreaterThan(6);
    expect(extent('y')).toBeGreaterThan(8);
    expect(extent('z')).toBeGreaterThan(10);
    expect(data.find((p) => p.id === 'gateway')!.x).toBeLessThan(Math.min(...layer.map((p) => p.x)));
    expect(layout(all, edges.slice().reverse(), all[1]).data).toEqual(data);
  });

  it('keeps workload replicas across nodes and rollouts but excludes unrelated pods on the same worker', () => {
    const base = {
      ...item('shop'),
      cluster_uid: 'a',
      kube_ns: 'sales',
      scope_ns: 'shop-team',
      node_name: 'worker1',
      deployment_name: 'shop',
      replicaset_name: 'shop-a',
      pod_uid: 'uid-a',
      pod_name: 'pod-a',
    };
    const inv = toInventory([
      base,
      { ...base, container_name: 'sidecar' },
      { ...base, pod_uid: 'uid-b', pod_name: 'pod-b', replicaset_name: 'shop-b', node_name: 'worker2' },
      { ...base, svc: 'unrelated' },
      { ...base, kube_ns: 'dev' },
      { ...base, cluster_uid: 'b' },
      { ...base, deployment_name: 'other' },
      item('shop', 6),
    ]);
    const shop = catalog(services('shop'), services(), [], inv).find((e) => e.id === 'shop')!;
    const active = inv.items.find(
      (r) =>
        r.kube?.namespace === 'sales' &&
        r.kube.clusterId === 'a' &&
        r.kube.owners[0].name === 'shop' &&
        r.kube.pod === 'pod-a' &&
        r.id === 'shop',
    )!;
    const p = placement(inv.items, shop, active.key, true);
    expect(p.byNode).toBe(true);
    expect(p.scope).toHaveLength(2);
    expect(p.members).toHaveLength(2);
    expect(
      p.members.every(
        (r) => r.id === shop.id && r.namespace === 'shop-team' && r.kube?.namespace === 'sales',
      ),
    ).toBe(true);
    expect(inside(active)).toBe('pod');
    expect(p.groups.map((g) => g.main.kube?.node)).toEqual(['worker1', 'worker2']);
    const native = placement(inv.items, shop, shop.instances.find((r) => !r.kube)!.key);
    expect(native.members).toHaveLength(1);
    expect(inside(native.active)).toBe('host');
  });
  it('handles a pod without node info and never promotes partial cluster data to a host drill-down', () => {
    const { items } = toInventory([
      { svc: 'a', pod_name: 'random-hash', statefulset_name: 'store' },
      { ...item('b'), node_name: 'node', cluster_uid: 'cluster' },
    ]);
    const pod = items.find((r) => r.id === 'a')!;
    expect(pod.kube?.owners.map((o) => o.kind)).toEqual(['StatefulSet']);
    expect(inside(pod)).toBe('pod');
    expect(inside(items.find((r) => r.id === 'b'))).toBe('placement');
  });
  it('bounds dense hosts and preserves a chosen instance in the visible group', () => {
    const inv = toInventory(Array.from({ length: 32 }, (_, i) => item('api', i)));
    const e = catalog(services('api'), services(), [], inv)[0];
    const p = placement(inv.items, e, e.instances[30].key);
    expect(p.groups[0].visible).toContain(e.instances[30]);
    expect(p.groups[0].visible.length).toBe(12);
    expect(p.members).toHaveLength(32);
  });
});
