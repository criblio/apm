import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { configureProvisioning } from '../provisioningSettings';
import { version } from '../../../package.json';
import { onRequest } from '../../../backend/searchHandoff';
import { decisionInputs, sources } from '../decisionInputs';
import { getHandoffPlan, requiredLookups, type SearchRow } from '../handoffPlan';
import { handoff, reviewHandoff } from '../searchHandoff';
import { recentScheduledJobs } from '../handoffReadiness';

configureProvisioning({});
const target = getHandoffPlan().find(item => item.id === sources.edges)!;
const { id } = target;
const context = { appId: 'apm', installationId: 'current' };
const endpoint = '/endpoints/searchHandoff' as const;
const legacy = { ...target, user: 'operator' };
const owned = { ...target, user: 'app', appOwner: context };
const request = (body: unknown) => onRequest(new Request('https://test.invalid', {
  method: 'POST', body: JSON.stringify(body),
}), context);

function workspace() {
  const state = { row: legacy as SearchRow | undefined, bound: false, incomplete: false,
    loseResponse: false, denied: false };
  const writes: string[] = [];
  const list = (items: unknown[]) => ({ items, offset: 0, count: items.length, totalCount: items.length });
  const read = (url: string) => {
    if (url.includes('/notifications?')) {
      return { ...list(state.bound ? [{ id: 'custom', conf: { savedQueryId: id } }] : []),
        ...(state.incomplete ? { totalCount: 1 } : {}) };
    }
    if (!url.startsWith(savedSearchesPath())) throw Error('Unexpected URL');
    return list(state.row ? [state.row] : []);
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/kvstore/settings/app') return Response.json({});
    if (init.method === 'GET' && path === '/api/v1' + savedSearchesPath(id)) {
      return state.row ? Response.json(read(savedSearchesPath(id))) : Response.json({}, { status: 404 });
    }
    if (init.method !== 'POST' || path !== '/api/v1' + savedSearchesPath() || state.row) throw Error('Unexpected write');
    writes.push('create');
    expect(JSON.parse(String(init.body))).toEqual(savedSearchBody(target));
    if (state.denied) return new Response(null, { status: 403 });
    state.row = owned;
    if (state.loseResponse) throw Error('timeout');
    return Response.json({});
  });
  const http = {
    get: async (url: string) => read(url),
    del: async (url: string) => {
      expect(url).toBe(savedSearchesPath(id));
      writes.push('delete');
      state.row = undefined;
    },
    post: async (url: string, body: unknown) => {
      expect(url).toBe(endpoint);
      const result = await request(body);
      if (!result.ok) throw Error('Stopped');
      return result.json();
    },
    patch: async () => { throw Error('Never update'); },
  };
  return { state, writes, options: { http, endpoint } };
}

beforeEach(() => configureProvisioning({}));
afterEach(() => vi.unstubAllGlobals());

