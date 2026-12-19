import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { alertView, desiredPolicy } from '../alertAuthority';
import { sources } from '../decisionInputs';
import type { SearchRow } from '../handoffPlan';
import { getProvisioningPlan } from '../provisionedSearches';
import { configureProvisioning } from '../provisioningSettings';
import { changeTiming, timingChanges } from '../../../scripts/earlyAlerts';

const bucket = 1_800_000_000_000;
const owner = { appId: 'apm', installationId: 'installed' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(bucket + 155_000);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  configureProvisioning({ dataset: 'telemetry', eventDataset: 'events' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  configureProvisioning({});
});

function fixture() {
  const policy = desiredPolicy();
  const plan = getProvisioningPlan().map(r => r.id === sources.alerts ? alertView(policy) : r);
  const current: SearchRow[] = plan.map(r => r.id === 'criblapm__home_alerts_prev'
    ? { ...r, user: 'operator' } : { ...r, appOwner: owner });
  const jobs = current.map(r => ({ id: r.id + '.run', query: r.query, appOwner: r.appOwner, user: r.user,
    status: 'completed', timeCreated: bucket, timeCompleted: bucket + 5000, isPrivate: true }));
  const bindings: { id: string; conf: { savedQueryId: string } }[] = [];
  const writes: string[] = [];
  const http = {
    async get(path: string) {
      const items = path.includes('/notifications?') ? bindings : path.includes('/jobs?') ? jobs :
        current.filter(r => path.endsWith('/' + r.id));
      return { count: items.length, totalCount: items.length, offset: 0, items };
    },
    async patch(path: string, body: unknown) {
      const row = body as SearchRow;
      expect(path.endsWith('/' + row.id)).toBe(true);
      writes.push(row.id);
      current[current.findIndex(s => s.id === row.id)] = row;
      return {};
    },
    post: vi.fn(), del: vi.fn(),
  };
  const changes = () => timingChanges(plan, current, policy, owner.installationId, true);
  return { http, current, plan, policy, jobs, writes, bindings, changes };
}

it('changes just three input jitters then the native view name and can restore all four exactly', async () => {
  const { http, current, writes, changes, policy, plan } = fixture();
  const original = structuredClone(current);
  await changeTiming(http, changes(), owner.installationId, bucket);
  expect(writes).toHaveLength(4);
  expect(writes[3]).toBe(sources.alerts);
  const view = alertView({ ...policy, early: true });
  const next = plan.map(row => row.id === sources.alerts ? view : row);
  expect(current).toEqual(original.map(row => row.id === view.id ? { ...row, name: view.name } :
    writes.includes(row.id) ? { ...row, schedule: { ...row.schedule as object, jitterPercent: 4 } } : row));
  await changeTiming(http, timingChanges(next, current, policy, owner.installationId, false), owner.installationId, bucket);
  expect(writes[4]).toBe(sources.alerts);
  expect(current).toEqual(original);
  expect(http.post).not.toHaveBeenCalled();
  expect(http.del).not.toHaveBeenCalled();
});

it('preserves custom schedules, unverified owners and ten-minute installations', () => {
  const { plan, current, changes, policy } = fixture();
  expect(() => timingChanges(plan, current, { ...policy, cadence: '10m' }, owner.installationId, true)).toThrow();
  const first = changes()[0].row;
  const index = current.indexOf(first);
  for (const change of [{ query: 'other' }, { appOwner: { ...owner, installationId: 'different' } },
    { schedule: { ...first.schedule as object, jitterPercent: 0 } }]) {
    current[index] = { ...first, ...change };
    expect(changes).toThrow();
  }
});

it.each(['overlap', 'changed', 'binding', 'running', 'stale'])('refuses an unsafe switch on %s', async reason => {
  const { changes, http, jobs, current, bindings, writes } = fixture();
  const pending = changes();
  const first = pending[0].row;
  const job = jobs.find(j => j.id === first.id + '.run')!;
  if (reason === 'overlap') vi.setSystemTime(bucket + 280_000);
  if (reason === 'changed') current[current.indexOf(first)] = { ...first, user: 'another' };
  if (reason === 'binding') bindings.push({ id: 'bound', conf: { savedQueryId: sources.alerts } });
  if (reason === 'running') job.status = 'running';
  if (reason === 'stale') job.timeCreated -= 300_000;
  await expect(changeTiming(http, pending, owner.installationId, bucket)).rejects.toThrow();
  expect(writes).toEqual([]);
});
