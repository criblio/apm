// These are reviewed demo exercises. Keep topology, flag IDs and impact
// thresholds in the harness, never in the application's discovery logic.
import { errorEvidence, positiveErrorRate, serviceCell, serviceDelta } from './serviceCells.js';
import type { ScenarioDeclaration, SurfaceCheck } from './types.js';
import { cartOverflow, traceProbe } from './exposure.js';

const errors = (service: string): SurfaceCheck[] => [{
  surface: `${service}Errors`, page: 'services', locator: serviceCell(service, 'Errors'),
  assertion: 'textMatches', pattern: positiveErrorRate, timeoutMs: 30_000,
}, ...errorEvidence(service)];
const slower = (service: string): SurfaceCheck => ({
  surface: `${service}P99Increase`, page: 'services', locator: serviceDelta(service, 'p99'),
  assertion: 'visible', timeoutMs: 30_000,
});

function fault(
  flag: string, variant: string, expectedService: string, check: SurfaceCheck | SurfaceCheck[],
  exposure: NonNullable<ScenarioDeclaration['exposure']>, explicitOnly = false,
): ScenarioDeclaration {
  return {
    name: flag, flag, variant, expectedService, explicitOnly, exposure,
    telemetryWaitMs: 7 * 60_000, cooldownMs: 10 * 60_000, surfaceChecks: Array.isArray(check) ? check : [check],
  };
}

export const additionalScenarios: ScenarioDeclaration[] = [
  fault('aiSlowResponse', '5sec', 'agent', slower('agent'), traceProbe('slowChat')),
  fault('intlShippingSlowdown', '5sec', 'shipping', slower('shipping'), traceProbe('shipping')),
  fault('aiRunawayAgent', 'on', 'agent', errors('agent'), traceProbe('loop'), true),
  fault('productCatalogLockContention', 'on', 'product-catalog', slower('product-catalog'),
    traceProbe('lock'), true),
  fault('valkeyMemoryPressure', 'on', 'cart', errors('cart'), traceProbe('memory'), true),
  fault('kafkaConsumerDead', 'on', 'fraud-detection', {
    surface: 'consumerRateDrop', page: 'services', locator: serviceDelta('fraud-detection', 'Rate', 'down'),
    assertion: 'visible', timeoutMs: 30_000,
  }, traceProbe('consumer'), true),
  fault('cartMetricCardinalityOverflow', 'on', 'cart', {
    surface: 'cartOverflowDimension', page: 'metrics', groupBy: 'otel_metric_overflow',
    locator: '[aria-label="Metric details"] tbody tr:has(td:first-child:text-is("true")) td:nth-child(2)',
    assertion: 'textMatches', pattern: /\d/.source, timeoutMs: 30_000,
  }, cartOverflow, true),
];

// A new config key alone is never permission to exercise it.
export const inventoryOnly = new Map([
  ['emitRawPii', 'Privacy exercise excluded from failure injection'],
  ['webInteractionSlowdown', 'Requires instrumented browser clicks and interaction timing'],
  ['imageSlowLoad', 'Requires browser image load timing'],
  ['llmInaccurateResponse', 'Requires a semantic response oracle'],
]);
