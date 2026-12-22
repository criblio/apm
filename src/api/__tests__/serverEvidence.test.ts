import { metricCalls, serviceMetricPlan } from '../serviceMetricPlan';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { serverEvidence, traceEvidence } from '../serverEvidence';
import { reviewGaps, sessionResult, waitForReport } from '../serverInvestigator';
import { reviewTraceTemplate } from '../queries';

beforeEach(() => setCurrentDataset('spans'));

const jobs = '/m/default_search/search/jobs';
const query = 'dataset="spans" | project service_name, name, trace_id, span_id, parent_span_id, start_time_unix_nano, end_time_unix_nano, status_code | limit 25';
const path = '/m/default_search/search/query?' + new URLSearchParams({
  searchJobSource: 'metrics', query: 'sum(sum_over_time(criblapm_requests_total[5m])) by (outcome)',
  step: '300', earliest: '-6h', latest: 'now',
});
function rest(id: string, path: string, rows: unknown[], body?: object) {
  const args = { path, method: body ? 'POST' : 'GET', body };
  return [
    { role: 'assistant', tool_calls: [{ id, function: { name: 'cribl_api', arguments: JSON.stringify(args) } }] },
    { role: 'tool', tool_call_id: id, content: '200\n' + rows.map(row => JSON.stringify(row)).join('\n') },
  ];
}
const samples = [{ totalEventCount: 2, job: { status: 'running' }, isFinished: false },
  { _kind: 'sample', _time: 1700000000, _value: 81, outcome: 'ok' },
  { _kind: 'sample', _time: 1700000300, _value: 93, outcome: 'ok' }];
const job = { id: 'job1', timeCreated: 100, status: 'running' };
const start = rest('create', jobs, [{ items: [job] }], { query, earliest: '-1h', latest: 'now' });
const poll = rest('get', jobs + '/job1', [{ items: [{ ...job, status: 'completed', timeCompleted: 6240 }] }]);
const response = [{ isFinished: true, totalEventCount: 1, job }, {
  service_name: 'cart', name: 'fetch', trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16),
  start_time_unix_nano: 1700000000000000000, end_time_unix_nano: 1700000000001000000,
  status_code: 2, body: 'private raw data',
}];
const results = rest('read', jobs + '/job1/results?offset=0&limit=25', response);

