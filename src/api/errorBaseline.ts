// Keep the UI preview and scheduled evaluator on the same policy. A given
// page may compare different time ranges. Only Search commits alert state.
const standard = { prior: 100, current: 20, excess: 3, sigma: 3 };
const thin = { prior: 20, errors: 2, rate: 0.01, ratio: 3, sigma: 2 };
const minimumDelta = 0.005; // 0.5 percentage points
const relativeDelta = 0.25;
// Even a total outage cannot add 25% relative to a baseline above 80%.
const largeDelta = 0.05;
const tolerance = 0.000000000001; // rounding at inclusive effect-size boundaries

interface Sample {
  requests: number;
  errorRate: number;
}

export function errorRateIncreased(now: Sample, prior: Sample | undefined, lowVolume: boolean): boolean {
  if (!prior || !(prior.requests > 0 && now.requests > 0)) return false;
  const { requests: n, errorRate: rate } = now;
  const { requests: m, errorRate: base } = prior;
  if (!(rate >= 0 && rate <= 1 && base >= 0 && base <= 1)) return false;
  const delta = rate - base;
  if (delta + tolerance < minimumDelta ||
      delta + tolerance < Math.min(largeDelta, base * relativeDelta)) return false;
  const pooled = (rate * n + base * m) / (n + m);
  const variance = pooled * (1 - pooled) * (1 / n + 1 / m);
  return (m >= standard.prior && n >= standard.current && n * delta + tolerance >= standard.excess
          && delta ** 2 >= standard.sigma ** 2 * variance) ||
    // Compare rates directly. Reconstructing the integer count by
    // multiplication loses an exact two-error boundary for some volumes.
    (lowVolume && m >= thin.prior && rate >= thin.errors / n && rate >= thin.rate
      && rate + tolerance >= base * thin.ratio && delta ** 2 >= thin.sigma ** 2 * variance);
}

export const pinnedReferenceKql = `| extend pinned=(persisted_status in ("pending", "firing", "resolving")
                      and persisted_ref_n > 0 and isnotnull(persisted_ref_errors) and persisted_ref_errors >= 0
                      and persisted_ref_errors <= persisted_ref_n)`;

/**
 * Health alert policy. Inputs are the same filtered span population in two
 * disjoint windows. Never interpret a missing lookup as a clean service.
 *
 * Use the pooled two-proportion standard error as a volume-sensitive noise
 * floor. Square the comparison after checking direction. Spans within a
 * trace and successive 15m windows are correlated, so this is a heuristic,
 * not a calibrated probability. Keep a practical floor even at high volume.
 *
 * Persist only the pre-change counts for an error episode. On the next run,
 * pending/firing/resolving reuse them even when the rolling lookup has caught
 * up with the outage. Older snapshots have no reference and start unpinned.
 */
export function errorBaselineKql(lowVolume: boolean): string {
  const sensitive = lowVolume ? `
               or (error_n >= ${thin.prior} and curr_errors >= ${thin.errors} and curr_error_rate >= ${thin.rate}
                   and curr_error_rate + ${tolerance.toFixed(12)} >= base_rate * ${thin.ratio} and delta_sq >= ${thin.sigma ** 2} * rate_variance)` : '';
  return `${pinnedReferenceKql}
    | extend error_n=iff(pinned, persisted_ref_n, prev_requests),
             error_count=iff(pinned, persisted_ref_errors, prev_errors)
    | extend base_rate=iff(error_n > 0, error_count / error_n, 0.0),
             pooled_rate=(curr_errors + error_count) / max_of(1.0, curr_requests + error_n)
    | extend rate_delta=curr_error_rate - base_rate,
             rate_variance=pooled_rate * (1.0 - pooled_rate)
                           * (1.0 / max_of(1.0, curr_requests) + 1.0 / max_of(1.0, error_n))
    | extend delta_sq=rate_delta * rate_delta
    | extend error_bad=(curr_requests > 0 and curr_errors >= 0 and curr_errors <= curr_requests
             and error_count >= 0 and error_count <= error_n
             and rate_delta + ${tolerance.toFixed(12)} >= ${minimumDelta}
             and (rate_delta + ${tolerance.toFixed(12)} >= base_rate * ${relativeDelta} or rate_delta + ${tolerance.toFixed(12)} >= ${largeDelta})
             and (
               (error_n >= ${standard.prior} and curr_requests >= ${standard.current}
                and rate_delta * curr_requests + ${tolerance.toFixed(12)} >= ${standard.excess} and delta_sq >= ${standard.sigma ** 2} * rate_variance)${sensitive}
             ))
    | extend error_ref_n=iff(error_bad or pinned, error_n, 0.0),
             error_ref_errors=iff(error_bad or pinned, error_count, 0.0),
             prev_error_rate=base_rate,
             is_persistent=(base_rate >= 0.01 and rate_delta < 0.02 and not(error_bad))`;
}
