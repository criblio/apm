import { kqlDatasetId } from '@criblio/app-utils/kql';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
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
 *   3. Dataset — `record_kind:'incident'` opened/attached events exist
 *      for the service.
 *   4. Read model — the state fold has a live row for the service.
 */
import { ALERT_EVENT_DATATYPE, generatedDatatypePredicate } from '../src/api/generatedEventContract.js';
import type { KqlCheck, ScenarioDeclaration, SurfaceCheck } from './types.js';

export function incidentSurfaceChecks(svc: string): SurfaceCheck[] {
  return [
    {
      surface: `incidentListed_${svc}`,
      page: 'alerts',
      locator: `table tr:has-text("${svc}"):is(:has-text("Open"), :has-text("Investigating"), :has-text("Identified"))`,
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
      locator: `h2:has-text("Services") ~ * a:has-text("${svc}"), table a:has-text("${svc}")`,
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
  const event = `dataset="${kqlDatasetId(getCurrentDataset())}" | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where toreal(_time) >= ${since} and (isnull(is_canary) or tostring(is_canary) != "true")`;
  const signal = `svc == "${svc}" and signal_type in (${expected.signals.map(s => JSON.stringify(s)).join(', ')})`;
  const latest = (job: string) => `dataset="$vt_results" | where jobName == "${job}"
    | join kind=inner (dataset="$vt_results" | where jobName == "${job}" | summarize jobId=max(tostring(jobId))) on jobId`;
  const polling = { earliest: '-1h', latest: 'now', pollIntervalMs: 30_000 };
  return [
    {
      ...polling,
      surface: `alertState${expected.label}Firing`,
      query: `${latest('criblapm__home_alerts')} | where toreal(_time) >= ${since} and ${signal} | project alert_status`,
      assertion: 'fieldMatches',
      field: 'alert_status',
      pattern: '^(firing|pending)$',
      timeoutMs: (expected.timeoutMinutes ?? 8) * 60_000,
    },
    {
      ...polling,
      surface: `alertHistory${expected.label}Fired`,
      query: `${event} | where producer == "criblapm__home_alerts" and record_kind == "evaluation"
        and event_type == "firing" and ${signal}`,
      assertion: 'rowCountGt0',
      timeoutMs: (expected.timeoutMinutes ?? 10) * 60_000,
    },
    {
      ...polling,
      surface: `incidentEvents_${svc}`,
      query: `${event} | where record_kind == "incident" and event_type in ("opened", "attached") and services == "${svc}"`,
      assertion: 'rowCountGt0',
      timeoutMs: 12 * 60_000,
    },
    {
      ...polling,
      surface: `incidentFoldRow_${svc}`,
      query: `${latest('criblapm__incidents_state')} | where svc == "${svc}" and toreal(last_fire_at) >= ${since} | project status`,
      assertion: 'fieldMatches',
      field: 'status',
      pattern: '^(open|investigating|identified)$',
      timeoutMs: 12 * 60_000,
    },
  ];
}
