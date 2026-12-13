import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { reviewOwnership } from '../src/api/searchOwnership.js';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--details')) {
  console.error('Usage: npm run provision:ownership [-- --details]');
  process.exit(1);
}
try {
  const http = await createNodeHttpClient(criblCredentialsFromEnv());
  const { visible, counts, searches } = await reviewOwnership(http);
  console.log(JSON.stringify({ visible, counts, searches: args.length ? searches : undefined }, null, 2));
} catch {
  console.error('Ownership review failed. Check backend deployment, inventory completeness and CLI read permissions.');
  process.exitCode = 1;
}
