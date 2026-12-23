import { afterEach, expect, it, vi } from 'vitest';
import { compileMapping, fieldExpression, profileFields, suggest } from '../telemetryMapping';
import { mapperMessage, parsePicks } from '../mapperAgent';
import { checkAvailable, publishView, verifyLink, verifyPublication, type Publication } from '../mappedSignals';
import { measureMapping, type MappingPreview } from '../mappingPreview';
import { runQuery } from '../cribl';

vi.mock('../cribl', () => ({ apiUrl: () => '/api/v1', runQuery: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const profile = profileFields([{ message: 'private content', appname: 'identifier', facility: 1, severity: 5,
  password: 'secret', 'api_key': 'hidden', headers: { Authorization: 'token' }, 'unsafe|extend': 2 }]);
const logs = suggest(profile, 'logs');
const query = compileMapping('source', profile, logs);

it('keeps typed paths distinct, limits schema size and sends no event values or filter to ARE', () => {
  const p = profileFields([{ 'service.name': 'a', service: { name: 'b' } }, { 'service.name': 1 }]);
  expect(p.fields[0]).toEqual({ path: ['service.name'], type: 'mixed', count: 2 });
  expect(fieldExpression(p, 0)).not.toBe(fieldExpression(p, 1));
  expect(() => fieldExpression(p, 3)).toThrow();
  expect(profileFields([Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['f'+i, i]))]).clipped).toBe(true);
  expect(profile.fields).toHaveLength(4);
  const prompt = mapperMessage(profile, 'logs');
  expect(prompt).not.toMatch(/identifier|private content|password|api_key|unsafe|Authorization/);
  expect(JSON.parse(prompt).fields[0]).toEqual({ index: 0, path: ['message'], type: 'string', count: 1 });
  expect(parsePicks('{"fields":{"body":0}}', profile, 'logs')).toEqual({ body: 0 });
  for (const answer of [{fields:{body:0},query:'print'}, {fields:{span:0}}, {fields:{service:500}},
    {fields:{service:0,body:0}}, {fields:{body:'0'}}, {fields:{}}]) {
    expect(() => parsePicks(JSON.stringify(answer), profile, 'logs')).toThrow();
  }
});

it('compiles service identity and explicit severity, with a mandatory scope for fixed assignments', () => {
  expect(logs.severity).toBe('syslog');
  expect(query).toContain('bag_pack("service.name",tostring(appname))');
  expect(query).toContain('tostring(severity)=="3",17');
  expect(query).not.toContain('trace_id');
  expect(() => compileMapping('source', profile, { ...logs, fixedService: 'shop' })).toThrow();
  expect(() => compileMapping('source" | limit 1', profile, logs)).toThrow();
  const fixed = compileMapping('source', profile, { ...logs, filter: 1, equals: 'checkout', fixedService: 'shop' });
  expect(fixed).toContain('where tostring(appname)=="checkout"');
  expect(fixed).toContain('bag_pack("service.name","shop")');
});

it('requires units and positive scaling for numeric events and genuine relationships for spans', () => {
  const p = profileFields([{ service: 'a', name: 'cpu', value: 2 }]);
  const metrics = suggest(p, 'metrics');
  expect(() => compileMapping('d', p, metrics)).toThrow();
  expect(() => compileMapping('d', p, { ...metrics, unit: '1', scale: 'Infinity' })).toThrow();
  expect(compileMapping('d', p, { ...metrics, unit: '1', scale: '0.01' })).toContain('metric_value=toreal(value)*0.01');
  expect(() => compileMapping('d', p, suggest(p, 'spans'))).toThrow();
  const spans = profileFields([{ service: 'a', name: 'checkout', trace_id: '', span_id: '', kind: 2, start_ns: '', end_ns: '', status: {code: 2} }]);
  const kql = compileMapping('d', spans, suggest(spans, 'spans'));
  expect(kql).toContain('trace_id=tolower(tostring(trace_id))');
  expect(kql).toContain('end_time_unix_nano=tostring(end_ns)');
  expect(kql).not.toContain('parent_span_id');
});

const range = { start: 100, end: 200 };
const stats = { mapped: 4, valid_rows: 4, issues: 1, recent: 2, first_seen: 101, last_seen: 197 };
const half = { ...stats, mapped: 2, valid_rows: 2, first_seen: 161 };
const search = vi.mocked(runQuery);
const signal = AbortSignal.timeout(10000);
const view = 'apm_logs_sample';
const description = 'APM logs mapping review';
const absent = () => Response.json({ status: 'error', message: "Item '" + view + "' not found" }, { status: 404 });
const row = { id: view, description, query };
const respond = (item = row) => Response.json({ items: [item] });

it('blocks missing, out-of-window, incomplete and unstable comparisons', async () => {
  for (const values of [[], [{ ...stats, valid_rows: 3 }], [{ ...stats, last_seen: 200 }]]) {
    search.mockResolvedValueOnce(values);
    await expect(measureMapping(query, 'logs', range, signal)).rejects.toThrow();
  }
  search.mockResolvedValueOnce([stats]).mockResolvedValueOnce([{ ...half, last_seen: 195 }]);
  await expect(measureMapping(query, 'logs', range, signal)).rejects.toThrow(/intervals/);
  expect(search).toHaveBeenLastCalledWith(expect.stringContaining('source'), '150', '200', 1, signal);
});

it('requires confirmed absence in both namespaces and refuses HTML, unknown endpoints and denials', async () => {
  for (const result of [respond(), new Response('unavailable',{status:404}), Response.json({error:'Unknown endpoint'}, {status:404}),
    new Response(null, {status:403})]) {
    const fetch = vi.fn().mockResolvedValueOnce(absent()).mockResolvedValueOnce(result);
    vi.stubGlobal('fetch', fetch);
    await expect(checkAvailable(view, signal)).rejects.toThrow();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/v1/m/default_search/search/datasets/'+view,
      '/api/v1/m/default_search/search/dataset/views/'+view]);
  }
});

it('recovers a lost receipt after one create, checks both intervals and rejects drift without source fallback', async () => {
  search.mockResolvedValueOnce([stats]).mockResolvedValueOnce([half]);
  const measured = await measureMapping(query, 'logs', range, signal);
  const preview: MappingPreview = { query, type: 'logs', measured, range, scoped: 5, total: 10, groups: [] };
  const publication: Publication = { view, description, preview };
  const fetch = vi.fn().mockResolvedValueOnce(absent()).mockResolvedValueOnce(absent())
    .mockRejectedValueOnce(Error('lost receipt')).mockImplementation(async () => respond());
  vi.stubGlobal('fetch', fetch);
  search.mockClear().mockResolvedValueOnce([stats]).mockResolvedValueOnce([half]);
  const link = await publishView(publication, signal);
  expect(fetch.mock.calls.filter(([,options]) => options.method === 'POST')).toHaveLength(1);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual(row);
  expect(search.mock.calls.every(([q]) => q.startsWith('dataset="' + view + '"'))).toBe(true);
  search.mockResolvedValueOnce([{ ...stats, issues: 2 }]).mockResolvedValueOnce([half]);
  await expect(verifyPublication(publication, signal)).rejects.toThrow(/differ/);
  fetch.mockImplementationOnce(async () => respond({ ...row, query: '' }));
  await expect(verifyLink(link, signal)).rejects.toThrow(/hidden/);
  fetch.mockImplementationOnce(async () => Response.json({ items: [{ ...row, earliest: '-15m' }] }));
  await expect(verifyLink(link, signal)).rejects.toThrow(/time-limited/);
  expect(fetch.mock.calls.filter(([,options]) => options.method)).toHaveLength(1);
});
