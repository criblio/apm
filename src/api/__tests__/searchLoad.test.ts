import { describe, expect, it } from 'vitest';
import { searchLoadReport } from '../../../scripts/searchLoadReport';
import { getProvisioningPlan } from '../provisionedSearches';
import { configureProvisioning } from '../provisioningSettings';

const search = { id: 'test', query: 'never print this', schedule: {
  enabled: true, cronSchedule: '2-59/5 * * * *', tz: 'UTC', keepLastN: 2,
} };
const job = { id: 'test.1', status: 'completed', query: search.query, timeCreated: 1000,
  timeStarted: 12000, timeCompleted: 14000, cpuMetrics: { totalCPUSeconds: 0.3 } };

describe('scheduled load audit', () => {
  it('counts the enabled five-minute plan including offsets, hourly and daily jobs', () => {
    configureProvisioning({ searchCadence: '5m', metricsEmit: true });
    const plan = getProvisioningPlan();
    const report = searchLoadReport(plan, []);
    expect(report.scheduledStartsPerDay).toBe(7926);
    expect(report.rows.filter(row => row.startsPerDay === 288)).toHaveLength(27);
    expect(report.rows.every(row => row.medianCpuSec === null)).toBe(true);
  });

  it('reports only current matching jobs and separates start delay from execution', () => {
    const report = searchLoadReport([search], [job, job,
      { ...job, id: 'test.2', timeStarted: 10000, cpuMetrics: { totalCPUSeconds: 0.7 } },
      { ...job, id: 'test.3', status: 'failed' }, { ...job, id: 'test.4', status: 'canceled' },
      { ...job, id: 'test.5', timeCompleted: 3000, cpuMetrics: undefined },
      { ...job, id: 'test.6', query: 'prior' }, { ...job, id: 'test_extra.1' }]);
    expect(report.rows[0]).toEqual({ id: 'test', startsPerDay: 288, completed: 3, timed: 2,
      failed: 1, canceled: 1, medianStartDelaySec: 10, medianRunSec: 3, cpuSamples: 2, medianCpuSec: 0.5, observedCpuSec: 1 });
    expect(JSON.stringify(report)).not.toContain(search.query);
  });

  it('distinguishes disabled schedules from unknown frequencies', () => {
    const plan = (cronSchedule: string, enabled = true) =>
      [{ ...search, schedule: { ...search.schedule, cronSchedule, enabled } }];
    expect(searchLoadReport(plan('*/5 * * * *', false), []).scheduledStartsPerDay).toBe(0);
    for (const cron of ['0 0 * * 0', '*/0 * * * *', '0 26 * * *', '55-40/5 * * * *']) {
      expect(() => searchLoadReport(plan(cron), [])).toThrow();
    }
  });
});
