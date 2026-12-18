import { nextAlertCounters, nextAlertState, type AlertStatus } from '@criblio/app-utils/alert-state';
import { errorRateIncreased } from '../src/api/errorBaseline.js';
import {
  ALERT_DEBOUNCE, health, operation, INCIDENT_OPEN_MINUTES, INCIDENT_CLOSE_AFTER_HOURS,
  INCIDENT_ADJACENCY_WINDOW_MIN, INCIDENT_RESOLVE_DEBOUNCE_MIN,
} from '../src/api/decisionPolicy.js';
import type { IncidentStatus, IncidentSeverity } from '../src/api/generatedEventContract.js';

type Counts = { requests: number; errors: number };
type Window = Counts & { p95Us: number };
export interface Observation {
  kind: 'service' | 'operation';
  current: Window;
  reference: Window;
  prior: { status: AlertStatus; bad: number; good: number; fires: number; pinned?: Counts };
  lowVolume: boolean;
}

function rate({ requests, errors }: Counts) {
  return { requests, errorRate: errors / requests };
}

/** One step from the pre-commit counters. Never use the writer's answer as input. */
export function evaluateAlert({ kind, current, reference, prior, lowVolume }: Observation) {
  const pinned = prior.status !== 'ok' && prior.pinned;
  const base = pinned || reference;
  const traffic = reference.requests >= health.trafficFloor;
  let signal = 'none';
  if (kind === 'operation') {
    // A missing operation with an open alert gets a zero-latency recovery row.
    if (reference.p95Us > 0 && reference.requests >= operation.baselineSamples &&
        current.p95Us >= operation.latencyUs && current.p95Us >= reference.p95Us * operation.latencyRatio) {
      signal = 'latency';
    }
  } else if (traffic && !current.requests) {
    signal = 'silent';
  } else if (base.requests && current.requests && errorRateIncreased(rate(current), rate(base), lowVolume)) {
    signal = 'error_rate';
  } else if (current.requests >= health.samples && reference.requests >= health.baselineSamples &&
      reference.p95Us > 0 && current.p95Us >= health.latencyUs &&
      current.p95Us >= reference.p95Us * health.latencyRatio) {
    signal = 'latency';
  } else if (traffic && current.requests / reference.requests <= health.trafficRatio) {
    signal = 'traffic_drop';
  } else if (!reference.requests) {
    // Missing or stale comparison data cannot prove a recovery.
    return null;
  }

  const isBad = signal !== 'none';
  if (kind === 'operation' && !isBad && prior.status === 'ok') return null;
  const counters = nextAlertCounters(isBad, prior.bad, prior.good);
  const step = nextAlertState({ prevStatus: prior.status, isBad, ...counters }, ALERT_DEBOUNCE);
  const carry = signal === 'error_rate' || pinned;
  return {
    is_bad: isBad, signal_type: kind === 'operation' ? 'latency' : signal,
    alert_status: step.status, event_type: step.transitionedTo || ('evaluated' as const),
    consecutive_bad: counters.newBad, consecutive_good: counters.newGood,
    fire_count: prior.fires + step.fireCountDelta,
    error_ref_n: carry ? base.requests : 0, error_ref_errors: carry ? base.errors : 0,
  };
}

export interface Member {
  id: string;
  service: string;
  status: IncidentStatus;
  opened: number;
}

/** Replay against the membership *before* the fire. A refire may reopen its
 * own incident. A neighboring service can join only a young open incident. */
export function correlateFire(service: string, fireTime: number, groupedAt: number,
  members: Member[], neighbors: Set<string> | undefined) {
  const direct = members.filter(m => m.service === service && m.status !== 'closed');
  if (direct.length > 1) return null; // ambiguous lookup order
  if (direct.length) return direct[0].id;
  if (!neighbors) return null;
  const adjacent = members.filter(m => neighbors.has(m.service) && m.status === 'open' &&
    m.opened <= groupedAt && m.opened >= groupedAt - INCIDENT_ADJACENCY_WINDOW_MIN * 60);
  const bin = INCIDENT_OPEN_MINUTES * 60;
  return adjacent.map(m => m.id).sort().at(-1) ?? 'inc:' + Math.floor(fireTime / bin) * bin;
}

export interface MemberState extends Member {
  lastFire: number;
  severity: IncidentSeverity;
  override?: IncidentStatus;
  overrideTime: number;
  severityOverride?: IncidentSeverity;
}

/** One decision for the complete membership. Never resolve a missing service. */
export function foldIncident(members: MemberState[], active: Map<string, boolean>, now: number) {
  const last = Math.max(...members.map(m => m.lastFire));
  if (!members.length || last > now || members.some(m => !active.has(m.service))) return null;
  const age = now - last;
  const derived = members.some(m => active.get(m.service)) || age <= INCIDENT_RESOLVE_DEBOUNCE_MIN * 60
    ? 'open' : age <= INCIDENT_CLOSE_AFTER_HOURS * 3600 ? 'resolved' : 'closed';
  const first = members[0];
  if (members.some(m => m.override !== first.override || m.overrideTime !== first.overrideTime ||
      m.severityOverride !== first.severityOverride)) return null;
  const status = first.override && first.overrideTime >= last &&
    (derived === 'open' || first.override === 'closed') ? first.override : derived;
  const severity = first.severityOverride ?? (members.length >= 3 ? 'sev2' : members.length === 2 ? 'sev3' : 'sev4');
  return { status, severity };
}
