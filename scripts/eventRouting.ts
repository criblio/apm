// Operator-only transition. No hooks, schedules, arbitrary replacements or
// permission changes. The native view is the backend's authorization record.
import { isDeepStrictEqual } from 'node:util';
import { isSameAsPlan, savedSearchesPath, type HttpClient, type ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { version } from '../package.json';
import { sources } from '../src/api/decisionInputs.js';
import { installedPolicy } from '../src/api/alertAuthority.js';
import { ownership, type SearchRow } from '../src/api/handoffPlan.js';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { checkBindings } from '../src/api/searchHandoff.js';
import { MigrationError } from './eventHistory.js';

export const routes = ['criblapm__alert_history', 'criblapm__noise_budget', sources.members,
  'criblapm__deploy_events', sources.attachments, sources.alerts] as const;

export async function activeInstallation(http: HttpClient) {
  const app = await http.get('/apps/apm') as { items: { version: string }[] };
  const status = await http.get('/apps/apm/backend/status') as { items: { state: string; installationId: string }[] };
  if (app.items?.length !== 1 || app.items[0].version !== version || status.items?.length !== 1 ||
      status.items[0].state !== 'succeeded' || !status.items[0].installationId) {
    throw new MigrationError('Deploy the reviewed candidate and verify backend readiness first.');
  }
  return status.items[0].installationId;
}

// A coverage file is an operator record of the completed transfer, never
// authorization. Still compare the last hour and the current private fold.
export function reviewedHistory(value: unknown, source: string, retentionDays: number, now: number) {
  if (!Array.isArray(value) || !value.length || !Number.isSafeInteger(retentionDays)) {
    throw new MigrationError('Provide the completed backfill receipts.');
  }
  const cutoff = now - retentionDays * 86400;
  let cursor: number | undefined;
  let count = 0, repeats = 0;
  for (const row of value) {
    if (!row || row.source !== source || row.target !== 'apm_events' || row.missing !== 0 ||
        !Number.isSafeInteger(row.events) || row.events < 0 || row.events > 5000 ||
        !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) ||
        (cursor === undefined ? row.start > cutoff : row.start !== cursor) ||
        row.end <= row.start || row.end - row.start > 18 * 3600 || row.end > now) {
      throw new MigrationError('Invalid receipt or gap in event history.');
    }
    if (row.repeats !== undefined) {
      if (!Number.isSafeInteger(row.repeats) || row.repeats < 0 || row.repeats * 2 > row.events ||
          (row.repeats && row.end > now - 86400)) throw new MigrationError('Review archived evaluation counts.');
      if (row.end > cutoff) repeats += row.repeats;
    }
    cursor = row.end;
    // A partially expired window still establishes coverage but cannot
    // set a minimum for the number of records that should remain.
    if (row.start >= cutoff + 300) count += row.events;
  }
  if (!count || !cursor || cursor < now - 3600) throw new MigrationError('Check history coverage up to the final hour.');
  return { minimum: count, repeats };
}

type Change = { before: ProvisionedSearch; previous: SearchRow; next: SearchRow };
type Settings = { bind(): Promise<void>; restore(): Promise<void>; verify(): Promise<void> };

async function readDefinition(http: HttpClient, id: string) {
  const page = await http.get(savedSearchesPath(id)) as { items: SearchRow[]; count: number };
  if (page.count !== 1 || page.items?.length !== 1 || page.items[0].id !== id) {
    throw new MigrationError('Could not read an exact definition for ' + id);
  }
  return page.items[0];
}

