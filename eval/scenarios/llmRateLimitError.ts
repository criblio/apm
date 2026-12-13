import { percentOrMore, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'llmRateLimitError',
  flag: 'llmRateLimitError',
  variant: 'on',
  expectedService: 'product-reviews',
  expectsIncident: true,
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeProductReviewsErrorChip',
      page: 'services',
      locator: serviceCell('product-reviews', 'Errors'),
      assertion: 'textMatches',
      pattern: percentOrMore,
      timeoutMs: 30_000,
    },
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: '[class*="wrap"]:has(span:text-matches("^Error classes")) li:has-text("product-reviews")',
      assertion: 'countGt0',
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
      surface: 'overviewDetectedIssuesproductreviews',
      page: 'overview',
      locator: '[class*="wrap"]:has(span:text-matches("^Detected Issues")) a:has-text("product-reviews")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPageproductreviewsFiring',
      page: 'alerts',
      locator: 'table tr:has-text("product-reviews"):is(:has-text("Firing"), :has-text("Pending"))',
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
      surface: 'alertStateproductreviewsFiring',
      query: 'dataset="$vt_results" | where jobName == "criblapm__home_alerts" and svc == "product-reviews" | project alert_status',
      earliest: '-1h',
      latest: 'now',
      assertion: 'fieldMatches',
      field: 'alert_status',
      pattern: 'firing|pending',
      timeoutMs: 8 * 60_000,
      pollIntervalMs: 30_000,
    },
    {
      surface: 'alertHistoryproductreviewsFired',
      query: 'dataset="otel" | where coalesce(tostring(data_datatype), tostring(datatype)) == "criblapm_alert" and svc == "product-reviews" and event_type == "firing"',
      earliest: '-30m',
      latest: 'now',
      assertion: 'rowCountGt0',
      timeoutMs: 10 * 60_000,
      pollIntervalMs: 30_000,
    },
  ],
  investigator: {
    prompt:
      'Why are there product-reviews errors in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern: 'product.reviews|rate.limit|llm|429|throttl',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
