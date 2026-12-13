import { percentOrMore, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'recommendationCacheFailure',
  flag: 'recommendationCacheFailure',
  variant: 'on',
  expectedService: 'recommendation',
  expectsIncident: true,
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
      locator: 'text=Errors',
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

  kqlChecks: [
    {
      surface: 'alertStaterecommendationFiring',
      query: 'dataset="$vt_results" | where jobName == "criblapm__home_alerts" and svc == "recommendation" | project alert_status',
      earliest: '-1h',
      latest: 'now',
      assertion: 'fieldMatches',
      field: 'alert_status',
      pattern: 'firing|pending',
      // Latency arm: p95 ramp crosses the 100ms floor ~15-20 min after
      // flag-on, then FIRE_AFTER=2 evals (measured live 2026-08-19).
      timeoutMs: 15 * 60_000,
      pollIntervalMs: 30_000,
    },
    {
      surface: 'alertHistoryrecommendationFired',
      query: 'dataset="otel" | where coalesce(tostring(data_datatype), tostring(datatype)) == "criblapm_alert" and svc == "recommendation" and event_type == "firing"',
      earliest: '-30m',
      latest: 'now',
      assertion: 'rowCountGt0',
      timeoutMs: 15 * 60_000,
      pollIntervalMs: 30_000,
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
