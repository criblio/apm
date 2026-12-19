import type { AlertDebounce } from '@criblio/app-utils/alert-state';

/** Epoch seconds matching Search bin(now(), 5m), including on a ten-minute cadence. */
export function evaluationBucket(ms: number) {
  return Math.floor(ms / 300_000) * 300;
}

// Allow a short interval for ingestion and the three aligned input schedules.
export const EARLY_MEASURE_SECONDS = 18;

// Shared by the KQL writer and the independent TypeScript evaluation.
export const health = {
  trafficFloor: 50, trafficRatio: 0.5, latencyRatio: 3,
  latencyUs: 100_000, samples: 20, baselineSamples: 100,
};
export const operation = { latencyRatio: 3, latencyUs: 250_000, baselineSamples: 20 };

/**
 * APM's debounce tunables: the first bad evaluation enters pending, the
 * second fires; three consecutive good evaluations clear resolving → ok.
 * Explicit rather than the framework default so a framework change cannot
 * silently retune APM's alerts.
 */
export const ALERT_DEBOUNCE: Readonly<AlertDebounce> = { fireAfter: 2, clearAfter: 3 };

/** An incident resolves when no member alert is bad and the last firing
 * transition is at least this old (guards flapping). */
export const INCIDENT_RESOLVE_DEBOUNCE_MIN = 10;
/** A resolved incident closes (archives) after this quiet period. Only a
 * closed incident lets a new fire open a fresh incident. */
export const INCIDENT_CLOSE_AFTER_HOURS = 24;
/** Fires with no live incident to attach to are grouped by this time
 * bin — one new incident per bin. Deliberately coarse: a cascade whose
 * services first fire within the same bin collapses to one incident
 * even before the grouping lookup has caught up. */
export const INCIDENT_OPEN_MINUTES = 15;
export const INCIDENT_OPEN_BIN = `${INCIDENT_OPEN_MINUTES}m`;
/** Graph-adjacency attach window W: a fire may join an open incident
 * through a dependency edge only while the incident is YOUNG — cascades
 * propagate in minutes. Without W, one long-open incident with a
 * well-connected member (frontend) absorbs every later, unrelated
 * fault: observed live 2026-08-19 when recommendationCacheFailure's
 * latency fire attached to the 4-hour-old paymentFailure incident.
 * Direct member refires are NOT window-limited (reopen semantics). */
export const INCIDENT_ADJACENCY_WINDOW_MIN = 60;
