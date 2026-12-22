import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { alertView, installedPolicy, backendAlertPolicy, verifyPublication } from '../alertAuthority';
import { configureProvisioning } from '../provisioningSettings';
import { getProvisioningPlan } from '../provisionedSearches';
import { sources } from '../decisionInputs';
import { alertObservations } from '../queries';
import { decideBatch } from '../../../backend/alertBatch';
import { batchQuery, checkBatch } from '../../../backend/alertTransport';
import { onRequest } from '../../../backend/evaluateAlerts';
import { installedGroups } from '../scheduleOptions';
import { panelConfig, planOnly } from '../provisioner';

const bucket = 1_800_000_000;
const policy = { dataset: 'test_inputs', cadence: '5m', lowVolume: false } as const;
const context = { appId: 'apm', installationId: 'verified' };
const view = { ...alertView(policy), appOwner: context };
const markers = ['criblapm__home_service_summary', 'criblapm__svc_operations'].map(source_job =>
  ({ source_job, source_run: bucket * 1000 + '.job' }));
const measurement = {
  svc: 'api', alert_id: 'auto:health:api', evaluation_id: 'criblapm-eval:' + bucket,
  curr_requests: 1000, curr_errors: 180, curr_p95_us: 1200,
  prev_requests: 1000, prev_errors: 30, prev_p95_us: 1200,
  prev_status: 'pending', prev_bad: 1, prev_good: 0, prev_fire_count: 4,
  prior_ref_n: 1000, prior_ref_errors: 30, low_volume: false, is_retry: false,
};
const op = { ...measurement, alert_id: 'auto:latency:api:read', curr_errors: 0, prev_errors: 0,
  prev_status: 'ok', prev_bad: 0, prior_ref_n: 0, prior_ref_errors: 0 };
const observations = [measurement, op, ...markers];
const batch = decideBatch(observations, bucket, policy);

beforeEach(() => configureProvisioning({ dataset: policy.dataset }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  configureProvisioning({});
});

