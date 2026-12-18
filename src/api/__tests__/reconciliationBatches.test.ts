import { afterEach, expect, it, vi } from 'vitest';
import { reconcileBackendBatch, type SearchReceipt } from '@criblio/app-utils/backend-provisioner';
import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { getProvisioningPlan, SEED_LOOKUPS } from '../provisionedSearches';
import { APM_PROVISIONER_CONFIG } from '../provisioner';
import { configureProvisioning } from '../provisioningSettings';

// Exercise writes only against this in-memory Search implementation.
function workspace(existing: ProvisionedSearch[] = []) {
  const base = '/api/v1/m/default_search/search/saved';
  const rows = new Map(existing.map(row => [row.id, row]));
  const receipts = new Map<string, SearchReceipt>();
  const writes: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'GET') {
      const items = path === base + '?limit=200&offset=0'
        ? [...rows.values()] : [rows.get(path.slice(base.length + 1))];
      return Response.json({ items, count: items.length, totalCount: items.length, offset: 0 });
    }
    const row: ProvisionedSearch = JSON.parse(String(init.body));
    const update = rows.has(row.id);
    expect(path).toBe(update ? base + '/' + row.id : base);
    expect(init.method).toBe(update ? 'PATCH' : 'POST');
    writes.push(init.method!);
    rows.set(row.id, row);
    return new Response(null, { status: 204 });
  });
  const options = {
    installationId: 'test-installation', receipts, maxRequests: 20,
    apply: {
      approvedCreates: new Set(getProvisioningPlan().map(s => s.id)),
      verifiedLookups: new Set(SEED_LOOKUPS.map(seed => seed.name)),
      stillCurrent: async () => true,
      record: async (receipt: SearchReceipt) => { receipts.set(receipt.definition.id, receipt); },
    },
  };
  const batch = () => reconcileBackendBatch(APM_PROVISIONER_CONFIG, options);
  async function converge() {
    for (let pass = 0; pass < 10; pass++) {
      const result = await batch();
      expect(result.requests).toBeLessThanOrEqual(options.maxRequests);
      if (result.state === 'current') return result;
      expect(result.state).toBe('pending');
    }
    throw new Error('Reconciliation did not converge');
  }
  return { batch, converge, receipts, rows, writes };
}

afterEach(() => {
  vi.unstubAllGlobals();
  configureProvisioning({});
});

it('blocks adoption of existing matching APM definitions even with create approval', async () => {
  configureProvisioning({});
  const env = workspace(getProvisioningPlan());
  const report = await env.batch();
  expect(report.state).toBe('review');
  expect(report.review).toHaveLength(35);
  expect(report.review.every(row => row.reason === 'unowned')).toBe(true);
  expect(env.writes).toEqual([]);
  expect(env.receipts.size).toBe(0);
});

it('reconciles a new installation, updates cadence, and preserves disabled metric searches for review', async () => {
  configureProvisioning({});
  const env = workspace();
  expect((await env.converge()).unchanged).toBe(35);
  expect(env.writes).toEqual(Array(35).fill('POST'));
  expect(env.receipts.size).toBe(35);
  env.writes.length = 0;
  configureProvisioning({ searchCadence: '2m' });
  expect((await env.converge()).unchanged).toBe(35);
  expect(env.writes.length).toBeGreaterThan(0);
  expect(env.writes.every(method => method === 'PATCH')).toBe(true);
  env.writes.length = 0;
  configureProvisioning({ searchCadence: '2m', metricsEmit: false });
  const report = await env.batch();
  expect(report.state).toBe('review');
  expect(report.obsolete).toHaveLength(12);
  expect(env.rows.size).toBe(35);
  expect(env.writes).toEqual([]);
});
