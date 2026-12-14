import { serviceDelta } from '../serviceCells.js';
import type { ScenarioDeclaration } from '../types.js';

const scenario: ScenarioDeclaration = {
  name: 'loadGeneratorFloodHomepage',
  flag: 'loadGeneratorFloodHomepage',
  variant: 'on',
  expectedService: 'frontend',
  telemetryWaitMs: 7 * 60_000,
  cooldownMs: 10 * 60_000,
  surfaceChecks: [
    {
      surface: 'homeRateChip',
      page: 'services',
      locator: serviceDelta('frontend', 'Rate'),
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: 'svcDetailRateChart',
      page: 'serviceDetail',
      locator: '[role="group"][aria-label="Request rate"] svg:has(path[d])',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
  ],
};

export default scenario;
