import type { HttpClient, ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { recentScheduledJobs } from '../src/api/handoffReadiness.js';
import { metricExport } from '../src/api/scheduledResults.js';
import { searchLoadReport, type Job } from './searchLoadReport.js';

// Keep job IDs in memory only. Emit aggregates that can be shared without
// sending identities, queries, dataset names, job IDs or telemetry.
export function observer(plan: ProvisionedSearch[], start: number, end: number) {
  const jobs = new Map<string, Job>();
  const interactive = new Map<string, number>();
  const exports = new Map<string, Awaited<ReturnType<typeof metricExport>>>();
  let samples = 0, incompletePages = 0;
  const inWindow = (job: Job) => job.timeCreated >= start && job.timeCreated < end;
  return {
    async sample(http: HttpClient) {
      const scheduled: Job[] = await recentScheduledJobs(http);
      const page = await http.get('/m/default_search/search/jobs?type=standard&offset=0&limit=200&sortExp=timeCreated&sortDir=desc') as {
        items: Job[]; count: number; totalCount: number; offset: number;
      };
      if (!Array.isArray(page.items) || page.items.length !== page.count || page.offset !== 0 ||
          !Number.isSafeInteger(page.totalCount) || page.totalCount < page.count) throw Error('Invalid Search History');
      // "standard" also includes API traffic. This delay is a proxy for the
      // interactive queue, never a measurement of a particular page.
      if (page.totalCount > page.count && inWindow(page.items.at(-1)!)) incompletePages++;
      for (const job of page.items) {
        if (job.type !== 'standard' || !job.id || !inWindow(job) || !Number.isFinite(job.timeStarted)) continue;
        const delay = job.timeStarted! - job.timeCreated;
        if (delay >= 0) interactive.set(job.id, delay);
      }
      samples++;
      // Read only fresh metric job statistics, serially. Never run KQL,
      // backfill, force a schedule or fetch non-export results.
      for (const job of scheduled) {
        if (!inWindow(job) || !job.id || job.type !== 'scheduled') continue;
        const want = plan.find(s => job.id.startsWith(s.id + '.') && job.query === s.query);
        if (!want) continue;
        jobs.set(job.id, { id: job.id, query: want.query, status: job.status, timeCreated: job.timeCreated,
          timeStarted: job.timeStarted, timeCompleted: job.timeCompleted, cpuMetrics: job.cpuMetrics });
        if (job.status === 'completed' && want.query.includes('| export to metrics') && !exports.has(job.id)) {
          try { exports.set(job.id, await metricExport(http, job.id)); }
          catch { /* A missing statistic remains unknown. Retry only while the job is visible. */ }
        }
      }
    },
    report() {
      const delays = Array.from(interactive.values()).sort((a, b) => a - b);
      const percentile = (p: number) => delays.length ? delays[Math.ceil(p * delays.length) - 1] : null;
      const summary = searchLoadReport(plan, [...jobs.values()]);
      return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), samples,
        standardJobs: { timed: delays.length, p50StartDelayMs: percentile(0.5), p95StartDelayMs: percentile(0.95), incompletePages },
        scheduledStartsPerDay: summary.scheduledStartsPerDay,
        rows: summary.rows.map(row => {
          if (!plan.find(s => s.id === row.id)?.query.includes('| export to metrics')) return row;
          const stats = Array.from(exports).filter(([id]) => id.startsWith(row.id + '.')).map(([, stat]) => stat);
          return { ...row, verifiedExports: stats.length, unknownExports: row.completed - stats.length,
            eventsOut: stats.length ? stats.reduce((n, stat) => n + stat.out, 0) : null,
            exportBytes: stats.length ? stats.reduce((n, stat) => n + stat.bytes, 0) : null,
            dropped: stats.length ? stats.reduce((n, stat) => n + stat.dropped, 0) : null };
        }) };
    },
  };
}
