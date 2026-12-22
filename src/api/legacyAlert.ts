import { scheduledId } from './applicationScope.js';
import { notificationsPath, savedSearchNotificationId } from '@criblio/app-utils/notifications';
import type { HttpClient, PlanAction } from '@criblio/app-utils/provisioner';

const searchId = scheduledId('alert_notify');
const bindingId = savedSearchNotificationId(searchId);

export function retiringAlert(actions: PlanAction[]) {
  return actions.some(a => a.kind === 'delete' && a.current.id === searchId);
}

/** Upgrade only. Never read target records (which can contain credentials).
 * Refuse an edited binding or another notification on the obsolete search.
 * The general framework cleanup removes ALL bindings and continues on error. */
export async function inspectLegacyAlert(http: HttpClient, actions: PlanAction[]) {
  const search = actions.find(a => a.kind === 'delete' && a.current.id === searchId);
  if (search?.kind !== 'delete') return false;
  if (search.current.name !== 'Cribl APM - alert notify server investigations') {
    throw new Error('Legacy alert search was modified. Review it in Cribl Search before provisioning.');
  }
  let found = false;
  for (let offset = 0; offset < 10000; offset += 200) {
    const page = await http.get(notificationsPath() + '?limit=200&offset=' + offset) as {
      items?: Array<{ id: string; conf?: { savedQueryId?: string }; targets?: string[] }>;
    };
    if (!Array.isArray(page?.items)) break;
    for (const row of page.items) {
      if (row.id !== bindingId && row.conf?.savedQueryId !== searchId) continue;
      if (row.id !== bindingId || row.conf?.savedQueryId !== searchId ||
          row.targets?.length !== 1 || row.targets[0] !== 'criblapm_cell_webhook') {
        throw new Error('Review custom notifications on the legacy alert search before provisioning.');
      }
      found = true;
    }
    if (page.items.length < 200) return found;
  }
  throw new Error('Incomplete notification inventory. Legacy search cleanup stopped.');
}

export async function detachLegacyAlert(http: HttpClient, actions: PlanAction[]) {
  if (await inspectLegacyAlert(http, actions)) await http.del(notificationsPath(bindingId));
}
