import { nativeMetrics } from './nativeMetrics.js';
import { inventoryOnly } from './demoScenarios.js';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { runQuery } from '../tests/helpers/apmApp.js';
import { currentVariant, discoverFlags, unavailable, type FlagConfig } from '../tests/helpers/flagd.js';
import * as Q from '../src/api/queries.js';
import { attributeRole, metricRole, sampleWindows } from '../src/api/telemetry.js';
import { toMessagingEdges } from '../src/api/transform.js';
import { readSettings } from '../scripts/readSettings.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import type { ScenarioDeclaration } from './types.js';

const earliest = '-15m';

export async function configureEvaluation() {
  configureProvisioning(await readSettings(criblCredentialsFromEnv()));
}

export function planScenario(
  scenario: Pick<ScenarioDeclaration, 'flag' | 'variant' | 'alternateVariants' | 'expectedService' | 'explicitOnly'>,
  flags: FlagConfig['flags'], services: Record<string, unknown>[], explicitlySelected = false,
): { reason?: string; variant?: string } {
  const { flag, variant, expectedService } = scenario;
  if (!flag && !variant) return {};
  if (!flag || !variant) return { reason: 'Incomplete fault contract' };
  if (inventoryOnly.has(flag)) return { reason: inventoryOnly.get(flag) };
  const reviewed = [variant, ...(scenario.alternateVariants ?? [])];
  const supported = reviewed.find(v => !unavailable(flags, flag, v));
  if (!supported) return { reason: unavailable(flags, flag, variant) };
  if (!services.some(row => row.svc === expectedService && Number(row.requests) > 0)) {
    return { reason: `No inbound traffic observed for ${expectedService} in 15m` };
  }
  if (scenario.explicitOnly && !explicitlySelected) return { reason: 'Requires explicit --scenario selection' };
  return { variant: supported };
}

export async function preflight() {
  const [flags, services] = await Promise.all([
    discoverFlags(), runQuery(Q.serviceInventory(), earliest, 'now', 2000),
  ]);
  return { flags, services };
}

// Read-only baseline probes. No browser, incident writes, flag changes or raw values.
export async function inventory(scenarios: ScenarioDeclaration[]) {
  const partial: string[] = [];
  const services = await runQuery(Q.serviceInventory(), earliest, 'now', 2000);
  const flags = await discoverFlags().catch(() => {
    partial.push('flagd unavailable');
    return {} as FlagConfig['flags'];
  });
  async function optional<T>(label: string, read: () => Promise<T[]>): Promise<T[]> {
    try { return await read(); } catch { partial.push(label); return []; }
  }
  const query = (label: string, kql: string, limit: number, from = earliest, to = 'now') => optional(label, async () => {
    const rows = await runQuery(kql, from, to, limit);
    if (rows.length >= limit) partial.push(`${label} reached row limit`);
    return rows;
  });
  const attrs = new Map<string, { svc: string; key: string; role?: string }>();
  const windows = sampleWindows(earliest, 'now');
  for (const [from, to] of windows) {
    const sample = Q.attrCatalog(Math.floor(10000 / windows.length), {});
    for (const { svc, attr_name: key } of await query('attribute sample', sample, 5000, from, to)) {
      if (typeof key === 'string' && typeof svc === 'string') {
        attrs.set(JSON.stringify([svc, key]), { svc, key, role: attributeRole(key) });
      }
    }
  }
  const rpc = await query('trace edges', Q.dependencies(), 1000);
  const db = await query('database peers', Q.databaseDependencies(), 500);
  const msg = await query('messaging', Q.messagingDependencies(), 1000);
  const names = new Set(await optional('Cribl Metrics', nativeMetrics));
  for (const row of await query('dataset metrics', Q.listMetricNames(), 500)) {
    if (typeof row.name === 'string') names.add(row.name);
  }
  const plans = [];
  for (const scenario of scenarios) {
    const plan = planScenario(scenario, flags, services, true);
    if (!plan.reason && scenario.exposure) {
      try {
        plan.reason = (await scenario.exposure()).reason;
      } catch {
        partial.push(scenario.name);
        plan.reason = 'Could not check exposure baseline';
      }
    }
    plans.push({ name: scenario.name, explicitOnly: scenario.explicitOnly, ...plan });
  }
  return {
    dataset: getCurrentDataset(), earliest, partial, services,
    edges: [
      ...rpc.map(({ parent, child }) => ({ parent, child, kind: 'trace' })),
      ...db.map(({ parent, child }) => ({ parent, child, kind: 'database' })),
      ...toMessagingEdges(msg).map(({ parent, child, kind }) => ({ parent, child, kind })),
    ],
    attributes: [...attrs.values()],
    metrics: [...names].sort().map(name => ({ name, role: metricRole(name) })),
    flags: Object.entries(flags).map(([name, f]) => ({
      name, state: f.state, variants: Object.keys(f.variants), current: currentVariant(name, f) ?? 'unknown',
      reviewed: scenarios.some(s => s.flag === name),
      inventoryOnly: inventoryOnly.get(name),
    })),
    scenarios: plans,
  };
}
