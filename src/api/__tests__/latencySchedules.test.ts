import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureProvisioning } from '../provisioningSettings';
import { getProvisioningPlan, splitLatencySchedules } from '../provisionedSearches';
import { firstLatencyMinute, latencyFamilies, latencyQuerySince } from '../latencySchedules';
import { installedGroups } from '../scheduleOptions';
import { panelConfig, plannedEmitters, planOnly } from '../provisioner';
import { workload, runChecks } from '../setupReadiness';
import { compareLatency } from '../../../scripts/latencyComparison';
import { latencyChanges, migrateLatency } from '../../../scripts/latencyMigration';
import type { SearchRow } from '../handoffPlan';

it('checks actual points by minute, operation and quantile and rejects duplicate emissions', () => {
  const labels = { svc: 'frontend', operation: 'read', quantile: 'p99' };
  const raw = [{ ...labels, _time: 60, value: 12 }];
  const mean = { labels, _time: 60, _value: 12.00000000001 };
  const count = { ...mean, _value: 1 };
  const check = (point = mean, samples = count) => compareLatency(raw, [point], [samples], 60, 120, true);
  expect(check().mismatches).toBe(0);
  expect(check(mean, { ...count, _value: 2 }).mismatches).toBe(1);
  expect(check({ ...mean, _value: 13 }).mismatches).toBe(1);
  expect(check({ ...mean, labels: { ...labels, quantile: 'p50' } }).mismatches).toBe(2);
  expect(() => compareLatency(raw, [mean, mean], [count], 60, 120, true)).toThrow();
});

const time = 1_800_000_000_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(time + 125_000);
  configureProvisioning({ dataset: 'events', metricsEmit: true });
});
afterEach(() => {
  configureProvisioning({});
  vi.useRealTimers();
});

function workspace() {
  const split = splitLatencySchedules().map(row => ({ ...row, user: 'member' }));
  const rows: SearchRow[] = [...getProvisioningPlan().filter(row => !split.some(s => row.id === s.id)), ...split];
  const jobs = split.map(row => ({ id: row.id + '.1', status: 'completed', query: row.query, timeCreated: time, latestEpoch: time }));
  const bindings: { id: string; conf: { savedQueryId: string } }[] = [];
  const writes: string[] = [];
  const client = {
    async get(path: string) {
      const items = path.includes('/notifications') ? bindings : path.includes('/jobs?') ? jobs :
        path.includes('/saved/') ? rows.filter(r => path.endsWith('/' + r.id)) : rows;
      return { items, offset: 0, count: items.length, totalCount: items.length };
    },
    async patch(path: string, body: unknown) {
      const next = body as SearchRow;
      expect(path.endsWith('/' + next.id)).toBe(true);
      writes.push(next.id);
      rows[rows.findIndex(s => s.id === next.id)] = next;
      // A new preview at every possible interruption must have no overlap.
      const inventory = installedGroups(rows);
      const panel = panelConfig(true, false, inventory);
      const plan = typeof panel.plan === 'function' ? panel.plan() : panel.plan;
      for (const prefix of latencyFamilies) {
        const active = plan.filter(s => s.id.startsWith(prefix) && s.schedule.enabled);
        if (active.some(s => s.query.includes('mv-expand quantile'))) expect(active).toHaveLength(1);
      }
    },
    post: vi.fn(), del: vi.fn(),
  };
  return { client, rows, jobs, bindings, writes };
}

it.each([
  ['5m', '1-59/5 * * * *', '-6m@m', '-1m@m'],
  ['10m', '1-59/10 * * * *', '-11m@m', '-1m@m'],
  ['1m', '* * * * *', '-1m@m', '@m'],
  ['2m', '*/2 * * * *', '-2m@m', '@m'],
])('keeps the original disjoint measurement windows for grouped %s exports', (cadence, cron, earliest, latest) => {
  configureProvisioning({ dataset: 'events', metricsEmit: true, searchCadence: cadence });
  const plan = getProvisioningPlan();
  for (const prefix of latencyFamilies) {
    expect(plan.find(s => s.id === prefix + 'p95')).toMatchObject({ earliest, latest, schedule: { cronSchedule: cron } });
    expect(splitLatencySchedules().filter(s => s.id.startsWith(prefix)).every(s =>
      s.earliest === '-' + cadence + '@m' && s.latest === '@m')).toBe(true);
  }
  expect(plan.find(s => s.id === 'criblapm__metric_requests')?.latest).toBe('@m');
});

