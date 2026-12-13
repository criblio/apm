import { beforeAll, expect, it } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { attributeChoices, attributeRole, metricMatches, protocol, sampleWindows, sessionGroups } from '../telemetry';
import { summarizeTrace, toJaegerTraces, toMessagingEdges } from '../transform';
import { newFilterRow, rowToKql } from '../../spotlight/filterModel';
import * as Q from '../queries';

beforeAll(() => setCurrentDataset('arbitrary'));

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
  expect(Q.databaseDependencies()).toContain("attributes['server.address']");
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
