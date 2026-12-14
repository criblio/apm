import { serviceDelta, serviceChart, serviceClass } from '../serviceCells.js';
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
      locator: serviceClass('fraud-detection', 'slow'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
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
      'Why is the fraud-detection service showing high p99 latency in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern: /kafka|consumer|\blag\b|queue|backlog/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
