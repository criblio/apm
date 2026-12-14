import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideApproval, listSessions, parseReport, sessionResult, startSession, waitForReport } from '../serverInvestigator';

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

function mockApi(...results: Response[]) {
  vi.stubGlobal('window', { CRIBL_API_URL: '/api/v1' });
  const api = vi.fn(async () => {
    const next = results.shift();
    if (!next) throw new Error('Unexpected request');
    return next;
  });
  vi.stubGlobal('fetch', api);
  return api;
}
afterEach(() => {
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
    expect(JSON.parse(result.message!)).toEqual({ datasetId: 'my_spans', question, earliest: '-30m', latest: 'now' });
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

  it('rejects malformed reports and discards unreviewed fields', () => {
    expect(parseReport(JSON.stringify({ ...report, raw: 'private' }))).toEqual(report);
    for (const answer of ['private', JSON.stringify({ ...report, confidence: 'certain' }),
      JSON.stringify({ ...report, evidence: [{ source: 'private' }] })]) {
      expect(() => parseReport(answer)).toThrow(/usable APM report/);
    }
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

  it('requires an explicit decision, re-reads the exact request, and accepts a later answer to one user message', async () => {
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

  it('blocks unbounded, off-scope, hidden or destructive actions and permits explicit rejection', async () => {
    for (const input of [
      held(undefined, { method: 'DELETE' }), held(undefined, { path: '/other' }), held(undefined, { bodyBytes: 2 }),
      held('{"latest":"now",' + JSON.stringify(search).slice(1)), held('not JSON'),
      held(JSON.stringify({ ...search, earliest: '-2h' })), held(JSON.stringify({ ...search, extra: true })),
      ...['dataset="another" | limit 1', 'dataset="my_spans" | send x | limit 1',
        'dataset="my_spans" | limit 26', 'dataset="my_spans" | count // | limit 2',
        'dataset="my_spans" | join (dataset="my_spans") | limit 1'].map(query => held(JSON.stringify({ ...search, query }))),
    ]) expect(sessionResult(input)?.approval?.search).toBeUndefined();
    const unsafe = held(undefined, { method: 'DELETE' });
    const api = mockApi(read(unsafe), read(unsafe), Response.json({ items: [{ id: 'a1', status: 'rejected', decision: { by: {}, at: '2026-12-14T10:00:00Z' } }] }));
    const signal = new AbortController().signal;
    await expect(decideApproval(selection, { id: 'a1' }, 'approve', signal)).rejects.toThrow(/verified/);
    await decideApproval(selection, { id: 'a1' }, 'reject', signal);
    expect(api).toHaveBeenLastCalledWith('/api/v1/agents/apm/sessions/own/approvals/a1',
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
      await expect(decideApproval(selection, shown, 'approve', signal)).rejects.toThrow(reason);
    }
    expect(api).toHaveBeenCalledTimes(8);
    expect(() => sessionResult(held(undefined, { id: '../other' }))).toThrow(/approval/);
    expect(() => sessionResult(held(undefined, { id: 'other' }))).toThrow(/match/);
    expect(() => sessionResult(held(), 'other')).toThrow(/verify/);
  });
});
