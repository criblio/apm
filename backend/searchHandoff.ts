import { BackendRequestError, createBackendHttpClient, resumeSearchHandoff } from '@criblio/app-utils/backend-provisioner';
import { savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { version } from '../package.json';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { loadAppSettings } from '../src/api/storedSettings.js';
import { getHandoffPlan, ownership, prerequisites, type SearchRow } from '../src/api/handoffPlan.js';

type Context = { appId: string; installationId: string };

// No scheduled entry point. Creation requires an explicit request tied to this
// installation and build. The operator alone can delete the existing resource.
export async function onRequest(request: Request, context: Context) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const { appId, installationId } = context;
  const fail = (status: number) => Response.json({ state: 'review' }, { status });
  if (appId !== 'apm' || !installationId?.trim()) return fail(409);
  try {
    const body = await request.json().catch(() => null);
    if (!body || body.version !== version) return fail(400);
    configureProvisioning(await loadAppSettings({
      reader: (key, init) => fetch('/api/v1/kvstore/' + key, init),
    }));
    const plan = getHandoffPlan();
    const target = plan.find(s => s.id === body.id);
    if (!target) return fail(400);
    const reply = (state: string) => Response.json({ id: target.id, state, version, installationId });
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(12_000) : undefined;
    if (body.action === 'inspect' && Object.keys(body).length === 3) {
      const data = await createBackendHttpClient({ signal }).get(savedSearchesPath(target.id)) as {
        count: number; items: SearchRow[];
      };
      if (data?.count !== 1 || data.items?.length !== 1) return fail(409);
      return reply(ownership(target, data.items[0], installationId));
    }
    if (body.action !== 'create' || body.installationId !== installationId || Object.keys(body).length !== 5 ||
        body.expected !== JSON.stringify(savedSearchBody(target))) {
      return fail(409);
    }
    for (const id of prerequisites(target.id)) {
      const need = plan.find(s => s.id === id);
      const data = await createBackendHttpClient({ signal }).get(savedSearchesPath(id)) as {
        count: number; items: SearchRow[];
      };
      if (!need || data?.count !== 1 || data.items?.length !== 1 ||
          ownership(need, data.items[0], installationId) !== 'owned') return fail(409);
    }
    // Lookup checks use the operator's permissions. The backend never seeds them.
    // Native Search ownership and the exact
    // definition are the receipt. Never infer permission from shared app KV.
    const state = await resumeSearchHandoff({ prefix: 'criblapm__', plan: [target] }, {
      appId, installationId, id: target.id, signal, verifiedLookups: new Set(),
      stillApproved: async receipt => receipt.installationId === installationId && receipt.definition.id === target.id,
      record: async () => { /* The operator verifies the native owner independently. */ },
    });
    return reply(state);
  } catch (e) {
    return fail(e instanceof BackendRequestError && e.status === 403 ? 403 : 503);
  }
}
