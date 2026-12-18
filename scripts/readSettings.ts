import { isDeepStrictEqual } from 'node:util';
import { kqlDatasetId } from '../src/api/kqlSafety.js';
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

// Only a fresh install may supply a telemetry name on the command line.
// A retry may repeat the saved choice but must never redirect a workspace.
export function firstInstallSettings(settings: Awaited<ReturnType<typeof readSettings>>,
    firstInstall: boolean, requested?: string) {
  if (requested === undefined) return settings;
  const dataset = kqlDatasetId(requested);
  if (!firstInstall || (settings.dataset !== undefined && settings.dataset !== dataset) ||
      (settings.eventDataset !== undefined && (settings.dataset ?? 'otel') !== dataset)) {
    throw Error('Use --first-install --telemetry only for a new source. Review existing bindings in Configuration.');
  }
  return { ...settings, dataset };
}

// Called only after a successful first-install dataset read-back. Preserve
// the operator's selected telemetry source and any unrelated settings.
export async function bindEventStorage(credentials: OAuthConfig, expected: Awaited<ReturnType<typeof readSettings>>, eventDataset: string, telemetry?: string) {
  const current = await readSettings(credentials);
  if (current.eventDataset !== undefined || JSON.stringify(current) !== JSON.stringify(expected)) {
    throw Error('APM settings changed. Review event storage before retrying.');
  }
  const next = { ...firstInstallSettings(current, true, telemetry), eventDataset };
  await writeBinding(credentials, next);
}

// A failed switch can restore only its own binding. Never revert an
// intervening edit, overwrite unrelated fields or delete the settings key.
export async function restoreEventStorage(credentials: OAuthConfig, original: Awaited<ReturnType<typeof readSettings>>,
    eventDataset: string) {
  const current = await readSettings(credentials);
  if (isDeepStrictEqual(current, original)) return;
  if (original.eventDataset !== undefined || !isDeepStrictEqual(current, { ...original, eventDataset })) {
    throw Error('Settings changed during rollback. Review settings/app.');
  }
  await writeBinding(credentials, original);
}

async function writeBinding(credentials: OAuthConfig, next: Awaited<ReturnType<typeof readSettings>>) {
  const res = await fetch(`${credentials.baseUrl}/api/v1/a/apm/kvstore/settings/app`, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${await getCachedBearerToken(credentials)}`, 'content-type': 'text/plain' },
    body: JSON.stringify(next),
  });
  const saved = res.ok ? await readSettings(credentials) : undefined;
  if (!isDeepStrictEqual(saved, next)) {
    throw Error('Could not confirm event storage in settings/app. Review Settings before retrying.');
  }
}
