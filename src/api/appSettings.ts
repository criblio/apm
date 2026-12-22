/**
 * App settings stored in the app-scoped KV store, read and written
 * through the framework's `/settings` module at APM's own key. Keeps the
 * helpers out of a component file so the react-refresh rule holds.
 *
 * The primary installation and CLI keep using settings/app. Additional
 * applications always use their own registration's settings key.
 *
 * Absence (the store's own `{"message":"Key not found"}` 404) is "nothing
 * saved yet" and reads as `{}`. Anything else — notably an HTML 404 from an
 * unmatched route or rejected session — throws `KvError`, and the merge in
 * `saveAppSettings` aborts on it without writing: substituting `{}` there
 * would replace every persisted setting with whatever partial was being
 * saved. Both rules are the framework's (`loadSettings` /
 * `saveSettings(..., { merge: true })`).
 */
import {
  saveSettings,
  type AppSettings as FrameworkSettings,
} from '@criblio/app-utils/settings';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import { setSearchCadence } from '@criblio/app-utils/cadence';
import { setStreamFilterEnabled } from './streamFilter';
import { setLowVolumeMode } from './lowVolumeMode';
import { setMetricsRead } from './metricsRead';
import { setMetricsEmit } from './metricsEmit';
import { createStore } from '@criblio/app-utils/store';

import { optionsStore, scheduleOptions } from './scheduleOptions.js';
import { eventDatasetSetting, eventDatasetStore } from './eventDataset.js';
import { SETTINGS_KEY, loadAppSettings, bindRegisteredSource } from './storedSettings.js';
import { activeId, scope } from './applicationScope.js';
import { monitoringSource, verifySource } from './applications.js';
import type { DatasetPair } from './eventBinding.js';
export { SETTINGS_KEY, loadAppSettings };

// Wait for hydration before routing an Investigate seed to either engine.
// The retired provider's opt-in must never start an ARE session.
export const areInvestigations = createStore<boolean | null>(null);
// Setup must not check or offer to modify the default dataset while KV loads.
export const settingsReady = createStore(false);
export const hasSavedSource = createStore(false);

export interface AppSettings {
  omitMessaging?: boolean;
  omitComparison?: boolean;
  dataset?: string;
  eventDataset?: string;
  areInvestigations?: boolean;
  /**
   * When true, Home "Slowest trace classes" and Search results hide
   * long-poll / idle-wait traces (see api/streamFilter.ts). Default
   * true; stored here so the user's choice persists across sessions.
   */
  filterLongPollTraces?: boolean;
  /** How often panel-cache scheduled searches run. Controls detection
   *  lag for the alerts panel. Default '5m'. */
  searchCadence?: string;
  /** Per-rule disable map. Keys are rule IDs from DEFAULT_FILTER_RULES;
   *  value `true` means "disable this rule on Home". Missing/false
   *  means "rule is enabled" (the default). */
  disabledFilterRules?: Record<string, boolean>;
  /** Low-volume mode: when true, the alert evaluator includes a
   *  more sensitive change test for services whose
   *  traffic is too thin to clear the production thresholds. Off by
   *  default; re-provision after toggling so the alert search picks
   *  up the new KQL. See errorBaseline.ts. */
  lowVolumeMode?: boolean;
  /** Metrics emit (M3): when true, the provisioner includes the
   *  span-derived metric emitter scheduled searches (`criblapm__metric_*`)
   *  that `export to metrics` into the fast PromQL store. On by default;
   *  re-provision after toggling (the emit KQL is baked in at creation).
   *  See docs/metrics-migration-plan.md. */
  metricsEmit?: boolean;
  /** Metrics read (M2): when true, RED panels try the fast metrics
   *  store first and fall back to $vt_results / live. On by default;
   *  read per-render, so no re-provision needed to toggle. */
  metricsRead?: boolean;
  [k: string]: unknown;
}

/** Retired settings that were exposed without a runtime consumer.
 *  Every save removes them from the stored object. */
const RETIRED_KEYS = ['alertNotificationTargets', 'forceUserOriginators', 'forceServiceOriginators', 'serverInvestigations'] as const;

/**
 * Persist app settings to the KV store, shallow-merged over whatever is
 * stored so fields this caller does not know about survive. A failed or
 * misrouted read aborts with `KvError` and writes nothing.
 */
