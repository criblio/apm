import { activeAlertFor, issueFor, positiveErrorRate, serviceCell, serviceClass } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';
import { traceProbe } from '../exposure.js';

const scenario: ScenarioDeclaration = {
  name: 'productCatalogFailure',
  flag: 'productCatalogFailure',
  variant: 'on',
  expectedService: 'product-catalog',
  exposure: traceProbe('product'),
  expectsIncident: { label: 'productcatalog', signals: ['error_rate'] },
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: serviceClass('product-catalog', 'errors'),
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
    {
      surface: 'homeProductCatalogErrorChip',
      page: 'services',
      locator: serviceCell('product-catalog', 'Errors'),
      assertion: 'textMatches',
      pattern: positiveErrorRate,
      timeoutMs: 30_000,
    },
  
    {
      surface: 'overviewDetectedIssuesproductcatalog',
      page: 'overview',
      locator: issueFor('product-catalog'),
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPageproductcatalogActive',
      page: 'alerts',
      locator: activeAlertFor('product-catalog'),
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
      'Why are there product-catalog errors in the last 15 minutes? Which product is affected?',
    expectedRootCausePattern: /could not read block|input\/output error|disk (?:read|i\/o)|product catalog fail feature flag|product.specific failure/i.source,
    waitMs: 9 * 60_000,
  },
};

export default scenario;
