import { expect, it, vi } from 'vitest';
import { configureProvisioning } from '../provisioningSettings';
import { getProvisioningPlan } from '../provisionedSearches';
import { legacySeries, panelConfig, planOnly } from '../provisioner';
import { ownerSummary, runChecks } from '../setupReadiness';
import { searchLoadReport } from '../../../scripts/searchLoadReport';
import { sources } from '../decisionInputs';

function inventory(items: ReturnType<typeof getProvisioningPlan>) {
  return {
    get: vi.fn(async () => ({ items, count: items.length, totalCount: items.length, offset: 0 })),
    post: vi.fn(), patch: vi.fn(), del: vi.fn(),
  };
}

it.each([true, false])('preserves existing caches while omitting the old producer on new installations with metrics %s', async metricsEmit => {
  configureProvisioning({ dataset: 'custom', metricsEmit, eventDataset: 'apm_events' });
  const full = getProvisioningPlan();
  const next = await planOnly(inventory([]));
  expect(next.plan).toEqual(full.filter(row => row.id !== legacySeries));
  expect(next.actions.every(action => action.kind === 'create')).toBe(true);
  if (metricsEmit) expect(searchLoadReport(next.plan, []).scheduledStartsPerDay).toBe(7638);
  for (const rows of [full, next.plan]) {
    const http = inventory(rows);
    const plan = await planOnly(http);
    expect(plan.actions.every(a => a.kind === 'noop')).toBe(true);
    expect(plan.plan).toEqual(rows);
    const config = panelConfig(rows === full, false);
    expect(typeof config.plan === 'function' && config.plan()).toEqual(rows);
    expect(http.post).not.toHaveBeenCalled();
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
  }
});

it('never treats an old, failing, ambiguous, stale or unverified job as readiness', async () => {
  configureProvisioning({});
  const full = getProvisioningPlan();
  const preview = await planOnly(inventory(full));
  const want = full.find(s => s.id === sources.alerts)!;
  const now = 1790000000000;
  const job = { id: want.id + '.job', status: 'completed', query: want.query, timeCreated: now - 30000, timeCompleted: now - 100 };
  const latest = (jobs: typeof job[]) => runChecks(preview, jobs, now).find(row => row.id === want.id);
  expect(latest([job])?.ok).toBe(true);
  expect(runChecks(preview, [job], now)).toHaveLength(19);
  expect(latest([job, job])?.ok).toBe(false);
  for (const update of [{ query: 'old' }, { id: want.id + '_other.job' }, { timeCreated: now - 600001 },
    { timeCompleted: now + 70000 }, { status: 'running' }, { status: 'canceled' }, { status: 'failed' }]) {
    expect(latest([{ ...job, ...update }])?.ok).toBe(false);
  }
  expect(latest([{ ...job, timeCreated: now - 500, status: 'failed' }, job])?.detail).toContain('failed');
  expect(runChecks({ ...preview, actions: [] }, [job], now).every(r => !r.ok)).toBe(true);
  expect(JSON.stringify(latest([job]))).not.toContain('dataset=');
});

it('only summarizes visible ownership metadata', () => {
  expect(ownerSummary([{ id: 'one', user: 'member' }, { id: 'two', appOwner: { appId: 'apm', installationId: 'a' } },
    { id: 'three' }, { id: 'four', appOwner: { appId: 'other', installationId: 'b' } }]))
    .toEqual({ member: 1, app: 1, unknown: 2 });
});
