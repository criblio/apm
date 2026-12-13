import { describe, expect, it } from 'vitest';
import type { AgentRequest, AgentFrame } from '../../../api/agent';
import { toInventory } from '../../../api/placement';
import { guideMap } from '../guide';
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
