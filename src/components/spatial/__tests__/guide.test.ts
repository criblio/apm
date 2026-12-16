import { describe, expect, it } from 'vitest';
import type { AgentRequest, AgentFrame } from '../../../api/agent';
import { toInventory } from '../../../api/placement';
import { guideMap, suggestions, suggestMap } from '../guide';
import { catalog, layout, placement, type World } from '../model';

const inventory = toInventory([
  {
    svc: 'checkout',
    instance_id: 'private-instance',
    host_id: 'private-host',
    pid: '12345678',
    requests: 120,
    p95_us: 10000,
  },
]);
const all = catalog(new Map(), new Map(), [], inventory);
const world: World = { ...layout(all, [], all[0]), placement: placement(inventory.items, all[0]) };
const selection = { id: 'checkout', mode: 'services' } as const;
function frame(args: object, name = 'navigate_map'): AgentFrame {
  return { kind: 'toolCalls', calls: [{ id: '1', function: { name, arguments: JSON.stringify(args) } }] };
}
const action = frame({ ref: 0, mode: 'host', instance: 0 });

describe('Map guide', () => {
  it('resolves opaque references locally and only offers one navigation tool', async () => {
    let request: AgentRequest | undefined;
    async function* send(req: AgentRequest) {
      request = req;
      yield action;
    }
    expect(await guideMap('Show me the host', world, selection, new AbortController().signal, send)).toEqual({
      id: 'checkout',
      mode: 'host',
      key: inventory.items[0].key,
    });
    expect(request?.context).toEqual({ resources: { availableDatasets: [] }, files: {} });
    expect(request?.tools?.map((t) => t.id)).toEqual(['navigate_map']);
    expect(JSON.stringify(request?.messages)).toContain('checkout');
    expect(JSON.stringify(request?.messages)).not.toMatch(/private-instance|private-host|12345678/);
  });
  it('ignores other tools, unknown references, extra parameters and multiple actions', async () => {
    for (const responses of [
      [frame({ ref: 0, mode: 'host' }, 'search')],
      [frame({ ref: 2, mode: 'services' })],
      [frame({ ref: 0, mode: 'host', instance: 1 })],
      [frame({ ref: 0, mode: 'services', url: 'invalid' })],
      [frame({ ref: 0, mode: 'edit' })],
      [action, action],
      [],
    ]) {
      async function* send() {
        yield* responses;
      }
      expect(await guideMap('test', world, selection, new AbortController().signal, send)).toBeUndefined();
    }
  });
  it('drops a partially streamed action on cancellation', async () => {
    const controller = new AbortController();
    async function* send() {
      yield action;
      controller.abort();
    }
    expect(await guideMap('test', world, selection, controller.signal, send)).toBeUndefined();
  });
});

describe('Contextual suggestions', () => {
  const inv = toInventory(
    ['a', 'b'].map((id, i) => ({
      svc: 'shop',
      cluster_uid: 'private-cluster',
      kube_ns: 'private-space',
      node_name: 'private-' + id,
      container_name: 'private-container',
      pod_uid: 'private-pod-' + id,
      pod_name: 'private-' + id,
      p95_us: 9000 * (i + 1),
    })),
  );
  const edges = [
    { parent: 'shop', child: 'db', kind: 'database' as const, callCount: 102, errorCount: 7, p95DurUs: 1400 },
  ];
  const all = catalog(new Map(), new Map(), edges, inv);
  const shop = all.find((e) => e.id === 'shop')!;
  const w = { ...layout(all, edges, shop), placement: placement(inv.items, shop) };
  const ref = w.data.findIndex((e) => e.id === 'shop');
  const focus = { id: 'shop', mode: 'placement' } as const;
  it('changes with edge evidence, the viewed stage and replica selection', () => {
    expect(suggestions(w, { id: 'shop', mode: 'services' })[0].label).toContain('7 errors');
    expect(suggestions(w, focus)[0].label).toContain('2 nodes');
    expect(suggestions(w, { id: 'shop', mode: 'pod' })[0].label).toContain('2 pods');
    const ui = suggestions(w, focus);
    const other = ui.find((o) => o.label.includes('p95'))!;
    expect(other.target.key).not.toBe(w.placement.active?.key);
    const next = { ...w, placement: placement(inv.items, shop, other.target.key) };
    expect(suggestions(next, other.target).find((o) => o.label.includes('p95'))!.label).not.toEqual(
      other.label,
    );
  });
  it('sends scoped numeric references, validates model suggestions and never accepts a Kubernetes host jump', async () => {
    let request: AgentRequest | undefined;
    async function* send(req: AgentRequest) {
      request = req;
      yield frame(
        {
          moves: [
            { ref, mode: 'pod', instance: 1, label: 'Compare faster pod' },
            { ref, mode: 'host', instance: 0, label: 'Unrelated instances' },
            { ref, mode: 'services', label: 'Open link', url: 'https://invalid.invalid' },
          ],
        },
        'suggest_map',
      );
    }
    const moves = await suggestMap(w, focus, new AbortController().signal, send);
    expect(moves).toEqual([
      { label: 'Compare faster pod', target: { id: 'shop', mode: 'pod', key: inv.items[1].key } },
    ]);
    expect(JSON.stringify(request)).not.toContain('private-');
    const data = JSON.parse(request!.messages[0].content as string);
    expect(data.view).toBe('placement');
    expect(data.services[ref].calls[0]).toMatchObject({ calls: 102, errors: 7 });
    expect(data.services[ref].instances[0].machine).not.toBe(data.services[ref].instances[1].machine);
  });
  it('drops stale responses after the user moves', async () => {
    const controller = new AbortController();
    async function* send() {
      yield frame({ moves: [{ ref, mode: 'nodes', label: 'Distribution' }] }, 'suggest_map');
      controller.abort();
    }
    expect(await suggestMap(w, focus, controller.signal, send)).toBeUndefined();
  });
});
