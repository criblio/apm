import { BackendRequestError, reconcileBackendBatch } from '@criblio/app-utils/backend-provisioner';
import { APM_PROVISIONER_CONFIG } from '../src/api/provisioner.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';

// No caller inputs, credentials, receipts or apply options. Return only counts.
// App KV is member-writable, so it can inform a comparison but never authorize a change.
export async function previewSearches() {
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8000) : undefined;
    const response = await fetch('/api/v1/kvstore/settings/app', { signal });
    const settings = JSON.parse(await response.text());
    if (response.status === 404 && response.headers.get('content-type')?.includes('application/json')
        && settings?.message === 'Key not found') {
      configureProvisioning({});
    } else if (response.ok && settings && typeof settings === 'object' && !Array.isArray(settings)) {
      configureProvisioning(settings);
    } else {
      return { state: 'unavailable' };
    }
    // The framework snapshots the plan synchronously before the first Search read.
    const result = await reconcileBackendBatch(APM_PROVISIONER_CONFIG, {
      installationId: 'preview-only', maxRequests: 5, signal,
    });
    return {
      state: 'preview', unchanged: result.unchanged, missing: result.create.length,
      changed: result.update.length, obsolete: result.obsolete.length, review: result.review.length,
    };
  } catch (error) {
    if (error instanceof BackendRequestError && error.status === 403) return { state: 'denied' };
    return { state: 'unavailable' };
  }
}
