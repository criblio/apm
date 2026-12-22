import { isDeepStrictEqual } from 'node:util';
import type { HttpClient } from '@criblio/app-utils/provisioner';
import { SearchJobError } from '@criblio/app-utils/search-job';
import { historyJob } from './eventHistory.js';
import { measureView, type ViewWindow } from '../src/api/viewCoverage.js';
import { previewSpans, metricSampleRecords } from '../src/api/queries.js';
import { discoverMetricNames } from '../src/api/metricDiscovery.js';
import { configureProvisioning } from '../src/api/provisioningSettings.js';
import { kqlDatasetId, kqlSpanId, kqlTraceId } from '../src/api/kqlSafety.js';
import { viewQueries, type Fixture, type Probe } from './viewQueries.js';

type Row = Record<string, unknown>;
type Timing = { ms: number | null; bytes: number | null };
type Outcome = 'equal' | 'different' | 'empty' | 'sample' | 'baseline' | 'failed';
type Report = { name: string; comparison: Probe['comparison']; outcome: Outcome; direct?: Timing; view?: Timing; failure?: string };
export type Read = (query: string, window: ViewWindow) => Promise<{ rows: Row[]; timing: Timing }>;

export function timedReader(http: HttpClient): Read {
  return async (query, window) => {
    let id: string | undefined;
    const timing: Timing = { ms: null, bytes: null };
    const rows = await historyJob({ ...http, async get(path) {
      const data = await http.get(path) as { items?: { id: string; status: string; timeStarted: number; timeCompleted: number }[] };
      const job = data?.items?.[0];
      if (job?.status === 'completed' && /^\d+\.[a-zA-Z0-9_-]+$/.test(job.id) && path.endsWith('/' + job.id)) {
        id = job.id;
        const ms = job.timeCompleted - job.timeStarted;
        if (Number.isFinite(ms) && ms >= 0) timing.ms = ms;
      }
      return data;
    } }, query, window);
    if (id) {
      const data = await http.get('/m/default_search/search/jobs/' + id + '/metrics').catch(() => undefined) as
        { items?: { metrics?: { totalMetrics?: { bytesIn: number } } }[] } | undefined;
      const bytes = data?.items?.[0]?.metrics?.totalMetrics?.bytesIn;
      if (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0) timing.bytes = bytes;
    }
    return { rows, timing };
  };
}

function comparable(rows: Row[], mode: Probe['comparison']) {
  if (mode === 'rows') {
    if (rows.length >= 1001) throw Error('Truncated comparison.');
    // Search can return ties in any order. Preserve duplicate rows.
    return rows.map(row => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))).sort();
  }
  const value = rows[0]?.matches;
  if (rows.length !== 1 || (typeof value !== 'string' && typeof value !== 'number') ||
      !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw Error('Missing count.');
  return Number(value);
}

export function compareResults(a: Row[], b: Row[], mode: Probe['comparison']): Outcome {
  const left = comparable(a, mode), right = comparable(b, mode);
  if (!isDeepStrictEqual(left, right)) return 'different';
  if (left === 0 || (Array.isArray(left) && !left.length)) return 'empty';
  return mode === 'sample' ? 'sample' : 'equal';
}

async function checkWindow(dataset: string, window: ViewWindow, read: Read) {
  const result = await measureView(dataset, window, async (q, range) => (await read(q, range)).rows);
  if (result.state !== 'consistent' || !result.outer.connected) throw Error('Inconclusive time or span coverage.');
  return result;
}

export async function checkViews(read: Read, direct: string, view: string | undefined, events: string,
    window: ViewWindow, report: (line: Report) => void) {
  if (kqlDatasetId(direct) !== direct || kqlDatasetId(events) !== events || direct === events ||
      (view !== undefined && (kqlDatasetId(view) !== view || view === direct || view === events)) ||
      !Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) ||
      window.start <= 0 || window.end * 1000 > Date.now() || window.end - window.start !== 120) {
    throw Error('Invalid comparison.');
  }
  const baseline = await checkWindow(direct, window, read);
  if (view && !isDeepStrictEqual(baseline, await checkWindow(view, window, read))) {
    throw Error('Different coverage.');
  }
  // Discover identifiers once. Do not print them or sample a different
  // service for the second source.
  const { rows } = await read(previewSpans(direct), window);
  const sample = rows.find(row => {
    if (typeof row.service_name !== 'string' || !row.service_name.trim() ||
        typeof row.trace_id !== 'string' || typeof row.span_id !== 'string') return false;
    try {
      return !/^0+$/.test(kqlTraceId(row.trace_id)) && !/^0+$/.test(kqlSpanId(row.span_id));
    } catch { return false; }
  });
  if (!sample) throw Error('Missing span fixture.');
  configureProvisioning({ dataset: direct, eventDataset: events });
  const metrics = discoverMetricNames((await read(metricSampleRecords(20), window)).rows);
  const fixture: Fixture = { service: String(sample.service_name), trace: kqlTraceId(String(sample.trace_id)),
    span: kqlSpanId(String(sample.span_id)), metric: metrics.find(m => /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/.test(m.name))?.name };
  const { probes, independent } = viewQueries(direct, events, fixture);
  const other = view && viewQueries(view, events, fixture).probes;
  let failures = 0, empty = 0;
  const results: { direct: Timing; view?: Timing }[] = [];
  for (const [index, left] of probes.entries()) {
    const right = other ? other[index] : undefined;
    if (view && (!right || right.name !== left.name)) throw Error('Probe mismatch.');
    const line: Report = { name: left.name, outcome: 'baseline', comparison: left.comparison };
    try {
      // Alternate execution order so the second side does not always
      // benefit from warm caches. Never run two jobs concurrently.
      const first = await read(right && index % 2 ? right.query : left.query, window);
      const second = right ? await read(index % 2 ? left.query : right.query, window) : undefined;
      const [a, b] = second && index % 2 ? [second, first] : [first, second];
      line.direct = a.timing;
      if (b) {
        line.view = b.timing;
        line.outcome = compareResults(a.rows, b.rows, left.comparison);
        if (line.outcome === 'different') failures++;
      } else {
        const value = comparable(a.rows, left.comparison);
        if (value === 0 || (Array.isArray(value) && !value.length)) line.outcome = 'empty';
      }
    } catch (error) {
      // Never continue on an ambiguous submission, a timeout or a failed
      // transport. A terminal query failure can be isolated to one probe.
      if (!(error instanceof SearchJobError) || error.kind !== 'job') throw error;
      line.outcome = 'failed';
      line.failure = error.kind;
      failures++;
    }
    if (line.outcome === 'empty') empty++;
    if (line.direct) results.push({ direct: line.direct, view: line.view });
    report(line);
  }
  const summarize = (side: 'direct' | 'view') => {
    const times = results.map(line => line[side]?.ms).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b);
    const bytes = results.map(line => line[side]?.bytes).filter((n): n is number => typeof n === 'number');
    const measured = probes.length;
    return {
      medianMs: times.length === measured ? times[Math.ceil(measured / 2) - 1] : null,
      p95Ms: times.length === measured ? times[Math.ceil(measured * 0.95) - 1] : null,
      bytes: bytes.length === measured ? bytes.reduce((sum, n) => sum + n, 0) : null,
    };
  };
  return { baselineOnly: !view, probes: probes.length, independent: independent.length, failures, empty,
    metricFixture: !!fixture.metric, direct: summarize('direct'), ...(view && { view: summarize('view') }) };
}
