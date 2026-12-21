/**
 * APM's metrics backfill: the framework's runMetricsBackfill driven by
 * APM's emitter registry, window planner and coverage probe. The generic
 * algorithm (gap from coverage, newest→oldest, split-on-drop) is tested in
 * the framework; these tests pin what APM supplies and the framework
 * behaviours APM adopted deliberately when it dropped its own copy:
 *   - a dropping window is split NEWER half first (APM ran older first);
 *   - a window that drops EVERY event stops that emitter as `failed`
 *     instead of splitting to the one-minute floor;
 *   - an export that returns no stats row is counted (`unreportedExports`)
 *     instead of silently reading as 0 out / 0 dropped.
 */
import { describe, it, expect } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import {
  createMetricsCoverageProbe,
  DEFAULT_BACKFILL_WINDOW_SECONDS,
  windowTilingError,
  type ExportStats,
} from '@criblio/app-utils/metrics-backfill';
import type { MetricsTransport } from '@criblio/app-utils/metrics';
import {
  emitterFamilyLabel,
  makeApmPlanWindows,
  makeApmRunExport,
  runMetricsBackfill,
  spanCountBins,
  type ApmBackfillDeps,
  type BackfillEmitter,
  type SpanCountBin,
} from '../metricsBackfill';
import { getMetricEmitters } from '../provisionedSearches';

setCurrentDataset('otel');

const noHttp = { get: async () => ({}), post: async () => ({}) };
const clean = (eventsOut = 5): ExportStats => ({ eventsOut, eventsDropped: 0, dropReasons: {}, reported: true });

function fakeDeps(
  over: Partial<ApmBackfillDeps> & { bins?: SpanCountBin[] } = {},
): ApmBackfillDeps & { exports: Array<{ e: number; l: number }> } {
  const exports: Array<{ e: number; l: number }> = [];
  const bins = over.bins ?? [{ tSec: 0, count: 10 }, { tSec: 300, count: 10 }];
  return {
    exports,
    runExport: async (_q, e, l) => {
      exports.push({ e, l });
      return clean();
    },
    earliestCoveredSec: async () => null, // uncovered by default
    planWindows: makeApmPlanWindows(noHttp, async () => bins),
    log: () => {},
    ...over,
  };
}

const hist = (id: string, sampleRate = 1): BackfillEmitter => ({
  id, metricName: id, kind: 'histogram', query: `q:${id}`, sampleRate,
});
const counter = (id: string): BackfillEmitter => ({ id, metricName: id, kind: 'counter', query: `q:${id}` });

it('uses seconds for Search job bounds and milliseconds for coverage, over the same gap', async () => {
  const requests: unknown[] = [];
  const http = {
    post: async (path: string, body: unknown) => {
      expect(path).toBe('/m/default_search/search/jobs');
      requests.push(body);
      return { items: [{ id: 'job', status: 'completed' }] };
    },
    get: async () => requests.length === 1 ? [{ t: 1797569400, n: 25 }] : [clean(25)],
  };
  const res = await runMetricsBackfill([hist('example')], {
    earliestCoveredSec: async (_, start, end) => {
      expect([start, end]).toEqual([1797569400000, 1797569700000]);
      return null;
    },
    planWindows: makeApmPlanWindows(http),
    runExport: makeApmRunExport(http),
  }, { horizonSec: 300, nowSec: 1797569700 });
  const bounds = { earliest: '1797569400', latest: '1797569700' };
  expect(requests).toEqual([
    { ...bounds, query: expect.stringContaining('dataset="otel"') },
    { ...bounds, query: 'q:example' },
  ]);
  expect(res.emitters[0]).toMatchObject({ eventsOut: 25, unreportedExports: 0 });
});

it('prefers completed export totals over progress rows and rejects unverifiable totals', async () => {
  const complete = { status: 'Exporting complete', totalEventsOut: 31, totalEventsDropped: 2 };
  const run = (...rows: Record<string, unknown>[]) => makeApmRunExport({
    post: async () => ({ items: [{ id: 'job', status: 'completed' }] }),
    get: async () => rows,
  })('query', 0, 60_000);
  await expect(run({ eventsOut: 1 }, complete)).resolves.toMatchObject({ eventsOut: 31, eventsDropped: 2, reported: true });
  await expect(run({ ...complete, totalEventsDropped: -1 })).rejects.toThrow('Missing export statistics');
  await expect(run({ eventsOut: 1 }, { status: complete.status })).resolves.toMatchObject({ reported: false });
  await expect(run(complete, complete)).resolves.toMatchObject({ reported: false });
});

