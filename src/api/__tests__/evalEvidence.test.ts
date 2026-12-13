import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { expect, it } from 'vitest';
import { risingTrend } from '../../../eval/scenarios/leakFingerprint';
import { incidentKqlChecks } from '../../../eval/incidentChecks';
import payment from '../../../eval/scenarios/paymentUnreachable';

it('requires fresh, signal-specific evidence for each injection', () => {
  setCurrentDataset('other_data');
  const checks = incidentKqlChecks('payment', payment.expectsIncident!, 1234567);
  for (const { query } of checks) expect(query).toContain('>= 1234.567');
  for (const { query } of checks.slice(0, 2)) {
    expect(query).toContain('signal_type in ("silent", "traffic_drop")');
  }
  expect(checks[1].query).toContain('dataset="other_data"');
  expect(checks[0].query).toContain('jobId=max');
  expect(checks[1].query).toContain('event_type == "firing"');
  expect(checks[3].query).toContain('last_fire_at');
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