describe('alert decisions before persistence', () => {
  it('reads both arms without running the old state machine or filtering healthy operations', () => {
    const query = alertObservations();
    expect(query).not.toMatch(/\|\s*(export|send)\b|is_bad|transitioned_to|rate_variance/);
    expect(query).toContain('criblapm_op_baselines');
    expect(query).toContain('driver_status != "ok"');
    expect(batch).toMatchObject({ services: 1, operations: 1, retries: 0, unknown: 0 });
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0]).toMatchObject({
      event_id: 'criblapm:alert:criblapm-eval:1800000000:auto:health:api',
      producer: sources.alerts, event_type: 'firing', fire_count: 5, consecutive_bad: 2,
      signal_type: 'error_rate', error_ref_n: 1000, error_ref_errors: 30, prev_error_rate: 0.03,
    });
  });

  it('ignores injected verdicts and emits operation latency and zero-traffic recovery', () => {
    const { events } = decideBatch([{ ...measurement, alert_status: 'ok', token: 'private' },
      { ...op, curr_p95_us: 350000 },
      { ...op, alert_id: op.alert_id + ':absent', prev_status: 'resolving', prev_good: 2,
        curr_requests: 0, curr_p95_us: 0, prev_p95_us: 0 }, ...markers], bucket, policy);
    expect(events[0]).toEqual(batch.events[0]);
    expect(events[1]).toMatchObject({ alert_status: 'pending', signal_type: 'latency' });
    expect(events[2]).toMatchObject({ event_type: 'resolved', alert_status: 'ok' });
  });

  it('holds an open service when reference data expires and never fabricates recovery', () => {
    const missing = { ...measurement, prev_requests: 0, prev_errors: 0, prev_p95_us: 0, curr_errors: 1,
      prev_status: 'firing', prev_bad: 5 };
    const report = decideBatch([missing, ...markers], bucket, policy);
    expect(report.unknown).toBe(1);
    expect(report.events[0]).toMatchObject({ alert_status: 'firing', signal_type: 'unknown',
      event_type: 'evaluated', consecutive_bad: 5, fire_count: 4 });
    expect(decideBatch([{ ...missing, prev_status: 'ok' }, ...markers], bucket, policy).events).toEqual([]);
  });

  it('rejects stale, partial, conflicting and invalid inputs before any write', () => {
    for (const rows of [[], [measurement], [op, ...markers], [...observations, measurement],
      [measurement, markers[0], { ...markers[1], source_run: (bucket - 301) * 1000 + '.old' }],
      Array(1001).fill(measurement), ...[{ is_retry: undefined }, { curr_errors: 1200 },
        { evaluation_id: 'other' }, { low_volume: true }, { prev_bad: null }, { prior_ref_errors: -1 }]
        .map(fields => [{ ...measurement, ...fields }, ...markers])]) {
      expect(() => decideBatch(rows, bucket, policy)).toThrow();
    }
    const delayed = [measurement, { ...markers[0], source_run: (bucket - 280) * 1000 + '.last' }, markers[1]];
    expect(decideBatch(delayed, bucket, policy, true).events).toHaveLength(1);
    expect(decideBatch(delayed, bucket, { ...policy, cadence: '10m' }).events).toHaveLength(1);
    expect(decideBatch([measurement, { ...op, is_retry: true }, ...markers], bucket, policy).events).toEqual([]);
  });

  it('requires a full, typed receipt and bounds all telemetry in a single data literal', () => {
    const query = batchQuery(policy.dataset, batch.events, true);
    expect(query).toContain('extend snapshot_size=1');
    expect(query).toContain('join kind=leftanti');
    expect(query).toContain('| export tee=true to search "test_inputs"');
    expect(batchQuery(policy.dataset, batch.events, false)).not.toContain('export');
    expect(() => batchQuery('bad"', batch.events, true)).toThrow();
    expect(() => batchQuery('valid', [{ ...batch.events[0], svc: 's'.repeat(300000) }], true)).toThrow();
    expect(() => checkBatch(batch.events, [])).toThrow();
    expect(() => checkBatch(batch.events, [{ ...batch.events[0], alert_status: 'ok' }])).toThrow();
    expect(() => checkBatch(batch.events, batch.events)).not.toThrow();
  });
});

describe('single-writer handoff', () => {
  it('detects an empty, late, duplicate or inconsistent result after a successful export', () => {
    const event = batch.events[0];
    expect(() => verifyPublication([event], [event], bucket)).not.toThrow();
    const partial = { ...event, snapshot_size: 2 };
    expect(() => verifyPublication([partial], [partial], bucket)).toThrow(/Incomplete/);
    expect(() => verifyPublication([], [], bucket)).toThrow();
    expect(() => verifyPublication([], [event], bucket)).toThrow();
    expect(() => verifyPublication([event], [event], bucket + 300)).toThrow();
    expect(() => verifyPublication([event], [event, event], bucket)).toThrow();
    expect(() => verifyPublication([event], [{ ...event, fire_count: 0 }], bucket)).toThrow();
  });

  it('requires the full native contract and preserves the selected mode on provision', async () => {
    expect(installedPolicy(view, context.installationId)).toEqual(policy);
    expect(view.query).not.toMatch(/export|send|alert_status/);
    expect(view.schedule.cronSchedule).toBe('2-59/5 * * * *');
    for (const patch of [{ isPrivate: false }, { appOwner: undefined }, { query: view.query + ' ' },
      { schedule: { ...view.schedule, enabled: false } }, { appOwner: { ...context, installationId: 'other' } }]) {
      expect(installedPolicy({ ...view, ...patch }, context.installationId)).toBeUndefined();
    }
    expect(() => backendAlertPolicy([{ ...view, query: 'edited' }])).toThrow();
    const early = { ...alertView({ ...policy, early: true }), appOwner: context };
    expect(installedPolicy(early, context.installationId)).toEqual({ ...policy, early: true });
    expect(installedPolicy({ ...early, query: early.query + ' ' }, context.installationId)).toBeUndefined();
    expect(() => alertView({ ...policy, cadence: '10m', early: true })).toThrow(/cadence/);
    for (const selected of [view, early, undefined]) {
      const backend = !!selected;
      const items = getProvisioningPlan().map(s => selected && s.id === view.id ? selected : s);
      const { plan } = panelConfig(true, backend, installedGroups(items));
      expect((typeof plan === 'function' ? plan() : plan).find(s => s.id === view.id)?.name)
        .toBe(items.find(s => s.id === view.id)?.name);
      const http = { get: async () => ({ items, count: items.length, offset: 0, totalCount: items.length }),
        del: vi.fn(), patch: vi.fn(), post: vi.fn() };
      const result = await planOnly(http);
      expect(result.backend).toBe(backend);
      expect(result.actions.every(a => a.kind === 'noop')).toBe(true);
    }
  });

  it('offers two exclusive slots for one evaluator and keeps comparison manual', () => {
    const schedules = parse(readFileSync('config/schedules.yml', 'utf8'));
    expect(schedules.apmAlerts).toEqual({ endpoint: 'evaluateAlerts', cronSchedule: '1-59/5 * * * *',
      bodyExpression: '{ action: "evaluate" }' });
    expect(schedules.apmAlertsEarly).toEqual({ endpoint: 'evaluateAlerts', cronSchedule: '*/5 * * * *',
      bodyExpression: '{ action: "early" }' });
    expect(JSON.stringify(schedules)).not.toContain('compareDecisions');
  });
});

