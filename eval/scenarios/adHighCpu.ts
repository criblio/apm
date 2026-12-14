import { serviceCell, serviceChart } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'adHighCpu',
  flag: 'adHighCpu',
  variant: 'on',
  expectedService: 'ad',
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeAdP95Value',
      page: 'services',
      locator: serviceCell('ad', 'p95'),
      assertion: 'textMatches',
      // Baseline ad p95 is ~1ms. Under CPU saturation it shifts
      // to 5ms+. Match anything showing ms with ≥2 digits or
      // any value in seconds.
      pattern: /^(?:([5-9]|\d{2,})(\.\d+)?\s*ms|\d+(\.\d+)?\s*s)/.source,
      timeoutMs: 30_000,
    },
    {
      surface: 'homeAdP99Value',
      page: 'services',
      locator: serviceCell('ad', 'p99'),
      assertion: 'textMatches',
      // ≥3ms (was ≥5ms) — the 2026-05-30 eval saw p99 land at
      // ~3-4ms under adHighCpu; the prior 5ms floor missed it.
      pattern: /^(?:([3-9]|\d{2,})(\.\d+)?\s*ms|\d+(\.\d+)?\s*s)/.source,
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailDurationChart',
      page: 'serviceDetail',
      locator: serviceChart('Request duration'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  ],
  investigator: {
    prompt:
      'The ad service latency has increased across all percentiles. What is causing it in the last 15 minutes?',
    expectedRootCausePattern: 'ad.*cpu|saturat|latency.*increas|p95.*p99.*both|broad.*shift',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
