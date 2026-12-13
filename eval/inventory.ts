import { createMetricsCatalog } from '@criblio/app-utils/metrics-catalog';
import { getCachedBearerToken } from '@criblio/app-utils/auth';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { runQuery } from '../tests/helpers/apmApp.js';
import { discoverFlags, unavailable, type FlagConfig } from '../tests/helpers/flagd.js';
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
  scenario: Pick<ScenarioDeclaration, 'flag' | 'variant' | 'alternateVariants' | 'expectedService'>,
  flags: FlagConfig['flags'], services: Record<string, unknown>[],
): { reason?: string; variant?: string } {
  const { flag, variant, expectedService } = scenario;
  if (!flag && !variant) return {};
  if (!flag || !variant) return { reason: 'Incomplete fault contract' };
  const reviewed = [variant, ...(scenario.alternateVariants ?? [])];
  const supported = reviewed.find(v => !unavailable(flags, flag, v));
  if (!supported) return { reason: unavailable(flags, flag, variant) };
  if (!services.some(row => row.svc === expectedService && Number(row.requests) > 0)) {
    return { reason: `No inbound traffic observed for ${expectedService} in 15m` };
  }
  return { variant: supported };
}

export async function preflight() {
  const [flags, services] = await Promise.all([
    discoverFlags(), runQuery(Q.serviceInventory(), earliest, 'now', 2000),
  ]);
  return { flags, services };
}

async function nativeMetrics() {
  const credentials = criblCredentialsFromEnv();
  const catalog = createMetricsCatalog({
    transport: async (path, signal) => {
      const response = await fetch(`${credentials.baseUrl}/api/v1${path}`, {
        headers: { authorization: `Bearer ${await getCachedBearerToken(credentials)}` },
        signal, redirect: 'error',
      });
      return { ok: response.ok, status: response.status, text: await response.text() };
    },
  });
  return (await catalog.metadata(undefined, AbortSignal.timeout(30000))).map(m => m.name);
}

// No browser, scenario hooks, incident writes, flag changes or raw values.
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
      name, state: f.state, variants: Object.keys(f.variants), current: f.defaultVariant,
      reviewed: scenarios.some(s => s.flag === name),
    })),
    scenarios: scenarios.map(s => ({ name: s.name, ...planScenario(s, flags, services) })),
  };
}
