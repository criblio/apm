import { createStore, getCurrentDataset } from '@criblio/app-utils/backend-state';
import { kqlDatasetId } from './kqlSafety.js';

export const DEFAULT_EVENT_DATASET = 'apm_events';

// Absence means a pre-split installation. Preserve its exact queries until
// an operator provisions dedicated storage. Never mask an invalid binding.
export const eventDatasetStore = createStore<string | undefined>(undefined);

export function eventDatasetSetting(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || /^metrics(?:_|$)/i.test(value.trim())) {
    throw Error('APM events require a log dataset.');
  }
  return kqlDatasetId(value);
}

export function getEventDataset(): string {
  return eventDatasetStore.get() ?? kqlDatasetId(getCurrentDataset());
}
