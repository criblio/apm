import { getSearchCadence } from '@criblio/app-utils/cadence';
import { savedSearchBody, savedSearchesPath, type HttpClient } from '@criblio/app-utils/provisioner';
import { runSearchJob } from '@criblio/app-utils/search-job';
import { sources } from '../src/api/decisionInputs.js';
import { getHandoffPlan, ownership, type SearchRow } from '../src/api/handoffPlan.js';
import { membershipSnapshot, recoveryDefinition, recoveryHours, recoveryLimit } from '../src/api/incidentRecovery.js';
import { checkBindings } from '../src/api/searchHandoff.js';
import { checkWindow, recentScheduledJobs } from '../src/api/handoffReadiness.js';

const id = sources.members;
const path = savedSearchesPath(id);
const jobs = '/m/default_search/search/jobs';
type Job = Awaited<ReturnType<typeof recentScheduledJobs>>[number];

async function latest(http: HttpClient) {
  const runs = (await recentScheduledJobs(http)).filter(job => job.id.startsWith(id + '.'));
  if (runs.length && (!Number.isFinite(runs[0].timeCreated) || runs[0].timeCreated === runs[1]?.timeCreated)) {
    throw Error('Ambiguous scheduled state.');
  }
  return runs[0] as Job | undefined;
}

async function readState(http: HttpClient, job: Job) {
  if (!job.isPrivate || job.status !== 'completed' || !Number.isFinite(job.timeCompleted) ||
      job.timeCompleted < job.timeCreated || job.timeCompleted > Date.now() + 5000) throw Error('Invalid state job.');
  const response = await http.get(jobs + '/' + encodeURIComponent(job.id) + '/results?offset=0&limit=' + recoveryLimit);
  if (typeof response !== 'string') throw Error('Missing state rows.');
  const [header, ...rows] = response.trim().split('\n').map(line => JSON.parse(line));
  if (header.job?.id !== job.id || header.offset !== 0 || header.isFinished !== true ||
      header.totalEventCount !== rows.length || header.persistedEventCount !== rows.length) {
    throw Error('Incomplete state results.');
  }
  return rows;
}

/** Read the latest app-owned fold without changing ownership or restarting it.
 * Only return a fingerprint in memory. Never log membership details. */
export async function installedMembership(http: HttpClient, installation: string, expectedQuery: string) {
  const job = await latest(http);
  const interval = parseInt(getSearchCadence(), 10) * 60_000;
  if (!job || !installation || job.appOwner?.appId !== 'apm' ||
      job.appOwner.installationId !== installation || job.query !== expectedQuery ||
      !Number.isFinite(interval) || Date.now() - job.timeCreated > interval * 2) {
    throw Error('Check the current incident schedule and ownership.');
  }
  const rows = await readState(http, job);
  return { snapshot: membershipSnapshot(rows), hours: recoveryHours(rows), members: rows.length };
}

// A confirmed CLI operation only. Keep the original snapshot in memory.
// The app never has authority to remove a search or change its definition.
export async function prepareRecovery(http: HttpClient, installation: string, creator: string) {
  const fold = getHandoffPlan(true).find(s => s.id === id)!;
  const interval = parseInt(getSearchCadence(), 10) * 60_000;
  if (interval < 300_000) throw Error('Use at least a five minute cadence during recovery.');
  async function snapshot() {
    const job = await latest(http);
    if (!job || !creator || job.user !== creator || job.appOwner || job.query !== fold.query) {
      throw Error('Unverified original incident state.');
    }
    checkWindow(job.timeCreated + interval);
    return readState(http, job);
  }
  const rows = await snapshot();
  const expected = membershipSnapshot(rows);
  const hours = recoveryHours(rows);
  const seed = recoveryDefinition(fold, hours);
  const began = Date.now();
  const trial = await runSearchJob(http, seed.query + ' | limit ' + (recoveryLimit + 1), {
    earliest: seed.earliest, latest: seed.latest, limit: recoveryLimit + 1, timeoutMs: 180_000,
    pollIntervalMs: 2000,
  });
  if (membershipSnapshot(trial) !== expected) throw Error('Recovery differs from the original state.');
  console.log('Verified private recovery', { hours, members: rows.length, elapsedMs: Date.now() - began });

  async function checkSeed() {
    const current = await http.get(path) as { count: number; items: SearchRow[] };
    if (current.count !== 1 || current.items.length !== 1 ||
        ownership(seed, current.items[0], installation) !== 'owned') {
      throw Error('Check recovery definition and owner.');
    }
  }
  return {
    hours,
    async recheck() {
      if (Date.now() - began > interval || membershipSnapshot(await snapshot()) !== expected) {
        throw Error('Incident state changed during recovery.');
      }
    },
    async finish() {
      await checkSeed();
      console.log('Waiting for private recovery. Keep provisioning paused until the one hour definition is restored.');
      const end = Date.now() + interval * 2;
      while (Date.now() < end) {
        const job = await latest(http);
        if (job && job.timeCreated >= began) {
          if (job.query !== seed.query || job.appOwner?.appId !== 'apm' || job.appOwner.installationId !== installation ||
              !job.isPrivate || ['failed', 'canceled'].includes(job.status)) throw Error('Check recovery job.');
          if (job.status === 'completed') {
            const result = await readState(http, job);
            if (membershipSnapshot(result) !== expected) throw Error('Recovered state differs. Review before continuing.');
            await checkBindings(http, id);
            await checkSeed();
            checkWindow(job.timeCreated + interval);
            // Restore only the original bundled definition as the operator.
            // Independent backend and CLI readback follow in handoff().
            await http.patch(path, savedSearchBody(fold));
            return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 12_000));
      }
      throw Error('Check the scheduled recovery in Search History.');
    },
  };
}
