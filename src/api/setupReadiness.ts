import { scheduledId } from './applicationScope.js';
import { groupedLatency } from './latencySchedules';
import { sources } from './decisionInputs';
import type { SearchRow } from './handoffPlan';
import { recentScheduledJobs } from './handoffReadiness';
import { planOnly, type HttpClient } from './provisioner';
import { scheduleStartsPerDay } from './scheduleVolume';

type Preview = Awaited<ReturnType<typeof planOnly>>;
type Run = Awaited<ReturnType<typeof recentScheduledJobs>>[number];

export function ownerSummary(current: SearchRow[]) {
  const counts = { app: 0, member: 0, unknown: 0 };
  for (const row of current) {
    if (row.appOwner?.appId === 'apm' && row.appOwner.installationId) counts.app++;
    else if (!row.appOwner && row.user) counts.member++;
    else counts.unknown++;
  }
  return counts;
}

export function workload({ plan, backend }: Pick<Preview, 'plan' | 'backend'>) {
  const alerts = plan.find(row => row.id === sources.alerts);
  return {
    count: plan.filter(row => row.schedule.enabled).length,
    starts: plan.reduce((n, row) => n + scheduleStartsPerDay(row.schedule), 0),
    metrics: plan.filter(row => row.schedule.enabled && row.query.includes('| export to metrics')).length,
    backendStarts: backend && alerts ? 2 * scheduleStartsPerDay(alerts.schedule) : 0,
  };
}

const stages: Record<string, string> = {
  [scheduledId('home_service_summary')]: 'Service summary',
  [scheduledId('svc_operations')]: 'Operations',
  [sources.edges]: 'Dependencies',
  [sources.alerts]: 'Alert results',
  [sources.attachments]: 'Incident grouping',
  [sources.members]: 'Incident state',
  [scheduledId('incidents_export')]: 'Incident lookup',
};

// History is bounded and subject to visibility. Absence is inconclusive.
// An older completion cannot hide a failed or pending run of the same ID.
export function runChecks({ plan, actions }: Pick<Preview, 'plan' | 'actions'>, jobs: Run[], now: number) {
  const matched = new Set(actions.flatMap(a => a.kind === 'noop' ? [a.want.id] : []));
  return plan.filter(row => row.schedule.enabled && (stages[row.id] || row.query.includes('| export to metrics'))).map(row => {
    const label = stages[row.id] ?? (groupedLatency(row)
      ? 'Metrics · ' + (row.id.includes('_op_') ? 'operation' : 'service') + ' latency p50, p95, p99'
      : row.id.replace(scheduledId('metric_'), 'Metrics · ').replaceAll('_', ' '));
    const runs = jobs.filter(job => job.id.startsWith(row.id + '.'));
    const job = runs[0]; // recentScheduledJobs checks newest-first ordering
    const starts = scheduleStartsPerDay(row.schedule);
    const result = (detail: string, ok = false) => ({ label, detail, ok, id: row.id });
    if (!matched.has(row.id)) return result('Review the provisioning diff');
    if (!starts) return result('Schedule disabled');
    if (!job || job.query !== row.query || runs[1]?.timeCreated === job.timeCreated) {
      return result('No verified latest run visible. Check Search History and private job access');
    }
    if (job.status === 'failed' || job.status === 'canceled') return result('Run ' + job.status + '. Inspect Search History');
    if (job.timeCreated > now + 5000 || now - job.timeCreated > 2 * 86_400_000 / starts) {
      return result('Stale or unexpected start time. Check scheduling and queue delay');
    }
    if (job.status !== 'completed') return result('Awaiting completion. Check again after the next cycle');
    if (!Number.isFinite(job.timeCompleted) || job.timeCompleted < job.timeCreated || job.timeCompleted > now + 5000) {
      return result('Could not verify completion time');
    }
    return result('Completed ' + new Date(job.timeCompleted).toLocaleTimeString(undefined, { timeZoneName: 'short' }), true);
  });
}

export async function checkRecentRuns(http: HttpClient) {
  const preview = await planOnly(http);
  const jobs = await recentScheduledJobs(http);
  return runChecks(preview, jobs, Date.now());
}
