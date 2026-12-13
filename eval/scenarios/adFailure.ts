import { positiveErrorRate, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'adFailure',
  flag: 'adFailure',
  variant: 'on',
  expectedService: 'ad',
  expectsIncident: { label: 'ad', signals: ['error_rate'] },
  // 10% Bernoulli rate on ~10 GetAds/min = ~1 error/min.
  // Need 4+ minutes for reliable detection.
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeAdErrorChip',
      page: 'services',
      locator: serviceCell('ad', 'Errors'),
      assertion: 'textMatches',
      pattern: positiveErrorRate,
      timeoutMs: 30_000,
    },
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: '[class*="wrap"]:has(span:text-matches("^Error classes")) li:has-text("ad")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
  
    {
      surface: 'overviewDetectedIssuesad',
      page: 'overview',
      locator: '[class*="wrap"]:has(span:text-matches("^Detected Issues")) a:has-text("ad")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPageadFiring',
      page: 'alerts',
      locator: 'table tr:has-text("ad"):is(:has-text("Firing"), :has-text("Pending"))',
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
      'Are there any ad service errors in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern: 'ad.*error|GetAds|UNAVAILABLE|adservice',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
