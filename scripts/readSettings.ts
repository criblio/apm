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
