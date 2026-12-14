import { activeAlertFor, issueFor, percentOrMore, serviceCell, serviceChart } from '../serviceCells.js';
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
      locator: issueFor('payment'),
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
      locator: 'table tbody tr td a:text-is("payment")',
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    // Alerts page — payment firing
    {
      surface: 'alertsPagePaymentActive',
      page: 'alerts',
      locator: activeAlertFor('payment'),
      assertion: 'countGt0',
      timeoutMs: 120_000,
    },
    // Service Detail — charts and alert badge
    {
      surface: 'svcDetailErrorsChart',
      page: 'serviceDetail',
      locator: serviceChart('Error rate'),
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
    expectedRootCausePattern: /\bcharge\b|invalid.*token|paymentFailure/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
