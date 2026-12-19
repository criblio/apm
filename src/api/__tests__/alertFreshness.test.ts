import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertReadPlan, newestAlertRows } from '../alertFreshness';
import { configureProvisioning } from '../provisioningSettings';
import { listCurrentAlerts, serviceAlertStatus } from '../panelCache';
import { runQuery } from '../cribl';

vi.mock('../cribl', () => ({ runQuery: vi.fn() }));

const bucket = 1_800_000_000;
const at = (seconds: number) => (bucket + seconds) * 1000;
const job = (seconds: number) => 'criblapm__home_alerts.' + at(seconds) + '.run';
const old = { jobId: job(-155), svc: 'api', alert_status: 'ok', apm_direct: false };
const evaluation = 'criblapm-eval:' + bucket;
function snapshot(svc: string) {
  const alert_id = 'auto:health:' + svc;
  return {
    apm_direct: true, snapshot_size: '2', evaluation_id: evaluation,
    svc, alert_id, event_id: 'criblapm:alert:' + evaluation + ':' + alert_id,
    alert_status: 'firing', event_type: 'firing', curr_requests: '300', curr_errors: '90',
  };
}
const api = snapshot('api'), worker = snapshot('worker');

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  configureProvisioning({});
});

describe('alert visibility before publication', () => {
  it('adds only the exact current evaluation in the gap between commit and scheduled delivery', () => {
    const plan = alertReadPlan(at(60), 5, 'history');
    expect(plan.bucket).toBe(bucket);
    expect(plan.query).toContain('dataset="$vt_results"');
    expect(plan.query).toContain('dataset="history"');
    expect(plan.query).toContain('evaluation_id == "' + evaluation + '"');
    expect(plan.query).toContain('isnull(is_canary)');
    expect(plan.query).not.toMatch(/\|\s*export/);
    expect(alertReadPlan(at(18), 5, 'history').bucket).toBe(bucket);
    expect(alertReadPlan(at(179), 10, 'history').bucket).toBe(bucket);
    for (const cached of [
      alertReadPlan(at(17), 5, 'history'), alertReadPlan(at(59), 10, 'history'), alertReadPlan(at(210), 5, 'history'), alertReadPlan(at(270), 10, 'history'),
      alertReadPlan(at(65), 5), alertReadPlan(at(65), 1, 'history'),
      alertReadPlan(at(365), 10, 'history'),
    ]) expect(cached.query).toBe(cached.cache);
    expect(() => alertReadPlan(at(90), 5, 'bad" | limit 1')).toThrow();
  });

  it('switches atomically and prefers the saved publication once available', () => {
    const published = [api, worker].map(r => ({ ...r, jobId: job(135), apm_direct: false }));
    expect(newestAlertRows([old, api, worker], bucket)).toEqual([api, worker]);
    expect(newestAlertRows([old, api, worker], bucket, 'api')).toEqual([api]);
    expect(newestAlertRows([old, api, worker, ...published], bucket)).toEqual(published);
    expect(newestAlertRows([api, worker, published[0]], bucket)).toEqual([api, worker]);
    expect(() => newestAlertRows([published[0]])).toThrow(/Incomplete/);
    expect(newestAlertRows([old, { ...old, jobId: job(-400) }])).toEqual([old]);
  });

  it('keeps prior evidence for incomplete, duplicate or invalid commits, including service badges', () => {
    for (const rows of [[api], [api, api], ...[
      { snapshot_size: 3 }, { evaluation_id: 'other' }, { alert_status: 'unknown' },
      { event_id: 'forged' }, { curr_errors: '301' }, { curr_requests: null },
      { event_type: 'unknown' }, { apm_direct: 'true' },
    ].map(change => [api, { ...worker, ...change }])]) {
      expect(newestAlertRows([old, ...rows], bucket, 'api')).toEqual([old]);
      expect(() => newestAlertRows(rows, bucket)).toThrow(/Incomplete/);
    }
  });

  it('uses a single normal page read and can fall back on an explicit denial only', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(90));
    configureProvisioning({ dataset: 'spans', eventDataset: 'history', searchCadence: '5m' });
    const read = vi.mocked(runQuery);
    read.mockResolvedValueOnce([old, api, worker]);
    expect(await serviceAlertStatus('api')).toBe('firing');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]).toContain('dataset="history"');
    read.mockRejectedValueOnce(Error('HTTP 403')).mockResolvedValueOnce([old]);
    expect(await listCurrentAlerts()).toMatchObject([{ service: 'api', alertStatus: 'ok' }]);
    expect(read.mock.calls[2][0]).not.toContain('dataset="history"');
    read.mockRejectedValueOnce(Error('Timeout'));
    await expect(listCurrentAlerts()).rejects.toThrow('Timeout');
    expect(read).toHaveBeenCalledTimes(4);
  });
});
