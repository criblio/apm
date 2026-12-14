import { afterEach, expect, it, vi } from 'vitest';
import { beginFault, currentVariant, setDemoFlag, type FlagConfig } from '../../../tests/helpers/flagd';
import { approvedIncident, runScenario } from '../../../eval/engine';
import { apmFrame, runQuery } from '../../../tests/helpers/apmApp';
import { openMetric } from '../../../eval/surfaces';

vi.mock('../../../tests/helpers/apmApp', () => ({ runQuery: vi.fn(), apmFrame: vi.fn() }));
vi.mock('../../../eval/surfaces', () => ({ openMetric: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('polls evidence serially within one budget and still checks late projections', async () => {
  vi.useFakeTimers();
  const read = vi.mocked(runQuery).mockImplementation(async query => query === 'fold' ? [{}] : []);
  const { wait, gotoApm, isolation } = exercise();
  const page = { isClosed: () => false, waitForTimeout: wait } as unknown as Parameters<typeof runScenario>[1];
  const result = runScenario({
    name: 'budget', expectedService: 'shop', telemetryWaitMs: 0, cooldownMs: 0, surfaceChecks: [],
    kqlChecks: ['state', 'history', 'fold'].map(query => ({
      query, surface: query, assertion: 'rowCountGt0', earliest: '-1h', latest: 'now',
      timeoutMs: 10_000, pollIntervalMs: 5_000,
    })),
  }, page, gotoApm, { skipInvestigator: true, isolation });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read.mock.calls.map(([query]) => query)).toEqual(['state', 'state', 'history', 'fold']);
  await expect(result).resolves.toMatchObject({
    surfaces: [{ detected: false }, { detected: false }, { detected: true }],
  });
});

function demo() {
  vi.stubEnv('FLAGD_UI_URL', 'http://demo.invalid');
  const flag = () => ({ defaultVariant: 'off', variants: { off: false, on: true, other: 2 } });
  const config: FlagConfig = { flags: { target: flag(), unrelated: flag() } };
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

function targetedDemo() {
  const state = demo();
  const flag = 'productCatalogFailure';
  const condition = { '==': [{ var: 'product_id' }, 'dynamic-product'] };
  state.config.flags[flag] = {
    defaultVariant: 'off', variants: { on: true, off: false },
    targeting: { if: [condition, 'off', 'off'] },
  };
  return { ...state, flag, condition };
}

it('targets only the configured product and detects an active branch even with the default off', async () => {
  const { config, flag, condition } = targetedDemo();
  const before = structuredClone(config);
  const restore = await beginFault(flag, 'on');
  expect(config.flags[flag]).toEqual({ ...before.flags[flag], targeting: { if: [condition, 'on', 'off'] } });
  expect(currentVariant(flag, config.flags[flag])).toBe('on');
  await expect(beginFault('unrelated', 'on')).rejects.toThrow('active');
  await restore();
  expect(config).toEqual(before);
  await setDemoFlag(flag, 'on');
  expect(currentVariant(flag, config.flags[flag])).toBe('on');
  await setDemoFlag(flag, 'off');
  expect(config).toEqual(before);
});

it('leaves unknown rules and concurrent product changes untouched', async () => {
  const { config, write, flag, condition } = targetedDemo();
  config.flags[flag].targeting = { if: [condition, 'off', 'on'] };
  await expect(beginFault(flag, 'on')).rejects.toThrow(/targeting/);
  await expect(setDemoFlag(flag, 'on')).rejects.toThrow(/targeting/);
  expect(write).not.toHaveBeenCalled();
  config.flags[flag].targeting = { if: [condition, 'off', 'off'] };
  const restore = await beginFault(flag, 'on');
  config.flags[flag].targeting = { if: [{ '==': [{ var: 'product_id' }, 'other'] }, 'on', 'off'] };
  await expect(restore()).rejects.toThrow('concurrent');
  expect(write).toHaveBeenCalledTimes(1);
});

it('rejects a product targeting change that was acknowledged but never applied', async () => {
  const { flag, write } = targetedDemo();
  write.mockReturnValueOnce(new Response());
  await expect(beginFault(flag, 'on')).rejects.toThrow('verify');
  expect(write).toHaveBeenCalledTimes(1);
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

it('adapts only reviewed scenarios to the runtime inventory and requires inbound traffic', async () => {
  const { planScenario } = await import('../../../eval/inventory');
  const { parseFlags } = await import('../../../tests/helpers/flagd');
  const { default: cart } = await import('../../../eval/scenarios/cartFailure');
  const { default: queue } = await import('../../../eval/scenarios/kafkaQueueProblems');
  const flag = (variant: string) => ({ defaultVariant: 'off', variants: { off: false, [variant]: true } });
  const services = [cart, queue].map(s => ({ svc: s.expectedService, requests: 2 }));
  const older = { flags: { cartFailure: flag('on') } };
  const newer = { flags: {
    cartFailure: flag('50%'), kafkaQueueProblems: flag('1sec'), emitRawPii: flag('on'), unseen: flag('on'),
    regionalSetting: { defaultVariant: 'local', variants: { local: 0 } },
  } };
  expect(planScenario(cart, parseFlags(older).flags, services)).toEqual({ variant: 'on' });
  expect(planScenario(cart, parseFlags({ data: newer }).flags, services)).toEqual({ variant: '50%' });
  expect(planScenario(queue, newer.flags, services)).toEqual({ variant: '1sec' });
  expect(planScenario(queue, older.flags, services).reason).toContain('absent');
  expect(planScenario(cart, newer.flags, [{ svc: 'cart', requests: 0 }]).reason).toContain('traffic');
  expect(planScenario(cart, { cartFailure: flag('100%') }, services).reason).toContain('Unsupported');
  expect(planScenario(cart, { cartFailure: { ...flag('on'), state: 'DISABLED' } }, services).reason).toContain('disabled');
  expect(() => parseFlags({ flags: { broken: {} } })).toThrow();
  expect(() => parseFlags(null)).toThrow();
});

it('discovers variant names with GET only, including unreviewed flags', async () => {
  const { discoverFlags } = await import('../../../tests/helpers/flagd');
  const { config, write } = demo();
  expect(await discoverFlags()).toEqual(config.flags);
  expect(write).not.toHaveBeenCalled();
});

function exercise() {
  const { config, write } = demo();
  const exposure = vi.fn<(activatedAt?: number) => Promise<{ reason?: string }>>();
  const wait = vi.fn(async (_ms: number) => {
    expect(config.flags.target.defaultVariant).toBe(_ms === 1 ? 'on' : 'off');
  });
  const page = { isClosed: () => false, waitForTimeout: wait } as unknown as Parameters<typeof runScenario>[1];
  const gotoApm = vi.fn();
  const isolation = { approved: new Set<string>(), faults: [] };
  const run = (stop?: AbortSignal) => runScenario({
    name: 'target', flag: 'target', variant: 'on', expectedService: 'shop', exposure,
    telemetryWaitMs: 1, cooldownMs: 2, surfaceChecks: [],
  }, page, gotoApm, { isolation, skipInvestigator: true, stop });
  return { exposure, wait, gotoApm, isolation, run, write, config, page };
}

it('rechecks only a verified metric after restoration, keeping the same group and recording the delay', async () => {
  const { page, wait, gotoApm, isolation, config, write } = exercise();
  const states: unknown[] = [];
  vi.mocked(openMetric).mockImplementation(async () => {
    states.push(config.flags.target.defaultVariant);
  });
  const visible = vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValueOnce(undefined);
  const app = { locator: () => ({ first: () => ({ waitFor: visible }) }) } as unknown as ReturnType<typeof apmFrame>;
  vi.mocked(apmFrame).mockReturnValue(app);
  const result = await runScenario({
    name: 'target', flag: 'target', variant: 'on', expectedService: 'shop',
    exposure: async start => start ? { metric: 'cart_latency' } : {},
    telemetryWaitMs: 1, cooldownMs: 2,
    surfaceChecks: [{ surface: 'overflow', page: 'metrics', groupBy: 'overflow',
      locator: '.row', assertion: 'visible', timeoutMs: 10 }],
  }, page, gotoApm, { isolation, skipInvestigator: true });
  expect(states).toEqual(['on', 'off']);
  expect(wait.mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(openMetric).mock.invocationCallOrder[1]);
  expect(openMetric).toHaveBeenLastCalledWith(app, 'cart_latency', 'shop', 'overflow');
  expect(write).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ surfaces: [{ detected: true, lateAfterMs: expect.any(Number) }] });
});

it('preserves a completed result only on deliberate interruption during cooldown', async () => {
  const { run, exposure, wait, config, page } = exercise();
  const stop = new AbortController();
  exposure.mockResolvedValue({});
  wait.mockImplementation(async ms => {
    if (ms === 1) return;
    expect(config.flags.target.defaultVariant).toBe('off');
    stop.abort();
    page.isClosed = () => true;
    throw new Error('browser closed');
  });
  await expect(run(stop.signal)).resolves.toMatchObject({ name: 'target', surfaces: [] });
});

it('leaves the demo alone when the baseline is ineligible', async () => {
  const { exposure, run, write, wait } = exercise();
  exposure.mockResolvedValueOnce({ reason: 'no orders' });
  await expect(run()).resolves.toEqual({ unscored: 'no orders' });
  expect(write).not.toHaveBeenCalled();
  expect(wait).not.toHaveBeenCalled();
});

it('restores and cools down without scoring or authorizing incident closure if the effect is absent', async () => {
  const { exposure, run, write, config, wait, gotoApm, isolation } = exercise();
  exposure.mockResolvedValueOnce({}).mockResolvedValueOnce({ reason: 'no effect' });
  await expect(run()).resolves.toEqual({ unscored: 'no effect' });
  expect(exposure).toHaveBeenNthCalledWith(2, expect.any(Number));
  expect(write).toHaveBeenCalledTimes(2);
  expect(config.flags.target.defaultVariant).toBe('off');
  expect(wait.mock.calls).toEqual([[1], [2]]);
  expect(gotoApm).not.toHaveBeenCalled();
  expect(isolation.faults).toEqual([]);
});

it('still verifies restoration if a post-activation telemetry query fails', async () => {
  const { exposure, run, write, config } = exercise();
  exposure.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('query failed'));
  await expect(run()).rejects.toThrow('query failed');
  expect(write).toHaveBeenCalledTimes(2);
  expect(config.flags.target.defaultVariant).toBe('off');
});
