import { scope } from './applicationScope.js';
import { listProvisioned, savedSearchBody, savedSearchesPath, type HttpClient } from '@criblio/app-utils/provisioner';
import { notificationsPath, savedSearchNotificationId } from '@criblio/app-utils/notifications';
import { version } from '../../package.json';
import { getHandoffPlan, ownership, requiredLookups, type SearchRow } from './handoffPlan';
import { checkReadiness, checkWindow } from './handoffReadiness';
import { sources } from './decisionInputs';
import { recoveryDefinition } from './incidentRecovery';

type Options = { http: HttpClient; endpoint: '/endpoints/searchHandoff' | '/a/apm/endpoints/searchHandoff' };
type Receipt = { state: 'legacy' | 'owned'; id: string; installationId: string; creator?: string; expected: string; nextRun?: number };
type Notification = { id?: string; conf?: { savedQueryId?: string } };

export async function checkBindings(http: HttpClient, id: string) {
  await notificationCounts(http, [id], true);
}

export async function notificationCounts(http: HttpClient, ids: string[], stopOnMatch = false) {
  const counts = new Map(ids.map(id => [id, 0]));
  const seen = new Set<string>();
  let total: number | undefined;
  for (let i = 0; i < 50; i++) {
    const page = await http.get(notificationsPath() + '?limit=200&offset=' + seen.size) as {
      items: Notification[]; totalCount: number; offset: number; count: number;
    };
    total ??= page?.totalCount;
    if (!Number.isSafeInteger(total) || total !== page.totalCount || page.offset !== seen.size ||
        !Array.isArray(page.items) || page.items.length !== page.count || page.count + seen.size > total) break;
    for (const row of page.items) {
      if (!row.id || seen.has(row.id)) throw Error('Inconsistent notification list.');
      const serialized = stopOnMatch ? JSON.stringify(row) : '';
      for (const id of ids) {
        if (row.conf?.savedQueryId === id || row.id === savedSearchNotificationId(id) || serialized.includes(id)) {
          if (stopOnMatch) throw Error('A notification is attached. Preserve the current search.');
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
      seen.add(row.id);
    }
    if (seen.size === total) return counts;
    if (!page.count) break;
  }
  throw Error('Incomplete notification inventory.');
}

export async function reviewHandoff({ http, endpoint }: Options, id: string): Promise<Receipt> {
  const plan = getHandoffPlan(endpoint === '/a/apm/endpoints/searchHandoff');
  const want = plan.find(row => row.id === id);
  if (!want) throw Error('This search is outside the migration plan.');
  const inventory = await listProvisioned(http, scope.searchPrefix, { requireComplete: true }) as SearchRow[];
  const current = inventory.find(row => row.id === id);
  if (!current) throw Error('Search missing or hidden. Review provisioning before continuing.');
  const info = await http.post(endpoint, { id, action: 'inspect', version }) as {
    id: string; installationId: string; version: string; state: string;
  };
  if (!info || info.version !== version || info.id !== id || typeof info.installationId !== 'string' ||
      !info.installationId.trim()) throw Error('Cannot verify APM installation.');
  const state = ownership(want, current, info.installationId);
  if (state === 'review' || state !== info.state) throw Error('Search edited, foreign or inconsistent.');
  let nextRun: number | undefined;
  if (state === 'legacy') {
    nextRun = await checkReadiness(http, want, current, plan, inventory, info.installationId);
    for (const name of requiredLookups(id)) {
      const file = name + '.csv';
      const lookup = await http.get('/m/default_search/system/lookups/' + file) as {
        count: number; items: { id: string }[];
      };
      if (lookup?.count !== 1 || lookup.items?.length !== 1 || lookup.items[0]?.id !== file) {
        throw Error('Check the required lookup before moving the search.');
      }
    }
    await checkBindings(http, id);
    checkWindow(nextRun);
  }
  return { state, id, installationId: info.installationId, creator: current.user, expected: JSON.stringify(savedSearchBody(want)), nextRun };
}

// One operator-confirmed ID. Never retry a DELETE or POST after an uncertain response.
export async function handoff(options: Options, reviewed: Receipt,
  recovery?: { hours: number; recheck: () => Promise<void>; finish: () => Promise<void> }) {
  const { id, installationId } = reviewed;
  const { http, endpoint } = options;
  const check = await reviewHandoff(options, id);
  if (check.installationId !== installationId) throw Error('APM installation changed.');
  if (check.state === 'owned') return check;
  if (reviewed.state !== 'legacy' || check.creator !== reviewed.creator || check.expected !== reviewed.expected) throw Error('Search creator changed.');
  const path = savedSearchesPath(id);
  const last = await http.get(path) as { count: number; items: SearchRow[] };
  const want = getHandoffPlan(endpoint === '/a/apm/endpoints/searchHandoff').find(item => item.id === id)!;
  if (last?.count !== 1 || last.items?.length !== 1 || last.items[0]?.user !== reviewed.creator ||
      ownership(want, last.items[0], installationId) !== 'legacy') throw Error('Definition changed before deletion.');
  if ((id === sources.members) !== !!recovery) throw Error('Use the verified incident recovery command.');
  const payload = recovery ? {
    action: 'recover', hours: recovery.hours, id, version, installationId,
    expected: JSON.stringify(savedSearchBody(recoveryDefinition(want, recovery.hours))),
  } : { action: 'create', id, version, installationId, expected: reviewed.expected };
  await recovery?.recheck();
  checkWindow(check.nextRun);
  await http.del(path);
  try {
    await http.post(endpoint, payload);
  } catch {
    // A timeout can mean the POST committed. Only a fresh verified receipt counts.
  }
  await recovery?.finish();
  const receipt = await reviewHandoff(options, id);
  if (receipt.installationId !== installationId || receipt.state !== 'owned') throw Error('Handoff not verified.');
  return receipt;
}
