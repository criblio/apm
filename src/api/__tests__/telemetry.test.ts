import { beforeAll, expect, it } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { attributeChoices, attributeRole, metricMatches, preferredApplicationOperation, protocol, sampleWindows, sessionGroups } from '../telemetry';
import { summarizeTrace, toJaegerTraces, toMessagingEdges } from '../transform';
import { newFilterRow, rowToKql } from '../../spotlight/filterModel';
import * as Q from '../queries';

beforeAll(() => setCurrentDataset('arbitrary'));

it('prefers an observed failing application operation over slow probes and successful traffic', () => {
  const op = (operation: string, errors: number, p95Us: number) =>
    ({ operation, requests: 10, errors, p95Us, errorRate: errors / 10, p50Us: 1, p99Us: p95Us });
  const probes = [op('GET /metrics', 6, 3000), op('GET /healthz', 3, 8000)];
  expect(preferredApplicationOperation(probes)).toBeUndefined();
  expect(preferredApplicationOperation([...probes, op('POST /purchase', 0, 2450), op('store.Batch/Get', 1, 800)]))
    .toBe('store.Batch/Get');
});

it('keeps mixed namespaces and exposes a bounded cross-key filter without inferring a prefix', () => {
  const fields = ['product.id', 'app.product.id', 'demo.product.id', 'custom.product_id'];
  const rows = [...fields, 'demo.order.id', 'http.method', 'http.request.method',
    'rpc.system', 'db.system.name', 'customer.tier', 'http.response.status_code',
    'gen_ai.input.messages', 'user.id', 'session.id', 'secret.product.id', "evil'] | send"].map(attr_name => ({ attr_name }));
  const { probes, suggestions } = attributeChoices(rows, Q.SPOTLIGHT_ATTRIBUTES);
  expect(probes.length).toBeLessThanOrEqual(9);
  expect(probes).toEqual(expect.arrayContaining(['http.method', 'http.request.method', ...fields]));
  expect(suggestions).toContain('customer.tier');
  expect(suggestions.join(' ')).not.toMatch(/messages|send|secret/);
  expect(probes.join(' ')).not.toMatch(/user.id|session.id|status_code|customer.tier/);
  const group = suggestions.find(s => s.includes(',') && s.includes('custom.product_id'))!;
  const predicate = rowToKql(newFilterRow({ attr: group, value: 'item' }));
  for (const key of fields) expect(predicate).toContain(`attributes['${key}']`);
  expect(Q.findTraces({ predicateKql: predicate })).toContain(' or ');
  expect(() => rowToKql(newFilterRow({ attr: 'product.id,bad|send', value: 'x' }))).toThrow();
  expect(attributeChoices([], ['name']).probes).toEqual(['name']);
});

it('uses whole semantic tokens across custom attributes and normalized metrics', () => {
  expect(attributeRole('customer.product.id')).toBe('product.id');
  expect(attributeRole('notproduct.id')).toBeUndefined();
  expect(attributeRole('vendor.order_id')).toBe('order.id');
  expect(attributeRole('tenant.payment.amount')).toBe('payment.amount');
  expect(attributeRole('quantity')).toBe(attributeRole('another.product.quantity'));
  expect(attributeRole('item.count')).toBe(attributeRole('cart.items.count'));
  expect(attributeRole('flood.count')).toBe(attributeRole('request.flood.count'));
  for (const name of ['other.cart.add_item.latency', 'shop_cart_add_item_duration_seconds']) {
    expect(metricMatches(name, 'cart.add_item.latency')).toBe(true);
  }
  expect(metricMatches('Microsoft.AspNetCore.routing.match', 'runtime')).toBe(true);
  expect(metricMatches('jvm_memory_used_bytes', 'runtime')).toBe(true);
  expect(metricMatches('process.runtime.cpython.memory', 'runtime')).toBe(true);
});