describe('operator-led private saved search migration', () => {
  it('requires newest first and excludes a possibly split timestamp at the page boundary', async () => {
    const { options } = workspace();
    const page = { count: 3, totalCount: 4, offset: 0, items: [4, 2, 2].map(timeCreated => ({ timeCreated })) };
    const get = vi.fn().mockResolvedValue(page);
    const http = { ...options.http, get };
    expect(await recentScheduledJobs(http)).toEqual([{ timeCreated: 4 }]);
    expect(get).toHaveBeenCalledWith(expect.stringContaining('sortExp=timeCreated&sortDir=desc'));
    page.items.reverse();
    await expect(recentScheduledJobs(http)).rejects.toThrow(/order/);
  });
  it.each([true, false])('verifies the new installation after a single handoff, response lost %s', async lose => {
    const { state, writes, options } = workspace();
    const reviewed = await reviewHandoff(options, id);
    expect(writes).toEqual([]);
    state.loseResponse = lose;
    expect((await handoff(options, reviewed)).state).toBe('owned');
    expect((await handoff(options, reviewed)).state).toBe('owned');
    expect(writes).toEqual(['delete', 'create']);
  });
  it('recognizes a UI-created user search even with app attribution and rejects foreign attribution', async () => {
    const { state, options, writes } = workspace();
    state.row = { ...legacy, appId: 'apm' };
    expect((await reviewHandoff(options, id)).state).toBe('legacy');
    state.row = { ...legacy, appId: 'another' };
    await expect(reviewHandoff(options, id)).rejects.toThrow();
    expect(writes).toEqual([]);
  });
  it('blocks changed, foreign, shared or ambiguous objects, stale creators and notifications', async () => {
    const { options, state, writes } = workspace();
    const reviewed = await reviewHandoff(options, id);
    for (const patch of [{ query: 'changed' }, { schedule: { ...target.schedule, enabled: false } },
      { user: 'other' }, { isPrivate: false }, { chartConfig: {} },
      { appOwner: { ...context, installationId: 'previous' } }, { appOwner: { ...context, appId: 'other' } }]) {
      state.row = { ...legacy, ...patch };
      await expect(handoff(options, reviewed)).rejects.toThrow();
    }
    state.row = legacy;
    state.bound = true;
    await expect(handoff(options, reviewed)).rejects.toThrow(/notification/);
    state.bound = false;
    state.incomplete = true;
    await expect(handoff(options, reviewed)).rejects.toThrow(/notification/);
    expect(writes).toEqual([]);
  });
  it('moves the alert chain in order with non-default settings and checks required lookups and private results', async () => {
    const settings = { dataset: 'other', lowVolumeMode: true, searchCadence: '2m', metricsEmit: false };
    configureProvisioning(settings);
    const plan = getHandoffPlan();
    const rows = new Map<string, SearchRow>(plan.map(s => [s.id, { ...s, user: 'other' }]));
    const list = (items: unknown[]) => ({ count: items.length, items, totalCount: items.length, offset: 0 });
    const writes: string[] = [];
    let lookups = false;
    let problem = '';
    function get(path: string) {
      if (path.includes('/search/jobs?')) return list([...rows.values()].map(row => ({
        ...row, id: row.id + '.run', status: 'completed', isPrivate: true,
        timeCreated: Date.now() - 10_000, timeCompleted: Date.now() - 1_000,
        ...(row.id === sources.alerts && problem === 'busy' ? { status: 'running' } : {}),
        ...(row.id === sources.alerts && problem === 'late' ? { timeCreated: Date.now() - 105_000 } : {}),
        ...(row.appOwner && problem === 'stale' ? { timeCreated: Date.now() - 250_000 } : {}),
        ...(row.appOwner && problem === 'foreign' ? { appOwner: { ...context, installationId: 'old' } } : {}),
      })).sort((a, b) => b.timeCreated - a.timeCreated));
      if (path.includes('/results?')) {
        const job = { id: path.split('/').at(-2) };
        const header = { job, offset: 0, totalEventCount: 1, isFinished: true };
        if (problem === 'empty') return { ...header, totalEventCount: 0 };
        return JSON.stringify(header) + '\n' + JSON.stringify({
          svc: 'test', parent: 'source', child: 'dest', event_id: 'event', evaluation_id: 'window',
          record_kind: problem === 'invalid' ? 'other' : 'evaluation',
        });
      }
      if (path.includes('/notifications?')) return list([]);
      if (path.includes('/system/lookups/')) return list(lookups ? [{ id: path.split('/').pop() }] : []);
      return path.includes('?') ? list([...rows.values()]) : list([rows.get(path.split('/').pop()!)].filter(Boolean));
    }
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (path.endsWith('/kvstore/settings/app')) return Response.json(settings);
      if (init.method === 'GET') {
        const data = get(path);
        if (typeof data === 'string' || !('count' in data)) throw Error('The backend must not read job results.');
        return Response.json(data, { status: data.count ? 200 : 404 });
      }
      const body = JSON.parse(String(init.body));
      expect(body).toEqual(savedSearchBody(plan.find(s => s.id === body.id)!));
      expect(rows.has(body.id)).toBe(false);
      rows.set(body.id, { ...body, appOwner: context });
      writes.push(body.id);
      return Response.json({});
    });
    const http = {
      get: async (url: string) => get(url),
      del: async (url: string) => rows.delete(url.split('/').pop()!),
      post: async (_: string, body: unknown) => (await request(body)).json(),
      patch: async () => { throw Error(); },
    };
    const opts = { http, endpoint };
    const dependent = plan.find(row => requiredLookups(row.id).length)!;
    await expect(reviewHandoff(opts, dependent.id)).rejects.toThrow(/lookup/);
    expect(plan.map(s => s.id)).toEqual([sources.edges, 'criblapm__home_service_summary', 'criblapm__svc_operations',
      sources.alerts, decisionInputs.id]);
    const evaluator = plan.find(s => s.id === sources.alerts)!;
    await expect(reviewHandoff(opts, evaluator.id)).rejects.toThrow(/required input/);
    // Calling the backend directly must also fail before a missing writer can be created.
    rows.delete(evaluator.id);
    const denied = await request({ action: 'create', version, id: evaluator.id, installationId: context.installationId,
      expected: JSON.stringify(savedSearchBody(evaluator)) });
    expect(denied.status).toBe(409);
    rows.set(evaluator.id, { ...evaluator, user: 'other' });
    expect(writes).toEqual([]);
    lookups = true;
    for (const s of plan) {
      const before = await reviewHandoff(opts, s.id);
      if (s.id === sources.alerts || s.id === decisionInputs.id) {
        for (problem of s.id === sources.alerts ? ['busy', 'late', 'stale', 'foreign', 'empty'] : ['invalid']) {
          await expect(handoff(opts, before)).rejects.toThrow(/run|output/);
          expect(rows.get(s.id)?.user).toBe('other');
        }
        problem = '';
      }
      expect((await handoff(opts, before)).state).toBe('owned');
    }
    expect(writes).toEqual(plan.map(s => s.id));
    expect(writes).not.toContain('criblapm__incidents_export');
  });
  it.each(['criblapm__home_alerts_prev', 'criblapm__incidents_export', sources.attachments, sources.members])(
    'excludes %s from browser migration and rejects a mismatched creation', async blocked => {
      const { options, writes } = workspace();
      await expect(reviewHandoff(options, blocked)).rejects.toThrow(/outside/);
      const response = await request({ action: 'create', version, installationId: 'current', id: blocked,
        expected: JSON.stringify(savedSearchBody(target)) });
      expect(response.status).toBe(blocked.endsWith('_prev') ? 400 : 409);
      expect(writes).toEqual([]);
    });
  it('never retries a denied submission or deletes when absent', async () => {
    const { options, state, writes } = workspace();
    state.denied = true;
    const reviewed = await reviewHandoff(options, id);
    await expect(handoff(options, reviewed)).rejects.toThrow(/missing/);
    await expect(handoff(options, reviewed)).rejects.toThrow(/missing/);
    expect(writes).toEqual(['delete', 'create']);
  });
  it('rejects caller KQL, wrong versions, foreign installations and occupied IDs', async () => {
    const { writes } = workspace();
    const body = { action: 'create', installationId: 'current', id, version, expected: JSON.stringify(savedSearchBody(target)) };
    for (const patch of [{ query: 'print bad=1' }, { installationId: 'old' },
      { version: 'older' }, { id: 'criblapm__attr_catalog' }, { action: 'delete' }]) {
      expect((await request({ ...body, ...patch })).ok).toBe(false);
    }
    expect(await (await request(body)).json()).toMatchObject({ state: 'review' });
    expect(writes).toEqual([]);
  });
});
