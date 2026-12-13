import { serviceDelta } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'kafkaQueueProblems',
  flag: 'kafkaQueueProblems',
  variant: 'on',
  alternateVariants: ['1sec'],
  expectedService: 'fraud-detection',
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeP99Chip',
      page: 'services',
      locator: serviceDelta('fraud-detection', 'p99'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'homeSlowestTraceClasses',
      page: 'services',
      locator: '[class*="wrap"]:has(span:text-matches("^Slowest trace")) li:has-text("fraud-detection")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'svcDetailP99Spike',
      page: 'serviceDetail',
      locator: 'text=p99',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  ],
  investigator: {
    prompt:
      'Why is the fraud-detection service showing high p99 latency in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern: 'kafka|consumer|lag|queue|accounting|fraud',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
