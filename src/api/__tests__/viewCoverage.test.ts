import { describe, expect, it, vi } from 'vitest';
import { coverage, coverageQuery, measureView, viewId, type ViewWindow } from '../viewCoverage';
import { checkViews, compareResults, type Read } from '../../../scripts/viewComparison';
import { viewQueries } from '../../../scripts/viewQueries';

const range = { start: 1700000000, end: 1700000120 };
const sample = { service: 'checkout', trace: '1'.repeat(32), span: '2'.repeat(16), metric: 'custom.latency' };
const timing = { ms: 201, bytes: 3000 };
const counts = ({ start, end }: ViewWindow) => ({
  events: end - start, timed: end - start, spans: end - start, connected: end - start - 1,
  first_seen: start, last_seen: end - 1, recent: (end - start) / 2,
});

describe('Dataset View coverage', () => {
  it('keeps the view as the only input and rejects reserved IDs and malformed windows', () => {
    expect(viewId('orders')).toBe(true);
    expect(viewId('orders_view')).toBe(false);
    expect(viewId('orders-1')).toBe(false);
    expect(() => coverageQuery('orders" | send', range.start)).toThrow();
    expect(() => coverageQuery('orders', NaN)).toThrow();
    expect(coverageQuery('orders', range.start)).toMatch(/^dataset="orders"/);
    expect(coverageQuery('orders', range.start)).not.toMatch(/\b_raw\b|\$vt_|\|\s*(export|send|lookup|join)/);
  });

  it('distinguishes empty, invalid, clipped and changing results', async () => {
    const good = counts(range);
    expect(coverage([], range).state).toBe('empty');
    expect(() => coverage([{ ...good, events: null }], range)).toThrow();
    expect(() => coverage([{ ...good, connected: 200 }], range)).toThrow();
    expect(coverage([{ ...good, timed: 80, last_seen: null }], range).state).toBe('time');
    expect(coverage([{ ...good, last_seen: range.end }], range).state).toBe('time');
    const partial = await measureView('orders', range, async (_, w) => [{ ...counts(w), recent: w.end - w.start }]);
    expect(partial.state).toBe('partial');
    const changed = await measureView('orders', range, async (_, w) => [{ ...counts(w), recent: 13 }]);
    expect(changed.state).toBe('changed');
    const denied = vi.fn().mockRejectedValue(Error('403'));
    await expect(measureView('orders', range, denied)).rejects.toThrow('403');
    expect(denied).toHaveBeenCalledTimes(1);
  });
});

describe('direct and view fixture comparisons', () => {
  it('pairs every telemetry schedule and exercise with an identical reader and no writers', () => {
    const a = viewQueries('lake-v2', 'apm_events', sample);
    const b = viewQueries('projected', 'apm_events', sample);
    expect(a.independent).toEqual(['decision_inputs', 'alert_history', 'incident_grouper', 'incidents_state',
      'incidents_export', 'attr_catalog_export', 'noise_budget'].map(id => 'criblapm__' + id));
    expect(a.probes.filter(p => p.name.startsWith('criblapm__'))).toHaveLength(24);
    expect(a.probes).toHaveLength(68);
    expect(new Set(a.probes.map(p => p.name)).size).toBe(a.probes.length);
    for (const [index, left] of a.probes.entries()) {
      const right = b.probes[index];
      expect(left.name).toEqual(right.name);
      if (right.query.includes('mv-expand quantile')) expect(right.comparison).toBe('rows');
      expect(left.query.replaceAll('dataset="lake-v2"', 'dataset="projected"')).toEqual(right.query);
      expect(right.query).not.toMatch(/\b_raw\b|\|\s*(?:export|send|externaldata)\b|lake-v2/);
      expect(right.query).toMatch(/\| limit (?:1|1001)$/);
    }
    expect(() => viewQueries('bad"|send', 'events', sample)).toThrow();
    expect(() => viewQueries('events', 'events', sample)).toThrow();
  });

  it('rejects incomplete or mismatched evidence and preserves ties and duplicate counts', () => {
    const a = { svc: 'one', requests: 5 };
    expect(compareResults([a], [{ requests: 5, svc: 'one' }], 'rows')).toBe('equal');
    expect(compareResults([a, a], [a], 'rows')).toBe('different');
    expect(compareResults([a], [{ ...a, requests: 6 }], 'rows')).toBe('different');
    expect(compareResults([{ matches: 0 }], [{ matches: 0 }], 'count')).toBe('empty');
    expect(compareResults([{ matches: 3 }], [{ matches: '3' }], 'sample')).toBe('sample');
    expect(() => compareResults(Array(1001).fill(a), [a], 'rows')).toThrow();
    expect(() => compareResults([{}], [{}], 'count')).toThrow();
  });

  const read: Read = async (q, w) => {
    const rows = q.endsWith('| summarize matches=count() | limit 1') ? [{ matches: 1 }]
      : q.includes('connected=countif(linked)') ? [counts(w)]
      : q.includes('scope_ns=') && !q.endsWith('| limit 1001') ? [{
        service_name: sample.service, trace_id: sample.trace, span_id: sample.span,
      }] : q.endsWith('| limit 20') ? [{ [sample.metric]: 2 }]
        : q.endsWith('| limit 1001') ? [{ requests: 3 }] : [{ matches: 1 }];
    return { rows, timing };
  };

  it('uses a shared closed interval, alternates sides serially and reports no sampled data', async () => {
    let running = false;
    const calls: string[] = [], lines: unknown[] = [];
    const result = await checkViews(async (q, w) => {
      expect(running).toBe(false);
      running = true;
      const result = await read(q, w);
      if (calls.length >= 6) expect(w).toEqual(range);
      calls.push(q.includes('dataset="projected"') ? 'view' : 'direct');
      running = false;
      return result;
    }, 'source', 'projected', 'apm_events', range, line => lines.push(line));
    expect(calls.slice(6, 10)).toEqual(['direct', 'view', 'view', 'direct']);
    expect(result).toMatchObject({ failures: 0, metricFixture: true, baselineOnly: false });
    expect(lines).toHaveLength(68);
    expect(JSON.stringify(lines)).not.toContain(sample.service);
    expect(JSON.stringify(lines)).not.toContain(sample.trace);
  });

  it('stops before any generated searches when the view drops fields', async () => {
    const report = vi.fn();
    await expect(checkViews(async (q, w) => q.startsWith('dataset="projected"')
      ? { rows: [{ ...counts(w), connected: 0 }], timing } : read(q, w),
    'source', 'projected', 'apm_events', range, report)).rejects.toThrow(/coverage/);
    expect(report).not.toHaveBeenCalled();
  });
});
