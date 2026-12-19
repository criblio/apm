import { afterEach, expect, it, vi } from 'vitest';
import { sources } from '../decisionInputs';
import { getProvisioningPlan } from '../provisionedSearches';
import { configureProvisioning } from '../provisioningSettings';
import { legacySeries, panelConfig, plannedEmitters, planOnly } from '../provisioner';
import { groups, installedGroups } from '../scheduleOptions';
import { workload } from '../setupReadiness';
import { inspectSetup, reviewAccess } from '../setupOutcomes';
import { scheduledResults } from '../scheduledResults';
import { observer } from '../../../scripts/searchObservation';

afterEach(() => configureProvisioning({}));
function client(items: unknown[]) {
  return {
    get: vi.fn<(path: string) => Promise<unknown>>(async () => ({ items, offset: 0, count: items.length, totalCount: items.length })),
    post: vi.fn(), patch: vi.fn(), del: vi.fn(),
  };
}

it('reduces only the requested groups, preserves partially installed groups and resets between installations', async () => {
  configureProvisioning({ omitMessaging: true, omitComparison: true });
  const preview = await planOnly(client([]));
  expect(workload(preview)).toMatchObject({ starts: 6486, count: 30, metrics: 10 });
  const full = getProvisioningPlan().filter(row => row.id !== legacySeries);
  expect(preview.plan).toEqual(full.filter(row => !Object.values(groups).flat().includes(row.id)));
  expect(await plannedEmitters(client([]))).toHaveLength(10);
  expect(await plannedEmitters(client(full))).toHaveLength(12);
  const installed = full.filter(row => row.id === groups.messaging[1]);
  const repaired = await planOnly(client(installed));
  expect(repaired.plan).toEqual(full.filter(row => !groups.comparison.includes(row.id)));
  const panel = panelConfig(false, false, installedGroups(installed));
  expect(typeof panel.plan === 'function' && panel.plan()).toEqual(repaired.plan);
  expect((await planOnly(client(full))).actions.every(row => row.kind === 'noop')).toBe(true);
  configureProvisioning({});
  expect((await planOnly(client([]))).plan).toEqual(full);
});

it('rejects incomplete, oversized and mismatched result pages and confirms empty state explicitly', async () => {
  const http = client([]);
  const header = { job: { id: 'a' }, totalEventCount: 0, persistedEventCount: 0, offset: 0, isFinished: true };
  http.get.mockResolvedValueOnce(header);
  expect(await scheduledResults(http, 'a', 10)).toEqual([]);
  for (const override of [{ offset: 1 }, { job: { id: 'b' } }, { totalEventCount: 2 },
    { persistedEventCount: 1 }, { isFinished: false }]) {
    http.get.mockResolvedValueOnce({ ...header, ...override });
    await expect(scheduledResults(http, 'a', 10)).rejects.toThrow();
  }
  http.get.mockResolvedValueOnce(JSON.stringify({ ...header, totalEventCount: 1, persistedEventCount: 1 }) + '\n{}');
  await expect(scheduledResults(http, 'a', 0)).rejects.toThrow();
});

it('keeps the owning member and exact bindings visible on drift and reports unreadable bindings as unknown', async () => {
  configureProvisioning({});
  const full = getProvisioningPlan();
  const changed = full.map((row, i) => i ? row : { ...row, query: 'old', user: 'installer' });
  const http = client(changed);
  const inventory = http.get.getMockImplementation()!;
  http.get.mockImplementation(async path => path.includes('/notifications') ? {
    items: [{ id: 'notify', conf: { savedQueryId: full[0].id } }], count: 1, totalCount: 1, offset: 0,
  } : inventory(path));
  expect((await reviewAccess(http)).changes).toContainEqual({ id: full[0].id, owner: 'installer', action: 'update', bindings: 1 });
  http.get.mockImplementation(async path => {
    if (path.includes('/notifications')) throw Error('403');
    return inventory(path);
  });
  expect((await reviewAccess(http)).bindings).toBeUndefined();
});

