import { BackendRequestError, createBackendHttpClient } from '@criblio/app-utils/backend-provisioner';
import { isSameAsPlan, savedSearchesPath, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { decisionInputs, maxRows } from '../src/api/decisionInputs.js';
import { compareDecisions } from './compare.js';

const id = decisionInputs.id;
const path = '/m/default_search/search/query?queryId=' + id +
  '&force=false&offset=0&limit=' + (maxRows + 1);
const maxAgeMs = 10 * 60_000;

/** Reject partial pages, unrelated jobs and stale scheduled output before replay. */
export function compareResult(body: string, now: number) {
  try {
    if (body.length > 4_194_304) return { state: 'truncated' };
    const [first, ...lines] = body.trim().split('\n');
    const header = JSON.parse(first);
    const job = header.job;
    if (header.isFinished !== true || job?.status !== 'completed' || header.offset !== 0 ||
        !job.id.startsWith(id + '.') || job.query !== decisionInputs.query ||
        !Number.isFinite(job.timeCreated) || !Number.isFinite(job.timeCompleted) ||
        job.timeCompleted < job.timeCreated || job.timeCompleted > now) return { state: 'invalid' };
    if (now - job.timeCreated > maxAgeMs) return { state: 'stale' };
    if (header.totalEventCount !== lines.length || header.persistedEventCount !== lines.length ||
        lines.length > maxRows) return { state: 'truncated' };
    return compareDecisions(lines.map(line => JSON.parse(line)), now);
  } catch {
    return { state: 'invalid' };
  }
}

// Both transports use the same fixed paths, definition check and decoder.
// A successful operator replay says nothing about the app identity's access.
export async function compareCached(get: (path: string) => Promise<unknown>) {
  // An unscheduled queryId can start a job. Verify the fixed scheduled
  // projection before reading it. Never fall back to force or inline KQL.
  const saved = await get(savedSearchesPath(id)) as {
    items?: SavedSearchRow[];
  };
  if (!Array.isArray(saved?.items) || saved.items.length !== 1 ||
      saved.items[0]?.id !== id || !isSameAsPlan(decisionInputs, saved.items[0])) {
    return { state: 'unprovisioned' };
  }
  const result = await get(path);
  // The Node transport decodes a single JSON line when the page is empty.
  return compareResult(typeof result === 'string' ? result : JSON.stringify(result), Date.now());
}

// Ignore input and return counts only. Never persist decisions or start a session.
export async function onRequest(request: Request) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(12_000) : undefined;
    const client = createBackendHttpClient({ signal });
    const report = await compareCached(async route => {
      if (route !== path) return client.get(route);
      const response = await fetch('/api/v1' + route, { method: 'GET', signal });
      if (!response.ok) throw new BackendRequestError(response.status, null);
      return response.text();
    });
    console.info('APM decision comparison', JSON.stringify(report));
    return Response.json(report);
  } catch (error) {
    const denied = error instanceof BackendRequestError && error.status === 403;
    console.warn('APM decision comparison', denied ? 'denied' : 'unavailable');
    return Response.json({ state: denied ? 'denied' : 'unavailable' }, { status: denied ? 403 : 503 });
  }
}
