import { activeAlertFor, issueFor, positiveErrorRate, serviceCell, serviceClass } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';
import { traceProbe } from '../exposure.js';

const scenario: ScenarioDeclaration = {
  name: 'failedReadinessProbe',
  flag: 'failedReadinessProbe',
  variant: 'on',
  // A failed readiness check can leave established connections usable.
  expectedService: 'checkout',
  exposure: traceProbe('readiness'),
  expectsIncident: { label: 'checkout', signals: ['error_rate'] },
  // Readiness probe failure → k8s removes cart from endpoints →
  // upstream callers get connection errors. Propagation is slow.
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeCheckoutErrorChip',
      page: 'services',
      locator: serviceCell('checkout', 'Errors'),
      assertion: 'textMatches',
      pattern: positiveErrorRate,
      timeoutMs: 60_000,
    },
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: serviceClass('cart', 'errors', 'checkout'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
  
    {
      surface: 'overviewDetectedIssuescheckout',
      page: 'overview',
      locator: issueFor('checkout'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPagecheckoutActive',
      page: 'alerts',
      locator: activeAlertFor('checkout'),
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
      'Checkout is experiencing errors calling the cart service. Is cart having availability issues in the last 15 minutes?',
    expectedRootCausePattern: /connection.*refused|unavailable|readiness|restart|cart.*unreachable|no healthy upstream/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
