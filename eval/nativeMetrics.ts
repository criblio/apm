import { createMetricsCatalog } from '@criblio/app-utils/metrics-catalog';
import { getCachedBearerToken } from '@criblio/app-utils/auth';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';

export function nodeCatalog() {
  const credentials = criblCredentialsFromEnv();
  return createMetricsCatalog({
    transport: async (path, signal) => {
      const response = await fetch(`${credentials.baseUrl}/api/v1${path}`, {
        headers: { authorization: `Bearer ${await getCachedBearerToken(credentials)}` },
        signal, redirect: 'error',
      });
      return { ok: response.ok, status: response.status, text: await response.text() };
    },
  });
}

export async function nativeMetrics(catalog = nodeCatalog()) {
  // Match both sources of names in the native explorer. Some engines
  // only return an active metric in the summary.
  const signal = AbortSignal.timeout(30_000);
  const [metadata, active] = await Promise.allSettled([
    catalog.metadata(undefined, signal),
    catalog.summary({ signal, limit: Number.MAX_SAFE_INTEGER }),
  ]);
  const names = new Set<string>();
  if (metadata.status === 'fulfilled') for (const row of metadata.value) names.add(row.name);
  if (active.status === 'fulfilled') for (const row of active.value.rows) names.add(row.name);
  if (!names.size && metadata.status === 'rejected') throw metadata.reason;
  if (!names.size && active.status === 'rejected') throw active.reason;
  return [...names];
}