it('classifies by kind and convention independently of operation, library and service', () => {
  for (const [key, family] of [['db.system', 'db'], ['db.system.name', 'db'], ['rpc.system.name', 'rpc'],
    ['rpc.system', 'rpc'], ['http.method', 'http'], ['http.request.method', 'http'], ['gen_ai.operation.name', 'gen_ai']]) {
    expect(protocol({ [key]: 'x' })).toBe(family);
  }
  expect(protocol({ 'app.order.id': 'x' })).toBeUndefined();
  expect(Q.traceOriginators()).not.toMatch(/span_name|checkout|cart|name_user/);
  expect(Q.traceOriginators()).toContain('synthetic_request');
  expect(Q.rawSlowestTraces()).not.toContain('root_op matches');
  expect(Q.serviceInventory()).toContain('span_kind_consumer');
  expect(Q.serviceInventory()).toContain('span_kind_server');
  for (const query of [Q.rawRecentErrorSpans(), Q.alertEvaluator(), Q.prevWindowSummary(),
    rowToKql(newFilterRow({ attr: '@http.status', op: '>=', value: '500' }))]) {
    expect(query).toContain("attributes['http.response.status_code']");
    expect(query).toContain("attributes['http.status_code']");
  }
  expect(rowToKql(newFilterRow({ attr: 'name', value: 'x' }))).toBe('tostring(name) == "x"');
  expect(Q.attrCatalog(5000, { service: 'new' })).toMatch(/service.name.*"new"\s+\| limit 5000/);
  expect(() => Q.attrCatalog(Infinity)).toThrow();
});

it('keeps the attributes column for database and messaging dependencies on Lake v2', () => {
  const peers = Q.databaseDependencies();
  const messaging = [Q.messagingDependencies(), Q.metricMessagingExport(),
    Q.metricMessagingDurationExport(), Q.metricMessagingLatencyP95Export()];
  for (const query of [peers, ...messaging]) {
    expect(query.split('|')[1].trim()).toBe('where isnotnull(end_time_unix_nano) and isnotnull(attributes)');
  }
  expect(peers).toContain("coalesce(attributes['db.system.name'], attributes['db.system'])");
  expect(peers).toContain("attributes['server.address']");
  expect(peers).toContain("attributes['peer.service']");
  for (const query of messaging) {
    expect(query).toContain("coalesce(attributes['messaging.destination.name'], attributes['messaging.destination'])");
  }
  expect(Q.dependencies()).not.toContain('isnotnull(attributes)');
});

it('groups partial sessions without dropping traces, fusing conflicts or changing errors', () => {
  const span = (trace_id: string, session?: string) => ({
    trace_id, service_name: 'custom', span_id: trace_id, kind: 'SPAN_KIND_CLIENT',
    name: 'unused', attributes: { 'db.system.name': 'sql', ...(session ? { 'session.id': session } : {}) },
  });
  const traces = toJaegerTraces([span('a'), span('a', 'shared'), span('b', 'shared'),
    span('c'), span('d', 'shared'), span('d', 'another'), span('e', 'another')]);
  expect([...sessionGroups(traces)]).toEqual([['a', 1], ['b', 1], ['e', 2]]);
  expect(traces.map(t => summarizeTrace(t).errorCount)).toEqual([0, 0, 0, 0, 0]);
  expect(traces[0].spans[0].tags).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'span.kind', value: 'client' }),
    expect.objectContaining({ key: 'span.protocol', value: 'db' }),
  ]));
});

