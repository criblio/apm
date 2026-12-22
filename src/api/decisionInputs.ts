import { scheduledId } from './applicationScope.js';
import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { vtResultsQuery } from '@criblio/app-utils/vt-results';

export const sources = {
  alerts: scheduledId('home_alerts'),
  attachments: scheduledId('incident_grouper'),
  members: scheduledId('incidents_state'),
  edges: scheduledId('sysarch_dependencies'),
} as const;

// The virtual table can expose only the latest fold even with keepLastN=2.
// Include one preceding membership from the last complete projection. Never
// copy a previously carried row, or anything from a truncated projection.
const inputId = scheduledId('decision_inputs');
// One extra row is a truncation sentinel. Only read cached results.
// Rename the upstream job columns before Search attaches the reader's own metadata.
export const maxRows = 1000;
export const decisionInputs: ProvisionedSearch = {
  id: inputId,
  name: 'Cribl APM - decision inputs',
  description: 'Cribl APM: bounded cached inputs and outcomes for the read-only backend comparison.',
  query: `${vtResultsQuery(Object.values(sources))}
    | project source_job=jobName, source_run=jobId, source_time=_time,
              svc, alert_id, evaluation_id, event_id, event_type, is_canary,
              curr_requests, curr_errors, curr_p95_us, prev_requests, prev_errors, prev_p95_us,
              prev_status, prev_bad, prev_good, prev_fire_count, low_volume,
              prior_ref_n, prior_ref_errors, error_ref_n, error_ref_errors,
              signal_type, alert_status, is_bad, consecutive_bad, consecutive_good, fire_count,
              parent, child, incident_id, alert_event_id, opened_at, last_fire_at,
              status, severity, o_status, o_status_time, o_severity
    | union (
        dataset="$vt_results"
        | where jobName == "${inputId}" and source_job == "${sources.members}" and isnull(carried)
        | join kind=inner (
            dataset="$vt_results" | where jobName == "${inputId}"
            | summarize previous_rows=count() by jobId
            | sort by jobId desc | limit 1 | where previous_rows <= ${maxRows}
          ) on jobId
        | project source_job, source_run, source_time, svc, incident_id, opened_at, last_fire_at,
                  status, severity, o_status, o_status_time, o_severity, carried=true
      )
    | limit ${maxRows + 1}`,
  earliest: '-30m',
  latest: 'now',
  sampleRate: 1,
  schedule: { enabled: true, cronSchedule: '*/5 * * * *', tz: 'UTC', keepLastN: 2 },
};
