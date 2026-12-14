import { percentOrMore, serviceCell, serviceDelta } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'paymentUnreachable',
  flag: 'paymentUnreachable',
  variant: 'on',
  expectedService: 'payment',
  expectsIncident: { label: 'payment', signals: ['silent', 'traffic_drop'] },
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeRateDropChip',
      page: 'services',
      locator: serviceDelta('payment', 'Rate', 'down'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'homeCheckoutErrorChip',
      page: 'services',
      locator: serviceCell('checkout', 'Errors'),
      assertion: 'textMatches',
      pattern: percentOrMore,
      timeoutMs: 30_000,
    },
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: '[class*="wrap"]:has(span:text-matches("^Error classes")) li:has-text("payment")',
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailErrors',
      page: 'serviceDetail',
      locator: '[role="group"][aria-label="Error rate"] svg:has(path[d])',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  
    {
      surface: 'overviewDetectedIssuespayment',
      page: 'overview',
      locator: '[class*="wrap"]:has(span:text-matches("^Detected Issues")) a:has-text("payment")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPagepaymentFiring',
      page: 'alerts',
      locator: 'table tr:has-text("payment"):is(:has-text("Firing"), :has-text("Pending"))',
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
      'The payment service appears unreachable. What is causing checkout failures in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern:
      'payment.*unreachable|unavailable|connection.*refused|payment.*down',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
