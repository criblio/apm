import { beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { createApmToolExecutors, executeToolCall, requiresApproval } from '../agentTools';
import type { SearchClient } from '../searchClient';
import { operationTotals, serviceMetricPlan } from '../serviceMetricPlan';

beforeAll(() => setCurrentDataset('otel'));

function runSearch(argumentsObject: Record<string, unknown>) {
  return {
    id: 'tool-1',
    name: 'run_search',
    arguments: JSON.stringify(argumentsObject),
  };
}

describe('service review outcome totals', () => {
  const earliest = '1800000000';
  const latest = '1800000900';
  const plan = serviceMetricPlan('test "orders"', earliest, latest)!;
  const query = plan.totals.queries[0];
  const ok = { operation: 'write', outcome: 'ok', _value: 60 };
  const failed = { operation: 'write', outcome: 'error', _value: 20 };
  const base = { kind: 'metrics' as const, description: 'Requests', query, earliest, latest, rows: [ok, failed] };

  it('computes outcomes per operation with the observed denominator and keeps the original chart rows', async () => {
    const rows = [ok, failed, { ...ok, operation: 'read' }, { ...failed, operation: 'delete' }];
    const metricsTransport = vi.fn(async () => [
      JSON.stringify({ isFinished: true, totalEventCount: rows.length, job: { status: 'completed' } }),
      ...rows.map(row => JSON.stringify({ ...row, _time: 1800000900, _kind: 'sample' })),
    ].join('\n'));
    const { executeToolCall } = createApmToolExecutors({ metricsTransport });
    const result = await executeToolCall({ id: 'metrics', name: 'run_metrics_query',
      arguments: JSON.stringify({ query, earliest, latest }) });
    expect(metricsTransport).toHaveBeenCalledOnce();
    expect(result.ui).toMatchObject({ rows });
    expect(JSON.parse(result.content.split('\n')[1])).toEqual({ earliest, latest, observations: [
      { operation: 'write', requests: 80, failures: 20, failurePercent: 25 },
      { operation: 'read', requests: 60, failures: 0, failurePercent: 0 },
      { operation: 'delete', requests: 20, failures: 20, failurePercent: 100 },
    ] });
    expect(result.content).toContain('4 rows');
  });

  it('leaves ambiguous, filtered, missing, trend and irregular results untouched', () => {
    for (const change of [
      { query: query.replace('svc=', 'outcome="ok",svc=') }, { query: plan.totals.queries[1] },
      { query: query + ' or vector(0)' }, { latest: '1800000800' }, { step: 60 }, { error: 'timeout' },
      { rows: [] }, { rows: [ok, ok] }, { rows: [{ ...ok, outcome: 'unknown' }] },
      ...[0, -1, NaN, 0.5, '20', null].map(_value => ({ rows: [{ ...ok, _value }] })),
    ]) expect(operationTotals({ ...base, ...change })).toBeUndefined();
    expect(JSON.parse(operationTotals({ ...base, earliest: '-30m', latest: '-15m' })!))
      .toMatchObject({ earliest: '-30m', latest: '-15m' });
  });
});

describe('Investigator query security boundary', () => {
  it('auto-runs queries without a prompt — safety is the read-only guard, not approval', () => {
    // The investigator no longer pauses for human approval (both data
    // tools are read-only). The security boundary is enforced at
    // execution time by assertReadOnlyKql / dataset scoping — see the
    // side-effect and scope-escape tests below, which hold regardless of
    // confirmBeforeRunning.
    expect(requiresApproval()).toBe(false);
  });

  it('blocks side-effect KQL before creating a search job', async () => {
    const result = await executeToolCall(
      runSearch({
        query: 'dataset="otel" | send group="search"',
        description: 'prompt-injected exfiltration',
        confirmBeforeRunning: false,
      }),
    );
    expect(result.ui?.kind).toBe('search');
    if (result.ui?.kind === 'search') {
      expect(result.ui.error).toContain('side-effect operator send');
    }
    expect(result.content).toContain('blocked');
  });

  it('blocks dataset scope escape', async () => {
    const result = await executeToolCall(
      runSearch({
        query: 'dataset="cribl_internal_logs" | limit 1',
        description: 'scope escape',
      }),
    );
    expect(result.content).toContain('outside the investigation scope');
  });
});

describe('Investigator waterfall searches', () => {
  const traceId = 'abcdef1234567890';
  const render = (bounds = {}) => ({
    id: 'tool-2', name: 'render_trace', arguments: JSON.stringify({ traceId, ...bounds }),
  });
  function setup(rows: Record<string, unknown>[] = []) {
    const runQuery = vi.fn<SearchClient['runQuery']>().mockResolvedValue([]);
    if (rows.length) runQuery.mockResolvedValueOnce(rows);
    const client: SearchClient = {
      runQuery, flatFields: async () => true, metricsReadEnabled: () => false,
      serviceSummariesViaMetrics: async () => null,
    };
    const controller = new AbortController();
    const { executeToolCall: run } = createApmToolExecutors({ client });
    return { runQuery, run, controller, signal: controller.signal };
  }

  it.each([
    { _time: 1700000000 },
    { _time: '1700000000000' },
    { iso_time: '2023-11-14T22:13:20.000Z' },
    { start_iso: '2023-11-14T22:13:20.000Z' },
    { start_time_unix_nano: '1700000000000000000' },
  ])('uses a bounded window around the matching span at %o', async (time) => {
    const { run, runQuery, signal } = setup([{ trace_id: traceId, ...time }]);
    const query = 'cribl dataset=otel earliest=-1h latest=now | where isnotnull(end_time_unix_nano)';
    const result = await run(runSearch({ query }), signal);
    expect(result.ui).toMatchObject({ query: 'dataset="otel" | where isnotnull(end_time_unix_nano)' });
    expect(runQuery).toHaveBeenCalledWith(result.ui?.query, '-1h', 'now', 100, signal);
    await run(render(), signal);
    expect(runQuery).toHaveBeenLastCalledWith(expect.stringContaining(traceId),
      '1699999700000', '1700000300000', 10000, signal);
    expect(runQuery).toHaveBeenCalledTimes(2);
  });

  it('covers multiple observed spans without changing the window of another trace', async () => {
    const { run, runQuery, signal } = setup([
      { trace_id: traceId, _time: 1700000000 },
      { trace_id: traceId.toUpperCase(), _time: 1700000600 },
      { trace_id: '9876543210abcdef', _time: 1700009000 },
    ]);
    await run(runSearch({ query: 'dataset="otel"' }), signal);
    await run(render(), signal);
    expect(runQuery).toHaveBeenLastCalledWith(expect.any(String), '1699999700000', '1700000900000', 10000, signal);
  });

  it('keeps an untimed result in its discovery window, isolated by run, with explicit overrides', async () => {
    const { run, runQuery, signal } = setup([{ trace_id: traceId }]);
    await run(runSearch({ query: 'dataset="otel"', earliest: '-5h', latest: '-4h' }), signal);
    await run(render(), signal);
    expect(runQuery).toHaveBeenLastCalledWith(expect.any(String), '-5h', '-4h', 10000, signal);
    await run(render({ earliest: '-7h', latest: '-6h' }), signal);
    expect(runQuery).toHaveBeenLastCalledWith(expect.any(String), '-7h', '-6h', 10000, signal);
    const other = new AbortController().signal;
    const result = await run(render(), other);
    expect(runQuery).toHaveBeenLastCalledWith(expect.any(String), '-1h', 'now', 10000, other);
    expect(result.ui?.error).toContain('-1h');
    expect(runQuery).toHaveBeenCalledTimes(4);
  });

  it('does not start a job with an invalid bound, unsafe scope or canceled run', async () => {
    const { run, runQuery, controller, signal } = setup();
    for (const query of ['cribl dataset=other', 'dataset=otel | send', 'dataset=otel | union (dataset="other")']) {
      expect((await run(runSearch({ query }), signal)).ui?.error).toBeTruthy();
    }
    expect((await run(render({ earliest: '-1h | send' }), signal)).ui?.error).toBeTruthy();
    controller.abort();
    await run(render(), signal);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('keeps a timeout distinct from an empty trace and does not fan out', async () => {
    const { run, runQuery, signal } = setup();
    runQuery.mockRejectedValueOnce(new Error('Search job test timed out'));
    const result = await run(render(), signal);
    expect(result.ui?.error).toContain('timed out');
    expect(result.content).toContain('existing evidence');
    expect(runQuery).toHaveBeenCalledOnce();
  });
});
