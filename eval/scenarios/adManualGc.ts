import { serviceDelta, serviceChart, traceParticipant } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'adManualGc',
  flag: 'adManualGc',
  variant: 'on',
  expectedService: 'ad',
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeP99Chip',
      page: 'services',
      locator: serviceDelta('ad', 'p99'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'adDetailP99Increase',
      page: 'serviceDetail',
      locator: 'span:text-is("p99") + span [aria-label^="vs previous window: +"]',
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
    {
      surface: 'adTraceParticipant',
      page: 'serviceTraces',
      locator: traceParticipant('ad'),
      assertion: 'visible',
      timeoutMs: 15_000,
    },
  ],
  investigator: {
    prompt:
      'The ad service has high p99 latency. What is causing the slowness in the last 15 minutes?',
    expectedRootCausePattern: /\bgc\b|garbage.collect|stop.the.world|jvm.*paus/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
