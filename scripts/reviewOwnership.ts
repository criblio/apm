import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { reviewOwnership } from '../src/api/searchOwnership.js';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--details')) {
  console.error('Usage: npm run provision:ownership [-- --details]');
  process.exit(1);
}
const { CRIBL_BASE_URL: baseUrl, CRIBL_CLIENT_ID: clientId, CRIBL_CLIENT_SECRET: clientSecret } = process.env;
if (!baseUrl || !clientId || !clientSecret) {
  console.error('Set CRIBL_BASE_URL, CRIBL_CLIENT_ID and CRIBL_CLIENT_SECRET to review ownership.');
  process.exit(1);
}
try {
  const http = await createNodeHttpClient({ baseUrl, clientId, clientSecret });
  const { visible, counts, searches } = await reviewOwnership(http);
  console.log(JSON.stringify({ visible, counts, searches: args.length ? searches : undefined }, null, 2));
} catch {
  console.error('Ownership review failed. Check backend deployment, inventory completeness and CLI read permissions.');
  process.exitCode = 1;
}
