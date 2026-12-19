import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { scheduleStartsPerDay } from '../src/api/scheduleVolume.js';

export interface Job {
  type?: string;
  id: string;
  query: string;
  status: string;
  timeCreated: number;
  timeStarted?: number;
  timeCompleted?: number;
  cpuMetrics?: { totalCPUSeconds?: number };
}

function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return Number(((values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2).toFixed(3));
}

// Repeated snapshots can include the same completed job. Keep its last
// observation. Exclude runs of an older query under the same saved ID.
export function searchLoadReport(plan: Pick<ProvisionedSearch, 'id' | 'query' | 'schedule'>[], jobs: Job[]) {
  const distinct = [...new Map(jobs.map(j => [j.id, j])).values()];
  const rows = plan.map(search => {
    const runs = distinct.filter(j => j.id.startsWith(search.id + '.') && j.query === search.query);
    const complete = runs.filter(j => j.status === 'completed');
    const delay: number[] = [], elapsed: number[] = [], cpu: number[] = [];
    for (const job of complete) {
      const { timeCreated: due, timeStarted: start, timeCompleted: end } = job;
      const seconds = job.cpuMetrics?.totalCPUSeconds;
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) cpu.push(seconds);
      if (typeof start === 'number' && typeof end === 'number' && Number.isFinite(due) &&
          Number.isFinite(end) && start >= due && end >= start) {
        delay.push((start - due) / 1000);
        elapsed.push((end - start) / 1000);
      }
    }
    return {
      id: search.id, startsPerDay: scheduleStartsPerDay(search.schedule), completed: complete.length,
      failed: runs.filter(j => j.status === 'failed').length,
      canceled: runs.filter(j => j.status === 'canceled').length,
      timed: delay.length, medianStartDelaySec: median(delay), medianRunSec: median(elapsed),
      cpuSamples: cpu.length, medianCpuSec: median(cpu),
      observedCpuSec: cpu.length ? Number(cpu.reduce((sum, seconds) => sum + seconds, 0).toFixed(3)) : null,
    };
  });
  return { scheduledStartsPerDay: rows.reduce((n, row) => n + row.startsPerDay, 0), rows };
}
