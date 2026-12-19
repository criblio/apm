import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { planOnly } from '../src/api/provisioner.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { readSettings } from './readSettings.js';
import { setTimeout as wait } from 'node:timers/promises';
import { observer } from './searchObservation.js';
import { searchLoadReport } from './searchLoadReport.js';

async function main() {
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  configureProvisioning(await readSettings(credentials));
  const { plan, actions, backend } = await planOnly(http);
  if (actions.some(a => a.kind !== 'noop')) throw Error('Plan drift');
  const args = process.argv.slice(2);
  if (args.length) {
    const minutes = Number(args[1]);
    if (args.length !== 2 || args[0] !== '--observe-minutes' || !Number.isInteger(minutes) ||
        minutes < 1 || minutes > 1440) throw Error('Use --observe-minutes 1..1440');
    const start = Date.now(), end = start + minutes * 60000;
    const observation = observer(plan, start, end);
    let missed = 0;
    // Wait one extra minute at the end to observe late completions.
    do {
      await wait(Math.min(180000, Math.max(0, end + 60000 - Date.now())));
      try {
        await observation.sample(await createNodeHttpClient(credentials));
      } catch { missed++; }
      console.log(JSON.stringify({ observedAt: new Date().toISOString(), backend, missed, ...observation.report() }));
    } while (Date.now() < end + 60000);
    if (!observation.report().samples) throw Error('No usable samples');
    return;
  }
  const report = searchLoadReport(plan, await recentScheduledJobs(http));
  console.log(JSON.stringify({ observedAt: new Date().toISOString(), backend, ...report }, null, 2));
}

main().catch(() => {
  console.error('Cannot verify scheduled load. Check credentials, Search History access and npm run provision -- --dry.');
  process.exitCode = 1;
});
