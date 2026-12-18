import { describe, expect, it, vi } from 'vitest';
import {
  cancelTimedOutRead, checkEventAccess, checkStagedEvents, checkWindow, compareWindow, copyQuery, fingerprintQuery,
  historyJob, indexWindow, transferWindow,
} from '../../../scripts/eventHistory.js';

const range = { start: 1_790_000_000, end: 1_790_003_600 };
const row = { key_hash: 'a'.repeat(64), payload_hash: 'b'.repeat(64), supported: 1, stamp: range.start + 0.111 };
const second = { ...row, key_hash: 'c'.repeat(64) };
const stats = { status: 'Exporting complete', eventsDropped: 0, eventsOut: 1 };
type Row = Record<string, unknown>;

function page(rows: Row[]) {
  const head = { isFinished: true, offset: 0, totalEventCount: rows.length, persistedEventCount: rows.length };
  return rows.length ? [head, ...rows].map(item => JSON.stringify(item)).join('\n') : head;
}

function client(...responses: unknown[]) {
  return {
    get: vi.fn(async () => responses.shift()),
    post: vi.fn(async (path: string, body: unknown) => {
      expect(path).toBe('/m/default_search/search/jobs');
      expect(body).toMatchObject({ isPrivate: true });
      return { items: [{ id: '1.test', status: 'completed' }] };
    }),
    patch: vi.fn(), del: vi.fn(),
  };
}

