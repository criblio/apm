import { activeAlertFor, issueFor, percentOrMore, serviceCell, serviceDelta, serviceChart, serviceClass } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';
import { traceProbe } from '../exposure.js';

const scenario: ScenarioDeclaration = {
  name: 'paymentUnreachable',
  flag: 'paymentUnreachable',
  variant: 'on',
  expectedService: 'payment',
  exposure: traceProbe('unreachable'),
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
      locator: serviceClass('payment', 'errors', 'checkout'),
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailErrors',
      page: 'serviceDetail',
      locator: serviceChart('Error rate'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  
    {
      surface: 'overviewDetectedIssuespayment',
      page: 'overview',
      locator: issueFor('payment'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPagepaymentActive',
      page: 'alerts',
      locator: activeAlertFor('payment'),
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
    expectedRootCausePattern: /unavailable|connection.*(?:refused|reset)|no healthy upstream|(?:drop|loss) (?:in|of) (?:requests|traffic)|paymentUnreachable/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