describe('makeApmPlanWindows', () => {
  it('plans counters/gauges as contiguous fixed 6h windows over the gap', async () => {
    const plan = makeApmPlanWindows(noHttp, async () => { throw new Error('counters never count spans'); });
    const w = await plan(counter('c'), { earliestSec: 0, latestSec: DEFAULT_BACKFILL_WINDOW_SECONDS * 2 + 60 });
    expect(w).toEqual([
      { earliestSec: 0, latestSec: DEFAULT_BACKFILL_WINDOW_SECONDS },
      { earliestSec: DEFAULT_BACKFILL_WINDOW_SECONDS, latestSec: DEFAULT_BACKFILL_WINDOW_SECONDS * 2 },
      { earliestSec: DEFAULT_BACKFILL_WINDOW_SECONDS * 2, latestSec: DEFAULT_BACKFILL_WINDOW_SECONDS * 2 + 60 },
    ]);
  });

  it('sizes histogram windows from span counts in the gap, scaled by sampleRate', async () => {
    const counts: Array<[number, number]> = [];
    const plan = makeApmPlanWindows(noHttp, async (e, l) => {
      counts.push([e, l]);
      return [
        { tSec: 0, count: 30_000 }, { tSec: 300, count: 30_000 },
        { tSec: 600, count: 30_000 }, { tSec: 900, count: 30_000 }, // outside the gap
      ];
    });
    // Unsampled: 40k cap → one 5-minute bin per window.
    expect(await plan(hist('h'), { earliestSec: 0, latestSec: 900 })).toEqual([
      { earliestSec: 0, latestSec: 300 }, { earliestSec: 300, latestSec: 600 }, { earliestSec: 600, latestSec: 900 },
    ]);
    // 0.25 sample rate: a window may hold 160k raw spans → one window.
    expect(await plan(hist('h', 0.25), { earliestSec: 0, latestSec: 900 })).toEqual([
      { earliestSec: 0, latestSec: 900 },
    ]);
    expect(counts[0]).toEqual([0, 900_000]); // the count pass covers only the gap
  });

  it('clamps histogram windows to a gap that is not bin-aligned', async () => {
    // 5-minute count bins, minute-aligned gap [60, 420): never emit outside
    // it — past the top is already-covered data the store would double.
    const plan = makeApmPlanWindows(noHttp, async () => [
      { tSec: 0, count: 30_000 }, { tSec: 300, count: 30_000 },
    ]);
    expect(await plan(hist('h'), { earliestSec: 60, latestSec: 420 })).toEqual([
      { earliestSec: 60, latestSec: 300 }, { earliestSec: 300, latestSec: 420 },
    ]);
  });

  it('tiles the gap exactly — bridging a bin with no spans, and one window when there are none', async () => {
    // runMetricsBackfill (0.12.4) fails an emitter whose windows leave a
    // hole, overlap, or stray outside the gap. The bin at 300 is missing
    // (no spans): the window above it starts where the one below ended,
    // instead of leaving a hole.
    const sparse = makeApmPlanWindows(noHttp, async () => [
      { tSec: 0, count: 30_000 }, { tSec: 600, count: 30_000 },
    ]);
    const gap = { earliestSec: 60, latestSec: 840 };
    const w = await sparse(hist('h'), gap);
    expect(w).toEqual([{ earliestSec: 60, latestSec: 300 }, { earliestSec: 300, latestSec: 840 }]);
    expect(windowTilingError(w, gap)).toBeNull();

    const empty = makeApmPlanWindows(noHttp, async () => []);
    expect(await empty(hist('h'), gap)).toEqual([gap]);
  });

  it('every planner output tiles its gap', async () => {
    const gaps = [
      { earliestSec: 0, latestSec: 900 },
      { earliestSec: 60, latestSec: 420 },
      { earliestSec: 120, latestSec: DEFAULT_BACKFILL_WINDOW_SECONDS * 3 + 7 * 60 },
    ];
    const plan = makeApmPlanWindows(noHttp, async (e, l) => {
      const bins: SpanCountBin[] = [];
      for (let t = Math.floor(e / 300_000) * 300; t * 1000 < l; t += 300) {
        if (t % 900 !== 0) bins.push({ tSec: t, count: 25_000 });
      }
      return bins;
    });
    for (const gap of gaps) {
      for (const em of [counter('c'), hist('h'), hist('h', 0.1)]) {
        expect(windowTilingError(await plan(em, gap), gap), `${em.id}@${gap.earliestSec}`).toBeNull();
      }
    }
  });

  it('parses backfillSpanCounts rows', () => {
    expect(spanCountBins([{ t: 60, n: '7' }, { status: 'x' }])).toEqual([{ tSec: 60, count: 7 }]);
  });
});

