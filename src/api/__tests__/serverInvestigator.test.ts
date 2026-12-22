import { metricCalls, serviceMetricPlan } from '../serviceMetricPlan';
import { ENTRY_SPAN_KIND_CLAUSE, serviceRequestSample } from '../queries';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeedPrompt, buildTelemetryPreamble, eventWindow } from '../agentContext';
import { eventDatasetStore } from '../eventDataset';
import { setMetricsRead } from '../metricsRead';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { decideApproval, interruptAnswer, listSessions, parseReport, sendFollowUp, sessionResult, startSession, waitForReport } from '../serverInvestigator';

const report = {
  headline: 'No change', conclusion: 'Rates are stable.', confidence: 'medium',
  evidence: [{ source: 'spans', window: '15m', finding: '0.1% errors across both intervals' }],
  gaps: [], nextSteps: [],
};
const prompt = JSON.stringify({ datasetId: 'my_spans', question: 'Is the error rate increasing?' });
const first = { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: false }, transcript: [
  { role: 'user', content: prompt },
  { role: 'assistant', content: 'Checking', tool_calls: [{}] },
  { role: 'tool', content: 'private' },
] };
const last = { seq: 2, inboxProgress: { lastMessageSeq: 1, messageDone: true },
  transcript: [{ role: 'assistant', content: JSON.stringify(report) }] };
const snapshot = { state: 'idle', lastSettled: 2, turns: [first, last] };

function mockApi(...results: (Response | Promise<Response>)[]) {
  vi.stubGlobal('window', { CRIBL_API_URL: '/api/v1' });
  const api = vi.fn<typeof fetch>(async () => {
    const next = results.shift();
    if (!next) throw new Error('Unexpected request');
    return next;
  });
  vi.stubGlobal('fetch', api);
  return api;
}
beforeEach(() => setCurrentDataset('my_spans'));
afterEach(() => {
  eventDatasetStore.set(undefined);
  vi.unstubAllGlobals();
});

