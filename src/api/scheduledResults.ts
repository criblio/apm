import type { HttpClient } from './provisioner';

type Row = Record<string, unknown>;

// Headers also arrive alone as JSON for empty jobs. Never accept a partial
// page, an unfinished download or a result from a similarly named job.
export async function scheduledResults(http: HttpClient, id: string, cap: number): Promise<Row[]> {
  const result = await http.get('/m/default_search/search/jobs/' + encodeURIComponent(id) +
    '/results?offset=0&limit=' + (cap + 1));
  const [header, ...rows] = typeof result === 'string' ? result.trim().split('\n').map(line => JSON.parse(line)) : [result];
  if (header?.job?.id !== id || header.isFinished !== true || header.offset !== 0 ||
      header.totalEventCount !== rows.length || header.persistedEventCount !== rows.length ||
      rows.length > cap || rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw Error('Unverified scheduled results');
  }
  return rows;
}

export async function metricExport(http: HttpClient, id: string) {
  const rows = await scheduledResults(http, id, 100);
  const finals = rows.filter(r => r.status === 'Exporting complete');
  if (finals.length !== 1 || rows.some(r => r.searchJobId !== id)) throw Error('Unverified export');
  function count(key: string) {
    const n = finals[0][key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw Error('Missing export statistics');
    return n;
  }
  return { out: count('totalEventsOut'), bytes: count('totalBytesOut'), dropped: count('totalEventsDropped') };
}
