import { binSecondsFor, relativeTimeMs, TIME_RANGES } from '@criblio/app-utils/time';
import { runQuery } from './cribl';
import { dependencies, serviceTimeSeries } from './queries';
import { toDependencyEdges } from './transform';
import { verifyLink, type SignalLink } from './mappedSignals';
import type { ServiceSummary } from './types';

// A mapped panel has a single checked source. The installed metrics and
// propagation caches describe another population and cannot satisfy this read.
export function applicationSpans(link: SignalLink, range: string, signal: AbortSignal) {
  if (link.type !== 'spans' || !TIME_RANGES.some((r) => r.value === range))
    throw Error('Select a valid span view and range.');
  const seconds = (relativeTimeMs(range) ?? 0) / 1000;
  if (!seconds) throw Error('Choose a relative range.');
  const end = Math.floor(Date.now() / 1000);
  async function read(kql: string, limit: number, periods = 1) {
    await verifyLink(link, signal);
    signal.throwIfAborted();
    const rows = await runQuery(
      kql + ' | limit ' + (limit + 1),
      String(end - periods * seconds),
      String(end),
      limit + 1,
      signal,
    );
    if (rows.length > limit) throw Error('Incomplete results. Narrow the range or filter the source.');
    return rows;
  }
  const entry = (row: Record<string, unknown>): ServiceSummary => {
    const service = row.svc;
    const [requests, errors, p50Us, p95Us, p99Us] = ['requests', 'errors', 'p50_us', 'p95_us', 'p99_us'].map(
      (key) => {
        const n = Number(row[key]);
        if (row[key] == null || row[key] === '' || !Number.isFinite(n) || n < 0)
          throw Error('Missing request measurements.');
        return n;
      },
    );
    if (
      typeof service !== 'string' ||
      !service ||
      !Number.isSafeInteger(requests) ||
      !requests ||
      !Number.isSafeInteger(errors) ||
      errors > requests
    )
      throw Error('Incomplete request counts.');
    return { service, requests, errors, errorRate: errors / requests, p50Us, p95Us, p99Us };
  };
  async function summaries() {
    const rows = await read(
      serviceTimeSeries(60, undefined, undefined, { dataset: link.view, splitAt: end - seconds }),
      1000,
      2,
    );
    const current: ServiceSummary[] = [],
      previous: ServiceSummary[] = [];
    for (const row of rows) {
      const summary = entry(row);
      const last = Number(row.last_seen);
      if (!['1', '0'].includes(String(row.window_id)) || !Number.isFinite(last) || last <= 0)
        throw Error('Invalid comparison interval.');
      (Number(row.window_id) ? current : previous).push({ ...summary, lastSeenMs: last * 1000 });
    }
    return { current, previous: current.length ? previous : [] };
  }
  async function buckets(service?: string) {
    const rows = await read(
      serviceTimeSeries(binSecondsFor(range), service, undefined, { dataset: link.view }),
      10000,
    );
    return rows.map((row) => {
      const bucketMs = Number(row.bucket) * 1000;
      if (!Number.isFinite(bucketMs) || bucketMs <= 0) throw Error('Missing service times.');
      return { ...entry(row), bucketMs };
    });
  }
  async function edges() {
    const rows = await read(dependencies(undefined, link.view), 1000);
    return toDependencyEdges(rows);
  }
  return { summaries, buckets, edges };
}