function runtime() {
  vi.useFakeTimers();
  vi.setSystemTime((bucket + 60) * 1000);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const plan = getProvisioningPlan().map(s => ({ ...s, appOwner: context }));
  const legacy = plan.find(s => s.id === view.id)!;
  const state = { current: view, change: false, rows: observations as Record<string, unknown>[], refreshed: undefined as Record<string, unknown>[] | undefined, deny: false, lose: false };
  const submitted: string[] = [];
  const http = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/v1/kvstore/settings/app') return Response.json({ dataset: policy.dataset });
    if (url.includes('/saved/')) {
      const id = url.split('/').at(-1);
      const row = id === view.id ? (submitted.length && state.change ? legacy : state.current) : plan.find(s => s.id === id);
      return Response.json({ count: 1, items: [row] });
    }
    if (url.endsWith('/jobs') && init.method === 'POST') {
      const { query } = JSON.parse(String(init.body));
      submitted.push(query);
      if (state.deny) return new Response(null, { status: 403 });
      if (state.lose && submitted.length === 2) throw Error('lost response');
      return Response.json({ items: [{ id: '123.' + submitted.length }] });
    }
    if (!url.endsWith('/query?jobId=123.' + submitted.length + '&offset=0&limit=1001')) throw Error('Path');
    const rows = submitted.at(-1)?.includes('source_run=') ? (submitted.length > 1 && state.refreshed || state.rows) : batch.events;
    return new Response([{ job: { id: '123.' + submitted.length, query: submitted.at(-1), status: 'completed' },
      offset: 0, isFinished: true, totalEventCount: rows.length, persistedEventCount: rows.length },
    ...rows].map(v => JSON.stringify(v)).join('\n'));
  });
  vi.stubGlobal('fetch', http);
  const invoke = async (body = { action: 'evaluate' }) => {
    const response = onRequest(new Request('https://example.invalid', { method: 'POST', body: JSON.stringify(body) }), context);
    await vi.runAllTimersAsync();
    return (await response).json();
  };
  return { state, legacy, submitted, http, invoke };
}

const earlyView = { ...alertView({ ...policy, early: true }), appOwner: context };
const earlyQuestion = { action: 'early' };
const earlyMeasurements = [{ ...measurement, reference_at: bucket + 3 }, op, ...markers];

