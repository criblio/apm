import { BackendRequestError, createBackendHttpClient, resumeSearchHandoff } from '@criblio/app-utils/backend-provisioner';
import { savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { version } from '../package.json';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { loadAppSettings } from '../src/api/storedSettings.js';
import { getHandoffPlan, ownership, prerequisites, type SearchRow } from '../src/api/handoffPlan.js';
import { sources } from '../src/api/decisionInputs.js';
import { recoveryDefinition } from '../src/api/incidentRecovery.js';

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
    const plan = getHandoffPlan(true);
    const target = plan.find(s => s.id === body.id);
    if (!target) return fail(400);
    const reply = (state: string) => Response.json({ id: target.id, state, version, installationId });
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(12_000) : undefined;
    const client = createBackendHttpClient({ signal });
    const owner = async (id: string) => {
      const expected = plan.find(s => s.id === id);
      const data = await client.get(savedSearchesPath(id)) as {
        count: number; items: SearchRow[];
      };
      if (!expected || data?.count !== 1 || data.items?.length !== 1) return 'review';
      return ownership(expected, data.items[0], installationId);
    };
    if (body.action === 'inspect' && Object.keys(body).length === 3) {
      return reply(await owner(target.id));
    }
    const recover = target.id === sources.members;
    if (body.action !== (recover ? 'recover' : 'create') || body.installationId !== installationId ||
        Object.keys(body).length !== (recover ? 6 : 5)) return fail(409);
    const definition = recover ? recoveryDefinition(target, body.hours) : target;
    if (body.expected !== JSON.stringify(savedSearchBody(definition))) {
      return fail(409);
    }
    for (const id of prerequisites(target.id)) {
      if (await owner(id) !== 'owned') return fail(409);
    }
    // Lookup and scheduled output checks use the operator's permissions.
    // Native Search ownership and the exact definition are the receipt.
    // Never infer permission from shared app KV.
    const state = await resumeSearchHandoff({ prefix: 'criblapm__', plan: [definition] }, {
      appId, installationId, id: target.id, signal, verifiedLookups: new Set(),
      stillApproved: async receipt => receipt.installationId === installationId && receipt.definition.id === target.id,
      record: async () => { /* The operator verifies the native owner independently. */ },
    });
    return reply(state);
  } catch (e) {
    return fail(e instanceof BackendRequestError && e.status === 403 ? 403 : 503);
  }
}