describe('manual APM server sessions', () => {
  it('uses the selected dataset and sends the first question once to the app-relative URL', async () => {
    const api = mockApi(Response.json({ dataset: 'my_spans', areInvestigations: true }), Response.json({
      count: 1, items: [{ sessionId: 's1', messageId: 'm1', state: 'working', workspaceId: 'w' }],
    }, { status: 202 }));
    const question = 'What broke in the last 30 minutes?';
    const result = await startSession('my_spans', question, new AbortController().signal);
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith('/api/v1/agents/apm/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ message: result.message }),
    }));
    const message = JSON.parse(result.message!);
    expect(message).toEqual({ metricsRead: true, datasetId: 'my_spans', preamble: buildTelemetryPreamble('my_spans'), question, earliest: '-30m', latest: 'now' });
    expect(buildSeedPrompt({ question })).toContain(message.preamble);
    expect(message.preamble).toContain("tostring(resource.attributes['service.name'])");
    expect(message.preamble).toContain('dataset="my_spans"');
    expect(message.preamble).toContain('criblapm_requests_total');
    expect(message.preamble).toContain('0/N observed errors');
    expect(message.preamble).toContain('If the operation is absent');
    expect(message.preamble).toContain('criblapm_edge_latency_ms');
    expect(message.preamble).not.toMatch(/render_trace|run_metrics_query|present_investigation_summary/);
  });

  it('disables metrics instructions for installations that turned metrics reads off', async () => {
    mockApi(Response.json({ dataset: 'my_spans', areInvestigations: true }),
      Response.json({ items: [{ sessionId: 's1' }] }, { status: 202 }));
    setMetricsRead(false);
    try {
      const seed = { question: 'Investigate checkout', service: 'checkout', earliest: '-6h' };
      const result = await startSession('my_spans', seed.question, new AbortController().signal, seed);
      const message = JSON.parse(result.message!);
      expect(message.metricsRead).toBe(false);
      expect(message).not.toHaveProperty('metricPlan');
    } finally { setMetricsRead(true); }
  });

  it('supplies the same trends and instant selectors to Copilot and ARE without transcribing query parameters', async () => {
    mockApi(Response.json({ dataset: 'my_spans', areInvestigations: true }),
      Response.json({ items: [{ sessionId: 'one' }] }, { status: 202 }));
    const seed = { service: 'a+b & "east"', question: 'Compare', earliest: '1797524700', latest: '1797525600', serviceReview: {} };
    const result = await startSession('my_spans', seed.question, new AbortController().signal, seed);
    const sent = JSON.parse(result.message!).metricPlan;
    const clause = ENTRY_SPAN_KIND_CLAUSE;
    expect(clause).toContain('tolower(tostring(kind)) in ("2", "5", "server", "consumer", "span_kind_server", "span_kind_consumer")');
    expect(JSON.parse(result.message!).preamble).toContain(clause);
    expect(buildSeedPrompt(seed)).toContain(serviceRequestSample(seed.service));
    const scoped = { ...seed, serviceReview: { preferredOperation: 'POST /purchase' } };
    expect(buildSeedPrompt(scoped)).toContain(serviceRequestSample(seed.service, 'POST /purchase'));
    expect(buildSeedPrompt({ ...seed, serviceReview: undefined })).not.toContain(serviceRequestSample(seed.service));
    const plan = serviceMetricPlan(seed.service, seed.earliest, seed.latest)!;
    expect(buildSeedPrompt(seed)).toContain(JSON.stringify(plan));
    expect(buildSeedPrompt(seed)).toContain('0/N failures (0%)');
    expect(buildSeedPrompt(seed)).toContain('measured failures/requests (%)');
    expect(buildSeedPrompt({ ...seed, serviceReview: undefined })).not.toContain('measured failures/requests (%)');
    expect(buildSeedPrompt(seed)).toContain('absent or incomplete data');
    expect(buildSeedPrompt({ ...seed, serviceReview: undefined })).not.toContain('0/N failures (0%)');
    for (const key of ['current', 'totals', 'baseline'] as const) {
      const group = plan[key];
      const token = key === 'current' ? '[60s]' : '[900s]';
      expect(sent[key].requiredRangeToken).toBe(token);
      const decoded = sent[key].calls.map((call: { method: string; path: string }) => {
        const { path } = call;
        expect(call).toStrictEqual({ method: 'GET', path });
        expect(path).toContain('%7D' + token + '%20offset%201m))');
        const [base, search] = path.split('?');
        expect(base).toBe('/m/default_search/search/query');
        const params = new URLSearchParams(search);
        const query = params.get('query');
        params.delete('query');
        expect(Object.fromEntries(params)).toEqual({ earliest: group.earliest, latest: group.latest,
          searchJobSource: 'metrics', ...(key === 'current' ? { step: '60' } : {}) });
        return query;
      });
      expect(decoded).toEqual(group.queries);
    }
    expect(plan.baseline.queries).toEqual(plan.totals.queries);
    expect(new URLSearchParams(sent.baseline.calls[1].path.split('?')[1]).get('query')).toContain('[900s]');
    setMetricsRead(false);
    try { expect(buildSeedPrompt(seed)).not.toContain(JSON.stringify(plan)); } finally { setMetricsRead(true); }
  });

  it('keeps range vectors legible without allowing label text to supply URL parameters', () => {
    const plan = serviceMetricPlan('a?b&force=true#x%2B[900s] + (blue)', '-15m', 'now')!;
    const encoded = metricCalls(plan);
    for (const key of ['current', 'totals', 'baseline'] as const) {
      encoded[key].calls.forEach(({ path }, index) => {
        const params = new URL(path, 'https://example.invalid').searchParams;
        expect(params.getAll('query')).toEqual([plan[key].queries[index]]);
        expect(params.has('force')).toBe(false);
        expect(path.match(/\[\d+s\]/g)).toEqual([encoded[key].requiredRangeToken]);
      });
    }
  });

  it.each([0, 4])('keeps the first bad minute out of the previous window at +%is', delta => {
    const boundary = 1797915420;
    const start = boundary + delta;
    const plan = serviceMetricPlan('store', String(start), String(start + 900))!;
    // APM timestamps each count at the start of its minute. Model the
    // right-closed interval Search returned for these historical samples.
    const bins = [[boundary - 60, 0], [boundary, 15], [boundary + 840, 4], [boundary + 900, 3]];
    function count(group: typeof plan.totals) {
      const [, span, offset] = /\[(\d+)s\](?: offset (\d+)m)?\)\)/.exec(group.queries[0])!;
      const end = Number(group.latest) - 60 * Number(offset ?? 0);
      return bins.filter(([at]) => at > end - Number(span) && at <= end)
        .reduce((sum, [, errors]) => sum + errors, 0);
    }
    expect(count(plan.baseline)).toBe(0);
    expect(count(plan.totals)).toBe(19);
    expect(plan.current.earliest).toBe(String(start));
    expect(plan.current.latest).toBe(String(start + 900));
  });

  it('preserves a six-hour service range and its baseline in the RED and dependency selectors', () => {
    const plan = serviceMetricPlan('store', '-6h', 'now')!;
    expect(plan.current).toMatchObject({ earliest: '-6h', latest: 'now', step: 900 });
    expect(plan.baseline).toMatchObject({ earliest: '-43200s', latest: '-6h' });
    expect(plan.current.queries[0]).toContain('criblapm_requests_total{svc="store"}[900s]');
    expect(plan.current.queries[1]).toContain('criblapm_op_latency_ms{svc="store",quantile="p95"}');
    expect(plan.current.queries[2]).toContain('criblapm_edge_calls_total{parent="store"}');
    expect(plan.current.queries[3]).toContain('criblapm_edge_latency_ms{parent="store",quantile="p95"}');
    expect(plan.totals).toEqual({ earliest: '-6h', latest: 'now', range: '21600s', queries: plan.baseline.queries });
    expect(plan.totals.queries[0]).toContain('[21600s] offset 1m)) by (operation, outcome)');
    expect(plan.totals.queries[1]).toContain('[21600s] offset 1m)) by (operation)');
    expect(serviceMetricPlan('store', '1700000000', '1700000300')?.baseline.earliest).toBe('1699999700');
    expect(serviceMetricPlan('store', '-1h', '-3h')).toBeUndefined();
  });

  it('keeps both historical bounds and the observed edge even when the generated prompt says currently', async () => {
    mockApi(Response.json({ dataset: 'my_spans', areInvestigations: true }),
      Response.json({ items: [{ sessionId: 'first' }] }, { status: 202 }));
    const question = 'What is currently wrong with this payment path?';
    const seed = { question, service: 'pay', operation: 'charge', incidentId: 'incident',
      topology: [{ parent: 'cart', child: 'pay' }], knownSignals: ['5 failed calls'],
      ...eventWindow(1700000000123, 1700000300700) };
    const result = await startSession('my_spans', question, new AbortController().signal, seed);
    expect(JSON.parse(result.message!)).toMatchObject({ ...seed, earliest: '1700000000', latest: '1700000301' });
    expect(eventWindow(1700000000123)).toEqual({ earliest: '1700000000', latest: 'now' });
  });

  it('does not send when dataset scope is invalid, stale or unreadable', async () => {
    const api = mockApi(Response.json({ dataset: 'other' }), new Response(null, { status: 403 }));
    const signal = new AbortController().signal;
    await expect(startSession('*', 'question', signal)).rejects.toThrow();
    await expect(startSession('A', 'question', signal)).rejects.toThrow(/confirm/);
    await expect(startSession('A', 'question', signal)).rejects.toThrow(/confirm/);
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith('/api/v1/kvstore/settings/app', expect.anything());
  });

  it('keeps primary sessions with their original dataset and start-over generation', async () => {
    const eventDataset = 'apm_events_r1234567890abcdef';
    const current = () => Response.json({ dataset: 'my_spans', eventDataset, areInvestigations: true });
    const api = mockApi(current(), current(), Response.json({ items: [{ sessionId: 'one' }] }, { status: 202 }),
      current(), Response.json({ items: [{ messageId: 'next' }] }, { status: 202 }), current());
    const signal = new AbortController().signal;
    setCurrentDataset('somewhere_else');
    expect(() => sessionResult(snapshot)).toThrow(/another application/);
    setCurrentDataset('my_spans');
    expect(sessionResult(snapshot)?.report).toEqual(report);
    // Another tab switched away and back. The source name still matches.
    await expect(startSession('my_spans', 'Review', signal)).rejects.toThrow(/confirm/);
    expect(api).toHaveBeenCalledTimes(1);
    eventDatasetStore.set(eventDataset);
    expect(() => sessionResult(snapshot)).toThrow(/another application/);
    const { message } = await startSession('my_spans', 'Review', signal);
    const applicationId = 'primary-r1234567890abcdef';
    expect(JSON.parse(message!)).toMatchObject({ applicationId });
    const fresh = { ...snapshot, turns: [{ ...first, transcript: [{ role: 'user', content: message }] }, last] };
    expect(sessionResult(fresh)?.report).toEqual(report);
    await sendFollowUp('one', 'my_spans', 'Compare', signal);
    const body = api.mock.lastCall?.[1]?.body;
    expect(JSON.parse(JSON.parse(String(body)).message)).toMatchObject({ applicationId, followUp: true });
    eventDatasetStore.set('apm_events_rfedcba0987654321');
    expect(() => sessionResult(fresh)).toThrow(/another application/);
    await expect(sendFollowUp('one', 'my_spans', 'Compare', signal)).rejects.toThrow(/confirm/);
    expect(api).toHaveBeenCalledTimes(6);
  });

  it('waits for the completed message and only renders the final report', () => {
    expect(sessionResult({ ...snapshot, state: 'working', hostStatus: 'ready' })).toBeNull();
    expect(sessionResult({ state: 'idle', turns: [], lastSettled: 0 }, prompt)).toBeNull();
    expect(sessionResult({ state: 'idle', lastSettled: 1, turns: [first] })).toBeNull();
    expect(sessionResult(snapshot, prompt)).toEqual({ question: 'Is the error rate increasing?', dataset: 'my_spans', report });
    expect(sessionResult({ ...snapshot, state: 'inactive' })?.report).toEqual(report);
    expect(() => sessionResult(snapshot, 'another message')).toThrow(/verify/);
    expect(() => sessionResult({ ...snapshot, approvals: [{}] })).toThrow(/approval/);
    expect(() => sessionResult({ ...snapshot, turns: [first, { ...last, seq: 3 }] })).toThrow(/incomplete/);
    expect(() => sessionResult({ ...snapshot, turns: [first,
      { ...last, inboxProgress: { messageDone: true, lastMessageSeq: 2 } }] })).toThrow(/multiple/);
  });

  it('posts a follow-up once to the same session and validates the receipt and saved scope', async () => {
    const signal = new AbortController().signal;
    const settings = () => Response.json({ dataset: 'my_spans', areInvestigations: true });
    const api = mockApi(settings(), Response.json({ items: [{ messageId: 'm2', state: 'working' }] }, { status: 202 }),
      settings(), Response.json({ items: [{ sessionId: 'unrelated' }] }, { status: 202 }),
      Response.json({ dataset: 'other', areInvestigations: true }), Response.json({ areInvestigations: false, dataset: 'my_spans' }));
    await expect(sendFollowUp('../other', 'my_spans', 'question', signal)).rejects.toThrow(/Invalid/);
    await expect(sendFollowUp('one', 'my_spans', ' ', signal)).rejects.toThrow(/question/);
    const sent = await sendFollowUp('one', 'my_spans', '  Compare it  ', signal);
    expect(api).toHaveBeenLastCalledWith('/api/v1/agents/apm/sessions/one/messages', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ message: JSON.stringify({
        datasetId: 'my_spans', question: 'Compare it', followUp: true, messageKey: sent.messageKey, metricsRead: true,
      }) }),
    }));
    await expect(sendFollowUp('one', 'my_spans', 'what next?', signal)).rejects.toThrow(/confirm/);
    await expect(sendFollowUp('one', 'my_spans', 'what next?', signal)).rejects.toThrow(/confirm/);
    await expect(sendFollowUp('one', 'my_spans', 'what next?', signal)).rejects.toThrow(/disabled/);
    expect(api).toHaveBeenCalledTimes(6);
  });

  it('keeps identical questions separate, rejects scope changes and never exposes unstructured tool results', async () => {
    const follow = { datasetId: 'my_spans', question: 'Compare it', followUp: true, messageKey: 'm2' };
    const answer = { ...report, headline: 'Next finding' };
    const group = (data: object, seq = 3) => ({ seq, inboxProgress: { lastMessageSeq: seq - 1, messageDone: true },
      transcript: [{ role: 'user', content: JSON.stringify(data) }, { role: 'assistant', content: JSON.stringify(answer) }] });
    const multi = { ...snapshot, lastSettled: 3, turns: [...snapshot.turns, group(follow)] };
    expect(sessionResult(multi, prompt)?.report).toEqual(answer);
    for (const bad of [{ ...follow, datasetId: 'other' }, { ...follow, followUp: false }, { ...follow, messageKey: '' }]) {
      expect(() => sessionResult({ ...multi, turns: [...snapshot.turns, group(bad)] })).toThrow(/verify/);
    }
    expect(() => sessionResult({ ...multi, turns: [...multi.turns, group(follow, 4)], lastSettled: 4 })).toThrow(/verify/);
    const history = vi.fn();
    mockApi(Response.json({ items: [{ ...multi, turns: [...multi.turns, group({ ...follow, messageKey: 'm3' }, 4)], lastSettled: 4 }] }));
    await waitForReport({ sessionId: 'one', message: prompt }, new AbortController().signal, undefined, history);
    expect(history.mock.calls[0][0]).toMatchObject([{ report }, { report: answer, messageKey: 'm2' }, { report: answer, messageKey: 'm3' }]);
    expect(JSON.stringify(history.mock.calls)).not.toContain('private');
  });

  it('rejects malformed reports and discards unreviewed fields', () => {
    expect(parseReport(JSON.stringify({ ...report, raw: 'private' }))).toEqual(report);
    for (const answer of ['private', JSON.stringify({ ...report, confidence: 'certain' }),
      JSON.stringify({ ...report, evidence: [{ source: 'private' }] })]) {
      expect(() => parseReport(answer)).toThrow(/usable APM report/);
    }
  });

  it('keeps distinct APM messages consumed together, including two identical questions', async () => {
    const follow = (messageKey: string) => ({ role: 'user', content: JSON.stringify({
      datasetId: 'my_spans', question: 'What next?', followUp: true, messageKey,
    }) });
    const batch = { ...last, seq: 3, inboxProgress: { lastMessageSeq: 3, messageDone: true },
      transcript: [follow('two'), follow('three'), ...last.transcript] };
    const view = { ...snapshot, lastSettled: 3, turns: [first, last, batch] };
    const history = vi.fn();
    const api = mockApi(Response.json({ items: [view] }));
    await waitForReport({ sessionId: 'one' }, new AbortController().signal, undefined, history);
    const [original, earlier, latest] = history.mock.calls[0][0];
    expect(original.report).toEqual(report);
    expect(earlier.messageKey).toBe('two');
    expect(earlier.report).toBeUndefined();
    expect(latest.messageKey).toBe('three');
    expect(latest.report).toEqual(report);
    expect(api).toHaveBeenCalledOnce();
    const duplicate = { ...batch, transcript: [follow('two'), follow('two'), ...last.transcript] };
    expect(() => sessionResult({ ...view, turns: [first, last, duplicate] })).toThrow(/verify/);
  });

  it('rejects a different session ID on a history read even with no initial prompt to compare', async () => {
    const api = mockApi(Response.json({ items: [{ ...snapshot, sessionId: 'different' }] }));
    await expect(waitForReport({ sessionId: 'one' }, new AbortController().signal)).rejects.toThrow(/different session/);
    expect(api).toHaveBeenCalledOnce();
  });

  it('keeps earlier findings but hides an unrecognized continuation and all later content', async () => {
    const history = vi.fn();
    const view = { ...snapshot, lastSettled: 3, turns: [...snapshot.turns, {
      seq: 3, inboxProgress: { lastMessageSeq: 2, messageDone: true },
      transcript: [{ role: 'user', content: 'private' },
        { role: 'assistant', content: JSON.stringify({ ...report, headline: 'private' }) }],
    }] };
    const api = mockApi(Response.json({ items: [view] }));
    const result = await waitForReport({ sessionId: 'one' }, new AbortController().signal, undefined, history);
    expect(result.historyOnly).toBeTruthy();
    expect(history.mock.calls[0][0]).toMatchObject([{ report }]);
    expect(JSON.stringify(history.mock.calls)).not.toContain('private');
    expect(api).toHaveBeenCalledOnce();
  });

  it('bounds responses and prevents unsafe identifiers from reaching the host', async () => {
    const api = mockApi(new Response('x'.repeat(2 * 1024 * 1024 + 1)));
    const signal = new AbortController().signal;
    await expect(waitForReport({ sessionId: '../other' }, signal)).rejects.toThrow(/Invalid/);
    await expect(listSessions(signal)).rejects.toThrow(/unreadable|limit/);
    expect(api).toHaveBeenCalledOnce();
  });

  it('stops polling on navigation without canceling or resubmitting the server job', async () => {
    const api = mockApi(Response.json({ items: [{ state: 'working' }] }));
    const controller = new AbortController();
    const waiting = waitForReport({ sessionId: 's1' }, controller.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    controller.abort();
    await expect(waiting).rejects.toThrow();
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/agents/apm/sessions/s1', expect.objectContaining({ method: 'GET' }));
  });
});

