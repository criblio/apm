import { apiUrl } from './cribl';
import { kqlDatasetId } from './kqlSafety';
import { loadAppSettings } from './storedSettings';
import { tightenEarliestFromPrompt } from './agentContext';
import { DEFAULT_DATASET } from '../datasetDefault';

// App-relative paths. The Cribl host adds the installation prefix.
const sessions = '/agents/apm/sessions';
const maxBytes = 2 * 1024 * 1024;
export const questionLimit = 2000;

export interface ServerReport {
  headline: string;
  conclusion: string;
  confidence: 'high' | 'medium' | 'low' | 'unknown';
  evidence: { source: string; window: string; finding: string }[];
  gaps: string[];
  nextSteps: string[];
}

export interface Session {
  sessionId: string;
  createdAt: string;
  state: string;
}

export interface Selection {
  sessionId: string;
  // Only available immediately after a send. Never put prompts in routes or storage.
  message?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 8000;
}

function list(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 40 && value.every(text);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

function parseJson(input: string): unknown {
  try { return JSON.parse(input); } catch { return null; }
}

// Only display the final structured fields. Tool calls and intermediate
// transcript entries can contain sensitive records or untrusted instructions.
export function parseReport(input: string): ServerReport {
  const r = parseJson(input);
  if (record(r) && text(r.headline) && text(r.conclusion) && list(r.gaps) && list(r.nextSteps)
      && (r.confidence === 'high' || r.confidence === 'medium' || r.confidence === 'low' || r.confidence === 'unknown')
      && Array.isArray(r.evidence) && r.evidence.length <= 40) {
    const evidence: ServerReport['evidence'] = [];
    for (const item of r.evidence) {
      if (!record(item) || !text(item.source) || !text(item.window) || !text(item.finding)) break;
      evidence.push({ source: item.source, window: item.window, finding: item.finding });
    }
    if (evidence.length === r.evidence.length) {
      return { headline: r.headline, conclusion: r.conclusion, confidence: r.confidence,
        evidence, gaps: r.gaps, nextSteps: r.nextSteps };
    }
  }
  throw new Error('The agent finished without a usable APM report. Try a narrower question or use Copilot.');
}

async function readBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return parseJson(body + decoder.decode());
    bytes += value.length;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
}

async function request(action: string, path: string, signal: AbortSignal, message?: string) {
  const retry = message ? ' Check Recent sessions before sending again. The run may have started.' : ' Try refreshing.';
  let response: Response;
  try {
    response = await fetch(apiUrl().replace(/\/$/, '') + path, {
      method: message ? 'POST' : 'GET',
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      ...(message && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) }),
    });
  } catch {
    throw new Error(action + ' failed to reach Cribl.' + retry);
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(action + ' requires access to the APM agent. Sign in again or ask an administrator to check your app permissions.');
  }
  if (response.status === 404) {
    throw new Error(action + ' is unavailable. Check the installed APM agent and session access.');
  }
  if (response.status !== (message ? 202 : 200)) {
    throw new Error(action + ' failed (HTTP ' + response.status + ').' + retry);
  }
  const body = await readBody(response).catch(() => null);
  if (!record(body) || !Array.isArray(body.items) || !body.items.every(record)) {
    throw new Error(action + ' returned an unreadable response or exceeded the 2 MiB viewing limit.' + retry);
  }
  return body.items as Record<string, unknown>[];
}

