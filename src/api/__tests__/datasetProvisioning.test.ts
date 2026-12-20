import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { apply, EXPECTED_RULE, getStatus, RULESET_PATH } from '../datasetProvisioner';
import { getProvisioningPlan } from '../provisionedSearches';
import { pendingMetrics, planOnly, verifySavedSearches } from '../provisioner';

afterEach(() => setCurrentDataset('otel'));

function client(items: unknown[]) {
  const get = vi.fn(async (path: string) => {
    if (path === RULESET_PATH) return { items: [{ rules: [EXPECTED_RULE] }] };
    return { items, count: items.length, totalCount: items.length, offset: 0 };
  });
  return { get, patch: vi.fn(), post: vi.fn(), del: vi.fn() };
}

describe('dataset acceleration', () => {
  it.each([
    ['otel_lake', 'cribl_lake', 'lake'],
    ['otel', 'cribl_lake', 'lake'],
    ['custom', 'cribl_search', 'manual'],
  ])('leaves %s (%s) and the default input rule alone', async (id, type, kind) => {
    setCurrentDataset(id);
    const http = client([{ id, type, engine: 'test' }]);
    await expect(getStatus(http)).resolves.toMatchObject({ kind, detail: expect.stringContaining(id) });
    await expect(apply(http)).resolves.toMatchObject({ kind });
    expect(http.get.mock.calls).toEqual([[datasetPath(id)], [datasetPath(id)]]);
    expect(http.patch).not.toHaveBeenCalled();
  });

  it.each([{}, { engine: ' ' }, { engine: 'test', engineDeleted: true }, { engine: 'test', managedBy: 'lhe_metrics' }])(
    'skips acceleration without a usable telemetry engine %j', async metadata => {
      setCurrentDataset('otel');
      const http = client([{ id: 'otel', type: 'cribl_search', ...metadata }]);
      await expect(getStatus(http)).resolves.toMatchObject({ kind: 'manual' });
      await expect(apply(http)).resolves.toMatchObject({ kind: 'manual' });
      expect(http.get.mock.calls).toEqual([[datasetPath('otel')], [datasetPath('otel')]]);
      expect(http.patch).not.toHaveBeenCalled();
    },
  );

  it('still checks the original Lakehouse dataset', async () => {
    setCurrentDataset('otel');
    const http = client([{ id: 'otel', type: 'cribl_search', engine: 'test', cacheConnectionInfo: { acceleratedFields: ['name'] } }]);
    await expect(getStatus(http)).resolves.toMatchObject({
      kind: 'managed', ruleset: { ok: true },
      acceleratedFields: { ok: false, missing: ['service_name', 'status_code', 'kind', 'parent_span_id'] },
    });
    expect(http.get.mock.calls).toEqual([[datasetPath('otel')], [RULESET_PATH]]);
  });

  it('refuses writes after a missing, mismatched or denied dataset read', async () => {
    setCurrentDataset('otel');
    const http = client([]);
    await expect(apply(http)).rejects.toThrow('Could not verify dataset');
    http.get.mockResolvedValueOnce({ items: [{ id: 'other', type: 'cribl_search' }] });
    await expect(apply(http)).rejects.toThrow('Could not verify dataset');
    http.get.mockRejectedValueOnce(new Error('403'));
    await expect(apply(http)).rejects.toThrow('App Settings → Permissions');
    expect(http.patch).not.toHaveBeenCalled();
  });
});

describe('saved metric searches', () => {
  it('reports stale latency, status and edge definitions even when counts and operations match', async () => {
    setCurrentDataset('otel');
    const previous = getProvisioningPlan();
    setCurrentDataset('otel_lake');
    const plan = getProvisioningPlan();
    const oldIds = ['metric_req_lat_p95', 'metric_status_class', 'metric_edge_calls']
      .map(id => 'criblapm__' + id);
    const http = client(plan.map(row => oldIds.includes(row.id) ? previous.find(s => s.id === row.id) : row));
    const { actions } = await planOnly(http);
    expect(pendingMetrics(actions).sort()).toEqual(['service dependencies', 'service latency', 'status mix']);
    const [check] = await verifySavedSearches(http);
    expect(check.ok).toBe(false);
    for (const id of oldIds) expect(check.detail).toContain(id);
    expect(check.detail).not.toContain('metric_requests');
    expect(check.detail).not.toContain('dataset=');
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
    await expect(verifySavedSearches(client(plan))).resolves.toMatchObject([{ ok: true }]);
  });

  it('cannot verify an incomplete listing', async () => {
    setCurrentDataset('otel');
    const http = client([]);
    http.get.mockResolvedValueOnce({ items: getProvisioningPlan() });
    await expect(verifySavedSearches(http)).resolves.toMatchObject([{ ok: false, detail: expect.stringContaining('Could not verify') }]);
  });
});
