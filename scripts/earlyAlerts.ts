import { isDeepStrictEqual } from 'node:util';
import { savedSearchesPath, type HttpClient, type ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { alertView, type AlertPolicy } from '../src/api/alertAuthority.js';
import { sources } from '../src/api/decisionInputs.js';
import { ownership, prerequisites, type SearchRow } from '../src/api/handoffPlan.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { notificationCounts } from '../src/api/searchHandoff.js';

const inputs = [...prerequisites(sources.alerts), 'criblapm__home_alerts_prev'];
const ids = [...inputs, sources.alerts];
// Spread the input starts over the first 12 seconds of a five-minute cycle.
const jitter = 4;

export class TimingError extends Error {}

function inputOwner(definition: ProvisionedSearch, row: SearchRow, installationId: string) {
  if (!row.schedule || typeof row.schedule !== 'object' || Array.isArray(row.schedule)) return false;
  const schedule: Record<string, unknown> = { ...row.schedule };
  delete schedule.jitterPercent;
  // The reference lookup can still belong to the operator. Its definition
  // and creator must stay intact. Never transfer ownership while retiming.
  const owner = ownership(definition, { ...row, schedule }, installationId);
  return owner === 'owned' || (definition.id === 'criblapm__home_alerts_prev' && owner === 'legacy');
}

export function timingChanges(plan: ProvisionedSearch[], current: SearchRow[], policy: AlertPolicy,
  installationId: string, early: boolean) {
  if (policy.cadence !== '5m') throw new TimingError('Only five-minute backend evaluations can start early.');
  const name = alertView({ ...policy, early: early || undefined }).name;
  const changes = ids.map(id => {
    const definition = plan.find(s => s.id === id);
    const found = current.filter(s => s.id === id);
    const row = found[0];
    if (!definition || found.length !== 1 || !row.schedule) throw new TimingError('Missing search ' + id);
    if (id === sources.alerts) {
      if (row.name === name || ownership(definition, row, installationId) !== 'owned' ||
          definition.name !== row.name || row.name !== alertView({ ...policy, early: !early || undefined }).name) {
        throw new TimingError('Require the opposite verified backend mode before changing timing.');
      }
      return { row, next: { ...row, name } };
    }
    const schedule = row.schedule as Record<string, unknown>;
    if (!inputOwner(definition, row, installationId) || schedule.jitterPercent !== (early ? undefined : jitter)) {
      throw new TimingError('Review timing, definition and owner of ' + id);
    }
    const adjusted = { ...schedule };
    if (early) adjusted.jitterPercent = jitter;
    else delete adjusted.jitterPercent;
    return { row, next: { ...row, schedule: adjusted } };
  });
  // Activate last. On rollback, restore the normal slot first.
  return early ? changes : changes.reverse();
}

export async function changeTiming(http: HttpClient, changes: ReturnType<typeof timingChanges>,
  installationId: string, bucket: number) {
  const jobs = await recentScheduledJobs(http);
  for (const { row } of changes) {
    const runs = jobs.filter(job => job.id.startsWith(row.id + '.'));
    const last = runs[0];
    if (!last || last.timeCreated < bucket || last.timeCreated >= bucket + 300_000 ||
        last.status !== 'completed' || last.query !== row.query || !last.isPrivate ||
        (row.appOwner ? last.appOwner?.installationId !== installationId : last.appOwner || last.user !== row.user) ||
        runs.some(j => !['completed', 'failed', 'canceled'].includes(j.status))) {
      throw new TimingError('Wait for a verified current run of ' + row.id);
    }
  }
  for (const { row, next } of changes) {
    await notificationCounts(http, ids, true);
    const path = savedSearchesPath(row.id);
    const check = async (expected: SearchRow) => {
      const page = await http.get(path) as { count: number; items: SearchRow[] };
      if (page.count !== 1 || page.items?.length !== 1 || !isDeepStrictEqual(page.items[0], expected)) {
        throw new TimingError('Review the saved definition and owner of ' + row.id);
      }
    };
    await check(row);
    if (Date.now() < bucket + 150_000 || Date.now() >= bucket + 270_000) throw new TimingError('Outside the quiet interval.');
    console.log('Updating timing for', row.id);
    await http.patch(path, next);
    await check(next);
    console.log('Verified', row.id);
  }
}
