/**
 * Opt in to the sensitive error-change rule in errorBaseline.ts.
 * Lower counts still require a real baseline and a material increase.
 *
 * A framework `createStore` (module-level value plus subscribe):
 * read at provision time by scripts/provision.ts and at page boot
 * by DatasetProvider, set via the SettingsPage toggle,
 * subscribed by any UI surface that should re-render when the
 * value changes (currently none — alert thresholds are baked into
 * scheduled searches at provision time, so toggling requires a
 * re-provision to take effect).
 */

import { createStore } from '@criblio/app-utils/backend-state';

/** OFF by default; users in low-traffic environments opt in via Settings. */
export const lowVolumeModeStore = createStore(false);

export const getLowVolumeMode = lowVolumeModeStore.get;
export const setLowVolumeMode = lowVolumeModeStore.set;
export const subscribeLowVolumeMode = lowVolumeModeStore.subscribe;