describe('runMetricsBackfill with APM deps — per-metric idempotency', () => {
  it('backfills an UNCOVERED metric over the full horizon', async () => {
    const deps = fakeDeps();
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 600, nowSec: 600 });
    expect(res.emitters[0].status).toBe('filled');
    expect(res.exportsRun).toBe(1); // one window (10+10 < cap), one emitter
    expect(res.emitters[0].gap).toEqual({ earliestSec: 0, latestSec: 600 });
  });

  it('SKIPS a metric whose horizon is already covered', async () => {
    const deps = fakeDeps({ earliestCoveredSec: async () => 0 });
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 600, nowSec: 600 });
    expect(res.emitters[0].status).toBe('skipped');
    expect(deps.exports).toHaveLength(0);
  });

  it('backfills ONLY the new metric when an existing one is covered', async () => {
    const deps = fakeDeps({ earliestCoveredSec: async (e) => (e.metricName === 'old' ? 0 : null) });
    const res = await runMetricsBackfill([hist('old'), hist('new')], deps, { horizonSec: 600, nowSec: 600 });
    expect(res.emitters.map((e) => [e.id, e.status])).toEqual([['old', 'skipped'], ['new', 'filled']]);
    expect(res.exportsRun).toBe(1);
  });

  it('backfills only the uncovered GAP below the forward-emit boundary', async () => {
    const deps = fakeDeps({ earliestCoveredSec: async () => 300 });
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 600, nowSec: 600 });
    expect(res.emitters[0].gap).toEqual({ earliestSec: 0, latestSec: 300 });
    expect(deps.exports.length).toBeGreaterThan(0);
    for (const x of deps.exports) expect(x.l).toBeLessThanOrEqual(300_000);
  });

  it('runs counter windows newest→oldest', async () => {
    const now = DEFAULT_BACKFILL_WINDOW_SECONDS * 3;
    const deps = fakeDeps();
    await runMetricsBackfill([counter('c')], deps, { horizonSec: now, nowSec: now });
    expect(deps.exports.map((x) => x.e / 1000)).toEqual([
      DEFAULT_BACKFILL_WINDOW_SECONDS * 2, DEFAULT_BACKFILL_WINDOW_SECONDS, 0,
    ]);
  });
});

describe('runMetricsBackfill with APM deps — drop handling (adopted framework behaviour)', () => {
  it('splits a partly dropping window, NEWER half first, until clean', async () => {
    let first = true;
    const deps = fakeDeps({
      bins: [{ tSec: 0, count: 10 }],
      runExport: async (_q, e, l) => {
        deps.exports.push({ e, l });
        if (first) { first = false; return { eventsOut: 40_000, eventsDropped: 10_000, dropReasons: {}, reported: true }; }
        return clean(10);
      },
    });
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 300, nowSec: 300 });
    expect(deps.exports).toEqual([
      { e: 0, l: 300_000 },
      { e: 120_000, l: 300_000 }, // newer half first: coverage stays contiguous from the top
      { e: 0, l: 120_000 },
    ]);
    expect(res.eventsDropped).toBe(0);
    expect(res.emitters[0].partialRetries).toEqual([{ earliestSec: 0, latestSec: 300 }]);
  });

  it('records a dense minute that still drops at the one-minute floor', async () => {
    const deps = fakeDeps({
      bins: [{ tSec: 0, count: 10 }],
      runExport: async () => ({ eventsOut: 1, eventsDropped: 99_999, dropReasons: {}, reported: true }),
    });
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 60, nowSec: 60 });
    expect(res.emitters[0].droppedWindows).toEqual([{ earliestSec: 0, latestSec: 60 }]);
    expect(res.eventsDropped).toBe(99_999);
  });

  it('stops an emitter whose export drops EVERY event, and runs the next one', async () => {
    const deps = fakeDeps({
      runExport: async (q, e, l) => {
        deps.exports.push({ e, l });
        return q === 'q:broken'
          ? { eventsOut: 0, eventsDropped: 500, dropReasons: { invalid_type: 500 }, reported: true }
          : clean();
      },
    });
    const now = DEFAULT_BACKFILL_WINDOW_SECONDS * 2;
    const res = await runMetricsBackfill([counter('broken'), counter('ok')], deps, { horizonSec: now, nowSec: now });
    expect(res.emitters[0].status).toBe('failed');
    expect(res.emitters[0].error).toContain('invalid_type');
    expect(res.emitters[0].exportsRun).toBe(1); // no split cascade
    expect(res.emitters[1].status).toBe('filled');
  });

  it('counts an export that returned no stats row', async () => {
    const deps = fakeDeps({
      runExport: async () => ({ eventsOut: 0, eventsDropped: 0, dropReasons: {}, reported: false }),
    });
    const res = await runMetricsBackfill([hist('a')], deps, { horizonSec: 600, nowSec: 600 });
    expect(res.emitters[0].status).toBe('filled');
    expect(res.emitters[0].unreportedExports).toBe(1);
  });
});

