import { getSearchCadence } from '@criblio/app-utils/cadence';
import type { HttpClient, ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { decisionInputs, sources } from './decisionInputs';
import { ownership, prerequisites, type SearchRow } from './handoffPlan';
import { alertView, installedPolicy } from './alertAuthority';

const jobsPath = '/m/default_search/search/jobs';
type ScheduledJob = {
  earliestEpoch?: number; latestEpoch?: number;
  id: string; status: string; query: string; user?: string; isPrivate?: boolean;
  appOwner?: SearchRow['appOwner']; timeCreated: number; timeCompleted: number;
};

// The default order can return the oldest 200 jobs in a busy workspace.
// Drop the entire boundary timestamp on a short page so a second run at
// the same instant cannot be hidden on the next page.
export async function recentScheduledJobs(http: HttpClient) {
  const page = await http.get(jobsPath + '?type=scheduled&offset=0&limit=200&sortExp=timeCreated&sortDir=desc') as {
    items: ScheduledJob[]; offset: number; count: number; totalCount: number;
  };
  if (!Array.isArray(page?.items) || page.offset !== 0 || page.items.length !== page.count ||
      !Number.isSafeInteger(page.totalCount) || page.totalCount < page.count ||
      page.items.some((j, i) => !Number.isFinite(j.timeCreated) ||
        (i > 0 && j.timeCreated > page.items[i - 1].timeCreated))) {
    throw Error('Check scheduled run order and access before continuing.');
  }
  const boundary = page.items.at(-1);
  return page.totalCount > page.count && boundary
    ? page.items.filter(j => j.timeCreated > boundary.timeCreated) : page.items;
}

// A delayed run can be absent from the job list even after its nominal tick.
// Require the current tick to have finished and leave time for both API writes.
export function checkWindow(nextRun: number | undefined) {
  if (nextRun !== undefined && (!Number.isFinite(nextRun) || nextRun <= Date.now() + 20_000)) {
    throw Error('Wait for the next scheduled run to finish before moving this search.');
  }
}

// Use the operator's existing job access. The app never receives a job grant.
// A definition with the right owner can still have only stale, empty or legacy results.
export async function checkReadiness(http: HttpClient, target: ProvisionedSearch, current: SearchRow,
  plan: ProvisionedSearch[], inventory: SearchRow[], installationId: string) {
  const inputs = prerequisites(target.id);
  if (!inputs.length) return;
  const dependencies = inputs.map(id => {
    const want = plan.find(s => s.id === id);
    const row = inventory.find(s => s.id === id);
    if (!want || !row || ownership(want, row, installationId) !== 'owned') {
      throw Error('Move and verify the required input first. ' + id);
    }
    const policy = installedPolicy(row, installationId);
    return policy ? alertView(policy) : want;
  });
  const jobs = await recentScheduledJobs(http);
  const cadence = parseInt(getSearchCadence(), 10) * 60_000;
  function latest(want: ProvisionedSearch) {
    const runs = jobs.filter(j => j.id.startsWith(want.id + '.'));
    const job = runs[0];
    if (!job || job.status !== 'completed' || !job.isPrivate || job.query !== want.query ||
        !Number.isFinite(job.timeCreated) || !Number.isFinite(job.timeCompleted) ||
        job.timeCompleted < job.timeCreated || job.timeCompleted > Date.now() + 5_000 ||
        job.timeCreated === runs[1]?.timeCreated ||
        runs.some(r => !['completed', 'failed', 'canceled'].includes(r.status))) {
      throw Error('Check the latest private run in Search History. ' + want.id);
    }
    return job;
  }
  const previous = latest(target);
  if (previous.appOwner || previous.user !== current.user) throw Error('Check the original scheduled owner.');
  const nextRun = previous.timeCreated + (target.id === decisionInputs.id ? 300_000 : cadence);
  checkWindow(nextRun);
  for (const want of dependencies) {
    const job = latest(want);
    if (job.appOwner?.appId !== 'apm' || job.appOwner.installationId !== installationId ||
        Date.now() - job.timeCreated > 2 * cadence) {
      throw Error('Check the latest app-owned run in Search History. ' + want.id);
    }
    const data = await http.get(jobsPath + '/' + encodeURIComponent(job.id) + '/results?offset=0&limit=1');
    const [header, row] = typeof data === 'string' ? data.trim().split('\n').map(line => JSON.parse(line)) : [data];
    // A service without dependencies can legitimately produce no edges.
    const usable = want.id === sources.attachments ? header?.totalEventCount === 0 ||
        (row?.record_kind === 'incident' && row?.incident_id && row?.event_id)
      : want.id === sources.members ? header?.totalEventCount > 0 && row?.incident_id && row?.svc && row?.status
      : want.id === sources.edges ? header?.totalEventCount === 0 || (row?.parent && row?.child)
      : header?.totalEventCount > 0 && row?.svc &&
        (want.id !== sources.alerts || (row.record_kind === 'evaluation' && row.event_id && row.evaluation_id));
    if (!usable || header?.job?.id !== job.id || header.isFinished !== true || header.offset !== 0) {
      throw Error('Check for usable scheduled output from ' + want.id);
    }
  }
  checkWindow(nextRun);
  return nextRun;
}
