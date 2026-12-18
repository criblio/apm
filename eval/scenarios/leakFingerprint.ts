import { activeAlertFor } from '../serviceCells.js';
import { kqlDatasetId } from '@criblio/app-utils/kql';
import { getEventDataset } from '../../src/api/eventDataset.js';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import type { ScenarioDeclaration } from '../types.js';
import { runQuery } from '../../tests/helpers/apmApp.js';
import { generatedDatatypePredicate, ALERT_EVENT_DATATYPE } from '../../src/api/generatedEventContract.js';

// This is an exposure check for a passive exercise. A good linear fit
// over six hours cannot establish a leak or justify restarting a pod.
export function risingTrend(rows: Record<string, unknown>[], endSec: number): boolean {
  const hours = Array.from({ length: 6 }, () => new Map<string, number>());
  for (const row of rows) {
    const hour = hours[6 + Math.floor((Number(row.at) - endSec) / 3600)];
    const rate = Number(row.rate);
    if (hour && row.evaluation_id && Number(row.samples) >= 20 &&
        row.rate != null && row.rate !== '' && rate >= 0 && rate <= 1) {
      hour.set(String(row.evaluation_id), rate);
    }
  }
  // At least four distinct evaluations per hour, including at 10m cadence.
  if (hours.some(hour => hour.size < 4)) return false;
  const rates = hours.map(hour => [...hour.values()].reduce((sum, n) => sum + n, 0) / hour.size);
  const mean = rates.reduce((sum, r) => sum + r, 0) / rates.length;
  const mid = (rates.length - 1) / 2;
  const xx = rates.reduce((sum, _, i) => sum + (i - mid) ** 2, 0);
  const yy = rates.reduce((sum, r) => sum + (r - mean) ** 2, 0);
  const xy = rates.reduce((sum, r, i) => sum + (i - mid) * (r - mean), 0);
  const change = (xy / xx) * (rates.length - 1);
  return change >= 0.005 && yy > 0 && xy ** 2 / (xx * yy) >= 0.7;
}

export async function observeFrontend(): Promise<string | undefined> {
  const endSec = Math.floor(Date.now() / 1000);
  const rows = await runQuery(`dataset="${getEventDataset()}" | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where record_kind == "evaluation" and producer == "criblapm__home_alerts"
      and alert_id == "auto:health:frontend" and (isnull(is_canary) or tostring(is_canary) != "true")
    | project at=toreal(_time), rate=curr_error_rate, samples=curr_requests, evaluation_id`,
  '-7h', 'now', 500, 300_000);
  if (!risingTrend(rows, endSec)) return 'No sustained increase or insufficient filtered coverage over six hours';
  const pods = await runQuery(`dataset="${kqlDatasetId(getCurrentDataset())}" | where isnotnull(end_time_unix_nano)
    | where tostring(resource.attributes['service.name']) == "frontend"
    | summarize newest=max(tostring(resource.attributes['k8s.pod.start_time']))`, '-5m', 'now');
  const newest = Date.parse(String(pods[0]?.newest));
  if (!(newest > 0 && newest <= (endSec - 6 * 3600) * 1000)) return 'Frontend pod continuity unverified';
}

const scenario: ScenarioDeclaration = {
  name: 'leakFingerprint',
  expectedService: 'frontend',
  observe: observeFrontend,
  telemetryWaitMs: 0,
  cooldownMs: 0,
  surfaceChecks: [{
    surface: 'alertsPageFrontend',
    page: 'alerts',
    locator: activeAlertFor('frontend'),
    assertion: 'countGt0',
    timeoutMs: 60_000,
  }],
  investigator: {
    prompt: 'Assess frontend errors over the last six hours. Is the rate stable or changing? ' +
      'Check pod history and downstream failures. Cite evidence, uncertainty and a verification step.',
    expectedRootCausePattern: 'trend|steady (increase|rise)|climb|drift|increasing|rising',
    waitMs: 12 * 60_000,
  },
};
export default scenario;
