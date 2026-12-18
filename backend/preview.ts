import { loadAppSettings } from '../src/api/storedSettings.js';
import { BackendRequestError, createBackendHttpClient } from '@criblio/app-utils/backend-provisioner';
import { planOnly } from '../src/api/provisioner.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';

// No caller inputs, credentials, receipts or apply options. Return only counts.
// App KV is member-writable, so it can inform a comparison but never authorize a change.
export async function previewSearches() {
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8000) : undefined;
    configureProvisioning(await loadAppSettings({
      signal,
      reader: (key, init) => fetch(`/api/v1/kvstore/${key}`, init),
    }));
    const client = createBackendHttpClient({ signal });
    let requests = 0;
    const { actions } = await planOnly({
      ...client,
      get(path) {
        if (++requests > 5) throw Error('Inventory request budget exceeded');
        return client.get(path);
      },
    });
    const count = (kind: string) => actions.filter(action => action.kind === kind).length;
    return {
      state: 'preview', unchanged: count('noop'), missing: count('create'),
      changed: count('update'), obsolete: count('delete'), review: count('noop') + count('update'),
    };
  } catch (error) {
    if (error instanceof BackendRequestError && error.status === 403) return { state: 'denied' };
    return { state: 'unavailable' };
  }
}
