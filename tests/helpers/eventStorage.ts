import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { readSettings } from '../../scripts/readSettings';
import { configureProvisioning } from '../../src/api/provisioningSettings';
import { getEventDataset } from '../../src/api/eventDataset';

export async function loadEventStorage() {
  configureProvisioning(await readSettings(criblCredentialsFromEnv()));
  return getEventDataset();
}
