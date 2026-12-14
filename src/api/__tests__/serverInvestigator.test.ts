import { afterEach, describe, expect, it, vi } from 'vitest';
import { listSessions, parseReport, sessionResult, startSession, waitForReport } from '../serverInvestigator';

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
    const api = mockApi(Response.json({ dataset: 'my_spans' }), Response.json({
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