it('uses two one-pass scheduled queries for new workspaces but probes six backfill labels', async () => {
  const { rows, client } = workspace();
  rows.length = 0;
  const preview = await planOnly(client);
  const latency = preview.plan.filter(row => latencyFamilies.some(p => row.id.startsWith(p)));
  expect(latency).toHaveLength(2);
  for (const row of latency) {
    expect(row.query.match(/percentile\(dur_ms,/g)).toHaveLength(3);
    expect(row.query.match(/\| summarize/g)).toHaveLength(1);
    expect(row.query).toContain('dur_ms >= 0');
    expect(row.query).toContain('| mv-expand quantile');
    expect(row.query).not.toContain('| union');
    expect(row.query).toContain('dataset="events"');
    expect(row.query).toContain(row.id.includes('_op_') ? '[svc, operation, quantile]' : '[svc, quantile]');
  }
  const repair = (await plannedEmitters(client)).filter(e => latencyFamilies.some(p => e.id.startsWith(p)));
  expect(repair).toHaveLength(6);
  expect(repair.every(e => e.coverageLabels?.quantile && !e.query.includes('mv-expand quantile'))).toBe(true);
});

it('guards the already exported interval with an exact immutable boundary', () => {
  const query = splitLatencySchedules()[0].query;
  const result = latencyQuerySince(query, time / 1000);
  expect(firstLatencyMinute(result)).toBe(time / 1000);
  expect(() => latencyQuerySince(result, time / 1000)).toThrow();
  expect(() => latencyQuerySince(query, time / 1000 + 1)).toThrow();
  expect(() => latencyQuerySince(query, time / 1000 + 300)).toThrow();
  expect(firstLatencyMinute(result.replace('1800000000', '1800000000 or true'))).toBeUndefined();
});

it('preserves old schedules on upgrade and migrates or restores only on explicit apply', async () => {
  const { rows, client, jobs, writes } = workspace();
  const before = await planOnly(client);
  expect(before.actions.every(a => a.kind === 'noop')).toBe(true);
  expect(await migrateLatency(client, false, false)).toHaveLength(6);
  expect(writes).toHaveLength(0);
  await migrateLatency(client, false, true);
  for (const id of writes.slice(-2)) {
    const query = rows.find(s => s.id === id)!.query!;
    expect(firstLatencyMinute(query)).toBe(time / 1000);
    expect(query).toContain('| where _time >= ' + time / 1000);
  }
  expect(writes.slice(-2).every(id => id.endsWith('_p95'))).toBe(true);
  const after = await planOnly(client);
  expect(after.actions.every(a => a.kind === 'noop')).toBe(true);
  expect(workload(before).starts - workload(after).starts).toBe(1152);
  expect(workload(after).metrics).toBe(8);
  expect(runChecks(after, [], time)).toHaveLength(15);
  expect(await plannedEmitters(client)).toHaveLength(12);
  expect(await migrateLatency(client, false, true)).toEqual([]);
  for (const job of jobs) job.query = rows.find(r => job.id.startsWith(r.id + '.'))!.query!;
  await migrateLatency(client, true, true);
  expect(writes.slice(6, 8).every(id => id.endsWith('_p95'))).toBe(true);
  const restored = await planOnly(client);
  expect(restored.actions.every(a => a.kind === 'noop')).toBe(true);
  expect(restored.plan).toEqual(before.plan.map(s => latencyFamilies.some(p => s.id.startsWith(p))
    ? { ...s, query: latencyQuerySince(s.query, time / 1000) } : s));
  expect(client.post).not.toHaveBeenCalled();
  expect(client.del).not.toHaveBeenCalled();
});

it('rejects edits, extra bindings, late jobs, ambiguous writes and overlapping schedules', async () => {
  const { rows, client, jobs, writes, bindings } = workspace();
  const target = rows.at(-1)!;
  expect(() => latencyChanges(rows.slice(0, -1), false)).toThrow();
  expect(() => latencyChanges([...rows.slice(0, -1), { ...target, name: 'changed' }], false)).toThrow();
  bindings.push({ id: 'foreign', conf: { savedQueryId: target.id } });
  await expect(migrateLatency(client, false, true)).rejects.toThrow(/notification/);
  bindings.length = 0;
  jobs[0].status = 'running';
  await expect(migrateLatency(client, false, true)).rejects.toThrow(/finish/);
  jobs[0].status = 'completed';
  jobs[0].latestEpoch = time - 60_000;
  await expect(migrateLatency(client, false, true)).rejects.toThrow(/finish/);
  jobs[0].latestEpoch = time;
  vi.setSystemTime(time + 280_000);
  await expect(migrateLatency(client, false, true)).rejects.toThrow(/quiet/);
  expect(writes).toHaveLength(0);
  vi.setSystemTime(time + 100_000);
  const patch = client.patch;
  client.patch = async (path, body) => { await patch(path, body); throw Error('lost'); };
  await expect(migrateLatency(client, false, true)).rejects.toThrow('lost');
  expect(writes).toHaveLength(1);
  expect(await migrateLatency(client, false, false)).toHaveLength(5);
  const id = latencyFamilies[0] + 'p95';
  const primary = getProvisioningPlan().find(s => s.id === id)!;
  expect(() => installedGroups([...rows.filter(r => r.id !== id), primary])).toThrow(/Overlapping/);
});
