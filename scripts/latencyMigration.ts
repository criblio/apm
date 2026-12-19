import { isSameAsPlan, savedSearchBody, savedSearchesPath, type HttpClient, type ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { getSearchCadence } from '@criblio/app-utils/cadence';
import { ownership, type SearchRow } from '../src/api/handoffPlan.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { notificationCounts } from '../src/api/searchHandoff.js';
import { getProvisioningPlan, splitLatencySchedules } from '../src/api/provisionedSearches.js';
import { firstLatencyMinute, latencyQuerySince } from '../src/api/latencySchedules.js';
import { planOnly } from '../src/api/provisioner.js';

export class LatencyError extends Error {}

type Change = { original: SearchRow; previous: ProvisionedSearch; next: ProvisionedSearch };

// Only transition an existing full set. Never create or delete a search.
// Stop the other writers before expanding the p95 writer, reverse that
// order on rollback. Any prefix of these changes is safe to inspect.
export function latencyChanges(inventory: SearchRow[], restore: boolean) {
  const grouped = getProvisioningPlan();
  const singles = splitLatencySchedules();
  if (singles.length !== 6) throw new LatencyError('Enable metric emission before migrating.');
  const changes: Change[] = [];
  for (const single of singles) {
    const id = single.id;
    const next = grouped.find(row => row.id === id) ?? {
      ...single, schedule: { ...single.schedule, enabled: false },
    };
    const found = inventory.filter(s => s.id === id);
    const original = found[0];
    const since = firstLatencyMinute(original?.query);
    const installed = (row: ProvisionedSearch) => ({ ...row, query: latencyQuerySince(row.query, since) });
    const allowed = (definition: ProvisionedSearch) =>
      ownership(installed(definition), original, 'operator') === 'legacy';
    if (found.length !== 1 || (!allowed(single) && !allowed(next))) {
      throw new LatencyError('Require all six original member-owned definitions or their exact migrated versions. Review ' + id);
    }
    const target = restore ? single : next;
    if (!isSameAsPlan(installed(target), original)) {
      changes.push({ original, previous: installed(restore ? next : single), next: target });
    }
  }
  const primary = (change: Change) => Number(change.next.id.endsWith('_p95'));
  return changes.sort((a, b) => (restore ? -1 : 1) * (primary(a) - primary(b)));
}

export async function migrateLatency(http: HttpClient, restore: boolean, apply: boolean) {
  const { current, actions } = await planOnly(http);
  const changes = latencyChanges(current, restore);
  if (actions.some(a => a.kind !== 'noop')) throw new LatencyError('Review the provisioning plan before migration.');
  if (!changes.length) return [];
  const ids = splitLatencySchedules().map(s => s.id);
  await notificationCounts(http, ids, true);
  if (!apply) return changes;
  const interval = parseInt(getSearchCadence(), 10) * 60_000;
  const bucket = Math.floor(Date.now() / interval) * interval;
  const runs = await recentScheduledJobs(http);
  for (const { original } of changes) {
    const jobs = runs.filter(j => j.id.startsWith(original.id + '.'));
    const last = jobs[0];
    if (jobs.some(j => !['completed', 'canceled', 'failed'].includes(j.status)) ||
        ((original.schedule as { enabled: boolean }).enabled &&
        (!last || last.timeCreated < bucket || last.latestEpoch !== bucket || last.query !== original.query || last.status !== 'completed'))) {
      throw new LatencyError('Wait for current latency jobs to finish before switching.');
    }
  }
  for (const change of changes) {
    const { original, previous, next } = change;
    if (next.schedule.enabled) next.query = latencyQuerySince(next.query, bucket / 1000);
    const path = savedSearchesPath(next.id);
    const read = async () => {
      const page = await http.get(path) as { count: number; items: SearchRow[] };
      const row = page.items?.[0];
      if (page.count !== 1 || page.items.length !== 1 || row?.id !== next.id ||
          row.user !== original.user || row.appId !== original.appId || row.isPrivate !== original.isPrivate) {
        throw new LatencyError('Search or owner changed. Review ' + next.id);
      }
      return row;
    };
    await notificationCounts(http, ids, true);
    const row = await read();
    if (ownership(previous, row, 'operator') !== 'legacy' ||
        Date.now() < bucket + 0.25 * interval || Date.now() >= bucket + interval - 30_000) {
      throw new LatencyError('Review definition and wait for a quiet interval between runs. Check ' + next.id);
    }
    await http.patch(path, { ...row, ...savedSearchBody(next) });
    if (ownership(next, await read(), 'operator') !== 'legacy') {
      throw new LatencyError('Readback failed. Review ' + next.id);
    }
  }
  const after = await planOnly(http);
  if (latencyChanges(after.current, restore).length || after.actions.some(a => a.kind !== 'noop')) {
    throw new LatencyError('Final inventory did not converge. Check saved searches.');
  }
  return changes;
}