export async function saveAppSettings(partial: AppSettings): Promise<void> {
  if (activeId) await loadAppSettings();
  const next: Record<string, unknown> = { ...partial };
  // An `undefined` field is dropped by the JSON write, so naming the
  // retired keys here deletes them from the merged object.
  for (const key of RETIRED_KEYS) next[key] = undefined;
  await saveSettings(next as FrameworkSettings, { key: SETTINGS_KEY, merge: true });
}

// Save only these two keys. Keep even legacy and unknown fields intact.
// The KV API has no conditional PUT. Merge the latest validated read, then
// verify both values without retrying a write whose outcome is unknown.
export async function saveDatasetPair(previous: Pick<AppSettings, 'dataset' | 'eventDataset'>, next: DatasetPair) {
  if (activeId && (next.dataset !== previous.dataset || next.eventDataset !== scope.events)) {
    throw Error('The destination is outside this application.');
  }
  const current = await loadAppSettings().catch(() => { throw Error('Could not read ' + SETTINGS_KEY + '. Check app permissions and reload.'); });
  if ((current.dataset ?? 'otel') !== previous.dataset || current.eventDataset !== previous.eventDataset) {
    throw Error('Dataset settings changed. Reload Configuration before saving.');
  }
  try {
    await saveSettings({ ...current, ...next }, { key: SETTINGS_KEY });
    const result = await loadAppSettings();
    if (result.dataset === next.dataset && result.eventDataset === next.eventDataset) {
      hasSavedSource.set(true);
      eventDatasetStore.set(next.eventDataset);
      setCurrentDataset(next.dataset);
      return;
    }
  } catch { /* A lost response can follow a successful write. */ }
  throw Error('Could not confirm the update to ' + SETTINGS_KEY + '. Reload Configuration and check both datasets before trying again.');
}

/**
 * Push loaded settings into the module-level stores the app reads.
 * Called by DatasetProvider once the KV read resolves.
 *
 * Each flag is applied only when the stored value says so, so a missing
 * field keeps that flag's own default: the stream filter turns off only
 * on an explicit `false`, low-volume mode turns on only on an explicit
 * `true`, and the metrics flags take any stored
 * boolean.
 */
export function applyAppSettings(settings: AppSettings | null): void {
  optionsStore.set(scheduleOptions(settings));
  if (!settings || typeof settings !== 'object') return;
  eventDatasetStore.set(eventDatasetSetting(settings.eventDataset));
  const ds = settings.dataset;
  if (ds && typeof ds === 'string' && ds.trim()) {
    setCurrentDataset(ds.trim());
  }
  if (settings.filterLongPollTraces === false) {
    setStreamFilterEnabled(false);
  }
  if (settings.searchCadence && typeof settings.searchCadence === 'string') {
    setSearchCadence(settings.searchCadence);
  }
  if (settings.lowVolumeMode === true) {
    setLowVolumeMode(true);
  }
  if (typeof settings.metricsRead === 'boolean') {
    setMetricsRead(settings.metricsRead);
  }
  if (typeof settings.metricsEmit === 'boolean') {
    setMetricsEmit(settings.metricsEmit);
  }
  areInvestigations.set(settings.areInvestigations === true);
}

/**
 * `<DatasetProvider loadDataset>`: ONE read of `settings/app` that applies
 * every saved flag and hands the dataset back to the framework provider,
 * which sets it and records a failure for `useDatasetLoadError()` (a
 * rejection here leaves every default in place and is reported through
 * the provider's `onError`, or logged). Reading the key a second time for
 * the flags would race two loads of the same object.
 */
export async function loadDatasetAndApplySettings(context?: { signal: AbortSignal }): Promise<string | undefined> {
  if (activeId) {
    const signal = context?.signal ?? AbortSignal.timeout(15_000);
    const row = await monitoringSource(signal);
    await verifySource(row, signal);
    signal.throwIfAborted();
    bindRegisteredSource(row.dataset, monitoringSource);
  }
  const settings = await loadAppSettings({ signal: context?.signal });
  context?.signal.throwIfAborted();
  applyAppSettings(settings);
  hasSavedSource.set(!!(settings.dataset || settings.eventDataset));
  settingsReady.set(true);
  return typeof settings.dataset === 'string' ? settings.dataset : undefined;
}
