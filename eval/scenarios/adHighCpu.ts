import { mapLatency, serviceDelta, serviceChart } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'adHighCpu',
  flag: 'adHighCpu',
  variant: 'on',
  expectedService: 'ad',
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    // CPU pressure can double both tails and still leave a fast
    // service below a fixed millisecond threshold. Require both increases
    // against the previous window, using the actual Services thresholds.
    {
      surface: 'adP95Increase',
      page: 'services',
      locator: serviceDelta('ad', 'p95'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'adP99Increase',
      page: 'services',
      locator: serviceDelta('ad', 'p99'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailDurationChart',
      page: 'serviceDetail',
      locator: serviceChart('Request duration'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    mapLatency,
  ],
  investigator: {
    prompt:
      'The ad service latency has increased across all percentiles. What is causing it in the last 15 minutes?',
    // Repeating the reported latency increase is not a diagnosis.
    expectedRootCausePattern: /\b(cpu|processor)\b|cpu_(?:time|utilization)|compute saturation/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