describe('stopping a running answer', () => {
  const selection = { sessionId: 'one', message: prompt };
  const target = { dataset: 'my_spans', question: 'Is the error rate increasing?' };
  const running = { state: 'working', lastSettled: 1, turns: [first] };
  const stopped = { ...snapshot, turns: [first, { ...last, interrupted: true, transcript: [] }] };
  const saved = () => Response.json({ dataset: 'my_spans', areInvestigations: true });
  const read = (session: object) => Response.json({ items: [session] });
  const signal = new AbortController().signal;

  it('requires the same observed answer and a stopped turn after the empty JSON post', async () => {
    const api = mockApi(saved(), read(running), Response.json({ items: [{}] }), read(stopped));
    await interruptAnswer(selection, target, signal);
    expect(api).toHaveBeenCalledTimes(4);
    expect(api).toHaveBeenNthCalledWith(3, '/api/v1/agents/apm/sessions/one/cancel',
      expect.objectContaining({ method: 'POST', body: '{}' }));
    expect(sessionResult(stopped)).toEqual({ ...target, interrupted: true });
    expect(sessionResult({ ...stopped, state: 'working' })).toBeNull();
    // Even a partially written report must not appear as a final answer.
    expect(sessionResult({ ...snapshot, turns: [first, { ...last, interrupted: true }] })?.report).toBeUndefined();
    expect(() => sessionResult({ ...stopped, approvals: [{ id: 'hold', status: 'pending' }] })).toThrow(/pending/);
  });

  it('never interrupts a different question, a finished answer, a held action or another dataset', async () => {
    const follow = JSON.stringify({ datasetId: target.dataset, question: target.question, followUp: true, messageKey: 'other' });
    const changed = { ...running, lastSettled: 3, turns: [...snapshot.turns, {
      seq: 3, inboxProgress: { lastMessageSeq: 2, messageDone: false }, transcript: [{ role: 'user', content: follow }],
    }] };
    for (const view of [snapshot, changed, { ...snapshot, state: 'working' },
      { ...running, approvals: [{ id: 'pending', status: 'pending' }] }]) {
      const api = mockApi(saved(), read(view));
      await expect(interruptAnswer(selection, target, signal)).rejects.toThrow(/No stop/);
      expect(api).toHaveBeenCalledTimes(2);
    }
    const api = mockApi(saved());
    await expect(interruptAnswer({ sessionId: '../other' }, target, signal)).rejects.toThrow(/Invalid/);
    await expect(interruptAnswer(selection, { ...target, dataset: 'other' }, signal)).rejects.toThrow(/confirm/);
    expect(api).toHaveBeenCalledOnce();
  });

  it('does not treat a receipt, denial or raced completion as a confirmed interruption', async () => {
    for (const status of [403, 404, 503, 200]) {
      const api = mockApi(saved(), read(running), Response.json({}, { status }), read(snapshot));
      await expect(interruptAnswer(selection, target, signal)).rejects.toThrow(/requires access|unavailable|failed|did not confirm/);
      expect(api.mock.calls.length).toBe(status === 200 ? 4 : 3);
    }
  });

  it('verifies the stopped turn even when a proxied stream never acknowledges disposal', async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const receipt = new Response(new ReadableStream({ cancel }));
    const api = mockApi(saved(), read(running), receipt, read(stopped));
    await interruptAnswer(selection, target, signal);
    expect(cancel).toHaveBeenCalledOnce();
    expect(api).toHaveBeenCalledTimes(4);
  });

  it('does not resume polling on a late receipt after the operator stops waiting', async () => {
    const controller = new AbortController();
    const receipt = Promise.withResolvers<Response>();
    const api = mockApi(saved(), read(running), receipt.promise);
    const result = interruptAnswer(selection, target, controller.signal);
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3));
    controller.abort();
    receipt.resolve(Response.json({}));
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('replays a stopped question followed by a valid report without running a tool', async () => {
    const follow = JSON.stringify({ datasetId: target.dataset, question: 'What next?', followUp: true, messageKey: 'two' });
    const resumed = { ...stopped, lastSettled: 3, turns: [...stopped.turns, {
      seq: 3, inboxProgress: { lastMessageSeq: 2, messageDone: true },
      transcript: [{ role: 'user', content: follow }, ...last.transcript],
    }] };
    const api = mockApi(read(resumed));
    const history = vi.fn();
    expect((await waitForReport(selection, signal, undefined, history)).report).toEqual(report);
    expect(history.mock.calls[0][0]).toMatchObject([{ ...target, interrupted: true }, { question: 'What next?', report }]);
    expect(api).toHaveBeenCalledOnce();
  });

  it('reopens an interruption with a repeated envelope and the keyed replacement together', async () => {
    const follow = JSON.stringify({ datasetId: target.dataset, question: 'What next?', followUp: true, messageKey: 'two' });
    const replay = { ...stopped, state: 'inactive', lastSettled: 3, turns: [...stopped.turns, {
      seq: 3, inboxProgress: { lastMessageSeq: 2, messageDone: true },
      transcript: [first.transcript[0], { role: 'user', content: follow }, ...last.transcript],
    }] };
    const history = vi.fn();
    const api = mockApi(read(replay));
    const result = await waitForReport({ sessionId: 'one' }, signal, undefined, history);
    expect(result.historyOnly).toBeUndefined();
    expect(history.mock.calls[0][0]).toMatchObject([{ ...target, interrupted: true }, { question: 'What next?', report }]);
    expect(api).toHaveBeenCalledOnce();
  });
});

