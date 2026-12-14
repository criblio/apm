/**
 * The service-level p95-regression arm (the P2 detection gap): pin its
 * gates so threshold drift is deliberate, and pin the baseline-parity
 * requirement — the current-side p95 subquery must apply the same
 * streaming-span filter as prevWindowSummary or services with idle-wait
 * roots read a fake 10x regression.
 */
import { describe, expect, it } from 'vitest';
import { setCurrentDataset } from '@criblio/app-utils/dataset';
import * as Q from '../queries';

setCurrentDataset('otel');

describe('alertEvaluator latency arm', () => {
  const q = Q.alertEvaluator();

  it('fires signal_type="latency" on a 3x + 100ms service p95 regression', () => {
    expect(q).toContain(
      'curr_p95 >= prev_p95 * 3 and curr_p95 >= 100000',
    );
    expect(q).toContain('"latency"');
  });

  it('gates on baseline existence and volume (noise guard)', () => {
    const arm = q.slice(q.indexOf('curr_p95 >= prev_p95 * 3'));
    expect(arm).toContain('prev_p95 > 0');
    expect(arm).toContain('curr_requests >= 20');
    expect(arm).toContain('prev_requests >= 100');
  });

  it('derives debounce input once from the winning signal', () => {
    expect(q).toContain('is_bad=(signal_type != "none")');
  });

  it('filters streams for p95, request counts and error counts in both windows', () => {
    for (const window of [Q.prevWindowSummary(), q.split('// Silent-service')[0]]) {
      expect(window.match(/dur_us < 30000000/g)).toHaveLength(2);
      expect(window).toContain('window_p95=percentile(dur_us, 95)');
      expect(window.indexOf('dur_us < 30000000')).toBeLessThan(window.indexOf('samples=count()'));
      expect(window.lastIndexOf('dur_us < 30000000')).toBeLessThan(window.indexOf('filtered_errors=count()'));
    }
  });

  it('synthesizes driver rows for silent services (the silent arm is reachable)', () => {
    // A fully-down service emits no spans → no summarize row → without
    // the driver union the `curr_requests == 0` silent case can never
    // match a row (proven live 2026-08-20; synthetic blind test showed
    // signal_type="silent" flows once driver rows exist).
    expect(q).toContain('jobName == "criblapm__home_service_summary"');
    expect(q).toContain('join kind=leftanti');
    expect(q).toContain('curr_requests=toreal(0)');
  });

  it('does not let a long-lived stream hide a missing service or inflate the active fleet', () => {
    const driver = q.slice(q.indexOf('// Silent-service'), q.indexOf('| extend curr_error_rate'));
    const anti = driver.slice(driver.indexOf('join kind=leftanti'), driver.indexOf(') on svc'));
    const fleet = driver.slice(driver.lastIndexOf('join kind=inner'), driver.indexOf('current_n=dcount'));
    for (const scan of [anti, fleet]) {
      expect(scan).toMatch(/dur_us=\(toreal\(end_time_unix_nano\)-toreal\(start_time_unix_nano\)\)\/1000\.0\s*\| where dur_us < 30000000\s*\| summarize n=count\(\) by svc/);
    }
    expect(driver).toContain('(baseline_n - current_n) * 3 <= baseline_n');
  });

  it('latency ranks below error_rate and above traffic_drop', () => {
    const caseBlock = q.slice(q.indexOf('signal_type=case('), q.indexOf('is_bad=('));
    const errIdx = caseBlock.indexOf('"error_rate"');
    const latIdx = caseBlock.indexOf('"latency"');
    const dropIdx = caseBlock.indexOf('"traffic_drop"');
    expect(errIdx).toBeGreaterThan(-1);
    expect(latIdx).toBeGreaterThan(errIdx);
    expect(dropIdx).toBeGreaterThan(latIdx);
  });
});