describe('server evidence replay', () => {
  const template = reviewTraceTemplate('spans');
  const request = { trace_id: 'c'.repeat(32), span_id: 'e'.repeat(16), _time: 1700000000.44, name: 'order' };
  const sample = [
    ...rest('submit', jobs, [{ items: [{ id: 'sample' }] }], {
      query: 'dataset="spans" | project _time, trace_id, span_id, name | limit 5', earliest: '-15m', latest: 'now',
    }),
    ...rest('fetch', jobs + '/sample/results?offset=0&limit=5', [
      { isFinished: true, totalEventCount: 1, job: { id: 'sample' } }, request,
    ]),
  ];
  const lookup = {
    query: template.replace('{trace_id}', request.trace_id).replace('{span_id}', request.span_id),
    earliest: '1699999940', latest: '1700000060',
  };
  it('skips a stored Search response from the shared results cache', async () => {
    const entries = [
      ...rest('new', jobs, [{ items: [job] }], { ...lookup, query: 'dataset="$vt_results" | limit 1' }),
      ...rest('read', jobs + '/job1/results?offset=0&limit=1', [{ isFinished: true, totalEventCount: 1, job }, request]),
    ];
    expect((await serverEvidence(entries, 'spans')).cards).toEqual([]);
  });

  it('binds the larger second approval to the exact sampled span, fields, time and verified service review', () => {
    function approval(patch: Partial<typeof lookup> = {}, evidence = sample, traceTemplate = template) {
      const body = JSON.stringify({ ...lookup, ...patch });
      const content = JSON.stringify({ question: 'Review', service: 'store', datasetId: 'spans', serviceReview: { traceTemplate } });
      return sessionResult({
        state: 'idle', approvalMode: 'ask', lastSettled: 2,
        approvals: [{ id: 'second', status: 'pending', method: 'POST', path: '/api/v1/a/apm' + jobs,
          body, bodyBytes: new TextEncoder().encode(body).length }],
        turns: [
          { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: true },
            transcript: [{ role: 'user', content }, { kind: 'heldCall', approvalId: 'first' }] },
          { seq: 2, inboxProgress: { lastMessageSeq: 2, messageDone: true },
            transcript: [...evidence, { kind: 'heldCall', approvalId: 'second' }] },
        ],
      }, content)?.approval?.search;
    }
    expect(approval()).toEqual({ ...lookup, dataset: 'spans' });
    for (const query of [
      lookup.query.replace(request.trace_id, '0'.repeat(32)), lookup.query.replace(request.span_id, 'f'.repeat(16)),
      lookup.query.replace('limit 100', 'limit 101'), lookup.query.replace('project ', 'project attributes, '),
      lookup.query.replace('dataset="spans"', 'dataset="other"'), lookup.query.replace('and isnotnull', 'or isnotnull'),
    ]) expect(approval({ query })).toBeUndefined();
    expect(approval({ earliest: '1699999400' })).toBeUndefined();
    expect(approval({ latest: '1699999999' })).toBeUndefined();
    expect(approval({}, sample.slice(2))).toBeUndefined();
    expect(approval({}, sample.slice(0, -1))).toBeUndefined();
    expect(approval({}, sample, '')).toBeUndefined();
  });

  it('renders 65 projected spans, warns at 100 and rejects unrelated and incomplete pages', async () => {
    const read = async (size: number, total = size, foreign = false) => {
      const spans = Array.from({ length: size }, (_, i) => ({
        ...response[1], trace_id: foreign && i === 1 ? 'x' : request.trace_id,
        span_id: i ? i.toString(16).padStart(16, '0') : request.span_id,
      }));
      const { cards, missingResults } = await serverEvidence([
        ...sample, ...rest('new', jobs, [{ items: [job] }], lookup),
        ...rest('read', jobs + '/job1/results?offset=0&limit=100', [{ isFinished: true, totalEventCount: total, job }, ...spans]),
      ], 'spans');
      const ui = cards[1]?.result?.ui;
      return { missingResults, trace: ui && traceEvidence(ui) };
    };
    const done = await read(65);
    expect(done.trace?.spans).toHaveLength(65);
    expect(done.trace?.capped).toBe(false);
    expect((await read(100)).trace?.capped).toBe(true);
    for (const invalid of [await read(101), await read(25, 65), await read(65, 65, true)]) {
      expect(invalid).toEqual({ missingResults: 1, trace: undefined });
    }
  });

  it('separates related records from timed spans only when both trace and span IDs match', () => {
    const span = response[1];
    const log = { trace_id: span.trace_id, span_id: span.span_id, service_name: span.service_name };
    const mixed = [log, span, log];
    const ui = { kind: 'search', rows: mixed };
    expect(traceEvidence(ui)).toMatchObject({ spans: [span], related: 2 });
    expect(ui.rows).toHaveLength(3);
    for (const other of [
      { ...log, span_id: 'orphan' }, { ...log, trace_id: 'other' }, { ...log, name: 'unfinished' },
      { ...log, start_time_unix_nano: 1000 }, { ...span, end_time_unix_nano: null },
    ]) expect(traceEvidence({ kind: 'search', rows: [span, other] })).toBeUndefined();
    expect(traceEvidence({ kind: 'search', rows: [log] })).toBeUndefined();
  });

  it('requires matching current and prior measurements plus a real service waterfall, including on older reports', async () => {
    const plan = serviceMetricPlan('cart', '-6h', 'now')!;
    const message = JSON.stringify({ service: 'cart', datasetId: 'spans', metricsRead: true,
      earliest: '-6h', latest: 'now', metricPlan: plan });
    const at = new Date(1700000000000).toISOString();
    const reads = [plan.current, plan.totals, plan.baseline].flatMap(group => group.queries.flatMap((q, i) => {
      const params = new URLSearchParams({ searchJobSource: 'metrics', query: q, earliest: group.earliest, latest: group.latest });
      if ('step' in group) params.set('step', String(group.step));
      return rest(group.earliest + ('step' in group ? 'trend' : 'instant') + i, '/m/default_search/search/query?' + params, samples);
    }));
    const { cards } = await serverEvidence([...reads, ...start, ...poll, ...results], 'spans');
    expect(reviewGaps(message, at, cards)).toBeUndefined();
    expect(reviewGaps(message, at, cards.filter((_, i) => i !== 4))).toMatchObject({
      metricCount: 8, missingMetrics: [4],
    });
    const legacy = JSON.stringify({ ...JSON.parse(message), metricPlan: { current: plan.current } });
    const oldCards = JSON.parse(JSON.stringify(cards).replaceAll(' offset 1m', ''));
    const previous = JSON.stringify({ ...JSON.parse(message), metricPlan: { current: {}, totals: {} } });
    expect(reviewGaps(previous, at, oldCards)).toBeUndefined();
    expect(reviewGaps(previous, at, oldCards.slice(1))).toMatchObject({ metricVersion: 'eightReads', missingMetrics: [0] });
    expect(reviewGaps(message, at, oldCards)?.missingMetrics).toHaveLength(8);
    expect(reviewGaps(legacy, at, oldCards)).toMatchObject({ metricVersion: 'sixReads', metricCount: 6, missingMetrics: [4, 5] });
    expect(reviewGaps(message, at, cards.slice(1))).toMatchObject({
      missingMetrics: [0], missingTrace: false, start: 1700000000 - 21600, end: 1700000000,
    });
    const scrape = rest('scrape', jobs + '/job1/results', [response[0], { ...response[1], name: 'GET /metrics' }]);
    const incomplete = await serverEvidence([...reads, ...start, ...poll, ...scrape], 'spans');
    expect(reviewGaps(message, at, incomplete.cards)).toMatchObject({ missingMetrics: [], missingTrace: true });
    expect(reviewGaps(message, undefined, [])?.canLoad).toBe(false);
    expect(reviewGaps(JSON.stringify({ ...JSON.parse(message), operation: 'POST /cart' }), at, [])).toBeUndefined();
  });

  it('distinguishes a completed empty dependency pair from missing telemetry without inferring health', async () => {
    const plan = metricCalls(serviceMetricPlan('cart', '-15m', 'now')!);
    const paths = [...plan.current.calls, ...plan.totals.calls, ...plan.baseline.calls].map(c => c.path);
    const message = JSON.stringify({ service: 'cart', datasetId: 'spans', metricsRead: true,
      earliest: '-15m', latest: 'now', metricPlan: plan });
    const empty = { isFinished: true, job: { status: 'completed' }, totalEventCount: 0 };
    const check = async (change: Record<number, object[]>, wrongStep = false) => {
      const reads = paths.flatMap((path, i) => rest('read' + i, wrongStep && i === 2 ?
        path.replace('step=60', 'step=300') : path, change[i] ?? (i === 2 || i === 3 ? [empty] : samples)));
      const { cards } = await serverEvidence([...reads, ...start, ...poll, ...results], 'spans');
      return { cards, gaps: reviewGaps(message, new Date(1700000000000).toISOString(), cards) };
    };
    const { gaps, cards } = await check({});
    expect(gaps).toBeUndefined();
    expect(cards[2].result?.ui).toMatchObject({ emptyDependency: true, note: expect.stringContaining('health is unknown') });
    expect((await check({ 3: samples })).gaps?.missingMetrics).toEqual([2]);
    expect((await check({ 0: [empty], 5: [empty] })).gaps?.missingMetrics).toEqual([0, 5]);
    expect((await check({}, true)).gaps?.missingMetrics).toContain(2);
    for (const patch of [{ isFinished: false }, { job: { status: 'failed' } }, { totalEventCount: 1 }, { error: true }]) {
      expect((await check({ 2: [{ ...empty, ...patch }] })).gaps?.missingMetrics).toContain(2);
    }
  });

  it('turns matching metrics and completed Search results into Copilot cards without any network requests', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    try {
      const { cards } = await serverEvidence([...rest('metrics', path, samples), ...start, ...poll, ...results], 'spans');
      expect(cards.map(c => c.result?.ui?.kind)).toEqual(['metrics', 'search']);
      expect(cards[0].result?.ui).toMatchObject({ step: 300, series: [{ points: [
        { t: 1700000000000, v: 81 }, { t: 1700000300000, v: 93 },
      ] }] });
      expect(cards[1].result?.ui).toMatchObject({ query, durationMs: 6140, rows: [expect.objectContaining({ status_code: '2' })] });
      expect(JSON.stringify(cards)).not.toContain('private raw data');
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it('marks a report partial when the agent stops after a running status or skips reading completed results', async () => {
    expect((await serverEvidence(start, 'spans')).missingResults).toBe(1);
    expect((await serverEvidence([...start, ...poll], 'spans')).missingResults).toBe(1);
    expect((await serverEvidence([...start, ...poll, ...results], 'spans')).missingResults).toBe(0);
  });

  it('offers a separate metrics-only check after a malformed GET, never for a denial or unfinished job', async () => {
    const plan = serviceMetricPlan('cart', '1700000000', '1700000900')!;
    const message = JSON.stringify({ question: 'Review service', datasetId: 'spans', service: 'cart',
      earliest: plan.current.earliest, latest: plan.current.latest, metricsRead: true, metricPlan: plan, serviceReview: {} });
    const report = { headline: 'Partial', conclusion: 'Check p95', evidence: [], confidence: 'low',
      gaps: ['p95 unavailable'], nextSteps: [] };
    const [call] = rest('metric', path, []);
    for (const [status, incomplete, canLoad] of [
      [200, false, true], [403, false, false], [401, false, false], [200, true, false],
    ] as const) {
      const transcript = [{ role: 'user', content: message }, call,
        { role: 'tool', tool_call_id: 'metric', content: status + '\n{"totalEventCount":1}' },
        ...start, ...poll, ...results,
        ...(incomplete ? rest('unfinished', jobs, [{ items: [{ ...job, id: 'job2' }] }],
          { query, earliest: '-1h', latest: 'now' }) : []),
        { role: 'assistant', content: JSON.stringify(report) }];
      const api = vi.fn().mockResolvedValue(Response.json({ items: [{ sessionId: 'one', state: 'idle', lastSettled: 1,
        turns: [{ seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: true }, transcript }] }] }));
      vi.stubGlobal('window', { CRIBL_API_URL: '/api/v1' });
      vi.stubGlobal('fetch', api);
      try {
        const result = await waitForReport({ sessionId: 'one', reopen: 'link' }, new AbortController().signal, undefined, vi.fn());
        expect(result.reviewGaps).toMatchObject({ missingTrace: false, canLoad });
        expect(result.missingResults).toBe(incomplete ? 2 : 1);
        expect(api).toHaveBeenCalledOnce();
      } finally { vi.unstubAllGlobals(); }
    }
  });

  it('reports denied metrics as partial and never displays a private response body', async () => {
    const [call] = rest('metrics', path, []);
    const result = await serverEvidence([call, {
      role: 'tool', tool_call_id: 'metrics', content: '403\nprivate error details',
    }], 'spans');
    expect(result.missingResults).toBe(1);
    expect(result.cards[0].result?.ui?.error).toMatch(/denied/i);
    expect(JSON.stringify(result.cards)).not.toContain('private error details');
  });

  it('renders the previous window as an instant measurement and excludes unrequested labels', async () => {
    const instant = path.replace('step=300&', '').replace('earliest=-6h&latest=now', 'earliest=-43200s&latest=-6h');
    const body = [{ totalEventCount: 1 }, { ...samples[1], user_id: 'private' }];
    const result = await serverEvidence(rest('base', instant, body), 'spans');
    expect(result.cards[0].result?.ui).toMatchObject({ earliest: '-43200s', latest: '-6h',
      rows: [{ _value: 81, outcome: 'ok' }] });
    expect(JSON.stringify(result.cards)).not.toContain('private');
  });

  it('never renders data from another job, wrong dataset, an unknown tool, or an incomplete Search', async () => {
    expect((await serverEvidence([...start, ...poll, ...results], 'other')).cards).toEqual([]);
    expect((await serverEvidence(results, 'spans')).cards).toEqual([]);
    expect((await serverEvidence([...start, ...rest('res', jobs + '/job2/results', response)], 'spans')).cards).toEqual([]);
    expect((await serverEvidence([...start, ...rest('res', jobs + '/job1/results', response.slice(0, 1))], 'spans')).cards).toEqual([]);
    expect((await serverEvidence([{ role: 'assistant', content: 'private' }, ...rest('m', path, samples).slice(1)], 'spans')).cards).toEqual([]);
    const { cards: [card] } = await serverEvidence(rest('m', path, samples.slice(0, 2)), 'spans');
    expect(card.result?.ui?.error).toMatch(/Incomplete/);
    expect(card.result?.ui).not.toHaveProperty('series');
  });
});
