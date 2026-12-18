import { afterEach, expect, it, vi } from 'vitest';
import { getCurrentDataset, setCurrentDataset } from '@criblio/app-utils/backend-state';
import { queryInstant } from '@criblio/app-utils/metrics';
import { additionalScenarios, inventoryOnly } from '../../../eval/demoScenarios';
import { cartOverflow, exposureQuery, exposureReason } from '../../../eval/exposure';
import { planScenario } from '../../../eval/inventory';
import { nativeMetrics, nodeCatalog } from '../../../eval/nativeMetrics';
import legacy from '../../../eval/scenarios/llmRateLimitError';
import readiness from '../../../eval/scenarios/failedReadinessProbe';
import unreachable from '../../../eval/scenarios/paymentUnreachable';
import { runQuery } from '../../../tests/helpers/apmApp';

vi.mock('../../../tests/helpers/apmApp', () => ({ runQuery: vi.fn() }));
vi.mock('../../../eval/nativeMetrics', () => ({ nativeMetrics: vi.fn(), nodeCatalog: vi.fn() }));
vi.mock('@criblio/app-tooling/playwright', () => ({ criblCredentialsFromEnv: () => ({}) }));
vi.mock('@criblio/app-utils/provisioner', () => ({ createNodeMetricsTransport: vi.fn() }));
vi.mock('@criblio/app-utils/metrics', () => ({ queryInstant: vi.fn() }));

const dataset = getCurrentDataset();
afterEach(() => {
  setCurrentDataset(dataset);
  vi.resetAllMocks();
});

const flag = (variant: string) => ({ defaultVariant: 'off', variants: { off: false, [variant]: true } });
const services = [...additionalScenarios, legacy].map(s => ({ svc: s.expectedService, requests: 5 }));

it('plans only the observed and reviewed combinations across both demo catalogs', () => {
  const older = { llmRateLimitError: flag('on') };
  const newer = {
    aiSlowResponse: flag('5sec'), intlShippingSlowdown: flag('5sec'),
    aiRunawayAgent: flag('on'), cartMetricCardinalityOverflow: flag('on'),
    kafkaConsumerDead: flag('on'), productCatalogLockContention: flag('on'),
    valkeyMemoryPressure: flag('on'),
  };
  expect(planScenario(legacy, older, services)).toEqual({ variant: 'on' });
  expect(planScenario(legacy, newer, services, true).reason).toMatch(/absent/);
  expect(additionalScenarios.map(s => s.name).sort()).toEqual(Object.keys(newer).sort());
  for (const scenario of additionalScenarios) {
    expect(planScenario(scenario, older, services, true).reason).toMatch(/absent/);
    expect(planScenario(scenario, newer, [], true).reason).toMatch(/traffic/);
    expect(planScenario(scenario, newer, services, true)).toEqual({ variant: scenario.variant });
    expect(scenario.exposure).toBeTypeOf('function');
    if (['aiRunawayAgent', 'valkeyMemoryPressure'].includes(scenario.name)) {
      expect(scenario.surfaceChecks.map(check => check.page)).toEqual(['services', 'serviceErrors', 'systemArch']);
    } else {
      expect(scenario.surfaceChecks).toHaveLength(1);
    }
    const plan = planScenario(scenario, newer, services);
    if (['aiSlowResponse', 'intlShippingSlowdown'].includes(scenario.name)) {
      expect(plan).toEqual({ variant: '5sec' });
    } else {
      expect(plan.reason).toMatch(/explicit/);
    }
  }
});

it.each(['emitRawPii', 'webInteractionSlowdown', 'imageSlowLoad', 'llmInaccurateResponse'])(
  'keeps %s inventory-only even if a matching exercise is proposed', name => {
    const proposed = { flag: name, variant: 'on', expectedService: 'cart' };
    expect(inventoryOnly.has(name)).toBe(true);
    expect(planScenario(proposed, { [name]: flag('on') }, services, true).reason).toBeTruthy();
  },
);

it('bounds post-activation samples by span start time in the installed dataset', () => {
  setCurrentDataset('other_data');
  const query = exposureQuery('consumer', 100000);
  expect(query).toContain('dataset="other_data"');
  expect(query).toContain('toreal(start_time_unix_nano)/1000000.0 >= 160000');
  expect(query).toContain('consumers=countif');
  expect(exposureQuery('shipping', 100000)).toContain('>= 100000');
  expect(exposureQuery('slowChat')).toContain('gen_ai.operation.name');
  expect(exposureQuery('loop')).toContain('execute_tool');
  expect(exposureQuery('lock')).toContain('db.system.name');
  expect(exposureQuery('memory')).toContain('maxmemory');
  const product = exposureQuery('product', 100000);
  expect(product).toContain('>= 100000');
  expect(product).toContain('could not read block');
  expect(product).toContain('product catalog fail feature flag');
  expect(product).not.toContain('product.id');
  expect(() => exposureQuery('lock', NaN)).toThrow();
});

