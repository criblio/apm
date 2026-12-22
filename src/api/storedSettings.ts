import {
  loadSettings,
  type AppSettings as FrameworkSettings,
  type LoadSettingsOptions,
} from '@criblio/app-utils/settings';
import type { AppSettings } from './appSettings.js';
import { activeId, scope } from './applicationScope.js';

// Shared with the backend and CLI. Keep browser stores out of this module.
export const SETTINGS_KEY = scope.settings;
type Options = Omit<LoadSettingsOptions, 'key'>;
export const loadInstallationSettings = (options?: Options) =>
  loadSettings({} as FrameworkSettings, { ...options, key: 'settings/app' }) as Promise<AppSettings>;

// Immutable once the registration has been verified for this document.
let boundSource: string | undefined;
let confirmSource: ((signal: AbortSignal) => Promise<{ dataset: string }>) | undefined;
export function bindRegisteredSource(dataset: string, verify: NonNullable<typeof confirmSource>) {
  if (!activeId || (boundSource && boundSource !== dataset)) throw Error('Application binding changed.');
  boundSource = dataset;
  confirmSource = verify;
}

/** The saved settings; `{}` when nothing has been saved. Throws `KvError`
 *  when the read did not reach the store. */
export async function loadAppSettings(options?: Options): Promise<AppSettings> {
  // No defaults: the framework's own `{ dataset: 'otel' }` default would
  // read as a saved dataset. APM's defaults live in each flag's store.
  const settings = await loadSettings({} as FrameworkSettings, { ...options, key: SETTINGS_KEY });
  if (!activeId) return settings as AppSettings;
  // A stale tab must not re-provision a retired registration. Revalidate
  // on subsequent settings reads, including pre-write checks.
  const current = await confirmSource?.(options?.signal ?? AbortSignal.timeout(10_000));
  if (!boundSource || current?.dataset !== boundSource || (settings.dataset !== undefined && settings.dataset !== boundSource) ||
      (settings.eventDataset !== undefined && settings.eventDataset !== scope.events)) {
    throw Error('The registered source and monitoring settings disagree.');
  }
  return { ...settings, dataset: boundSource };
}
