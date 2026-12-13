import { positiveErrorRate, serviceCell } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'productCatalogFailure',
  flag: 'productCatalogFailure',
  variant: 'on',
  expectedService: 'product-catalog',
  expectsIncident: { label: 'productcatalog', signals: ['error_rate'] },
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeErrorClasses',
      page: 'services',
      locator: '[class*="wrap"]:has(span:text-matches("^Error classes")) li:has-text("product-catalog")',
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
      locator: '[class*="wrap"]:has(span:text-matches("^Detected Issues")) a:has-text("product-catalog")',
      assertion: 'countGt0',
      timeoutMs: 60_000,
    },
    {
      surface: 'alertsPageproductcatalogFiring',
      page: 'alerts',
      locator: 'table tr:has-text("product-catalog"):is(:has-text("Firing"), :has-text("Pending"))',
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
    expectedRootCausePattern: 'product.catalog|OLJCESPC7Z|product.*id|GetProduct',
    waitMs: 9 * 60_000,
  },
};

export default scenario;