describe('coverage probe for the per-quantile percentile gauges', () => {
  /** A metrics store holding p50/p95 from 120s and p99 only from 600s; it
   *  answers `count(m{quantile="pN"})` with that quantile's samples alone
   *  (no labels on the result, as `count()` drops them) and a bare
   *  `count(m)` with every sample. */
  const stored = [
    ...[120, 180, 600].map((t) => ({ t, quantile: 'p50' })),
    ...[120, 600].map((t) => ({ t, quantile: 'p95' })),
    { t: 600, quantile: 'p99' },
  ];
  const transportCalls: string[] = [];
  const transport: MetricsTransport = async (query) => {
    transportCalls.push(query);
    const q = /quantile="(p\d+)"/.exec(query)?.[1];
    const rows = stored
      .filter((r) => !q || r.quantile === q)
      .map((r) => ({ _kind: 'sample', _time: r.t, _value: 1 }));
    return [JSON.stringify({ isFinished: true, totalEventCount: rows.length }), ...rows.map((r) => JSON.stringify(r))].join('\n');
  };
  const probe = createMetricsCoverageProbe<BackfillEmitter>({ transport });
  const byId = new Map(getMetricEmitters().map((e) => [e.id, e]));

  it('probes only the emitter’s own quantile (coverageLabels)', async () => {
    transportCalls.length = 0;
    expect(await probe(byId.get('criblapm__metric_req_lat_p95')!, 0, 900_000)).toBe(120);
    expect(await probe(byId.get('criblapm__metric_req_lat_p99')!, 0, 900_000)).toBe(600);
    expect(transportCalls).toEqual([
      'count(criblapm_request_latency_ms{quantile="p95"})',
      'count(criblapm_request_latency_ms{quantile="p99"})',
    ]);
  });

  it('reads a quantile with no samples as uncovered even when its siblings exist', async () => {
    const edge = byId.get('criblapm__metric_edge_lat_p95')!;
    // The store holds only p50 for this family, so the p95 selector matches nothing.
    const onlyP50: MetricsTransport = async (query) =>
      [JSON.stringify({ isFinished: true, totalEventCount: 0 }),
        ...(query.includes('quantile="p95"') ? [] : [JSON.stringify({ _kind: 'sample', _time: 60, _value: 1 })])].join('\n');
    expect(await createMetricsCoverageProbe<BackfillEmitter>({ transport: onlyP50 })(edge, 0, 900_000)).toBeNull();
  });

  it('probes plain counters with count(metric)', async () => {
    transportCalls.length = 0;
    await probe(byId.get('criblapm__metric_requests')!, 0, 900_000);
    expect(transportCalls[0]).toBe('count(criblapm_requests_total)');
  });
});

describe('getMetricEmitters', () => {
  it('returns emitters with backfill metadata', () => {
    const em = getMetricEmitters();
    const ids = em.map((e) => e.id);
    // core counters + status class + 6 latency gauges (svc/op × p50/95/99)
    // + edge/messaging p95 gauges. Duration histograms are no longer emitted.
    expect(ids).toEqual([
      'criblapm__metric_requests',
      'criblapm__metric_edge_calls',
      'criblapm__metric_messaging',
      'criblapm__metric_status_class',
      'criblapm__metric_req_lat_p50', 'criblapm__metric_op_lat_p50',
      'criblapm__metric_req_lat_p95', 'criblapm__metric_op_lat_p95',
      'criblapm__metric_req_lat_p99', 'criblapm__metric_op_lat_p99',
      'criblapm__metric_edge_lat_p95', 'criblapm__metric_msg_lat_p95',
    ]);
    for (const e of em) {
      expect(e.query).toContain('export to metrics');
      // A bare PromQL identifier: the framework probe rejects selectors, so
      // the quantile lives in coverageLabels, not in the name.
      expect(e.metricName).toMatch(/^criblapm_[a-z_]+$/);
      expect(['counter', 'histogram']).toContain(e.kind);
    }
    // latency gauges emit percentile(), read as a gauge (counter kind), one
    // quantile per emitter
    const lat = em.find((e) => e.id === 'criblapm__metric_req_lat_p95')!;
    expect(lat.kind).toBe('counter');
    expect(lat.query).toContain('percentile(dur_ms, 95)');
    expect(lat.coverageLabels).toEqual({ quantile: 'p95' });
    expect(lat.coverageSplit).toBeUndefined();
    expect(emitterFamilyLabel(lat)).toBe('criblapm_request_latency_ms{quantile="p95"}');
    const requests = em.find((e) => e.id === 'criblapm__metric_requests')!;
    expect(requests.coverageLabels).toBeUndefined();
    expect(emitterFamilyLabel(requests)).toBe('criblapm_requests_total');
  });
});
