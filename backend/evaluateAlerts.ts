import { BackendRequestError, createBackendHttpClient } from '@criblio/app-utils/backend-provisioner';
import { savedSearchesPath } from '@criblio/app-utils/provisioner';
import { desiredPolicy, installedPolicy, type AlertPolicy } from '../src/api/alertAuthority.js';
import { loadAppSettings } from '../src/api/storedSettings.js';
import { maxRows, sources } from '../src/api/decisionInputs.js';
import { getHandoffPlan, ownership, prerequisites, type SearchRow } from '../src/api/handoffPlan.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { alertObservations } from '../src/api/queries.js';
import { decideBatch, PreviousCycleError } from './alertBatch.js';
import { EARLY_MEASURE_SECONDS, evaluationBucket } from '../src/api/decisionPolicy.js';
import { batchQuery, checkBatch } from './alertTransport.js';

const root = '/api/v1/m/default_search/search/';
type Context = { appId: string; installationId: string };
type Progress = { stage: 'authority' | 'inputs' | 'measure' | 'decide' | 'recheck' | 'serialize' | 'export' | 'receipt' };

async function checked(path: string, init: RequestInit) {
  const response = await fetch(root + path, init);
  if (!response.ok) throw new BackendRequestError(response.status, null);
  return response;
}

