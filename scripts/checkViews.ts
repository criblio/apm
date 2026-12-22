import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { createNodeHttpClient } from '@criblio/app-utils/provisioner';
import { viewId } from '../src/api/viewCoverage.js';
import { kqlDatasetId } from '../src/api/kqlSafety.js';
import { DEFAULT_EVENT_DATASET } from '../src/api/eventDataset.js';
import { checkViews, timedReader } from './viewComparison.js';

async function main() {
  const [direct, candidate, ...extra] = process.argv.slice(2);
  if (!direct || kqlDatasetId(direct) !== direct || !candidate || extra.length ||
      (candidate !== '--baseline' && (!viewId(candidate) || kqlDatasetId(candidate) !== candidate))) {
    throw Error('Invalid arguments.');
  }
  const view = candidate === '--baseline' ? undefined : candidate;
  const http = await createNodeHttpClient(criblCredentialsFromEnv());
  for (const [collection, id] of [['datasets', direct], ['dataset/views', view]] as const) {
    if (!id) continue;
    const result = await http.get('/m/default_search/search/' + collection + '/' + encodeURIComponent(id)) as
      { items?: { id: string; engineDeleted?: boolean; managedBy?: string }[] };
    if (result.items?.length !== 1 || result.items[0].id !== id ||
        result.items[0].engineDeleted || result.items[0].managedBy === 'lhe_metrics') throw Error('Source unavailable.');
  }
  const end = Math.floor(Date.now() / 60_000) * 60 - 600;
  const range = { start: end - 120, end };
  console.log(JSON.stringify({ range, paired: !!view }));
  const result = await checkViews(timedReader(http), direct, view, DEFAULT_EVENT_DATASET, range,
    line => console.log(JSON.stringify(line)));
  console.log(JSON.stringify(result));
  if (result.failures || (view && !result.metricFixture)) process.exitCode = 1;
}

main().catch(() => {
  console.error('Comparison incomplete. Check source access, stable two-minute OTel coverage and Search history.');
  process.exitCode = 1;
});
