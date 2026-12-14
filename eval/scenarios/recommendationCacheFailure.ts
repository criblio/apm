import { percentOrMore, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'recommendationCacheFailure',
  flag: 'recommendationCacheFailure',
  variant: 'on',
  expectedService: 'recommendation',
  expectsIncident: { label: 'recommendation', signals: ['latency', 'error_rate'], timeoutMinutes: 15 },
  telemetryWaitMs: 22 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeRecommendationErrorChip',
      page: 'services',
      locator: serviceCell('recommendation', 'Errors'),
      assertion: 'textMatches',
      pattern: percentOrMore,
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailErrorsChart',
      page: 'serviceDetail',
      locator: '[role="group"][aria-label="Error rate"] svg:has(path[d])',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  
    {
      surface: 'overviewDetectedIssuesrecommendation',
      page: 'overview',
      locator: '[class*="wrap"]:has(span:text-matches("^Detected Issues")) a:has-text("recommendation")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPagerecommendationFiring',
      page: 'alerts',
      locator: 'table tr:has-text("recommendation"):is(:has-text("Firing"), :has-text("Pending"))',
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
    expectedRootCausePattern: 'cache|cached_ids|recommendation.*(latency|slow|leak)|get_product_list',
    // 10m — intermittent cache-miss patterns need multiple queries
    // to surface; 5m timed out in the 2026-05-30 eval.
    waitMs: 10 * 60_000,
  },
};

export default scenario;
