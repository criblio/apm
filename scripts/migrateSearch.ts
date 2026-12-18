import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { reviewHandoff, handoff } from '../src/api/searchHandoff';
import { reviewOwnership } from '../src/api/searchOwnership';
import { readSettings } from './readSettings';
import { configureProvisioning } from '../src/api/provisioningSettings';
import { operatorIds } from '../src/api/handoffPlan';
import { sources } from '../src/api/decisionInputs';
import { prepareRecovery } from './recoverIncidents';

const [action, id, ...rest] = process.argv.slice(2);
const recover = id === sources.members;
if (!['--review', ...(recover ? ['--prove-recovery', '--recover-and-restore'] : ['--delete-and-recreate'])].includes(action)
    || !operatorIds.includes(id) || rest.length) {
  console.error('Specify --review or --delete-and-recreate and an exact ID. Incident state requires --prove-recovery or --recover-and-restore.');
  process.exit(1);
}
try {
  configureProvisioning(await readSettings(criblCredentialsFromEnv()));
  const http = await createNodeHttpClient(criblCredentialsFromEnv());
  const options = { http, endpoint: '/a/apm/endpoints/searchHandoff' as const };
  const before = await reviewHandoff(options, id);
  const inventory = await reviewOwnership(http);
  const prior = inventory.searches.find(s => s.id === id)?.owner;
  if (prior !== (before.state === 'owned' ? 'currentInstallation' : 'creatorOnly')) {
    throw Error('Independent ownership check failed.');
  }
  console.log({ id, state: before.state, visible: inventory.visible, ownership: inventory.counts });
  const proof = recover && before.state === 'legacy' && action !== '--review'
    ? await prepareRecovery(http, before.installationId, before.creator!) : undefined;
  if (['--delete-and-recreate', '--recover-and-restore'].includes(action) && before.state === 'legacy') {
    await handoff(options, before, proof);
    const after = await reviewOwnership(http);
    if (after.searches.find(s => s.id === id)?.owner !== 'currentInstallation') throw Error('Verification failed.');
    console.log({ id, state: 'verified', ownership: after.counts });
  }
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  console.error('Migration stopped. Inspect the exact ID before any further action.',
    message.match(/^(GET|POST|DELETE) [^? ]+(?:\?[^ ]+)? failed \(\d+\)/)?.[0] ??
    (/^[A-Za-z ,.-]{1,96}(?:criblapm__[a-z_]+)?$/.test(message) ? message : 'Inspect Search and backend permissions.'));
  process.exitCode = 1;
}
