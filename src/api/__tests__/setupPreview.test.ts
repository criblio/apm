import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCurrentDataset, setCurrentDataset } from '@criblio/app-utils/backend-state';
import { runQuery } from '../cribl';
import { previewSource, previewTrace, previewError } from '../setupPreview';
import { traceWindow } from '../../utils/spans';
import { listCachedHomePanels } from '../panelCache';

vi.mock('../cribl', () => ({ runQuery: vi.fn() }));
const run = vi.mocked(runQuery);
const signal = new AbortController().signal;
const row = {
  _time: 1790000000.1, kind: 2, name: 'purchase', service_name: 'shop', trace_id: 'a'.repeat(32),
  span_id: 'b'.repeat(16), start_time_unix_nano: '1790000000000000000', end_time_unix_nano: '1790000000004000000',
};
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(1790000012000); });
afterEach(() => { vi.restoreAllMocks(); run.mockReset(); setCurrentDataset('otel'); });

it('prefers an inbound application request across unknown services and enum representations', async () => {
  setCurrentDataset('active');
  run.mockResolvedValueOnce([
    { ...row, name: 'GET /metrics' }, { ...row, kind: 3 }, { ...row, service_name: 'queue', kind: 'SPAN_KIND_CONSUMER' },
  ]).mockResolvedValueOnce([{ ...row, service_name: 'queue' }, { ...row, kind: 'internal', span_id: 'c'.repeat(16), parent_span_id: row.span_id }]);
  const result = await previewSource('draft', 15, signal);
  expect(result).toMatchObject({ requests: 2, services: 2, valid: 3, issues: [], focus: { service: 'queue' } });
  const [query, start, end] = run.mock.calls[0];
  expect(query).toContain('dataset="draft"');
  expect(query).not.toMatch(/_raw|export|\| send|resource_attributes/);
  expect(Number(end) - Number(start)).toBe(900);
  const path = await previewTrace('draft', result.focus, signal);
  expect(path?.trace.spans).toHaveLength(2);
  expect(run.mock.calls[1].slice(1, 5)).toEqual(['1789999910', '1790000090', 100, signal]);
  expect(getCurrentDataset()).toBe('active');
  expect(traceWindow('1234')).toBeUndefined();
  expect(traceWindow('1790000000|')).toBeUndefined();
});

it('keeps identical service names in different OTel namespaces separate and verifies the trace scope', async () => {
  const first = { ...row, scope_ns: 'retail' };
  const second = { ...row, scope_ns: 'trade' };
  run.mockResolvedValueOnce([first, second, first]).mockResolvedValueOnce([second]).mockResolvedValueOnce([first]);
  const result = await previewSource('draft', 15, signal);
  expect(result.examples.map(s => s.namespace)).toEqual(['retail', 'trade']);
  expect(result.services).toBe(2);
  expect(await previewTrace('draft', result.focus, signal)).toBeUndefined();
  const path = await previewTrace('draft', result.focus, signal);
  expect(Object.values(path!.trace.processes)[0].serviceName).toBe('retail / shop');
  for (const [query] of run.mock.calls) expect(query).toContain("resource.attributes['service.namespace']");
});

it('distinguishes no activity from events without span fields', async () => {
  run.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ _time: row._time }]);
  expect(await previewSource('lake', 60, signal)).toMatchObject({ total: 0, issues: [] });
  expect(await previewSource('lake', 60, signal)).toMatchObject({ total: 0, issues: ['start_time_unix_nano and end_time_unix_nano'] });
  expect(run.mock.calls[0].slice(1, 3)).toEqual(run.mock.calls[1].slice(1, 3));
  expect(run.mock.calls[1][0]).toBe('dataset="lake" | project _time | limit 1');
});

it('rejects invalid identities, parent edges and mismatched time units without requiring a session or a root parent', async () => {
  run.mockResolvedValueOnce([{ ...row, service_name: '' }, { ...row, parent_span_id: row.span_id },
    { ...row, _time: 1790000100 }, { ...row, trace_id: '0'.repeat(32) }, { ...row, span_id: 'malformed' },
    { ...row, kind: 'opaque' }, { ...row, start_time_unix_nano: 1790000000000 },
    { ...row, end_time_unix_nano: 1789999990000000000 }, { ...row, kind: 'client' }]);
  const sample = await previewSource('a', 15, signal);
  expect(sample.valid).toBe(1);
  expect(sample.requests).toBe(0);
  expect(sample.issues).toHaveLength(7);
  run.mockResolvedValueOnce([{ ...row, trace_id: 'd'.repeat(32) }]);
  expect(await previewTrace('a', sample.focus, signal)).toBeUndefined();
  await expect(previewTrace('a', { ...sample.focus, trace: 'x" | send' }, signal)).rejects.toThrow();
  await expect(previewSource('a" | send', 15, signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(2);
});

it('reports denied actions without exposing raw errors or mistaking a failed job for an empty dataset', async () => {
  const denied = new Error('Search job creation failed', { cause: Error('POST /jobs failed (403): sensitive') });
  run.mockRejectedValueOnce(denied);
  await expect(previewSource('a', 15, signal)).rejects.toBe(denied);
  expect(run).toHaveBeenCalledTimes(1);
  expect(previewError(denied)).toContain('submit');
  expect(previewError(denied)).not.toContain('sensitive');
  expect(previewError(Error('GET /jobs failed (403)'))).toContain('read');
});

it('fetches only the two Services partitions and leaves missing panels available for fallback', async () => {
  run.mockResolvedValueOnce([]);
  expect(await listCachedHomePanels()).toEqual({ slowClasses: null, errorClasses: null, lastUpdatedMs: null });
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][0].match(/criblapm__\w+/g)).toEqual(['criblapm__home_slow_traces', 'criblapm__home_error_spans']);
});
