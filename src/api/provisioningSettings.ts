import { optionsStore, scheduleOptions } from './scheduleOptions.js';
import { eventDatasetSetting, eventDatasetStore } from './eventDataset.js';
import { DEFAULT_CADENCE, setSearchCadence } from '@criblio/app-utils/cadence';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { setLowVolumeMode } from './lowVolumeMode.js';
import { setMetricsEmit } from './metricsEmit.js';

// Reset every input on each invocation. Backend workers may be reused.
export function configureProvisioning(settings: Record<string, unknown>) {
  const dataset = typeof settings.dataset === 'string' ? settings.dataset.trim() : '';
  optionsStore.set(scheduleOptions(settings));
  eventDatasetStore.set(eventDatasetSetting(settings.eventDataset));
  setCurrentDataset(dataset || 'otel');
  setSearchCadence(typeof settings.searchCadence === 'string' ? settings.searchCadence : DEFAULT_CADENCE);
  setLowVolumeMode(settings.lowVolumeMode === true);
  setMetricsEmit(settings.metricsEmit !== false);
}
