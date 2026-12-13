import { createMetricsCatalog } from '@criblio/app-utils/metrics-catalog';
import { getCachedBearerToken } from '@criblio/app-utils/auth';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';

export async function nativeMetrics() {
  const credentials = criblCredentialsFromEnv();
  const catalog = createMetricsCatalog({
    transport: async (path, signal) => {
      const response = await fetch(`${credentials.baseUrl}/api/v1${path}`, {
        headers: { authorization: `Bearer ${await getCachedBearerToken(credentials)}` },
        signal, redirect: 'error',
      });
      return { ok: response.ok, status: response.status, text: await response.text() };
    },
  });
  return (await catalog.metadata(undefined, AbortSignal.timeout(30000))).map(m => m.name);
}
