import { apiUrl } from './cribl';

export const sessions = '/agents/apm/sessions';
const maxBytes = 2 * 1024 * 1024;
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

export function parseJson(input: string): unknown {
  try { return JSON.parse(input); } catch { return null; }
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

export type Decision = 'approve' | 'reject';

export async function request(action: string, path: string, signal: AbortSignal, payload?: { message: string } | { decision: Decision } | Record<string, never>) {
  const creating = payload && 'message' in payload;
  const stopping = path.endsWith('/cancel');
  const retry = stopping ? ' Check the session before trying again. The answer may have stopped.'
    : path.endsWith('/messages') ? ' Check this session before resending. Your message may have arrived.'
    : creating ? ' Check recent sessions before sending again. The run may have started.'
    : payload ? ' Check the session again before deciding. The action may have completed.' : ' Try refreshing.';
  let response: Response;
  try {
    response = await fetch(apiUrl().replace(/\/$/, '') + path, {
      method: payload ? 'POST' : 'GET',
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    });
  } catch {
    throw new Error(action + ' failed to reach Cribl.' + retry);
  }
  if (response.status === 401 || response.status === 403) {
    if (!payload && path.startsWith(sessions + '/')) {
      throw new Error('This account cannot open that investigation. Check the workspace and the account that started it.');
    }
    throw new Error(action + ' requires access to the APM agent. Sign in again or ask an administrator to check your app permissions.');
  }
  if (response.status === 404) {
    if (!payload && path.startsWith(sessions + '/')) {
      throw new Error('Investigation unavailable. Check the link, workspace and account that started it.');
    }
    throw new Error(action + ' is unavailable. Check the installed APM agent and session access.');
  }
  // The cancellation receipt alone cannot tell us which answer was
  // interrupted. Confirm the same turn in the session before continuing.
  if (stopping && response.ok) {
    // A proxied stream may not acknowledge disposal promptly. Only the
    // session read below establishes whether the interruption succeeded.
    void response.body?.cancel().catch(() => {});
    return [];
  }
  if (stopping || response.status !== (creating ? 202 : 200)) {
    throw new Error(action + ' failed (HTTP ' + response.status + ').' + retry);
  }
  const body = await readBody(response).catch(() => null);
  if (!record(body) || !Array.isArray(body.items) || !body.items.every(record)) {
    throw new Error(action + ' returned an unreadable response or exceeded the 2 MiB viewing limit.' + retry);
  }
  return body.items as Record<string, unknown>[];
}

export function pause(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return new Promise<void>(resolve => {
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
