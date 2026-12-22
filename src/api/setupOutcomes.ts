import { scheduledId } from './applicationScope.js';
import { derivedName } from './eventDataset.js';
import { publicationQuery, verifyPublication } from './alertAuthority';
import { runQuery } from './cribl';
import { maxRows, sources } from './decisionInputs';
import { getEventDataset } from './eventDataset';
import type { SearchRow } from './handoffPlan';
import { recentScheduledJobs } from './handoffReadiness';
import { membershipSnapshot, recoveryLimit } from './incidentRecovery';
import { METRIC_REQUESTS_TOTAL } from './metricNames';
import { queryInstant } from './metrics';
import { planOnly, type HttpClient } from './provisioner';
import { scheduleStartsPerDay } from './scheduleVolume';
import { metricExport, scheduledResults } from './scheduledResults';
import { notificationCounts } from './searchHandoff';
import { runChecks } from './setupReadiness';

const requestEmitter = scheduledId('metric_requests');
type Preview = Awaited<ReturnType<typeof planOnly>>;

export async function reviewAccess(http: HttpClient) {
  const { current, actions } = await planOnly(http);
  const affected = actions.filter(action => action.kind !== 'noop');
  const ids = actions.map(a => a.kind === 'delete' ? a.current.id : a.want.id);
  const counts = await notificationCounts(http, ids).catch(() => undefined);
  const bindings = counts && [...counts.values()].reduce((n, x) => n + x, 0);
  const changes = affected.map(action => {
    const id = action.kind === 'delete' ? action.current.id : action.want.id;
    const row: SearchRow | undefined = current.find(r => r.id === id);
    const owner = !row ? 'New' : row.appOwner ? 'App ' + row.appOwner.appId : row.user || 'Unknown owner';
    return { id, owner, bindings: counts?.get(id), action: action.kind === 'delete' ? 'Obsolete' : action.kind };
  });
  return { bindings, changes };
}

export type Outcome = { label: string; ok: boolean; detail: string; observed: number };

async function inspect(label: string, recovery: string, check: () => Promise<string>): Promise<Outcome> {
  try {
    return { label, ok: true, detail: await check(), observed: Date.now() };
  } catch (err) {
    const denied = err instanceof Error && /\b40[13]\b|forbidden|access denied/i.test(err.message);
    return { label, ok: false, observed: Date.now(),
      detail: (denied ? 'Access denied. Ask an administrator to review permissions. ' : '') + recovery };
  }
}

export async function inspectSetup(http: HttpClient, signal: AbortSignal,
  clients = { queryInstant, runQuery }) {
  const preview: Preview = await planOnly(http);
  const dataset = getEventDataset();
  const jobs = await recentScheduledJobs(http);
  const runs = runChecks(preview, jobs, Date.now());
  const latest = (id: string) => {
    signal.throwIfAborted();
    const job = jobs.find(j => j.id.startsWith(id + '.'));
    if (!job || !runs.find(r => r.id === id)?.ok) throw Error('Missing or stale run.');
    return job;
  };
  const outcomes: Outcome[] = [];
  const metric = preview.plan.find(row => row.id === requestEmitter);
  if (metric) outcomes.push(await inspect('Request metrics',
    'Check recent inbound traffic, export counts and Metrics access. Retry after two cycles.', async () => {
      const job = latest(metric.id);
      const exportStats = await metricExport(http, job.id);
      if (!exportStats.out || exportStats.dropped) throw Error('Empty or dropped');
      const minutes = Math.ceil(2 * 1440 / scheduleStartsPerDay(metric.schedule));
      const range = minutes + 'm';
      const samples = await clients.queryInstant('sum(sum_over_time(' + derivedName(METRIC_REQUESTS_TOTAL) + '[' + range + ']))',
        { earliest: '-' + range, latest: 'now', signal });
      if (samples.length !== 1 || !Number.isFinite(samples[0]._value) || samples[0]._value <= 0) throw Error('No traffic');
      return exportStats.out + ' samples exported with no drops. Request metric has data in the last ' + minutes + ' minutes.';
    }));
  outcomes.push(await inspect('Alert history',
    'Check the latest alert run and read access to event history. Allow time for commits, then retry.', async () => {
      const job = latest(sources.alerts);
      const rows = await scheduledResults(http, job.id, maxRows);
      const bucket = Math.floor(job.timeCreated / 300000) * 300;
      if (!rows.length || rows.some(row => row.evaluation_id !== 'criblapm-eval:' + bucket)) throw Error('Unexpected cycle');
      const limit = maxRows + 1;
      const durable = await clients.runQuery(publicationQuery(dataset, bucket) + ' | limit ' + limit, '-30m', 'now', limit, signal);
      verifyPublication(rows, durable, bucket);
      return rows.length + ' evaluations match committed events in ' + dataset + '.';
    }));
  outcomes.push(await inspect('Incident membership',
    'Inspect the latest incident state for missing fields, duplicate memberships or truncated results.', async () => {
      const rows = await scheduledResults(http, latest(sources.members).id, recoveryLimit);
      if (!rows.length) return 'Confirmed empty incident snapshot. No incident required for setup.';
      membershipSnapshot(rows);
      return rows.length + ' unique memberships in the latest complete snapshot.';
    }));
  signal.throwIfAborted();
  return { runs, outcomes };
}
