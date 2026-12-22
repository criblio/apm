import { getEventDataset } from '../src/api/eventDataset.js';
/**
 * Standard incident-layer checks (P4.4), appended by the engine to any
 * scenario declaring an expected incident. One definition instead of
 * 9+ hand-copied blocks, so the incident contract's eval coverage can't
 * drift per scenario.
 *
 * Layers covered:
 *   1. Alerts page — the Incidents section lists a live incident whose
 *      services include the scenario's service (the "Open" tag only
 *      appears in the Incidents table, so the row locator can't match
 *      the Episodes/Currently-Active tables).
 *   2. Incident drill-in page — Summary + Services sections render for
 *      that incident (navigation handled by the engine's `incident`
 *      page type).
 *   3. Dataset — a system attachment references the exact firing event.
 *   4. Read model — the latest fold shows that incident and fire time.
 */
import { scheduledId } from '../src/api/applicationScope.js';
import { ALERT_EVENT_DATATYPE, generatedDatatypePredicate, INCIDENT_GROUPER_PRODUCER } from '../src/api/generatedEventContract.js';
import type { KqlCheck, ScenarioDeclaration, SurfaceCheck } from './types.js';
import { incidentFor } from './serviceCells.js';

export function incidentSurfaceChecks(svc: string): SurfaceCheck[] {
  return [
    {
      surface: `incidentListed_${svc}`,
      page: 'alerts',
      locator: incidentFor(svc),
      assertion: 'countGt0',
      // The incident materializes ~6-8 min after the alert fires
      // (grouper +3 cycle → fold +4 → export). The Alerts page
      // auto-refreshes every 30s, so polling the DOM is enough.
      timeoutMs: 10 * 60_000,
    },
    {
      surface: `incidentPageSummary_${svc}`,
      page: 'incident',
      locator: 'h2:has-text("Summary")',
      assertion: 'visible',
      timeoutMs: 30_000,
    },
    {
      surface: `incidentPageMember_${svc}`,
      page: 'incident',
      locator: `h2:has-text("Services") ~ table a:text-is(${JSON.stringify(svc)})`,
      assertion: 'countGt0',
      timeoutMs: 30_000,
    },
  ];
}

// Limit both the firing and its downstream evidence to the current
// injection. A previous payment fault can leave a valid but unrelated row
// in the two retained Search runs or the same incident open for hours.
export function incidentKqlChecks(
  svc: string,
  expected: NonNullable<ScenarioDeclaration['expectsIncident']>,
  activatedAtMs: number,
): KqlCheck[] {
  if (!/^[\w.-]+$/.test(svc) || !Number.isSafeInteger(activatedAtMs) || activatedAtMs <= 0) {
    throw new Error('Missing service or verified fault activation');
  }
  const since = activatedAtMs / 1000;
  const event = `dataset="${getEventDataset()}" | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where toreal(_time) >= ${since} and (isnull(is_canary) or tostring(is_canary) != "true")`;
  const signal = `svc == "${svc}" and signal_type in (${expected.signals.map(s => JSON.stringify(s)).join(', ')})`;
  const firing = `${event} | where producer == "${scheduledId('home_alerts')}" and record_kind == "evaluation"
    and event_type == "firing" and ${signal} and isnotempty(event_id)
    | project alert_event_id=tostring(event_id), fired_at=toreal(_time)`;
  const attachment = `${event} | where record_kind == "incident" and event_type == "attached"
    and services == "${svc}" and producer == "${INCIDENT_GROUPER_PRODUCER}" and author == "system"
    and isnotempty(incident_id) and event_id == strcat(incident_id, ":attach:", alert_event_id)
    | project incident_id=tostring(incident_id), alert_event_id=tostring(alert_event_id), fired_at=toreal(_time)
    | join kind=inner (${firing}) on alert_event_id, fired_at
    | project incident_id, fired_at`;
  const latest = (job: string) => `dataset="$vt_results" | where jobName == "${job}"
    | join kind=inner (dataset="$vt_results" | where jobName == "${job}" | summarize jobId=max(tostring(jobId))) on jobId`;
  const polling = { earliest: '-1h', latest: 'now', pollIntervalMs: 30_000 };
  return [
    {
      ...polling,
      surface: `alertState${expected.label}Active`,
      query: `${latest(scheduledId('home_alerts'))} | where toreal(_time) >= ${since} and ${signal} | project alert_status`,
      assertion: 'fieldMatches',
      field: 'alert_status',
      pattern: '^(firing|pending)$',
      timeoutMs: (expected.timeoutMinutes ?? 8) * 60_000,
    },
    {
      ...polling,
      surface: `alertHistory${expected.label}Fired`,
      query: `${firing} | limit 1`,
      assertion: 'rowCountGt0',
      timeoutMs: (expected.timeoutMinutes ?? 10) * 60_000,
    },
    {
      ...polling,
      surface: `incidentEvents_${svc}`,
      query: `${attachment} | limit 1`,
      assertion: 'rowCountGt0',
      timeoutMs: 12 * 60_000,
    },
    {
      ...polling,
      surface: `incidentFoldRow_${svc}`,
      query: `${latest(scheduledId('incidents_state'))} | where svc == "${svc}" and toreal(last_fire_at) >= ${since}
        | project incident_id=tostring(incident_id), fired_at=toreal(last_fire_at), status
        | join kind=inner (${attachment}) on incident_id, fired_at | project status | limit 1`,
      assertion: 'fieldMatches',
      field: 'status',
      pattern: '^(open|investigating|identified)$',
      timeoutMs: 12 * 60_000,
    },
  ];
}
