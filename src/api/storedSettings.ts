import {
  loadSettings,
  type AppSettings as FrameworkSettings,
  type LoadSettingsOptions,
} from '@criblio/app-utils/settings';
import type { AppSettings } from './appSettings.js';

// Shared with the backend and CLI. Keep browser stores out of this module.
export const SETTINGS_KEY = 'settings/app';

/** The saved settings; `{}` when nothing has been saved. Throws `KvError`
 *  when the read did not reach the store. */
export async function loadAppSettings(options?: Omit<LoadSettingsOptions, 'key'>): Promise<AppSettings> {
  // No defaults: the framework's own `{ dataset: 'otel' }` default would
  // read as a saved dataset. APM's defaults live in each flag's store.
  const settings = await loadSettings({} as FrameworkSettings, { ...options, key: SETTINGS_KEY });
  return settings as AppSettings;
}
