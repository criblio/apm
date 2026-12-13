import { listProvisioned, type HttpClient, type SavedSearchRow } from '@criblio/app-utils/provisioner';
import { CRIBLAPM_PREFIX } from './provisionedSearches';

// SavedQuery.appId is attribution. Only SearchAppOwner identifies an installation.
type InventoryRow = SavedSearchRow & { appOwner?: unknown; user?: unknown };
type Owner = 'currentInstallation' | 'otherInstallation' | 'otherApp' | 'creatorOnly' | 'unknown';

function identifier(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value === value.trim();
}

function classify(row: InventoryRow, installation: string): Owner {
  if (row.appOwner === undefined) return identifier(row.user) ? 'creatorOnly' : 'unknown';
  if (!row.appOwner || typeof row.appOwner !== 'object') return 'unknown';
  const { appId, installationId } = row.appOwner as Record<string, unknown>;
  if (!identifier(appId) || !identifier(installationId)) return 'unknown';
  if (appId !== 'apm') return 'otherApp';
  return installationId === installation ? 'currentInstallation' : 'otherInstallation';
}

async function deployedInstallation(http: Pick<HttpClient, 'get'>) {
  const status = await http.get('/apps/apm/backend/status') as {
    items?: { state?: string; installationId?: string }[];
  };
  const item = status?.items?.[0];
  if (!Array.isArray(status?.items) || status.items.length !== 1 ||
      item?.state !== 'succeeded' || !identifier(item.installationId)) {
    throw new Error('A single deployed APM installation is required.');
  }
  return item.installationId;
}

/** Report visible rows only. Never issue receipts or use this report to authorize writes. */
export async function reviewOwnership(http: HttpClient) {
  const installation = await deployedInstallation(http);
  const rows = await listProvisioned(http, CRIBLAPM_PREFIX, { requireComplete: true });
  if (await deployedInstallation(http) !== installation) {
    throw new Error('APM installation changed during review. Retry the inventory.');
  }
  const counts: Record<Owner, number> = {
    currentInstallation: 0, otherInstallation: 0, otherApp: 0, creatorOnly: 0, unknown: 0,
  };
  const searches = rows.map(row => {
    const owner = classify(row, installation);
    counts[owner]++;
    return { id: row.id, owner };
  });
  return { visible: rows.length, counts, searches };
}