it('counts repeated projected spans once without hiding other traces or conflicting evidence', () => {
  const row = { trace_id: 'first', span_id: 'child', parent_span_id: 'parent', name: 'read',
    service_name: 'inventory', start_time_unix_nano: 2000, end_time_unix_nano: 4000, status_code: '2' };
  const root = { ...row, span_id: 'parent', parent_span_id: '', start_time_unix_nano: 1000, status_code: '0' };
  const [trace, other] = toJaegerTraces([root, row, { ...root }, { ...row, _time: 7 }, { ...row, trace_id: 'other' }]);
  expect(summarizeTrace(trace)).toMatchObject({ spanCount: 2, errorCount: 1 });
  expect(trace.spans[1].references[0].spanID).toBe('parent');
  expect(trace.warnings).toEqual(['2 duplicate span rows omitted.']);
  expect(summarizeTrace(other)).toMatchObject({ spanCount: 1, errorCount: 1 });
  expect(other.warnings).toBeNull();

  const different = { ...row, status_code: '0' };
  const [conflict] = toJaegerTraces([row, different, { ...different }, { ...row, parent_span_id: 'another' },
    { ...row, attributes: { 'session.id': 'client' } }, { ...row, end_time_unix_nano: 5000 }]);
  expect(conflict.spans).toHaveLength(5);
  expect(conflict.warnings).toEqual(['1 duplicate span row omitted.']);
});

it('does not invent edges between messaging systems with the same destination', () => {
  const from = { msg_dest: 'jobs', msg_system: 'a', svc: 'origin', msg_op: 'send' };
  const to = { ...from, msg_system: 'b', svc: 'destination', msg_op: 'process' };
  expect(toMessagingEdges([from, to])).toEqual([]);
  expect(toMessagingEdges([from, { ...to, msg_system: 'a' }])).toHaveLength(1);
});

it('samples the entire range without missing the endpoints of an upgrade window', () => {
  expect(sampleWindows('-2h', 'now')).toEqual([['-5m', 'now'], ['-2h', '-6900s'], ['-6900s', '-5m']]);
  expect(sampleWindows('-5m', 'now')).toEqual([['-5m', 'now']]);
  expect(sampleWindows('-1h', '-15m')).toEqual([['-1h', '-15m']]);
});

it('reads object and serialized Search columns in the same trace without parsing tag values', () => {
  const span = { trace_id: 'a', service_name: 'api', name: 'read', start_time_unix_nano: 1000, end_time_unix_nano: 4000 };
  const attrs = { 'session.id': 'same', 'http.request.method': 'GET', note: '{"text":true}' };
  const [trace] = toJaegerTraces([
    { ...span, span_id: '1', attributes: JSON.stringify(attrs),
      resource_attributes: '{"service.instance.id":"one"}',
      events: JSON.stringify([null, {}, { name: 'ready', time_unix_nano: '2000', attributes: '{"attempt":2}' }]) },
    { ...span, span_id: '2', attributes: attrs, resource_attributes: { 'service.instance.id': 'two' } },
  ]);
  expect([...sessionGroups([trace])]).toEqual([['a', 1]]);
  expect(trace.spans[0].tags).toEqual(trace.spans[1].tags);
  expect(trace.spans[0].tags).toContainEqual({ key: 'note', type: 'string', value: attrs.note });
  expect(trace.spans[0].tags).toContainEqual({ key: 'span.protocol', type: 'string', value: 'http' });
  expect(Object.keys(trace.processes)).toHaveLength(2);
  expect(trace.spans[0].logs).toEqual([{ timestamp: 2, fields: [
    { key: 'event', type: 'string', value: 'ready' }, { key: 'attempt', type: 'int64', value: 2 },
  ] }]);
});

it('keeps spans with malformed or missing dynamic fields available by trace ID', () => {
  const traces = toJaegerTraces(['{', '[]', 'null', 'false', undefined].map((value, i) => ({
    trace_id: String(i), span_id: 'a', name: 'read', service_name: 'api', attributes: value,
    start_time_unix_nano: 1000, end_time_unix_nano: 2000, events: value, resource_attributes: value,
  })));
  expect(sessionGroups(traces).size).toBe(0);
  expect(traces.map(t => summarizeTrace(t).spanCount)).toEqual([1, 1, 1, 1, 1]);
  for (const t of traces) expect(t.spans[0]).toMatchObject({ tags: [], logs: [] });
});
