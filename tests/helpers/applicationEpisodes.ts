import { alertStateKql } from '@criblio/app-utils/alert-state';
import { resources } from '../../src/api/applicationScope';
import { errorBaselineKql } from '../../src/api/errorBaseline';
import { ALERT_DEBOUNCE } from '../../src/api/queries';

// Per thousand requests. The rolling reference catches up with the
// outage. A firing alert must retain its original baseline until recovery.
export const cycles = [
  [80, 80], [80, 150], [80, 80],
  [80, 150], [80, 150], [150, 150],
  [150, 80], [150, 80], [150, 80], [90, 90],
];

// A pure KQL state-machine exercise. The extra rows are controls for a
// service with the same name. One job, no schedules, lookups or exports.
export function applicationEpisodes(count: 1 | 2 | 10) {
  const names = Array.from({ length: count }, (_, i) => {
    const id = i ? 'app-' + String(i).padStart(32, '0') : undefined;
    return resources(id).searchPrefix + 'home_alerts';
  });
  const affected = names[count - 1];
  let query = names.map(name => 'print monitor="' + name + '"')
    .map((row, i) => i ? '| union (' + row + ')' : row).join('\n') + `
    | extend svc="checkout", affected=monitor=="${affected}",
      persisted_status="ok", persisted_ref_n=0.0, persisted_ref_errors=0.0,
      prev_bad=0, prev_good=0, prev_fire_count=0, prev_requests=1000.0,
      curr_requests=1000.0, transitions=""`;
  for (const [prior, current] of cycles) {
    query += `
      | extend prev_errors=iff(affected, ${prior}.0, 80.0), curr_errors=iff(affected, ${current}.0, 80.0)
      | extend curr_error_rate=curr_errors/curr_requests
      ${errorBaselineKql(false)}
      | extend prev_status=persisted_status, is_bad=error_bad
      ${alertStateKql(ALERT_DEBOUNCE)}
      | extend persisted_status=alert_status, prev_bad=consecutive_bad,
               prev_good=consecutive_good, prev_fire_count=fire_count,
               persisted_ref_n=error_ref_n, persisted_ref_errors=error_ref_errors,
               transitions=strcat(transitions, transitioned_to, "/")`;
  }
  query += ' | project monitor, svc, transitions, fire_count, alert_status, error_ref_n | limit ' + (count + 1);
  return { query, affected, names };
}
