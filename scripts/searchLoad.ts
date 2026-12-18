import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { planOnly } from '../src/api/provisioner.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { readSettings } from './readSettings.js';
import { searchLoadReport } from './searchLoadReport.js';

async function main() {
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  configureProvisioning(await readSettings(credentials));
  const { plan, actions, backend } = await planOnly(http);
  if (actions.some(a => a.kind !== 'noop')) throw Error('Plan drift');
  const report = searchLoadReport(plan, await recentScheduledJobs(http));
  console.log(JSON.stringify({ observedAt: new Date().toISOString(), backend, ...report }, null, 2));
}

main().catch(() => {
  console.error('Cannot verify scheduled load. Check credentials, Search History access and npm run provision -- --dry.');
  process.exitCode = 1;
});
