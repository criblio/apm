import { percentOrMore, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'paymentFailure',
  flag: 'paymentFailure',
  variant: '50%',
  expectedService: 'payment',
  expectsIncident: { label: 'Payment', signals: ['error_rate'] },
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    // Overview page — detected issues
    {
      surface: 'overviewDetectedIssuesPayment',
      page: 'overview',
      locator: 'a:has-text("payment")',
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    // Services page — error chip in catalog
    {
      surface: 'servicesPaymentErrorChip',
      page: 'services',
      locator: serviceCell('payment', 'Errors'),
      assertion: 'textMatches',
      pattern: percentOrMore,
      timeoutMs: 30_000,
    },
    // Errors page — payment error group
    {
      surface: 'errorsPagePayment',
      page: 'errors',
      locator: 'table tr:has-text("payment")',
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    // Alerts page — payment firing
    {
      surface: 'alertsPagePaymentFiring',
      page: 'alerts',
      locator: 'table tr:has-text("payment"):is(:has-text("Firing"), :has-text("Pending"))',
      assertion: 'countGt0',
      timeoutMs: 120_000,
    },
    // Service Detail — charts and alert badge
    {
      surface: 'svcDetailErrorsChart',
      page: 'serviceDetail',
      locator: '[role="group"][aria-label="Error rate"] svg:has(path[d])',
      assertion: 'visible',
      timeoutMs: 30_000,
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
      'Why are there payment service errors in the last 15 minutes? Summarise root cause.',
    expectedRootCausePattern: 'payment.*error|charge.*fail|invalid.*token',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
