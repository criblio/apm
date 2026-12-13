import { afterEach, expect, it, vi } from 'vitest';
import { beginFault } from '../../../tests/helpers/flagd';
import { approvedIncident } from '../../../eval/engine';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function demo() {
  vi.stubEnv('FLAGD_UI_URL', 'http://demo.invalid');
  const flag = () => ({ defaultVariant: 'off', variants: { off: false, on: true, other: 2 } });
  const config = { flags: { target: flag(), unrelated: flag() } };
  const write = vi.fn((body: string) => {
    Object.assign(config, JSON.parse(body).data);
    return new Response();
  });
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
    init.method === 'POST' ? write(String(init.body)) : Response.json(config));
  return { config, write };
}

it('restores only the owned flag and preserves concurrent changes', async () => {
  const { config } = demo();
  const restore = await beginFault('target', 'on');
  expect(config.flags.target.defaultVariant).toBe('on');
  config.flags.unrelated.defaultVariant = 'other';
  await restore();
  expect(config.flags.target.defaultVariant).toBe('off');
  expect(config.flags.unrelated.defaultVariant).toBe('other');
});

it('rejects a successful POST that did not apply', async () => {
  const { write } = demo();
  write.mockReturnValueOnce(new Response());
  await expect(beginFault('target', 'on')).rejects.toThrow('verify');
});

it('stops instead of overwriting another operator’s flag change', async () => {
  const { config, write } = demo();
  const restore = await beginFault('target', 'on');
  config.flags.target.defaultVariant = 'other';
  await expect(restore()).rejects.toThrow('concurrent');
  await expect(beginFault('unrelated', 'on')).rejects.toThrow('active');
  expect(write).toHaveBeenCalledTimes(1);
});

it('requires explicit IDs or an approved matching service and fault interval', () => {
  const state = { approved: new Set(['inc:1']), faults: [{ service: 'ad', start: 1000, end: 3000 }] };
  const row = { incident_id: 'inc:2', svc: 'ad', opened_at: 2 };
  vi.stubEnv('EVAL_CLOSE_CREATED', '');
  expect(approvedIncident(row, state)).toBe(false);
  expect(approvedIncident({ incident_id: 'inc:1' }, state)).toBe(true);
  vi.stubEnv('EVAL_CLOSE_CREATED', 'true');
  expect(approvedIncident(row, state)).toBe(true);
  expect(approvedIncident({ ...row, svc: 'cart' }, state)).toBe(false);
  expect(approvedIncident({ ...row, opened_at: 4 }, state)).toBe(false);
});

it('separates faults that would otherwise reuse a firing alert', async () => {
  const { interleaveServices } = await import('../../../eval/order');
  const cases = ['ad', 'ad', 'ad', 'cart', 'email', 'payment', 'payment', 'product-catalog']
    .map(expectedService => ({ expectedService }));
  const order = interleaveServices(cases);
  expect(order.map(s => s.expectedService)).toEqual([
    'ad', 'cart', 'ad', 'email', 'ad', 'payment', 'product-catalog', 'payment',
  ]);
  expect(interleaveServices(cases.slice(0, 3))).toEqual(cases.slice(0, 3));
});
