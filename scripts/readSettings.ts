import { getCachedBearerToken, type OAuthConfig } from '@criblio/app-utils/auth';
import { loadAppSettings } from '../src/api/storedSettings.js';

// Outside the app proxy the CLI must scope the KV request itself.
export function readSettings(credentials: OAuthConfig) {
  return loadAppSettings({
    signal: AbortSignal.timeout(15_000),
    reader: async (key, init) => {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${await getCachedBearerToken(credentials)}`);
      return fetch(`${credentials.baseUrl}/api/v1/a/apm/kvstore/${key}`, {
        ...init, headers, redirect: 'error',
      });
    },
  });
}

// Called only after a successful first-install dataset read-back. Preserve
// the operator's selected telemetry source and any unrelated settings.
export async function bindEventStorage(credentials: OAuthConfig, expected: Awaited<ReturnType<typeof readSettings>>, eventDataset: string) {
  const current = await readSettings(credentials);
  if (current.eventDataset !== undefined || JSON.stringify(current) !== JSON.stringify(expected)) {
    throw Error('APM settings changed. Review event storage before retrying.');
  }
  const res = await fetch(`${credentials.baseUrl}/api/v1/a/apm/kvstore/settings/app`, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${await getCachedBearerToken(credentials)}`, 'content-type': 'text/plain' },
    body: JSON.stringify({ ...current, eventDataset }),
  });
  if (!res.ok || (await readSettings(credentials)).eventDataset !== eventDataset) {
    throw Error('Could not confirm event storage in settings/app. Review Settings before retrying.');
  }
}