describe('existing installation event history', () => {
  it('limits scans, excludes probes, and projects only event fields before export', () => {
    checkWindow(range, 30, range.end);
    const copy = copyQuery('source', range);
    expect(copy).toContain('_time >= ' + range.start + ' and _time < ' + range.end);
    expect(copy).toContain('join kind=leftanti');
    expect(copy).toContain('tostring(is_canary) != "true"');
    expect(copy).toContain('project _time, dataset="apm_events"');
    expect(copy).toContain('export tee=false to search "apm_events"');
    expect(copy).not.toMatch(/_raw|now\(\)|\bresource\b|\battributes\b/);
    const read = fingerprintQuery('source', range);
    expect(read).not.toMatch(/\|\s*(?:export|send)/);
    for (const field of ['event_id', 'error_ref_n', 'prior_ref_errors', 'consecutive_bad',
      'consecutive_good', 'alert_event_id', 'note', 'conclusion', 'first_seen']) {
      expect(read).toContain('hash_sha256(tostring(' + field + '))');
    }
    expect(() => copyQuery('apm_events', range)).toThrow();
    expect(() => copyQuery('bad" | send', range)).toThrow();
  });

  it('requires closed windows safely inside retention', () => {
    for (const bad of [{ end: range.end + 1 }, { start: range.end }, { start: range.start - 1 }, { end: NaN }]) {
      expect(() => checkWindow({ ...range, ...bad }, 30, range.end)).toThrow();
    }
    expect(() => checkWindow(range, 7, range.start + 7 * 86400 - 100)).toThrow();
  });

  it('refuses malformed, unknown, duplicated or changed records', () => {
    const original = indexWindow([row], range);
    for (const invalid of [[row, row], [{ ...row, stamp: range.end }], [{ ...row, supported: 0 }],
      [{ ...row, key_hash: '' }], [{ ...row, payload_hash: 'short' }], Array(5001).fill(row)]) {
      expect(() => indexWindow(invalid, range)).toThrow();
    }
    for (const changed of [second, { ...row, stamp: row.stamp + 0.001 }, { ...row, payload_hash: 'd'.repeat(64) }]) {
      expect(() => compareWindow(original, indexWindow([changed], range))).toThrow();
    }
  });

  it('only cancels a verified private read after timeout, leaving writes and other jobs untouched', async () => {
    const query = fingerprintQuery('source', range);
    const id = '123.test';
    const job = { id, query, status: 'running', isPrivate: true };
    const http = { get: vi.fn(async () => ({ items: [job] })), post: vi.fn(), patch: vi.fn(), del: vi.fn() };
    for (const patch of [{ status: 'completed' }, { id: '123.other' }, { query: 'other' }, { isPrivate: false }]) {
      http.get.mockResolvedValueOnce({ items: [{ ...job, ...patch }] });
      await cancelTimedOutRead(http, id, query);
    }
    await cancelTimedOutRead(http, id, copyQuery('source', range));
    await cancelTimedOutRead(http, '../foreign', query);
    expect(http.get).toHaveBeenCalledTimes(4);
    expect(http.post).not.toHaveBeenCalled();
    await cancelTimedOutRead(http, id, query);
    expect(http.post).toHaveBeenCalledExactlyOnceWith('/m/default_search/search/jobs/123.test/cancel', undefined);
    expect(http.del).not.toHaveBeenCalled();
  });

  it('requires complete user and team ACLs on both datasets', async () => {
    const empty = { count: 0, items: [] };
    const http = client(empty, empty, empty, empty);
    await checkEventAccess(http, 'source');
    expect(http.get).toHaveBeenCalledTimes(4);
    for (const bad of [{}, { items: [], count: 1 }, { count: 0, items: [{}] }]) {
      await expect(checkEventAccess(client(empty, empty, empty, bad), 'source')).rejects.toThrow('access review');
    }
  });

  it('validates marked events only on the destination and detects unexpected routing', async () => {
    const staged = { rows: 2, types: 2, versions: 1, canaries: 2 };
    const http = client(page([]), page([staged]), page([{ rows: 0 }]));
    expect(await checkStagedEvents(http, 'source')).toEqual({ rows: 2, types: 2 });
    const queries = http.post.mock.calls.map(([, body]) => (body as { query: string }).query);
    expect(queries[0]).toContain('export tee=true to search "apm_events"');
    expect(queries[1]).toContain('dataset="apm_events"');
    expect(queries[2]).toContain('dataset="source"');
    const leaking = client(page([]), page([staged]), page([{ rows: 1 }]));
    await expect(checkStagedEvents(leaking, 'source')).rejects.toThrow('routing');
  });

  it('accepts only a complete persisted empty job and never retries a write', async () => {
    const empty = page([]) as Row;
    expect(await historyJob(client(empty), 'read', range)).toEqual([]);
    for (const invalid of [undefined, {}, { ...empty, totalEventCount: 1 }, { ...empty, offset: 1 },
      { ...empty, isFinished: false }, JSON.stringify({ ...empty, totalEventCount: 1, persistedEventCount: 1 })]) {
      const http = client(invalid);
      await expect(historyJob(http, 'read', range)).rejects.toThrow();
      expect(http.post).toHaveBeenCalledOnce();
      expect(http.del).not.toHaveBeenCalled();
    }
  });

  it('only compares by default and skips writing an already complete interval', async () => {
    const http = client(page([row]), page([]), page([row]), page([row]));
    expect(await transferWindow(http, 'source', range)).toEqual({ source: 1, destination: 0, missing: 1 });
    const recheck = vi.fn(async () => {});
    expect((await transferWindow(http, 'source', range, recheck)).missing).toBe(0);
    expect(recheck).not.toHaveBeenCalled();
    expect(JSON.stringify(http.post.mock.calls)).not.toContain('export');
  });

  it('rechecks authority before appending only missing events, then independently verifies the result', async () => {
    const http = client(page([row, second]), page([row]), page([stats]), page([second, row]));
    const after = await transferWindow(http, 'source', range, async () => {
      expect(http.post).toHaveBeenCalledTimes(2);
    });
    expect(after).toEqual({ source: 2, destination: 2, missing: 0 });
    expect(http.post).toHaveBeenCalledTimes(4);
    for (const [path, body] of http.post.mock.calls) {
      expect(path).toBe('/m/default_search/search/jobs');
      expect(body).toMatchObject({ earliest: String(range.start), latest: String(range.end), isPrivate: true });
    }
    expect(http.post.mock.calls[2][1]).toMatchObject({ query: copyQuery('source', range) });
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
  });

  it('stops on drift, ambiguous statistics or partial read-back without a second export', async () => {
    const drift = client(page([row]), page([]));
    await expect(transferWindow(drift, 'source', range, async () => { throw Error('drift'); })).rejects.toThrow('drift');
    expect(drift.post).toHaveBeenCalledTimes(2);
    for (const response of [[], [stats], [{ ...stats, eventsDropped: 1 }], [{ ...stats, eventsOut: 2 }]]) {
      const http = client(page([row]), page([]), page(response), page([]));
      await expect(transferWindow(http, 'source', range, async () => {})).rejects.toThrow();
      expect(http.post.mock.calls.filter(([, body]) => JSON.stringify(body).includes('export tee='))).toHaveLength(1);
    }
  });
});