describe('ARE per-call decisions', () => {
  const selection = { sessionId: 'own', message: prompt };
  const search = { query: 'dataset="my_spans" | summarize count() | limit 1', earliest: '-30m', latest: '-15m' };
  function held(body = JSON.stringify(search), override = {}) {
    return { ...snapshot, approvalMode: 'ask', turns: [first, { ...last, transcript: [
      { role: 'assistant', content: '', tool_calls: [{}] }, { kind: 'heldCall', approvalId: 'a1', toolCallId: 'c' },
    ] }], approvals: [{ id: 'a1', status: 'pending', body, bodyBytes: new TextEncoder().encode(body).length,
      method: 'POST', path: '/api/v1/a/apm/m/default_search/search/jobs', ...override }] };
  }
  const shown = { id: 'a1', search: { ...search, dataset: 'my_spans' } };
  const read = (item = held()) => Response.json({ items: [item] });
  const saved = () => Response.json({ dataset: 'my_spans', areInvestigations: true });

  it('backs off after a picker approval if the server keeps returning the same held call', async () => {
    vi.useFakeTimers();
    try {
      const api = mockApi(read(), read(), saved(), Response.json({ items: [{ id: 'a1', status: 'approved' }] }),
        ...Array.from({ length: 6 }, () => read()));
      const pending = waitForReport({ sessionId: 'stalled', reopen: 'picker' }, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(62_000);
      expect(await pending).toMatchObject({ pollingPaused: true });
      expect(api).toHaveBeenCalledTimes(10);
      expect(api.mock.calls.filter((call: unknown[]) => (call[1] as RequestInit)?.method === 'POST')).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('can account for an approval receipt and a new question in one turn', async () => {
    const follow = JSON.stringify({ datasetId: 'my_spans', question: 'Next?', followUp: true, messageKey: 'two' });
    const approved = held();
    const resumed = { ...approved, approvals: [], lastSettled: 3, turns: [...approved.turns, {
      seq: 3, inboxProgress: { lastMessageSeq: 3, messageDone: true }, transcript: [
        { role: 'tool', tool_call_id: 'c', content: 'private' }, { role: 'user', content: follow }, ...last.transcript,
      ],
    }] };
    const api = mockApi(Response.json({ items: [resumed] }));
    const history = vi.fn();
    const result = await waitForReport({ sessionId: 'one' }, new AbortController().signal, undefined, history);
    expect(result.historyOnly).toBeUndefined();
    expect(history.mock.calls[0][0][1]).toMatchObject({ question: 'Next?', report });
    expect(JSON.stringify(history.mock.calls)).not.toContain('private');
    expect(api).toHaveBeenCalledOnce();
  });

  it('shows ambiguous sequence history without approving a request, polling forever or allowing a stop', async () => {
    const follow = JSON.stringify({ datasetId: 'my_spans', question: 'Next?', followUp: true, messageKey: 'two' });
    const view = held();
    const bad = { ...view, lastSettled: 3, turns: [first, last, {
      ...view.turns[1], seq: 3, inboxProgress: { lastMessageSeq: 7, messageDone: true },
      transcript: [{ role: 'user', content: follow }, ...view.turns[1].transcript],
    }] };
    const api = mockApi(Response.json({ items: [bad] }), saved(), Response.json({ items: [{
      ...bad, state: 'working', approvals: [], turns: [first, last, {
        seq: 3, inboxProgress: { lastMessageSeq: 7, messageDone: false }, transcript: [{ role: 'user', content: follow }],
      }],
    }] }));
    const history = vi.fn();
    const signal = new AbortController().signal;
    const result = await waitForReport(selection, signal, undefined, history, () => true);
    expect(result.historyOnly).toBeTruthy();
    expect(result.approval).toBeUndefined();
    expect(history.mock.calls[0][0][0].report).toEqual(report);
    expect(api).toHaveBeenCalledOnce();
    await expect(interruptAnswer(selection, { dataset: 'my_spans', question: 'Next?', messageKey: 'two' }, signal))
      .rejects.toThrow(/No stop/);
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('re-reads the exact request, and accepts a later answer to one user message', async () => {
    expect(sessionResult(held(), prompt)?.approval).toEqual(shown);
    const api = mockApi(read(), saved(), Response.json({ items: [{ id: 'a1', status: 'approved', decision: { by: {}, at: '2026-12-14T10:00:00Z' } }] }));
    await decideApproval(selection, shown, 'approve', new AbortController().signal);
    expect(api).toHaveBeenCalledTimes(3);
    expect(api).toHaveBeenLastCalledWith('/api/v1/agents/apm/sessions/own/approvals/a1',
      expect.objectContaining({ method: 'POST', body: '{"decision":"approve"}' }));
    const after = { ...held(), approvals: [] };
    expect(sessionResult(after)).toBeNull();
    const final = { ...last, seq: 3, inboxProgress: { messageDone: true, lastMessageSeq: 2 } };
    const resumed = { ...after, lastSettled: 3, turns: [...after.turns, final] };
    expect(sessionResult(resumed, prompt)?.report).toEqual(report);
    expect(() => sessionResult({ ...resumed, turns: [...after.turns,
      { ...final, transcript: [{ role: 'user', content: prompt }, ...final.transcript] }] })).toThrow(/multiple/);
  });

  it('accepts the shared service discovery example and a second comparison job for the same question', async () => {
    const query = buildTelemetryPreamble('my_spans').split('```kql')[1].split('```')[0].trim();
    const firstJob = held(JSON.stringify({ ...search, query, earliest: '-15m', latest: 'now' }));
    const nextJob = { ...held(), lastSettled: 3, approvals: [{ ...held().approvals[0], id: 'a2' }],
      turns: [...firstJob.turns, { ...last, seq: 3, inboxProgress: { lastMessageSeq: 2, messageDone: true },
        transcript: [{ kind: 'heldCall', approvalId: 'a2', toolCallId: 'other' }] }] };
    const done = { ...nextJob, lastSettled: 4, approvals: [], turns: [...nextJob.turns, {
      ...last, seq: 4, inboxProgress: { lastMessageSeq: 3, messageDone: true },
    }] };
    const ack = (id: string) => Response.json({ items: [{ id, status: 'approved' }] });
    const api = mockApi(read(firstJob), read(firstJob), saved(), ack('a1'),
      Response.json({ items: [nextJob] }), Response.json({ items: [nextJob] }), saved(), ack('a2'),
      Response.json({ items: [done] }));
    const activity = vi.fn();
    const result = await waitForReport({ ...selection, sessionId: 'two' }, new AbortController().signal, activity);
    expect(result.report).toEqual(report);
    expect(activity).toHaveBeenCalledTimes(2);
    expect(activity).toHaveBeenNthCalledWith(1, expect.objectContaining({ query }));
    expect(activity).toHaveBeenNthCalledWith(2, shown.search);
    expect(api).toHaveBeenCalledTimes(9);
    expect(() => sessionResult({ ...nextJob, approvals: [...firstJob.approvals, ...nextJob.approvals] })).toThrow(/match/);
  });

  it('does not reset the six-approval budget or reuse an earlier hold after a follow-up', () => {
    const turns = [...held().turns];
    for (let i = 2; i <= 6; i++) turns.push({ ...last, seq: i + 1,
      inboxProgress: { lastMessageSeq: i, messageDone: true },
      transcript: [{ kind: 'heldCall', approvalId: 'a' + i, toolCallId: 'tool' }] });
    turns.push({ ...last, seq: 8, inboxProgress: { lastMessageSeq: 7, messageDone: true } });
    const follow = JSON.stringify({ datasetId: 'my_spans', question: 'More?', followUp: true, messageKey: 'second' });
    const next = { ...held(undefined, { id: 'a7' }), lastSettled: 9, turns: [...turns, {
      seq: 9, inboxProgress: { lastMessageSeq: 8, messageDone: true },
      transcript: [{ role: 'user', content: follow }, { kind: 'heldCall', approvalId: 'a7', toolCallId: 'new' }],
    }] };
    expect(sessionResult(next)?.approval).toEqual({ id: 'a7', search: undefined });
    expect(() => sessionResult({ ...next, approvals: held().approvals })).toThrow(/match/);
  });

  it('auto-approves a historical aggregate only once and never repeats a lost decision after an explicit reopen', async () => {
    const item = held(JSON.stringify({ ...search, earliest: 1700000000, latest: '1700000301' }));
    const api = mockApi(read(item), read(item), saved(), new Response(null, { status: 503 }),
      read(item), read(item), saved());
    const signal = new AbortController().signal;
    const target = { ...selection, sessionId: 'reopen' };
    await expect(waitForReport(target, signal)).rejects.toThrow(/may have completed/);
    await expect(waitForReport(target, signal)).rejects.toThrow(/Already sent/);
    expect(api).toHaveBeenCalledTimes(7);
  });

  it('blocks unbounded, off-scope, hidden or destructive actions and permits explicit rejection', async () => {
    for (const input of [
      held(undefined, { method: 'DELETE' }), held(undefined, { path: '/other' }), held(undefined, { bodyBytes: 2 }),
      held('{"latest":"now",' + JSON.stringify(search).slice(1)), held('not JSON'),
      held(JSON.stringify({ ...search, earliest: '-2h' })), held(JSON.stringify({ ...search, extra: true })),
      ...['dataset="another" | limit 1', 'dataset="my_spans" | send x | limit 1',
        'dataset="my_spans" | unknown foo | limit 1', 'dataset="my_spans" | limit 26', 'dataset="my_spans" | count // | limit 2',
        'dataset="my_spans" | join (dataset="my_spans") | limit 1'].map(query => held(JSON.stringify({ ...search, query }))),
    ]) expect(sessionResult(input)?.approval?.search).toBeUndefined();
    const unsafe = held(undefined, { method: 'DELETE' });
    const api = mockApi(read(unsafe), read(unsafe), Response.json({ items: [{ id: 'a1', status: 'rejected', decision: { by: {}, at: '2026-12-14T10:00:00Z' } }] }));
    const signal = new AbortController().signal;
    await expect(decideApproval(selection, { id: 'a1' }, 'approve', signal)).rejects.toThrow(/verified/);
    await decideApproval({ ...selection, sessionId: 'unsafe' }, { id: 'a1' }, 'reject', signal);
    expect(api).toHaveBeenLastCalledWith('/api/v1/agents/apm/sessions/unsafe/approvals/a1',
      expect.objectContaining({ body: '{"decision":"reject"}' }));
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('stops on a changed query, disabled flag, scope change, or lost decision response', async () => {
    const signal = new AbortController().signal;
    const api = mockApi(read(held(JSON.stringify({ ...search, latest: 'now' }))),
      read(), Response.json({ dataset: 'my_spans', serverInvestigations: true }),
      read(), Response.json({ dataset: 'other', areInvestigations: true }),
      read(), saved(), new Response(null, { status: 503 }));
    for (const reason of [/changed/, /disabled/, /dataset/, /may have completed/]) {
      await expect(decideApproval({ ...selection, sessionId: 'failed' }, shown, 'approve', signal)).rejects.toThrow(reason);
    }
    expect(api).toHaveBeenCalledTimes(8);
    expect(() => sessionResult(held(undefined, { id: '../other' }))).toThrow(/approval/);
    expect(() => sessionResult(held(undefined, { id: 'other' }))).toThrow(/match/);
    expect(() => sessionResult(held(), 'other')).toThrow(/verify/);
  });
});

describe('reopening server investigations', () => {
  const signal = new AbortController().signal;
  const link = { sessionId: 'one', reopen: 'link' } as const;
  const read = (value: object) => Response.json({ items: [value] });
  const active = (committedAt: string) => ({
    state: 'working', createdAt: '2020-01-01T00:00:00Z', lastSettled: 1, turns: [{ ...first, committedAt }],
  });
  afterEach(() => { vi.useRealTimers(); });

  it('reads old unfinished, inactive and completed history once, preserving the composer scope', async () => {
    const old = active(new Date(Date.now() - 301_000).toISOString());
    const api = mockApi(read(old), read({ ...old, state: 'inactive' }), read(snapshot));
    for (const reopen of ['picker', 'link'] as const) {
      const result = await waitForReport({ ...link, reopen }, signal);
      expect(result).toMatchObject({ pollingPaused: true, dataset: 'my_spans' });
    }
    expect((await waitForReport(link, signal)).report).toEqual(report);
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('doubles the wait for unchanged recent activity, then stops without re-rendering the same evidence', async () => {
    vi.useFakeTimers();
    const current = active(new Date().toISOString());
    const api = mockApi(...Array.from({ length: 6 }, () => read(current)));
    const history = vi.fn();
    const pending = waitForReport(link, signal, undefined, history);
    for (const [i, ms] of [2000, 4000, 8000, 16000, 32000].entries()) {
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(api).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(await pending).toMatchObject({ pollingPaused: true });
    expect(api).toHaveBeenCalledTimes(6);
    expect(history).toHaveBeenCalledOnce();
  });

  it('uses the most recent turn of an old conversation and resets the delay on progress', async () => {
    vi.useFakeTimers();
    const current = active(new Date().toISOString());
    const progress = { ...current, lastSettled: 2, turns: [...current.turns, {
      ...last, committedAt: new Date(Date.now() + 5000).toISOString(), transcript: [],
      inboxProgress: first.inboxProgress,
    }] };
    const api = mockApi(read(current), read(current), read(progress), read({
      ...snapshot, lastSettled: 3, turns: [...progress.turns, { ...last, seq: 3 }],
    }));
    const pending = waitForReport({ ...link, reopen: 'picker' }, signal);
    await vi.advanceTimersByTimeAsync(8000);
    expect(api).toHaveBeenCalledTimes(4);
    expect((await pending).report).toEqual(report);
  });

  it('provides structural diagnostics even when the turn sequence cannot be trusted', async () => {
    const onDiagnostics = vi.fn();
    mockApi(read({ ...snapshot, turns: [{ ...first, seq: 12 }, last] }));
    await expect(waitForReport({ ...link, onDiagnostics }, signal)).rejects.toThrow(/incomplete/);
    const summary = onDiagnostics.mock.calls[0][0];
    expect(JSON.parse(summary).turns[0]).toMatchObject({ seq: 12, events: ['question 1', 'tool call', 'tool result'] });
    expect(summary).not.toMatch(/private|my_spans|Checking|error rate|No change/);
  });
});

it('keeps a legacy 13-turn redirect with two tool approvals readable without replaying any write', async () => {
  const redirect = JSON.stringify({ datasetId: 'my_spans', question: 'Investigate another service instead.',
    followUp: true, messageKey: 'legacy-redirect' });
  const turns = Array.from({ length: 13 }, (_, i) => {
    const seq = i + 1;
    const transcript: Record<string, unknown>[] = [];
    if (seq === 1 || seq === 5) transcript.push({ role: 'user', content: seq === 1 ? prompt : redirect });
    if ([1, 2, 3, 5, 7, 8, 9, 11, 12].includes(seq)) transcript.push({ role: 'assistant', tool_calls: [{}] });
    if (seq === 5 || seq === 9) transcript.push({ kind: 'heldCall', approvalId: 'hold' + seq, toolCallId: 'call' + seq });
    if (seq === 13) transcript.push({ role: 'assistant', content: JSON.stringify(report) });
    if (![4, 5, 9, 13].includes(seq)) {
      for (let n = 0; n < (seq === 2 ? 4 : seq === 3 ? 2 : 1); n++) {
        transcript.push({ role: 'tool', tool_call_id: 'call' + (seq - 1), content: 'fixture' });
      }
    }
    return { seq, interrupted: seq === 4, transcript, inboxProgress: {
      lastMessageSeq: seq < 5 ? 1 : seq === 5 ? 2 : seq <= 9 ? 3 : 4, messageDone: [4, 5, 9, 13].includes(seq),
    } };
  });
  const api = mockApi(Response.json({ items: [{ state: 'idle', lastSettled: 13, approvals: [], turns }] }));
  const history = vi.fn();
  const result = await waitForReport({ sessionId: 'old', reopen: 'link' }, new AbortController().signal, undefined, history);
  expect(history.mock.calls[0][0]).toMatchObject([{ interrupted: true }, { messageKey: 'legacy-redirect', report }]);
  expect(result.report).toEqual(report);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/agents/apm/sessions/old', expect.objectContaining({ method: 'GET' }));
});
