import { createStore, getCurrentDataset } from '@criblio/app-utils/backend-state';
import { kqlDatasetId } from './kqlSafety.js';

export const DEFAULT_EVENT_DATASET = 'apm_events';

// A start-over gets a new log dataset. Its suffix also separates derived
// metrics and lookups in shared Search storage. The event ID already travels
// with the installed backend policy, including when no browser is open.
export function newEventDataset() {
  return DEFAULT_EVENT_DATASET + '_r' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
}

export function derivedSuffix() {
  return /^apm_events(_r[a-f0-9]{16})$/.exec(eventDatasetStore.get() ?? '')?.[1] ?? '';
}

export function derivedName(name: string) {
  return name + derivedSuffix();
}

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
