import { beforeAll, expect, it, vi } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { getServiceMetricsBatch, listMetrics } from '../search';
import { listMetricMetadata, queryRange } from '../metrics';
import { listCachedMetricCatalog } from '../panelCache';
import { runQuery } from '../cribl';

vi.mock('../metrics', () => ({ listMetricMetadata: vi.fn(), queryRange: vi.fn() }));
vi.mock('../panelCache', () => ({ listCachedMetricCatalog: vi.fn() }));
vi.mock('../cribl', () => ({ runQuery: vi.fn() }));

beforeAll(() => setCurrentDataset('arbitrary'));

it('retains both metric namespaces and refreshes after an in-place rollout', async () => {
  const metadata = (name: string) => ({ name, type: 'gauge', help: '', unit: '' });
  vi.mocked(listMetricMetadata).mockResolvedValueOnce([metadata('new_cart_latency_seconds')])
    .mockResolvedValueOnce([metadata('next_cart_latency_seconds')]);
  vi.mocked(listCachedMetricCatalog).mockResolvedValue([{ name: 'old.cart.latency' }]);
  expect((await listMetrics()).map(m => m.name)).toEqual(['old.cart.latency', 'new_cart_latency_seconds']);
  expect((await listMetrics()).map(m => m.name)).toEqual(['old.cart.latency', 'next_cart_latency_seconds']);
});

it('selects actual service samples instead of accepting every metric in the workspace', async () => {
  vi.mocked(listMetricMetadata).mockResolvedValue(['jvm_thread_count', 'process_runtime_cpython_thread_count']
    .map(name => ({ name, type: 'gauge', help: '', unit: '' })));
  vi.mocked(queryRange).mockImplementation(async query => query.includes('jvm_thread_count')
    ? [{ labels: {}, points: [{ t: 10, v: 4 }] }] : []);
  vi.mocked(runQuery).mockResolvedValue([{ bucket: 10, _metric: 'process.memory.usage', _value: 3 }]);
  const data = await getServiceMetricsBatch('new-service', [
    'jvm_thread_count', 'process_runtime_cpython_thread_count', 'process.memory.usage',
  ], 60);
  expect([...data.keys()].sort()).toEqual(['jvm_thread_count', 'process.memory.usage']);
  expect(queryRange).toHaveBeenCalledTimes(2);
});
