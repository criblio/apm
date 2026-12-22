import { kqlDatasetId, kqlInteger } from './kqlSafety';

// Cribl reserves the _view suffix. The shared APM KQL guard also caps IDs at 128.
export const viewId = (id: string) => /^[A-Za-z0-9_]{1,128}$/.test(id) && !/_view$/i.test(id);

// Use the same literal field access as the panel queries. A view can hide
// its definition from readers. Check the output without resolving its inputs.
export function coverageQuery(id: string, midpoint: number) {
  return `dataset="${kqlDatasetId(id)}"
    | extend svc=tostring(resource.attributes['service.name']),
             is_span=isnotnull(start_time_unix_nano) or isnotnull(end_time_unix_nano)
    | extend linked=is_span and isnotempty(svc) and isnotempty(trace_id) and isnotempty(span_id)
             and isnotempty(name) and isnotnull(kind) and toreal(start_time_unix_nano) >= 1000000000000000000
             and toreal(end_time_unix_nano) >= toreal(start_time_unix_nano)
    | summarize events=count(), timed=countif(isnotnull(_time)), first_seen=min(_time), last_seen=max(_time),
                spans=countif(is_span), connected=countif(linked),
                recent=countif(_time >= ${kqlInteger(midpoint, { min: 1, max: 9999999999 })})
    | limit 1`;
}

export type ViewWindow = { start: number; end: number };
const midpoint = ({ start, end }: ViewWindow) => Math.floor((start + end) / 2);

export async function measureView(dataset: string, window: ViewWindow,
    read: (query: string, range: ViewWindow) => Promise<Record<string, unknown>[]>) {
  const measure = async (range: ViewWindow) => coverage(await read(coverageQuery(dataset, midpoint(range)), range), range);
  const outer = await measure(window);
  if (outer.state !== 'measured') return { state: outer.state } as const;
  const narrow = await measure({ start: midpoint(window), end: window.end });
  if (narrow.state === 'time') return { state: 'time' } as const;
  if (narrow.state === 'empty' || !outer.recent || outer.recent === outer.events) {
    return { state: 'partial', outer } as const;
  }
  if (outer.recent !== narrow.events || narrow.last !== outer.last) return { state: 'changed' } as const;
  return { state: 'consistent', outer, narrow } as const;
}

export function coverage(rows: Record<string, unknown>[], { start, end }: ViewWindow) {
  const row = rows[0];
  const count = (key: string) => {
    const value = row[key];
    return typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
  };
  if (!rows.length) return { state: 'empty' } as const;
  const events = count('events'), timed = count('timed'), spans = count('spans');
  const connected = count('connected'), recent = count('recent');
  if (rows.length !== 1 || ![events, timed, spans, connected, recent].every(n => Number.isSafeInteger(n) && n >= 0) ||
      timed > events || spans > events || connected > spans || recent > timed) throw Error('Invalid coverage result.');
  if (!events) return { state: 'empty' } as const;
  const first = Number(row.first_seen), last = Number(row.last_seen);
  if (timed !== events || !(first >= start && first <= last && last < end)) return { state: 'time' } as const;
  return { state: 'measured', events, first, last, spans, connected, recent } as const;
}