describe('backend execution', () => {
  it.each([false, true])('rechecks a timer waking 1 ms before the slot, stalled clock = %s', async stalled => {
    const { state, submitted, invoke } = runtime();
    state.current = earlyView;
    state.rows = earlyMeasurements;
    vi.setSystemTime(bucket * 1000);
    const tick = Date.now;
    const opens = (bucket + 18) * 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const ms = tick();
      return ms === opens || (stalled && ms > opens) ? opens - 1 : ms;
    });
    const report = await invoke(earlyQuestion);
    if (stalled) {
      expect(report).toMatchObject({ state: 'outside-slot' });
      expect(submitted).toHaveLength(0);
    } else {
      expect(report).toMatchObject({ state: 'exported', snapshots: 1 });
      expect(submitted).toHaveLength(2);
      expect(submitted.filter(q => q.includes('| export'))).toHaveLength(1);
    }
  });

  it('only uses the installed timing mode and waits for ingestion before measuring', async () => {
    const { state, submitted, invoke } = runtime();
    vi.setSystemTime(bucket * 1000);
    expect(await invoke(earlyQuestion)).toEqual({ state: 'outside-slot' });
    state.current = earlyView;
    state.rows = earlyMeasurements;
    expect(await invoke()).toEqual({ state: 'outside-slot' });
    expect(submitted).toEqual([]);
    expect(await invoke(earlyQuestion)).toMatchObject({ state: 'exported', firing: 1 });
    expect(Date.now() - bucket * 1000).toBe(19_000);
    vi.setSystemTime((bucket + 60) * 1000);
    expect(await invoke()).toEqual({ state: 'outside-slot' });
    expect(await invoke(earlyQuestion)).toEqual({ state: 'outside-slot' });
    expect(submitted).toHaveLength(2);
    expect(submitted[0]).toContain('reference_at=toreal(baseline_at)');
  });

  it.each(['panel', 'reference'])('waits until the normal slot when a %s is late', async late => {
    const { state, submitted, invoke } = runtime();
    vi.setSystemTime(bucket * 1000);
    state.current = earlyView;
    state.rows = [{ ...measurement, reference_at: late === 'reference' ? bucket - 240 : bucket + 5 },
      op, markers[0], { ...markers[1], source_run: ((late === 'panel' ? bucket - 300 : bucket) * 1000) + '.old' }];
    state.refreshed = earlyMeasurements;
    expect(await invoke(earlyQuestion)).toMatchObject({ state: 'exported', firing: 1 });
    expect(Date.now() - bucket * 1000).toBe(61_000);
    expect(submitted).toHaveLength(3);
    expect(submitted.filter(q => q.includes('| export'))).toHaveLength(1);
  });

  it('never publishes old or unverified references, or repeats an ambiguous early write', async () => {
    const { state, submitted, invoke } = runtime();
    state.current = earlyView;
    for (const reference_at of [undefined, 'invalid', bucket + 111, bucket - 299]) {
      vi.setSystemTime(bucket * 1000);
      state.rows = [{ ...measurement, reference_at }, op, ...markers];
      expect(await invoke(earlyQuestion)).toEqual({ state: 'unverified', stage: 'decide' });
    }
    expect(submitted.join(' ')).not.toContain('| export');
    vi.setSystemTime(bucket * 1000);
    state.rows = earlyMeasurements;
    state.lose = true;
    submitted.length = 0;
    expect(await invoke(earlyQuestion)).toEqual({ state: 'unverified', stage: 'export' });
    vi.setSystemTime((bucket + 60) * 1000);
    expect(await invoke()).toEqual({ state: 'outside-slot' });
    expect(submitted).toHaveLength(2);
  });

  it('takes both datasets from the verified native view even on a reused worker', async () => {
    const { state, submitted, invoke, http } = runtime();
    state.current = { ...alertView({ ...policy, eventDataset: 'history' }), appOwner: context };
    configureProvisioning({ dataset: 'unrelated', eventDataset: 'untrusted' });
    expect(await invoke()).toMatchObject({ state: 'exported' });
    expect(submitted[0]).toContain('dataset="test_inputs"');
    expect(submitted[0]).toContain('dataset="history"');
    expect(submitted[1]).toContain('| export tee=true to search "history"');
    expect(submitted[1]).not.toContain('test_inputs');
    expect(submitted.join(' ')).not.toContain('untrusted');
    expect(http.mock.calls.some(([url]) => url.includes('/kvstore/'))).toBe(false);
  });

  it('never writes in legacy mode and supports pre-cutover preview', async () => {
    const { state, legacy, invoke, submitted } = runtime();
    state.current = legacy;
    expect(await invoke()).toEqual({ state: 'inactive' });
    expect(submitted).toEqual([]);
    expect(await invoke({ action: 'preview' })).toMatchObject({ state: 'preview', snapshots: 1 });
    expect(submitted.join(' ')).not.toMatch(/\|\s*export/);
  });

  it('refuses forged inputs, wrong slots and authority changes during a read', async () => {
    const { state, invoke, submitted } = runtime();
    expect(await invoke({ action: 'evaluate', ...{ dataset: 'other' } })).toEqual({ state: 'invalid' });
    vi.setSystemTime((bucket + 160) * 1000);
    expect(await invoke()).toEqual({ state: 'outside-slot' });
    vi.setSystemTime((bucket + 60) * 1000);
    state.change = true;
    expect(await invoke()).toEqual({ state: 'unverified', stage: 'recheck' });
    expect(submitted).toHaveLength(1);
  });

  it('exports exactly once and makes an observed retry a no-op', async () => {
    const { state, invoke, submitted } = runtime();
    expect(await invoke()).toMatchObject({ state: 'exported', snapshots: 1, firing: 1, resolved: 0 });
    state.rows = [{ ...measurement, is_retry: true }, ...markers];
    expect(await invoke()).toMatchObject({ state: 'already-evaluated' });
    expect(submitted.filter(q => q.includes('| export'))).toHaveLength(1);
  });

  it('waits once for a delayed panel and only commits the fresh sample', async () => {
    const { state, submitted, invoke } = runtime();
    state.rows = [{ ...measurement, curr_errors: 0 }, markers[0], { ...markers[1], source_run: (bucket - 280) * 1000 + '.last' }];
    state.refreshed = observations;
    expect(await invoke()).toMatchObject({ state: 'exported', firing: 1 });
    expect(submitted).toHaveLength(3);
    expect(submitted[0]).toBe(submitted[1]);
    expect(submitted.filter(q => q.includes('| export'))).toHaveLength(1);
  });

  it('does not advance the debounce twice on the same sample or retry missing inputs', async () => {
    const { state, submitted, invoke } = runtime();
    state.rows = [measurement, { ...markers[0], source_run: (bucket - 281) * 1000 + '.last' }, markers[1]];
    expect(await invoke()).toEqual({ state: 'unverified', stage: 'decide' });
    expect(submitted).toHaveLength(2);
    state.rows = state.rows.slice(0, 2);
    expect(await invoke()).toEqual({ state: 'unverified', stage: 'decide' });
    expect(submitted).toHaveLength(3);
    expect(submitted.join(' ')).not.toContain('| export');
  });

  it('does not resubmit a denied or ambiguous job', async () => {
    const { state, invoke, submitted } = runtime();
    state.deny = true;
    expect(await invoke()).toEqual({ state: 'denied', stage: 'measure' });
    state.deny = false;
    state.lose = true;
    submitted.length = 0;
    expect(await invoke()).toEqual({ state: 'unverified', stage: 'export' });
    expect(submitted).toHaveLength(2);
  });

  it('does not run two simultaneous evaluations in the same worker', async () => {
    const { invoke, submitted } = runtime();
    const results = await Promise.all([invoke(), invoke()]);
    expect(results.map(result => result.state).sort()).toEqual(['busy', 'exported']);
    expect(submitted).toHaveLength(2);
  });
});
