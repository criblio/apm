import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { version } from '../package.json';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { readSettings } from './readSettings.js';
import { LatencyError, migrateLatency } from './latencyMigration.js';

async function main() {
  const [mode = '--group', flag, ...extra] = process.argv.slice(2);
  if (!['--group', '--restore'].includes(mode) || (flag !== undefined && flag !== '--apply') || extra.length) {
    throw new LatencyError('Specify --group or --restore and optionally --apply.');
  }
  const credentials = criblCredentialsFromEnv();
  const http = await createNodeHttpClient(credentials);
  configureProvisioning(await readSettings(credentials));
  const apply = flag === '--apply';
  if (apply) {
    const app = await http.get('/apps/apm') as { items: { version: string }[] };
    if (app.items?.length !== 1 || app.items[0].version !== version) throw new LatencyError('Deploy the matching APM version first.');
  }
  const changes = await migrateLatency(http, mode === '--restore', apply);
  for (const { next } of changes) {
    console.log(apply ? 'Verified' : 'Planned', next.id, next.schedule.enabled ? next.name : 'disable schedule');
  }
  if (!changes.length) console.log('Latency schedules already match.');
}
main().catch(error => {
  console.error('Migration stopped. Review the preview before any retry.',
    error instanceof LatencyError ? error.message : 'Check saved searches, bindings and job access.');
  process.exitCode = 1;
});