it('only scores readiness when checkout actually loses calls to cart', async () => {
  setCurrentDataset('exercise_data');
  const query = vi.mocked(runQuery);
  query.mockResolvedValueOnce([{ traffic: 392, hits: 0 }]);
  expect((await readiness.exposure!()).reason).toBeUndefined();
  query.mockResolvedValueOnce([{ traffic: 392, hits: 0 }]);
  expect((await readiness.exposure!(100000)).reason).toMatch(/No verified/);
  const kql = query.mock.lastCall![0];
  expect(kql).toContain('>= 100000');
  expect(kql).toContain('svc == "checkout"');
  expect(kql).toContain('rpc.service');
  expect(kql).toContain('server.address');
  expect(kql).toContain('countif(failed)');
  query.mockResolvedValueOnce([{ traffic: 392, hits: 12 }]);
  expect((await readiness.exposure!(100000)).reason).toBeUndefined();
});

it('requires new checkout Charge transport failures before scoring payment downtime', async () => {
  setCurrentDataset('exercise_data');
  const query = vi.mocked(runQuery);
  query.mockResolvedValueOnce([{ traffic: 395, hits: 0 }]);
  expect((await unreachable.exposure!()).reason).toBeUndefined();
  query.mockResolvedValueOnce([{ traffic: 395, hits: 0 }]);
  expect((await unreachable.exposure!(100000)).reason).toMatch(/No verified/);
  const kql = query.mock.lastCall![0];
  for (const text of ['>= 100000', 'svc == "checkout"', 'span_kind_client', 'rpc.method', '/charge',
    'badaddress', 'rpc.grpc.status_code', 'rpc.response.status_code', 'countif(failed and unreachable)']) {
    expect(kql).toContain(text);
  }
  query.mockResolvedValueOnce([{ traffic: 395, hits: 18 }]);
  expect((await unreachable.exposure!()).reason).toMatch(/already/);
  query.mockResolvedValueOnce([{ traffic: 395, hits: 18 }]);
  expect((await unreachable.exposure!(100000)).reason).toBeUndefined();
});

it('requires usable traffic and a newly observed effect before scoring', () => {
  expect(exposureReason('slowChat', undefined, false)).toMatch(/Insufficient/);
  expect(exposureReason('shipping', { traffic: 2, hits: 2 }, true)).toMatch(/Insufficient/);
  expect(exposureReason('memory', { traffic: 5, hits: 2 }, false)).toMatch(/already/);
  expect(exposureReason('lock', { traffic: 5, hits: 1 }, true)).toMatch(/No verified/);
  expect(exposureReason('loop', { traffic: '5', hits: '2' }, true)).toBeUndefined();
  expect(exposureReason('consumer', { traffic: 3, consumers: 2 }, false)).toBeUndefined();
  expect(exposureReason('consumer', { traffic: 3, consumers: 0 }, false)).toMatch(/already/);
  expect(exposureReason('consumer', { traffic: 3, consumers: 0 }, true)).toBeUndefined();
  expect(exposureReason('consumer', { traffic: 3, consumers: 1 }, true)).toMatch(/No verified/);
  expect(exposureReason('consumer', { traffic: 0, consumers: 0 }, true)).toMatch(/Insufficient/);
  for (const consumers of [false, ' ', null, undefined, -1, 0.5]) {
    expect(exposureReason('consumer', { traffic: 3, consumers }, true)).toMatch(/Insufficient/);
  }
});

it('selects only a fresh overflow series by observed metric name, across prefixes', async () => {
  const series = vi.fn().mockResolvedValue([{ service_name: 'cart' }]);
  vi.mocked(nodeCatalog).mockReturnValue({ series } as unknown as ReturnType<typeof nodeCatalog>);
  vi.mocked(nativeMetrics).mockResolvedValue([
    'cart_add_item_latency', 'app_cart_get_cart_latency_seconds',
    'unknown_cart_get_cart_latency_seconds', 'bad{label}_cart_get_cart_latency',
  ]);
  const sample = { _time: 50, _value: 1, labels: { otel_metric_overflow: 'true' } };
  vi.mocked(queryInstant).mockResolvedValue([sample]);
  expect((await cartOverflow()).reason).toMatch(/already/);
  expect((await cartOverflow(60000)).reason).toMatch(/No verified/);
  vi.mocked(queryInstant).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...sample, _time: 70 }]);
  expect(await cartOverflow(60000)).toEqual({ metric: 'unknown_cart_get_cart_latency_seconds' });
  for (const [promql] of vi.mocked(queryInstant).mock.calls) {
    expect(promql).toMatch(/^count\((app|unknown)_cart_get_cart_latency_seconds\{service_name="cart"\}\) by \(otel_metric_overflow\)$/);
  }
  vi.mocked(queryInstant).mockResolvedValue([]);
  expect((await cartOverflow()).reason).toMatch(/No active/);
  series.mockResolvedValue([{ svc: 'cart' }]);
  await cartOverflow();
  expect(vi.mocked(queryInstant).mock.calls.at(-1)?.[0]).toContain('{svc="cart"}');
  series.mockResolvedValue([{ svc: 'another' }]);
  vi.mocked(queryInstant).mockClear();
  expect((await cartOverflow()).reason).toMatch(/No active/);
  expect(queryInstant).not.toHaveBeenCalled();
  vi.mocked(nativeMetrics).mockResolvedValue([]);
  expect((await cartOverflow()).reason).toMatch(/Missing/);
});
