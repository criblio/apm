import { it, expect } from 'vitest';
import {
  directory,
  directoryQuery,
  evidence,
  evidenceSignals,
  observations,
  serviceQuery,
} from '../mappedServices';
import { hostQuery, hostsQuery, placements, utilization } from '../mappedHosts';
import { compileMapping, profileFields, suggest } from '../telemetryMapping';
import { previewSpans } from '../queries';

const logs = { type: 'logs', view: 'scoped_logs', digest: 'x' } as const;
const metrics = { ...logs, type: 'metrics', view: 'gauges' } as const;
const spans = { ...logs, type: 'spans', view: 'requests' } as const;
const row = { svc: 'checkout', samples: 123, last_seen: 1700010000, first_seen: 1700009990, window_id: 1 };
const summary = { ...row, errors: 3, warnings: 2, durations: 0, rates: 0, p95: 0, reported: 0 };

it('detects structured measurements and machine fields without exposing values or guessing ambiguous units', () => {
  const p = profileFields([
    {
      service: 'a',
      body: 'b',
      severity_number: 17,
      response_time_ms: 34,
      requests_per_minute: 55,
      host_id: 'private',
      hostname: 'server',
    },
  ]);
  const plan = suggest(p, 'logs');
  expect(plan).toMatchObject({ durationUnit: 'ms', rateUnit: 'min', hostId: 5, hostName: 6 });
  const query = compileMapping('source', p, plan);
  expect(query).toContain('"host.id",tostring(host_id)');
  expect(query).toContain('apm_duration_ms=iff(');
  expect(query).toContain('apm_rate_per_s=iff(');
  expect(query).not.toContain('private');
  expect(() => compileMapping('d', p, { ...plan, durationUnit: undefined })).toThrow(/units/);
  expect(() => compileMapping('d', p, { ...plan, rateUnit: undefined })).toThrow(/units/);
  for (const fields of [
    { duration_ms: 1, duration_s: 2 },
    { response_time: '2ms', request_count: 15 },
    { requests_total: 100 },
  ]) {
    const guess = suggest(profileFields([fields]), 'logs');
    expect(guess.durationUnit).toBeUndefined();
    expect(guess.rate).toBeUndefined();
  }
});

it('treats service as identity within one application and keeps overlapping source counts separate', () => {
  const logs2 = { ...logs, view: 'overlapping' };
  const rows = [logs, logs2, metrics, spans].map((link) => ({
    link,
    rows: observations(link, [{ ...summary, events: 123 }]),
  }));
  rows[2].rows.push(...observations(metrics, [{ ...row, svc: 'worker' }]));
  const list = directory(rows);
  expect(list.map((r) => r.service)).toEqual(['checkout', 'worker']);
  expect(list[0].sources.map((r) => r.samples)).toEqual([123, 123, 123, 123]);
  expect(list[1].sources[0].errors).toBeUndefined();
  expect(directory([{ link: metrics, rows: [], unavailable: true }])).toEqual([]);
  expect(() => observations(spans, [{ ...row, errors: 124 }])).toThrow();
});

it('preserves missing data when Search supplies zero for an empty percentile, treating measured zero separately', () => {
  expect(evidence(logs, summary)).toMatchObject({ p95: undefined, reported: undefined });
  expect(evidence(logs, { ...summary, durations: 1, rates: 1 })).toMatchObject({ p95: 0, reported: 0 });
  expect(evidence(spans, { ...summary, inbound: true })).toMatchObject({ inbound: true });
  expect(() => evidence(spans, summary)).toThrow();
  expect(() => evidence(logs, { ...summary, durations: 999 })).toThrow();
  expect(() => evidence(metrics, { ...row, low: 7, high: 3 })).toThrow();
});

it('keeps all reads scoped and quotes service names before narrowing the view', () => {
  for (const link of [logs, metrics, spans]) {
    for (const q of [
      directoryQuery(link),
      serviceQuery(link, 'job', 1700010000),
      hostsQuery(link.view, 'job'),
    ])
      expect(q).toMatch(new RegExp('^dataset="' + link.view + '" .*limit [0-9]+$'));
    expect(() => serviceQuery({ ...link, view: '*' }, 'job', 1700010000)).toThrow();
    expect(() => serviceQuery(link, '', 1700010000)).toThrow();
  }
  expect(previewSpans('requests', 'checkout')).toContain('[\'service.name\'])=="checkout"');
  expect(serviceQuery(logs, '"hello', 1700010000)).toContain('==' + JSON.stringify('"hello'));
});

it('requires matching stable host identity, overlapping timestamps and unambiguous cores to show utilization', () => {
  const [host] = placements([{ ...row, machine: 'id1', label: 'worker' }]);
  const core = (cpu: string, v: number) => ({
    labels: { host_id: 'id1', host_name: 'worker', state: 'idle', cpu },
    points: [{ t: host.first, v }],
  });
  const a = core('0', 0.5),
    b = core('1', 0.9);
  expect(utilization(host, [a, b], true)).toBe(30);
  expect(utilization(host, [a, a], true)).toBeUndefined();
  expect(utilization({ ...host, name: 'other' }, [a, b], true)).toBeUndefined();
  expect(utilization({ ...host, id: '' }, [a, b], true)).toBeUndefined();
  expect(utilization({ ...host, first: host.last }, [a, b], true)).toBeUndefined();
  expect(utilization(host, [a, core('1', 1.01)], true)).toBeUndefined();
  expect(
    utilization(
      host,
      [
        {
          labels: { host_id: 'id1', host_name: 'worker', state: 'used' },
          points: [{ t: host.last, v: 0.778 }],
        },
      ],
      false,
    ),
  ).toBe(77.8);
  for (const id of ['', '*', 'unknown', 'a"} or x']) expect(hostQuery(id, true)).toBeUndefined();
  expect(hostQuery('id1', true)).toBe('system_cpu_utilization_ratio{state="idle",host_id="id1"}');
});

it('shares a bounded selection of visible aggregates with both investigators', async () => {
  const { buildSeedPrompt } = await import('../agentContext');
  const readings = [
    {
      link: logs,
      rows: [evidence(logs, { ...summary, window_id: 0 }), evidence(logs, { ...summary, body: 'private' })],
    },
    {
      link: metrics,
      rows: Array.from({ length: 14 }, (_, i) =>
        evidence(metrics, {
          ...row,
          metric_kind: 'gauge',
          metric_name: 'cpu_' + i,
          metric_unit: 'pct',
          low: 1,
          high: 5,
        }),
      ),
    },
    { link: spans, rows: [evidence(spans, { ...summary, inbound: true })] },
  ];
  const knownSignals = evidenceSignals(readings);
  expect(knownSignals).toHaveLength(10);
  expect(knownSignals.every((line) => line.length <= 240)).toBe(true);
  expect(knownSignals[1]).toContain('selected');
  expect(knownSignals[3]).toContain('server spans');
  expect(knownSignals[4]).toContain('preceding');
  expect(knownSignals.join(' ')).not.toMatch(/private|scoped_logs|gauges/);
  expect(buildSeedPrompt({ question: 'Check the service', knownSignals })).toContain(knownSignals[2]);
  expect(evidenceSignals([{ link: logs, rows: [readings[0].rows[0]] }])).toEqual([]);
  expect(() => evidence(logs, { ...summary, last_seen: 1e30 })).toThrow();
});
