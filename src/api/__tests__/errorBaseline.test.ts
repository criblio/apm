import { describe, expect, it } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/backend-state';
import { errorSamples } from '../../../tests/helpers/errorSamples';
import { errorRateIncreased } from '../errorBaseline';
import { getProvisioningPlan } from '../provisionedSearches';
import { setStreamFilterEnabled } from '../streamFilter';
import { alertEvaluator, prevWindowSummary } from '../queries';

describe('error rate changes', () => {
  for (const [label, m, before, n, now, normal, low] of errorSamples) {
    it(label, () => {
      const prior = { requests: m, errorRate: m ? before / m : 0 };
      const current = { requests: n, errorRate: n ? now / n : 0 };
      expect(errorRateIncreased(current, prior, false)).toBe(normal);
      expect(errorRateIncreased(current, prior, true)).toBe(low);
    });
  }

  it('ignores invalid and missing observations', () => {
    const current = { requests: 300, errorRate: 0.5 };
    expect(errorRateIncreased(current, undefined, true)).toBe(false);
    for (const errorRate of [NaN, -0.01, 1.1]) {
      expect(errorRateIncreased(current, { ...current, errorRate }, true)).toBe(false);
    }
  });

  it('compares equal periods independent of the browser trace filter', () => {
    setCurrentDataset('otel');
    const plan = getProvisioningPlan();
    const prev = plan.find(row => row.id === 'criblapm__home_alerts_prev');
    const curr = plan.find(row => row.id === 'criblapm__home_alerts');
    expect(prev).toMatchObject({ earliest: '-75m', latest: '-1h' });
    expect(curr).toMatchObject({ earliest: '-15m', latest: 'now' });
    expect(curr?.query).toContain('curr_requests / prev_requests, 1.0');
    setStreamFilterEnabled(false);
    try {
      expect(prevWindowSummary()).toBe(prev?.query);
      expect(alertEvaluator()).toBe(curr?.query);
    } finally {
      setStreamFilterEnabled(true);
    }
  });

  it('uses fresh lookup counts and stores the original reference for open episodes', () => {
    setCurrentDataset('otel');
    const q = alertEvaluator();
    expect(prevWindowSummary()).toContain('baseline_at=toreal(now())');
    expect(q).toContain('reference_age >= 0 and reference_age <= 1200');
    expect(q).toContain('persisted_ref_n=max(toreal(error_ref_n))');
    expect(q).toContain('persisted_ref_errors=max(toreal(error_ref_errors))');
    expect(q.slice(q.lastIndexOf('| project'))).toContain('error_ref_n, error_ref_errors');
    expect(q).toContain('error_bad, "error_rate"');
    expect(q).not.toContain('curr_err_pct >= 5');
  });
});