// Derive the entire change from the two reviewed plans. The patch preserves
// all original attributes, including the user, app owner and schedule.
export async function prepareRouting(http: HttpClient, installation: string,
    original: ProvisionedSearch[], candidate: ProvisionedSearch[]) {
  const changed = candidate.filter(want => {
    const old = original.find(row => row.id === want.id);
    return !old || !isSameAsPlan(want, old);
  });
  if (original.length !== candidate.length || changed.length !== routes.length ||
      !routes.every(id => changed.some(row => row.id === id))) {
    throw new MigrationError('Unexpected routing changes. Review all saved searches.');
  }
  const changes: Change[] = [];
  for (const id of routes) {
    const before = original.find(row => row.id === id)!;
    const after = changed.find(row => row.id === id)!;
    const previous = await readDefinition(http, id);
    const next = { ...previous, query: after.query, description: after.description };
    const owner = ownership(before, previous, installation);
    if (!isSameAsPlan(before, previous) || !isSameAsPlan(after, next) || owner === 'review' ||
        ownership(after, next, installation) !== owner ||
        (id === sources.alerts && (!installedPolicy(previous, installation) || !installedPolicy(next, installation)))) {
      throw new MigrationError('Review owner, schedule and routing for ' + id);
    }
    await checkBindings(http, id);
    changes.push({ before, previous, next });
  }
  return changes;
}

// Evaluator at minute one, view at two, grouper at three, state at four.
// Use the tail of a five-minute cycle only after the state run completes.
export async function settledWindow(http: HttpClient, changes: Change[], installation: string) {
  if (await activeInstallation(http) !== installation) throw new MigrationError('Installation changed.');
  const jobs = await recentScheduledJobs(http);
  const now = Date.now();
  const bucket = now - now % 300_000;
  if (now - bucket < 240_000 || now - bucket >= 280_000) {
    throw new MigrationError('Wait for a quiet minute-four interval with at least 20 seconds remaining.');
  }
  for (const { before, previous } of changes) {
    const runs = jobs.filter(job => job.id.startsWith(before.id + '.'));
    const last = runs[0];
    const native = previous.appOwner;
    if (runs.some(r => !['completed', 'failed', 'canceled'].includes(r.status)) ||
        (last && (last.status !== 'completed' || last.query !== before.query)) ||
        (native && (!last || last.appOwner?.installationId !== installation || !last.isPrivate ||
          last.timeCreated < bucket || last.timeCreated > now))) {
      throw new MigrationError('Wait for a complete settled cycle for ' + before.id);
    }
  }
  return bucket + 295_000;
}

export async function applyRouting(http: HttpClient, changes: Change[], settings: Settings, deadline: number) {
  const attempted: Change[] = [];
  let bindingAttempted = false;
  function checkDeadline() {
    if (Date.now() >= deadline) throw new MigrationError('Routing window elapsed.');
  }
  try {
    if (!isDeepStrictEqual(changes.map(c => c.before.id), routes)) throw new MigrationError('Unexpected routing order.');
    for (const change of changes) {
      const { before: { id }, previous, next } = change;
      if (!isDeepStrictEqual(await readDefinition(http, id), previous)) throw new MigrationError('Definition changed for ' + id);
      checkDeadline();
      attempted.push(change);
      await http.patch(savedSearchesPath(id), next);
      if (!isDeepStrictEqual(await readDefinition(http, id), next)) throw new MigrationError('Readback failed for ' + id);
    }
    checkDeadline();
    bindingAttempted = true;
    await settings.bind();
    await settings.verify();
    checkDeadline();
  } catch (error) {
    // A timed-out PATCH may already have landed. Never resend it. Restore
    // only a resource still identical to this invocation's replacement.
    const uncertain: string[] = [];
    for (const { before: { id }, next, previous } of attempted.reverse()) {
      try {
        const actual = await readDefinition(http, id);
        if (isDeepStrictEqual(actual, previous)) continue;
        if (!isDeepStrictEqual(actual, next)) { uncertain.push(id); continue; }
        await http.patch(savedSearchesPath(id), previous);
        if (!isDeepStrictEqual(await readDefinition(http, id), previous)) uncertain.push(id);
      } catch { uncertain.push(id); }
    }
    if (bindingAttempted) await settings.restore().catch(() => uncertain.push('settings/app'));
    if (uncertain.length) throw new MigrationError('Check rollback manually for ' + uncertain.join(', '));
    throw new MigrationError('Original routing retained. ' + (error instanceof MigrationError
      ? error.message : 'Review the last operation on ' + (bindingAttempted ? 'settings/app' : attempted[0]?.before.id)));
  }
}
