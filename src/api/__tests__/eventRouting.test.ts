import { afterEach, describe, expect, it, vi } from 'vitest';
import { savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { applyRouting, prepareRouting, reviewedHistory, routes, settledWindow } from '../../../scripts/eventRouting';
import { version } from '../../../package.json';
import { alertView, desiredPolicy } from '../alertAuthority';
import { sources } from '../decisionInputs';
import type { SearchRow } from '../handoffPlan';
import { getProvisioningPlan } from '../provisionedSearches';
import { configureProvisioning } from '../provisioningSettings';

const now = 1_800_000_000_000 + 255_000;
function fixture() {
  const plan = () => getProvisioningPlan().map(row => row.id === sources.alerts ? alertView(desiredPolicy()) : row);
  configureProvisioning({});
  const original = plan();
  configureProvisioning({ eventDataset: 'apm_events' });
  const target = plan();
  const rows = new Map<string, SearchRow>();
  const owner = { appId: 'apm', installationId: 'here' };
  const native: string[] = [sources.alerts, sources.attachments, sources.members];
  for (const row of original) {
    rows.set(savedSearchesPath(row.id), { ...savedSearchBody(row), id: row.id, user: 'operator',
      ...(native.includes(row.id) && { appOwner: owner, appId: 'apm' }) });
  }
  const jobs = [...rows.values()].map(row => ({ id: row.id + '.run', query: row.query, appOwner: row.appOwner,
    timeCreated: now - 14000, status: 'completed', isPrivate: true }));
  function list(items: unknown[]) {
    return { items, count: items.length, totalCount: items.length, offset: 0 };
  }
  const http = {
    get: vi.fn(async (path: string) => {
      if (path === '/apps/apm') return list([{ version }]);
      if (path === '/apps/apm/backend/status') return list([{ state: 'succeeded', installationId: 'here' }]);
      if (path.includes('/notifications?')) return list([]);
      if (path.includes('/jobs?')) return list(jobs);
      return list([structuredClone(rows.get(path))]);
    }),
    post: vi.fn(), del: vi.fn(),
    patch: vi.fn(async (path: string, body: unknown) => { rows.set(path, structuredClone(body as SearchRow)); }),
  };
  const settings = { bind: vi.fn(async () => {}), restore: vi.fn(async () => {}), verify: vi.fn(async () => {}) };
  const prepare = () => prepareRouting(http, 'here', original, target);
  return { http, original, target, rows, jobs, prepare, settings };
}

afterEach(() => { configureProvisioning({}); vi.useRealTimers(); });

describe('operator event routing', () => {
  it('requires contiguous reviewed coverage up to the independent overlap check', () => {
    const end = now / 1000;
    const range = Array.from({ length: 40 }, (_, i) => ({ start: end - (40 - i) * 64800,
      end: end - (39 - i) * 64800, events: 20, missing: 0, source: 'otel', target: 'apm_events' }));
    expect(reviewedHistory(range, 'otel', 30, end)).toEqual({ minimum: 780, repeats: 0 });
    expect(reviewedHistory([{ ...range[0], repeats: 3 }, ...range.slice(1)], 'otel', 30, end).repeats).toBe(3);
    expect(() => reviewedHistory([...range.slice(0, -1), { ...range.at(-1), repeats: 3 }], 'otel', 30, end)).toThrow();
    expect(() => reviewedHistory([{ ...range[0], repeats: 11 }, ...range.slice(1)], 'otel', 30, end)).toThrow();
    for (const bad of [[], range.slice(1), range.slice(0, -1), range.filter((_, i) => i !== 5),
      ...[{ source: 'wrong' }, { missing: 1 }, { events: 5001 }, { target: 'wrong' }, { end: end + 1 }]
        .map(patch => [{ ...range[0], ...patch }, ...range.slice(1)])]) {
      expect(() => reviewedHistory(bad, 'otel', 30, end)).toThrow();
    }
  });

  it('stops on drift and restricts the transition to a completed cycle', async () => {
    vi.useFakeTimers().setSystemTime(now);
    const { http, prepare, jobs, target } = fixture();
    const changes = await prepare();
    expect(await settledWindow(http, changes, 'here')).toBe(now + 40000);
    vi.setSystemTime(now + 30000);
    await expect(settledWindow(http, changes, 'here')).rejects.toThrow('quiet');
    vi.setSystemTime(now);
    jobs.find(r => r.id.startsWith(sources.members + '.'))!.status = 'running';
    await expect(settledWindow(http, changes, 'here')).rejects.toThrow('settled');
    target.find(r => !routes.some(id => r.id === id))!.query += ' changed';
    await expect(prepare()).rejects.toThrow('Unexpected');
    expect(http.patch).not.toHaveBeenCalled();
  });

  it.each(['success', 'lost response', 'denied', 'settings', 'late drift', 'edited'])(
    'changes only the reviewed definitions and preserves concurrent edits (%s)', async mode => {
      const { http, rows, prepare, settings } = fixture();
      const changes = await prepare();
      const old = structuredClone(rows);
      const first = savedSearchesPath(routes[0]);
      if (mode === 'lost response') http.patch.mockImplementationOnce(async (path, body) => {
        rows.set(path, structuredClone(body as SearchRow));
        throw Error('timeout');
      });
      if (mode === 'denied') http.patch.mockRejectedValueOnce(Error('denied'));
      if (mode === 'settings') settings.bind.mockRejectedValueOnce(Error('kv'));
      if (mode === 'edited') settings.verify.mockImplementationOnce(async () => {
        rows.get(first)!.query = 'new edit';
        throw Error('manual change');
      });
      if (mode === 'late drift') rows.get(savedSearchesPath(routes[2]))!.query = 'new edit';
      const result = applyRouting(http, changes, settings, Date.now() + 20000);
      if (mode === 'success') {
        await result;
        expect(http.patch.mock.calls.map(([path]) => path)).toEqual(routes.map(id => savedSearchesPath(id)));
        for (const c of changes) {
          const key = savedSearchesPath(c.before.id);
          expect(rows.get(key)).toEqual({ ...old.get(key), query: c.next.query, description: c.next.description });
        }
        expect(settings.bind).toHaveBeenCalledOnce();
        expect(settings.verify).toHaveBeenCalledOnce();
        expect(settings.restore).not.toHaveBeenCalled();
      } else {
        await expect(result).rejects.toThrow(mode === 'edited' ? 'rollback manually' : 'Original routing');
        if (mode === 'edited' || mode === 'late drift') old.get(mode === 'edited' ? first : savedSearchesPath(routes[2]))!.query = 'new edit';
        expect(rows).toEqual(old);
        if (mode === 'lost response') expect(http.patch).toHaveBeenCalledTimes(2);
        if (mode === 'settings' || mode === 'edited') expect(settings.restore).toHaveBeenCalledOnce();
      }
      expect(http.post).not.toHaveBeenCalled();
      expect(http.del).not.toHaveBeenCalled();
    });
});
