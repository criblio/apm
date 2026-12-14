import { activeAlertFor, issueFor, mapLatency, serviceDelta, serviceChart } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'recommendationCacheFailure',
  flag: 'recommendationCacheFailure',
  variant: 'on',
  expectedService: 'recommendation',
  expectsIncident: { label: 'recommendation', signals: ['latency', 'error_rate'], timeoutMinutes: 15 },
  // The comparison window should still precede the fault when measuring
  // the change. Alert evaluation and incident folding have their own waits.
  telemetryWaitMs: 12 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'recommendationRegression',
      page: 'services',
      locator: serviceDelta('recommendation', ['p95', 'Errors']),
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
      surface: 'svcDetailErrorsChart',
      page: 'serviceDetail',
      locator: serviceChart('Error rate'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    mapLatency,
    {
      surface: 'overviewDetectedIssuesrecommendation',
      page: 'overview',
      locator: issueFor('recommendation'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPagerecommendationFiring',
      page: 'alerts',
      locator: activeAlertFor('recommendation'),
      assertion: 'countGt0',
      timeoutMs: 120_000,
    },
    {
      surface: 'svcDetailAlertBadge',
      page: 'serviceDetail',
      locator: '[data-testid="alert-badge"]',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  ],

  investigator: {
    prompt:
      'Why is the recommendation service slow right now? Its p95 latency has regressed sharply. Summarise root cause.',
    expectedRootCausePattern: /cache|cached_ids|memory (?:leak|growth|pressure)|out.of.memory|\boom(?:killed)?\b/i.source,
    // 10m — intermittent cache-miss patterns need multiple queries
    // to surface; 5m timed out in the 2026-05-30 eval.
    waitMs: 10 * 60_000,
  },
};

export default scenario;