export async function listSessions(signal: AbortSignal): Promise<Session[]> {
  const rows = await request('Listing sessions', sessions + '?offset=0&limit=20', signal);
  return rows.slice(0, 20).map(({ sessionId, createdAt, state }) => {
    if (!validId(sessionId) || !text(createdAt) || !Number.isFinite(Date.parse(createdAt)) || !text(state)) {
      throw new Error('Could not read the session list. Try refreshing.');
    }
    return { sessionId, createdAt, state };
  }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// Only called from an explicit submit. Session creation sends the initial
// message too. Never retry a POST, including after a timeout.
export async function startSession(dataset: string, input: string, signal: AbortSignal): Promise<Selection> {
  const question = input.trim();
  if (!question || question.length > questionLimit) throw new Error('Enter a question of up to 2,000 characters.');
  const datasetId = kqlDatasetId(dataset);
  const current = await loadAppSettings({ signal }).catch(() => null);
  if (!current || (current.dataset !== undefined && !text(current.dataset)) ||
      (current.dataset?.trim() ?? DEFAULT_DATASET) !== datasetId) {
    throw new Error('Could not confirm the selected dataset. Reload APM and check Configuration before sending.');
  }
  signal.throwIfAborted();
  const message = JSON.stringify({ datasetId, question, earliest: tightenEarliestFromPrompt(question) ?? '-15m', latest: 'now' });
  const rows = await request('Starting an investigation', sessions, signal, message);
  if (rows.length !== 1 || !validId(rows[0].sessionId)) {
    throw new Error('Cribl did not confirm the session ID. Check Recent sessions before sending again.');
  }
  return { sessionId: rows[0].sessionId, message };
}

// APM creates one dedicated session per question. Tool calls may span
// several turns. A host reporting "ready" can still be processing work.
export function sessionResult(snapshot: Record<string, unknown>, sent?: string) {
  const { state, approvals, turns, lastSettled } = snapshot;
  if (Array.isArray(approvals) && approvals.length) {
    throw new Error('The agent requested approval. APM cannot approve tools here. No approval was sent.');
  }
  if (state === 'working') return null;
  if (state !== 'idle' && state !== 'inactive') {
    throw new Error('The server session stopped or returned an unknown state. Refresh to check its status.');
  }
  if (sent && Array.isArray(turns) && !turns.length && lastSettled === 0) return null;
  if (!Array.isArray(turns) || !turns.length || turns.length !== lastSettled ||
      !turns.every((t, i) => record(t) && t.seq === i + 1 && record(t.inboxProgress) && t.inboxProgress.lastMessageSeq === 1
        && Array.isArray(t.transcript))) {
    throw new Error('This session is incomplete or contains multiple questions. APM cannot safely match its answer.');
  }
  const last = turns.at(-1);
  if (last.inboxProgress.messageDone !== true) return null;
  const users = turns.flatMap(t => t.transcript).filter(entry => entry?.role === 'user');
  const final = last.transcript.at(-1);
  if (users.length !== 1 || !text(users[0].content) || (sent && users[0].content !== sent)
      || final?.role !== 'assistant' || final.tool_calls?.length || typeof final.content !== 'string') {
    throw new Error('Could not verify the final answer for this question.');
  }
  const seed = parseJson(users[0].content);
  return {
    question: record(seed) && text(seed.question) ? seed.question : undefined,
    dataset: record(seed) && validId(seed.datasetId) ? seed.datasetId : undefined,
    report: parseReport(final.content),
  };
}

export async function waitForReport(selection: Selection, signal: AbortSignal) {
  if (!validId(selection.sessionId)) throw new Error('Invalid session ID.');
  const path = sessions + '/' + selection.sessionId;
  const deadline = Date.now() + 300_000;
  for (let attempt = 0; Date.now() < deadline; attempt++) {
    signal.throwIfAborted();
    const rows = await request('Reading the investigation', path, signal);
    if (rows.length !== 1) throw new Error('Could not find this session. Refresh Recent sessions.');
    const result = sessionResult(rows[0], selection.message);
    if (result) return result;
    signal.throwIfAborted();
    await new Promise<void>(resolve => {
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      const timer = setTimeout(done, attempt < 8 ? 2000 : 5000);
      signal.addEventListener('abort', done, { once: true });
    });
  }
  throw new Error('Still waiting after five minutes. The session may continue on the server. Refresh to check again.');
}
