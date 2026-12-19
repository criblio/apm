import { expect, it } from 'vitest';
import { configureProvisioning } from '../provisioningSettings';
import { getMetricEmitters, getProvisioningPlan } from '../provisionedSearches';
import { compareEdges, edgeReferenceQuery } from '../../../scripts/edgeComparison';

it('counts only filtered parent keys in both exports, independently counts the same joined input in the verifier', () => {
  configureProvisioning({ dataset: 'other' });
  const id = 'criblapm__metric_edge_calls';
  const scheduled = getProvisioningPlan().find(s => s.id === id)!.query;
  expect(getMetricEmitters().find(e => e.id === id)!.query).toBe(scheduled);
  expect(scheduled).toContain('value=countif(isnotempty(parent_sid))');
  expect(scheduled).toContain('and isnotempty(parent_sid)');
  expect(edgeReferenceQuery()).toContain('dataset="other"');
  expect(edgeReferenceQuery()).toContain('value=count()');
  expect(edgeReferenceQuery()).not.toContain('export');
  configureProvisioning({});
});

it('compares each minute and direction and catches overcounts despite a matching grand total', () => {
  const labels = { parent: 'source', child: 'sink', outcome: 'error' };
  const raw = [{ ...labels, _time: 60, value: 2 }, { ...labels, _time: 120, value: 3 }];
  const points = [{ labels, _time: 60, _value: 2 }, { labels, _time: 120, _value: 3 }];
  expect(compareEdges(raw, [...points, { ...points[0], _time: 180 }], 60, 180)).toMatchObject({ mismatches: 0, storedCalls: 5 });
  expect(compareEdges(raw, points.map(p => ({ ...p, _value: 5 - p._value })), 60, 180).mismatches).toBe(2);
  expect(compareEdges(raw, points.slice(1), 60, 180).mismatches).toBe(1);
  expect(compareEdges(raw, [{ ...points[0], labels: { ...labels, child: 'other' } }, points[1]], 60, 180).mismatches).toBe(2);
  expect(() => compareEdges(raw, [...points, points[0]], 60, 180)).toThrow();
  expect(() => compareEdges([], [], 60, 180)).toThrow();
});
