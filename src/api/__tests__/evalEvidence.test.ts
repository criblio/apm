import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { expect, it, vi } from 'vitest';
import { nativeMetrics, type nodeCatalog } from '../../../eval/nativeMetrics';
import { risingTrend } from '../../../eval/scenarios/leakFingerprint';
import { incidentKqlChecks } from '../../../eval/incidentChecks';
import payment from '../../../eval/scenarios/paymentUnreachable';
import { groupSurfaceChecks, lateAlertChecks } from '../../../eval/engine';
import type { ScenarioDeclaration } from '../../../eval/types';

it('rejects an Investigator conclusion that simply repeats the scenario prompt', () => {
  const cases = import.meta.glob<{ default: ScenarioDeclaration }>('../../../eval/scenarios/*.ts', { eager: true });
  expect(Object.keys(cases).length).toBeGreaterThan(0);
  for (const { default: { name, investigator } } of Object.values(cases)) {
    if (!investigator) continue;
    expect(investigator.prompt, name).not.toMatch(new RegExp(investigator.expectedRootCausePattern, 'i'));
  }
});

it('keeps one catalog drill-down and preserves all requested checks in each view', () => {
  const check = payment.surfaceChecks[0];
  const input = (['overview', 'services', 'errors', 'serviceErrors', 'serviceDetail', 'alerts', 'serviceDetail'] as const)
    .map((page, i) => ({ ...check, page, surface: String(i) }));
  const groups = groupSurfaceChecks(input);
  expect([...groups.keys()]).toEqual(['overview', 'services', 'serviceDetail', 'serviceErrors', 'errors', 'alerts']);
  expect(groups.get('serviceDetail')).toEqual([input[4], input[6]]);
  expect([...groups.values()].flat()).toHaveLength(input.length);
  expect([...groupSurfaceChecks([input[3]]).keys()]).toEqual(['serviceErrors']);
});

it('rechecks only early alert misses once the matching transition exists', () => {
  const misses = payment.surfaceChecks.map(({ surface }) => ({ surface, detected: false, latencyMs: 30 }));
  expect(lateAlertChecks(payment, misses)).toEqual([]);
  const results = [...misses, { surface: 'alertHistorypaymentFired', detected: true, latencyMs: 50 }];
  expect(lateAlertChecks(payment, results).map(c => c.page).sort()).toEqual(['alerts', 'overview', 'serviceDetail']);
  expect(lateAlertChecks(payment, results.map(r => ({ ...r, error: 'navigation failed' })))).toEqual([]);
  expect(lateAlertChecks(payment, results.map(r => ({ ...r, detected: true })))).toEqual([]);
});

it('revisits a missing incident row only after a fresh firing, incident event and fold row', () => {
  const proof = ['alertHistorypaymentFired', 'incidentEvents_payment', 'incidentFoldRow_payment']
    .map(surface => ({ surface, detected: true, latencyMs: 10 }));
  const miss = { surface: 'incidentListed_payment', detected: false, latencyMs: 20 };
  for (const item of proof) {
    expect(lateAlertChecks(payment, [miss, ...proof.filter(row => row !== item)])).toEqual([]);
  }
  expect(lateAlertChecks(payment, [...proof, miss]).map(c => c.surface)).toEqual([miss.surface]);
  expect(lateAlertChecks(payment, [...proof, { ...miss, detected: true }])).toEqual([]);
  expect(lateAlertChecks(payment, [...proof, { ...miss, error: 'navigation failed' }])).toEqual([]);
});

it('includes active and idle metric names once and never interprets a failed catalog as empty', async () => {
  const metadata = vi.fn().mockResolvedValue([{ name: 'both' }, { name: 'idle' }]);
  const summary = vi.fn().mockResolvedValue({ rows: [{ name: 'both' }, { name: 'active' }] });
  const catalog = { metadata, summary } as unknown as ReturnType<typeof nodeCatalog>;
  expect(await nativeMetrics(catalog)).toEqual(['both', 'idle', 'active']);
  metadata.mockRejectedValue(new Error('denied'));
  expect(await nativeMetrics(catalog)).toEqual(['both', 'active']);
  summary.mockRejectedValue(new Error('failed'));
  await expect(nativeMetrics(catalog)).rejects.toThrow('denied');
});

it('requires fresh, signal-specific evidence for each injection', () => {
  setCurrentDataset('other_data');
  const checks = incidentKqlChecks('payment', payment.expectsIncident!, 1234567);
  expect(checks[0].surface).toBe('alertStatepaymentActive');
  expect('pending').toMatch(new RegExp(checks[0].pattern!));
  expect(checks[1].query).toContain('event_type == "firing"');
  for (const { query } of checks) expect(query).toContain('>= 1234.567');
  for (const { query } of checks) {
    expect(query).toContain('signal_type in ("silent", "traffic_drop")');
  }
  expect(checks[1].query).toContain('dataset="other_data"');
  expect(checks[0].query).toContain('jobId=max');
  expect(checks[1].query).toContain('event_type == "firing"');
  for (const { query } of checks.slice(2)) {
    expect(query).toContain('event_type == "attached"');
    expect(query).toContain('on alert_event_id, fired_at');
    expect(query).not.toContain('"opened"');
  }
  expect(checks[3].query).toContain('last_fire_at');
  expect(checks[3].query).toContain('on incident_id, fired_at');
  expect(() => incidentKqlChecks('payment', payment.expectsIncident!, 0)).toThrow();
});

it('scores passive drift only after a sustained increase with six hours of coverage', () => {
  const rows = (rates: number[]) => rates.flatMap((rate, h) =>
    Array.from({ length: 4 }, (_, i) => ({
      rate, samples: 1000, at: h * 3600 + i * 600, evaluation_id: h + '-' + i,
    })));
  const increasing = rows([0, 0.01, 0.02, 0.03, 0.04, 0.05]);
  expect(risingTrend(increasing, 21600)).toBe(true);
  expect(risingTrend([...increasing.slice(1), increasing[1]], 21600)).toBe(false);
  expect(risingTrend(rows(Array(6).fill(0.14)), 21600)).toBe(false);
  expect(risingTrend(rows([0, 0, 0, 0, 0, 0.5]), 21600)).toBe(false);
  expect(risingTrend(rows([0.6, 0.5, 0.4, 0.3, 0.2, 0.1]), 21600)).toBe(false);
});
