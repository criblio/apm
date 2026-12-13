import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleAgent, navigateWithAgent, validate } from './navigation.mjs';
import { callers, byId, links, depth, stages, residents, entities } from './fixture.mjs';

const ask = (q, current = 'payment', stream = sampleAgent, signal = new AbortController().signal) =>
  navigateWithAgent(stream, q, current, signal);
const command = (target, view) => ({ name: 'navigate_map', arguments: JSON.stringify({ target, view }) });

test('shared Copilot frame parsing navigates the same snapshot, with a reproducible next step', async () => {
  assert.deepEqual(await ask('What changed?', 'frontend'), { mode: 'services', id: 'payment', index: 1 });
  assert.deepEqual(await ask('Who calls checkout?'), { mode: 'callers', id: 'checkout', index: 1 });
  assert.deepEqual(await ask('Show hot host', 'cart'), { mode: 'host', id: 'payment', index: 1 });
  assert.equal((await ask('Hosts for cart')).id, 'cart');
  assert.equal((await ask('What changed around checkout?')).id, 'checkout');
  assert.equal(await ask('Restart shipping'), undefined);
  assert.deepEqual(await ask('Show worker-07', 'cart'), { id: 'cart', mode: 'host', index: 2 });
  assert.deepEqual(await ask('Show payment-01'), { id: 'payment', mode: 'placement', index: 0 });
  assert.equal(await ask('Show worker-99'), undefined);
  assert.equal(await ask('Show payment and checkout'), undefined);
  assert.equal(await ask('unknown'), undefined);
});

test('refuses absent entities, unknown operations, invalid views, extraneous instructions and inferred hosts', () => {
  const valid = command('payment', 'services');
  for (const fn of [
    null,
    { ...valid, name: 'run_search' },
    { ...valid, arguments: '{' },
    { ...valid, arguments: 'null' },
    {
      ...valid,
      arguments: JSON.stringify({ target: 'payment', view: 'services', url: 'https://example.invalid' }),
    },
    { ...valid, arguments: JSON.stringify({ target: 'payment', view: 'placement', instance: 42 }) },
    command('not-a-service', 'services'),
    command('checkout', 'delete'),
    command('cart-cache', 'placement'),
    command('inventory-db', 'host'),
  ])
    assert.equal(validate(fn), undefined);
});

test('model receives a single navigation tool, no raw host names, PIDs, trace data or dataset context', async () => {
  const stream = async function* (req) {
    assert.deepEqual(req.context, {});
    assert.deepEqual(
      req.tools.map((t) => t.id),
      ['navigate_map'],
    );
    assert.doesNotMatch(JSON.stringify(req), /worker-|trace_id|session\.id|process\.pid|run_search/);
    yield { kind: 'text', content: 'This prose must not change the selection' };
    yield { kind: 'toolCalls', calls: [{ function: command('payment', 'placement') }] };
  };
  assert.equal((await ask('inspect', 'checkout', stream)).mode, 'placement');
});

test('ambiguous streams and late results after navigation leave the scene untouched', async () => {
  const frame = { kind: 'toolCalls', calls: [{ function: command('payment', 'placement') }] };
  const abort = new AbortController();
  for (const fn of [
    async function* () {
      yield frame;
      yield frame;
    },
    async function* () {
      yield { ...frame, calls: [...frame.calls, ...frame.calls] };
    },
    async function* () {
      yield frame;
      abort.abort();
    },
  ])
    assert.equal(await ask('why', 'cart', fn, abort.signal), undefined);
});

test('paths are transitive, and database peers have no invented process or host', () => {
  assert.deepEqual([...callers('payment')], ['payment', 'checkout', 'frontend', 'gateway']);
  for (const l of links) {
    assert.ok(byId.has(l.parent) && byId.has(l.child));
    if (l.kind === 'database') assert.deepEqual(byId.get(l.child).instances, []);
  }
});

test('stage order follows every edge, independent of the input order', () => {
  assert.deepEqual(
    [...callers('payment')].map((id) => depth.get(id)),
    [3, 2, 1, 0],
  );
  assert.deepEqual(stages([...byId.keys()], [...links].reverse()), depth);
  for (const { parent, child } of links) assert.ok(depth.get(parent) < depth.get(child));
  assert.throws(
    () =>
      stages(
        ['x', 'y'],
        [
          { parent: 'x', child: 'y' },
          { parent: 'y', child: 'x' },
        ],
      ),
    /cyclic/,
  );
});
test('each process keeps a unique identity when moving between service and host', () => {
  const all = entities.flatMap((e) => e.instances);
  const hosts = new Set(all.map((r) => r.host));
  assert.equal(all.length, 39);
  assert.equal(hosts.size, 17);
  assert.deepEqual(
    residents('worker-07').map((x) => x.item.id),
    ['frontend-02', 'payment-02', 'email-01', 'cart-03'],
  );
  assert.deepEqual(
    new Set(
      [...hosts].flatMap((host) => residents(host).map(({ id, index }) => byId.get(id).instances[index])),
    ),
    new Set(all),
  );
});
test('a host question retains the chosen process when it is not the slowest replica', async () => {
  const result = await navigateWithAgent(
    sampleAgent,
    'What shares this host?',
    'cart',
    new AbortController().signal,
    2,
  );
  assert.deepEqual(result, { id: 'cart', mode: 'host', index: 2 });
  assert.equal(byId.get(result.id).instances[result.index].host, 'worker-07');
});
