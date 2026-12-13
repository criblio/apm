import { percentOrMore, serviceCell, serviceDelta } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'paymentUnreachable',
  flag: 'paymentUnreachable',
  variant: 'on',
  expectedService: 'payment',
  expectsIncident: true,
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
      locator: 'text=Errors',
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

  kqlChecks: [
    {
      surface: 'alertStatepaymentFiring',
      query: 'dataset="$vt_results" | where jobName == "criblapm__home_alerts" and svc == "payment" | project alert_status',
      earliest: '-1h',
      latest: 'now',
      assertion: 'fieldMatches',
      field: 'alert_status',
      pattern: 'firing|pending',
      timeoutMs: 8 * 60_000,
      pollIntervalMs: 30_000,
    },
    {
      surface: 'alertHistorypaymentFired',
      query: 'dataset="otel" | where coalesce(tostring(data_datatype), tostring(datatype)) == "criblapm_alert" and svc == "payment" and event_type == "firing"',
      earliest: '-30m',
      latest: 'now',
      assertion: 'rowCountGt0',
      timeoutMs: 10 * 60_000,
      pollIntervalMs: 30_000,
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