it('verifies metrics, publication and empty incident state independently and bounds durable reads', async () => {
  configureProvisioning({ dataset: 'sparse', eventDataset: 'events' });
  const plan = getProvisioningPlan();
  const start = Date.now() - 4000;
  const jobs = plan.map(({ id, query }) => ({ id: id + '.1', query, status: 'completed', timeCreated: start, timeCompleted: start + 10 }));
  const evaluation = 'criblapm-eval:' + Math.floor(start / 300000) * 300;
  const row = { evaluation_id: evaluation, event_id: 'criblapm:alert:' + evaluation + ':test', alert_id: 'test',
    alert_status: 'ok', event_type: 'ok', fire_count: 0, consecutive_bad: 0, consecutive_good: 2,
    signal_type: 'health', curr_requests: 5, curr_errors: 0, is_bad: false };
  const http = client(plan);
  const inventory = http.get.getMockImplementation()!;
  let dropped = 0;
  http.get.mockImplementation(async path => {
    if (path.includes('/jobs?')) return { items: jobs, offset: 0, count: jobs.length, totalCount: jobs.length };
    if (!path.includes('/results')) return inventory(path);
    const id = path.split('/').at(-2)!;
    const rows = id === sources.alerts + '.1' ? [row] : id === sources.members + '.1' ? [] :
      [{ searchJobId: id, status: 'Exporting complete', totalEventsOut: 5, totalBytesOut: 123, totalEventsDropped: dropped }];
    return [{ job: { id }, totalEventCount: rows.length, persistedEventCount: rows.length, offset: 0, isFinished: true },
      ...rows].map(r => JSON.stringify(r)).join('\n');
  });
  const clients = {
    queryInstant: vi.fn(async () => [{ _value: 5, _time: start / 1000, labels: {} }]),
    runQuery: vi.fn(async () => [row]),
  };
  const check = () => inspectSetup(http, new AbortController().signal, clients);
  expect((await check()).outcomes.map(o => o.ok)).toEqual([true, true, true]);
  expect(clients.runQuery).toHaveBeenCalledWith(expect.stringMatching(/^dataset="events"[\s\S]+limit 1001$/), '-30m', 'now', 1001, expect.any(AbortSignal));
  dropped = 1;
  clients.runQuery.mockResolvedValueOnce([]);
  expect((await check()).outcomes.map(o => o.ok)).toEqual([false, false, true]);
  jobs.find(j => j.id.startsWith(sources.alerts + '.'))!.status = 'running';
  await check();
  expect(clients.runQuery).toHaveBeenCalledTimes(2);
});

it('deduplicates metadata and counts exports once without leaking query or job identifiers', async () => {
  configureProvisioning({});
  const emitter = getProvisioningPlan().find(row => row.id === 'criblapm__metric_requests')!;
  const id = emitter.id + '.private';
  const http = client([]);
  http.get.mockImplementation(async path => {
    if (path.includes('/results')) return [
      { job: { id }, totalEventCount: 1, persistedEventCount: 1, offset: 0, isFinished: true },
      { searchJobId: id, status: 'Exporting complete', totalBytesOut: 100, totalEventsOut: 4, totalEventsDropped: 1 },
    ].map(r => JSON.stringify(r)).join('\n');
    return { offset: 0, count: 1, totalCount: 1, items: [{ id, query: emitter.query,
      type: path.includes('standard') ? 'standard' : 'scheduled', status: 'completed',
      timeCreated: 20, timeStarted: 25, timeCompleted: 30 }] };
  });
  const o = observer([emitter], 10, 40);
  await o.sample(http);
  await o.sample(http);
  expect(o.report()).toMatchObject({ samples: 2, standardJobs: { timed: 1, p95StartDelayMs: 5 },
    rows: [{ completed: 1, exportBytes: 100, verifiedExports: 1, dropped: 1 }] });
  expect(JSON.stringify(o.report())).not.toMatch(/private|dataset=/);
  expect(http.get.mock.calls.filter(([path]) => path.includes('/results'))).toHaveLength(1);
});
