import { describe, expect, it } from 'vitest';
import { compileMapping, profileFields, suggest, type Signal } from '../telemetryMapping';
import { assignments, rebind, recoverMapping } from '../mappingRecipe';
import { activeLinks, parseSources } from '../mappedSignals';

const input = {
  service: 'api',
  nested: { 'body.text': 'hi' },
  severity_number: 9,
  name: 'rpc',
  trace_id: 'x',
  span_id: 'y',
  parent_span_id: 'z',
  start_ns: 9,
  end_ns: 10,
  kind: 2,
  status_code: 0,
  _metric: 'cpu',
  _value: 8,
  'host.id': 'a',
  machine: 'b',
  time_ms: 4,
  rpm: 1,
};
const profile = profileFields([input]);
const sample = profileFields([Object.fromEntries(Object.entries(input).reverse())]);
const field = (name: string) => profile.fields.findIndex((f) => f.path.join('.') === name);
describe('recover published mappings', () => {
  for (const type of ['logs', 'metrics', 'spans'] as Signal[])
    for (const fixed of [true, false]) {
      it('reopens ' + type + ' with fixed service ' + fixed, () => {
        const plan = suggest(profile, type);
        if (fixed)
          Object.assign(plan, { filter: field('service'), equals: 'app "1"', fixedService: 'checkout' });
        Object.assign(plan, { hostId: field('host.id'), hostName: field('machine') });
        if (type === 'logs') {
          plan.fields.body = field('nested.body.text');
          Object.assign(plan, {
            duration: field('time_ms'),
            durationUnit: 'us',
            rate: field('rpm'),
            rateUnit: 'min',
            severity: fixed ? 'syslog' : 'text',
          });
        }
        if (type === 'metrics') Object.assign(plan, { scale: '0.001', unit: 's', metricType: 'counter' });
        if (type === 'spans' && !fixed) delete plan.fields.parent;
        const query = compileMapping('origin', profile, plan);
        const saved = recoverMapping(query, type)!;
        expect(saved?.dataset).toBe('origin');
        expect(assignments(saved).get('Host ID')).toBe("['host.id']");
        expect(compileMapping('origin', sample, rebind(saved, sample))).toBe(query);
        expect(() => rebind(saved, profileFields([{ service: 'api' }]))).toThrow(/Missing saved field/);
        expect(recoverMapping(query + ' | limit 50', type)).toBeUndefined();
      });
    }
});

it('keeps retired sources out of all reads and rejects ambiguous or stale settings', () => {
  const app = { id: 'primary', dataset: 'origin', kind: 'dataset' as const, name: 'shop' };
  const first = { type: 'logs', view: 'one', digest: 'a'.repeat(64) };
  const second = { ...first, view: 'two' };
  const legacy = { version: 1, applicationId: app.id, dataset: app.dataset, links: [first] };
  expect(activeLinks(parseSources(app, legacy))).toEqual([first]);
  const read = (active: number | null, other = second) =>
    parseSources(app, {
      version: 2,
      applicationId: app.id,
      dataset: app.dataset,
      sources: [{ active, revisions: [first, other] }],
    });
  expect(activeLinks(read(1))).toEqual([second]);
  expect(activeLinks(read(0))).toEqual([first]);
  expect(activeLinks(read(null))).toEqual([]);
  expect(() => read(-1)).toThrow();
  expect(() => read(2)).toThrow();
  expect(() => read(1, first)).toThrow();
  expect(() => read(1, { ...second, type: 'metrics' })).toThrow();
  expect(() => parseSources(app, { ...legacy, dataset: 'stale' })).toThrow();
});
