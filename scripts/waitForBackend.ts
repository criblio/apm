import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { setTimeout as sleep } from 'node:timers/promises';

const http = await createNodeHttpClient({
  baseUrl: process.env.CRIBL_BASE_URL!,
  clientId: process.env.CRIBL_CLIENT_ID!,
  clientSecret: process.env.CRIBL_CLIENT_SECRET!,
});

// Upload is asynchronous. The live UI check separately verifies the serving
// app version because the deployment identifier is opaque.
for (let attempt = 0; attempt < 36; attempt++) {
  const response = await http.get('/apps/apm/backend/status').catch((error: unknown) => {
    if (error instanceof Error && /\((404|429|502|503|504)\)/.test(error.message)) return null;
    throw new Error('Cannot read APM backend deployment status. Check validation permissions.');
  }) as { items?: Array<{ state: string }> } | null;
  const state = response?.items?.[0]?.state;
  if (state === 'succeeded') {
    console.log('APM backend deployed');
    break;
  }
  if (state === 'failed') throw new Error('APM backend deployment failed. Check Apps inventory.');
  if (attempt === 35) throw new Error('APM backend was not ready within three minutes.');
  await sleep(5000);
}
