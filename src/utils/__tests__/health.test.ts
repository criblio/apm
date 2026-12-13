import { describe, it, expect } from 'vitest';
import { serviceHealth, healthFromRate, MIN_BASELINE_REQUESTS, countServicesNeedingAttention } from '../health';
import type { ServiceSummary } from '../../api/types';

function makeSummary(overrides: Partial<ServiceSummary> = {}): ServiceSummary {
  return {
    service: 'test',
    requests: 1000,
    errors: 0,
    errorRate: 0,
    p50Us: 1000,
    p95Us: 5000,
    p99Us: 10000,
    ...overrides,
  };
}

describe('healthFromRate', () => {
  it('0% → healthy', () => {
    expect(healthFromRate(0).bucket).toBe('healthy');
  });

  it('0.5% → watch', () => {
    expect(healthFromRate(0.005).bucket).toBe('watch');
  });

  it('1% → warn', () => {
    expect(healthFromRate(0.01).bucket).toBe('warn');
  });

  it('5% → critical', () => {
    expect(healthFromRate(0.05).bucket).toBe('critical');
  });

  it('0 requests → idle', () => {
    expect(healthFromRate(0, 0).bucket).toBe('idle');
  });
});

describe('serviceHealth', () => {
  it('no summary → idle', () => {
    expect(serviceHealth(undefined).bucket).toBe('idle');
  });

  it('zero requests, no prev → idle', () => {
    expect(serviceHealth(makeSummary({ requests: 0 })).bucket).toBe('idle');
  });

  it('zero requests, prev had traffic → silent', () => {
    const prev = makeSummary({ requests: 100 });
    expect(serviceHealth(makeSummary({ requests: 0 }), prev).bucket).toBe('silent');
  });

  it('zero requests, prev had low traffic → idle (not silent)', () => {
    const prev = makeSummary({ requests: MIN_BASELINE_REQUESTS - 1 });
    expect(serviceHealth(makeSummary({ requests: 0 }), prev).bucket).toBe('idle');
  });

  it('keeps errors visible without escalating a missing or steady baseline', () => {
    const noisy = makeSummary({ errorRate: 0.25 });
    expect(serviceHealth(noisy).bucket).toBe('watch');
    expect(serviceHealth(noisy, noisy).bucket).toBe('watch');
    expect(serviceHealth(noisy, { ...noisy, errorRate: 0.3 }).bucket).toBe('watch');
  });

  it('distinguishes a real increase from a traffic drop with ordinary noise', () => {
    const prev = makeSummary({ errorRate: 0.06 });
    expect(serviceHealth(makeSummary({ requests: 200, errorRate: 0.06 }), prev).bucket).toBe('traffic_drop');
    expect(serviceHealth(makeSummary({ requests: 200, errorRate: 0.3 }), prev).bucket).toBe('critical');
    expect(serviceHealth(makeSummary({ errorRate: 0.03 }), makeSummary()).bucket).toBe('warn');
  });

  it('traffic drop detected when error rate is low', () => {
    const curr = makeSummary({ requests: 20, errorRate: 0 });
    const prev = makeSummary({ requests: 100 });
    expect(serviceHealth(curr, prev).bucket).toBe('traffic_drop');
  });

  it('latency anomaly detected', () => {
    const anomalous = new Set(['test']);
    expect(serviceHealth(makeSummary(), undefined, anomalous).bucket).toBe('latency_anomaly');
  });

  it('error rate dominates over latency anomaly', () => {
    const anomalous = new Set(['test']);
    const noisy = makeSummary({ errorRate: 0.06 });
    expect(serviceHealth(noisy, makeSummary(), anomalous).bucket).toBe('critical');
    expect(serviceHealth(noisy, noisy, anomalous).bucket).toBe('latency_anomaly');
  });

  it('latency anomaly dominates over traffic drop', () => {
    const curr = makeSummary({ requests: 20 });
    const prev = makeSummary({ requests: 100 });
    const anomalous = new Set(['test']);
    expect(serviceHealth(curr, prev, anomalous).bucket).toBe('latency_anomaly');
  });
});

it('counts new spikes and missing services while keeping steady errors out of the attention count', () => {
  const baseline = makeSummary({ errorRate: 0.08, errors: 80 });
  const current = new Map([
    ['noisy', baseline],
    ['new', baseline],
    ['worse', makeSummary({ errorRate: 0.15, errors: 150 })],
  ]);
  const prior = new Map([['noisy', baseline], ['gone', baseline], ['worse', baseline]]);
  expect(countServicesNeedingAttention(current, prior)).toBe(2);
  expect(countServicesNeedingAttention(current, new Map())).toBe(0);
});