// The only job IDs read here are the receipts from this invocation. A
// submission or ambiguous write is never retried. Poll only its result page.
async function run(query: string, signal?: AbortSignal) {
  const created = await checked('jobs', {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, earliest: '-15m', latest: 'now', isPrivate: true }),
  });
  const receipt = await created.json();
  const id = receipt?.items?.[0]?.id;
  if (receipt?.items?.length !== 1 || typeof id !== 'string' ||
      !/^\d+\.[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid job receipt');
  for (let i = 0; i < 14; i++) {
    if (typeof setTimeout === 'function') {
      await new Promise(resolve => setTimeout(resolve, Math.min(2000, 500 * (i + 1))));
    }
    const page = await checked('query?jobId=' + id + '&offset=0&limit=' + (maxRows + 1),
      { method: 'GET', signal });
    const text = await page.text();
    if (text.length > 4_194_304) throw Error('Oversized result');
    const [first, ...rows] = text.trim().split('\n');
    const header = JSON.parse(first);
    if (header?.job?.id !== id || header.job.query !== query) throw Error('Unexpected job');
    if (!header.isFinished && ['new', 'queued', 'running'].includes(header.job.status)) continue;
    if (header.isFinished !== true || header.job.status !== 'completed' || header.offset !== 0 ||
        header.totalEventCount !== rows.length || header.persistedEventCount !== rows.length ||
        rows.length > maxRows) throw Error('Failed or incomplete job');
    return rows.map(line => JSON.parse(line) as Record<string, unknown>);
  }
  throw Error('Search timeout');
}

function inSlot(now: number, bucket: number, policy: AlertPolicy) {
  const age = now - bucket * 1000;
  const minimum = policy.early ? EARLY_MEASURE_SECONDS * 1000 : 60_000;
  return bucket % (parseInt(policy.cadence, 10) * 60) === 0 && age >= minimum && age < 110_000;
}

async function evaluate(installationId: string, action: 'preview' | 'evaluate' | 'early', progress: Progress, signal?: AbortSignal) {
  const preview = action === 'preview';
  const client = createBackendHttpClient({ signal });
  const saved = async (id: string) => {
    const page = await client.get(savedSearchesPath(id)) as { count: number; items: SearchRow[] };
    if (page?.count !== 1 || page.items?.length !== 1 || page.items[0]?.id !== id) {
      throw Error('Unverified definition');
    }
    return page.items[0];
  };
  const current = await saved(sources.alerts).catch(error => {
    if (error instanceof BackendRequestError && error.status === 404) return undefined;
    throw error;
  });
  if (!current) return { state: 'inactive' };
  let policy = installedPolicy(current, installationId);
  if (!policy && preview) {
    configureProvisioning(await loadAppSettings({
      signal, reader: (key, init) => fetch('/api/v1/kvstore/' + key, init),
    }));
    const legacy = getHandoffPlan().find(row => row.id === sources.alerts)!;
    if (ownership(legacy, current, installationId) === 'owned') policy = desiredPolicy();
  }
  if (!policy) return { state: 'inactive' };
  const start = Date.now();
  const bucket = evaluationBucket(start);
  if (!preview) {
    // Timing is selected by the exact installed native view, never by the caller.
    // The regular tick must not race or repeat a slow early export.
    if (!!policy.early !== (action === 'early')) return { state: 'outside-slot' };
    if (policy.early) {
      const elapsed = start - bucket * 1000;
      if (elapsed >= 60_000) return { state: 'outside-slot' };
      const opensAt = (bucket + EARLY_MEASURE_SECONDS) * 1000;
      if (start < opensAt) {
        await new Promise(resolve => setTimeout(resolve, opensAt - start));
        // Timer and wall clock can differ slightly. Recheck once before
        // starting any job. A stalled clock must still fail the slot guard.
        const remaining = opensAt - Date.now();
        if (!signal?.aborted && remaining > 0 && remaining <= 25) {
          await new Promise(resolve => setTimeout(resolve, remaining + 1));
        }
      }
    }
    const ready = Date.now();
    if (signal?.aborted || !inSlot(ready, bucket, policy)) {
      console.warn('APM alert slot missed', JSON.stringify({ elapsedMs: ready - bucket * 1000, aborted: !!signal?.aborted }));
      return { state: 'outside-slot' };
    }
  }

  // Snapshot all generated KQL synchronously. Another invocation can change
  // module stores across awaits. No app settings or request fields select KQL.
  progress.stage = 'inputs';
  configureProvisioning({ dataset: policy.dataset, eventDataset: policy.eventDataset, searchCadence: policy.cadence, lowVolumeMode: policy.lowVolume });
  const inputs = alertObservations();
  const plan = getHandoffPlan();
  for (const id of prerequisites(sources.alerts)) {
    const expected = plan.find(s => s.id === id)!;
    if (ownership(expected, await saved(id), installationId) !== 'owned') throw Error('Input drift');
  }
  const measure = async () => {
    progress.stage = 'measure';
    const rows = await run(inputs, signal);
    progress.stage = 'decide';
    return decideBatch(rows, bucket, policy, preview);
  };
  const { events, ...counts } = await measure().catch(async error => {
    // Only a completed, validated read of a previous cycle warrants a
    // second measurement. Leave time for the authority check and export.
    const now = Date.now();
    const wait = policy.early ? Math.max(5_000, bucket * 1000 + 60_000 - now) : 5_000;
    if (!(error instanceof PreviousCycleError) || preview || typeof setTimeout !== 'function' ||
        (!policy.early && now - start > 20_000) || !inSlot(now + wait + 15_000, bucket, policy)) throw error;
    await new Promise(resolve => setTimeout(resolve, wait));
    if (signal?.aborted || !inSlot(Date.now(), bucket, policy)) throw error;
    return measure();
  });
  if (!events.length) return { state: counts.retries ? 'already-evaluated' : 'no-baseline', ...counts };
  progress.stage = 'serialize';
  const query = batchQuery(policy.eventDataset ?? policy.dataset, events, !preview);
  if (!preview) {
    progress.stage = 'recheck';
    const latest = await saved(sources.alerts);
    if (!installedPolicy(latest, installationId) || latest.name !== current.name || latest.query !== current.query ||
        latest.description !== current.description || !inSlot(Date.now(), bucket, policy)) {
      throw Error('Authority or window changed');
    }
    progress.stage = 'export';
  }
  const receipt = await run(query, signal);
  progress.stage = 'receipt';
  checkBatch(events, receipt);
  return { state: preview ? 'preview' : 'exported', bucket, ...counts, snapshots: events.length,
    ...(preview && { earlySupported: typeof setTimeout === 'function' }),
    firing: events.filter(e => e.event_type === 'firing').length,
    resolved: events.filter(e => e.event_type === 'resolved').length };
}

const busy = new Set<string>();

// A scheduled POST is also callable interactively. Treat the body as untrusted.
// Only the exact native view authorizes a fixed evaluation in its UTC slot.
export async function onRequest(request: Request, { appId, installationId }: Context) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (appId !== 'apm' || !installationId?.trim()) return Response.json({ state: 'inactive' }, { status: 409 });
  const body = await request.json().catch(() => null);
  if (!body || Object.keys(body).length !== 1 || !['preview', 'evaluate', 'early'].includes(body.action)) {
    return Response.json({ state: 'invalid' }, { status: 400 });
  }
  if (busy.has(installationId)) return Response.json({ state: 'busy' }, { status: 409 });
  busy.add(installationId);
  const progress: Progress = { stage: 'authority' };
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(body.action === 'early' ? 104_000 : 49_000) : undefined;
    const report = await evaluate(installationId, body.action, progress, signal);
    console.info('APM alert evaluation', JSON.stringify(report));
    return Response.json(report);
  } catch (e) {
    const denied = e instanceof BackendRequestError && e.status === 403;
    const state = denied ? 'denied' : 'unverified';
    // Keep the failing step visible without logging query text or job payloads.
    console.warn('APM alert evaluation', state, progress.stage);
    return Response.json({ state, stage: progress.stage }, { status: denied ? 403 : 503 });
  } finally {
    busy.delete(installationId);
  }
}
