import { ALERT_STATUSES } from '@criblio/app-utils/alert-state';
import { runStartedMs } from '@criblio/app-utils/vt-results';
import { maxRows, sources } from '../src/api/decisionInputs.js';
import { evaluationBucket } from '../src/api/decisionPolicy.js';
import { correlateFire, evaluateAlert, foldIncident, type MemberState, type Observation } from './decisions.js';

type Row = Record<string, unknown>;
const freshnessMs = 15 * 60_000; // two slow inputs can straddle a five-minute reader
const states = ['open', 'investigating', 'identified', 'mitigated', 'resolved', 'closed'] as const;
const severities = ['sev1', 'sev2', 'sev3', 'sev4'] as const;

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing text');
  return value;
}
function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw Error('Invalid measurement');
  return value;
}
function count(value: unknown) {
  if (!Number.isSafeInteger(value)) throw Error('Invalid count');
  return numeric(value);
}
function choice<T extends string>(choices: readonly T[], value: unknown): T {
  const match = choices.find(c => c === value);
  if (!match) throw Error('Invalid state');
  return match;
}
function counts(n: unknown, bad: unknown) {
  const requests = count(n);
  const errors = count(bad);
  if (errors > requests) throw Error('Impossible error count');
  return { requests, errors };
}

export function readObservation(row: Row): Observation {
  const svc = text(row.svc);
  const alert = text(row.alert_id);
  const kind = alert === 'auto:health:' + svc ? 'service' : 'operation';
  if (kind === 'operation' && (!alert.startsWith('auto:latency:' + svc + ':') ||
      alert === 'auto:latency:' + svc + ':')) throw Error('Unknown arm');
  const pinned = counts(row.prior_ref_n, row.prior_ref_errors);
  if (typeof row.low_volume !== 'boolean') throw Error('Missing policy');
  return {
    kind, lowVolume: row.low_volume,
    current: { ...counts(row.curr_requests, row.curr_errors), p95Us: numeric(row.curr_p95_us) },
    reference: { ...counts(row.prev_requests, row.prev_errors), p95Us: numeric(row.prev_p95_us) },
    prior: {
      status: choice(ALERT_STATUSES, row.prev_status), bad: count(row.prev_bad),
      good: count(row.prev_good), fires: count(row.prev_fire_count),
      pinned: pinned.requests ? pinned : undefined,
    },
  };
}

function member(row: Row): MemberState {
  return {
    id: text(row.incident_id), service: text(row.svc), status: choice(states, row.status),
    opened: numeric(row.opened_at), lastFire: numeric(row.last_fire_at),
    severity: choice(severities, row.severity), overrideTime: numeric(row.o_status_time),
    override: row.o_status ? choice(states, row.o_status) : undefined,
    severityOverride: row.o_severity ? choice(severities, row.o_severity) : undefined,
  };
}

function score() {
  return { matched: 0, different: 0, unknown: 0 };
}

/** Select snapshots by upstream job time. The comparison job itself can be
 * fresh while its source searches have stopped producing results. */
export function compareDecisions(rows: Row[], now: number) {
  if (rows.length > maxRows) return { state: 'truncated' } as const;
  const runs = new Map<string, Map<number, Row[]>>();
  const ids = new Map<string, string>();
  // The fold may not have advanced, or both runs may already be visible.
  // Prefer the direct result for an identical run, independent of row order.
  const direct = new Set(rows.filter(r => r.source_job === sources.members && r.carried == null)
    .map(r => r.source_run));
  for (const row of rows) {
    if (row.is_canary === true || row.is_canary === 'true') continue;
    const source = choice(Object.values(sources), row.source_job);
    const id = text(row.source_run);
    if (row.carried != null) {
      if (row.carried !== true || source !== sources.members) return { state: 'invalid' } as const;
      if (direct.has(id)) continue;
    }
    const at = runStartedMs(id);
    if (!at || at > now || !(id.startsWith(at + '.') || id.startsWith(source + '.' + at + '.'))) {
      return { state: 'invalid' } as const;
    }
    const key = source + ':' + at;
    if (ids.has(key) && ids.get(key) !== id) return { state: 'conflict' } as const;
    ids.set(key, id);
    if (!runs.has(source)) runs.set(source, new Map());
    const byTime = runs.get(source)!;
    if (!byTime.has(at)) byTime.set(at, []);
    byTime.get(at)!.push(row);
  }
  const latest = (source: string, before = now) => {
    const byTime = runs.get(source);
    if (!byTime) return;
    const at = Math.max(...[...byTime.keys()].filter(t => t <= before));
    if (before - at <= freshnessMs) return { at, rows: byTime.get(at)! };
  };
  const evaluation = latest(sources.alerts);
  if (!evaluation) return { state: runs.has(sources.alerts) ? 'stale' : 'empty' } as const;
  const evaluationId = text(evaluation.rows[0].evaluation_id);
  // A retry can leave two runs with the same event key. Comparing only
  // the last would hide a duplicate commit by the writer.
  for (const [at, earlier] of runs.get(sources.alerts)!) {
    if (at < evaluation.at && earlier.some(row => row.evaluation_id === evaluationId)) {
      return { state: 'conflict' } as const;
    }
  }
  const alerts = score();
  const differingFields: Record<string, number> = {};
  const correlation = score();
  const incidents = score();
  const active = new Map<string, boolean>();
  const unknown = new Set<string>();
  const fires: Row[] = [];
  const seen = new Set<string>();
  for (const row of evaluation.rows) {
    const svc = text(row.svc);
    const id = text(row.alert_id);
    if (seen.has(id) || row.evaluation_id !== evaluationId ||
        row.event_id !== 'criblapm:alert:' + evaluationId + ':' + id) return { state: 'conflict' } as const;
    seen.add(id);
    const decision = evaluateAlert(readObservation(row));
    if (!decision) {
      alerts.unknown++;
      unknown.add(svc);
      continue;
    }
    const differences = Object.entries(decision).filter(([field, expected]) => row[field] !== expected);
    if (differences.length) {
      for (const [field] of differences) differingFields[field] = (differingFields[field] ?? 0) + 1;
      alerts.different++;
      unknown.add(svc);
      continue;
    }
    alerts.matched++;
    if (decision.alert_status !== 'ok') active.set(svc, true);
    else if (id === 'auto:health:' + svc && !active.has(svc)) active.set(svc, false);
    if (decision.event_type === 'firing') fires.push(row);
  }
  for (const svc of active.keys()) {
    if (unknown.has(svc) || !seen.has('auto:health:' + svc)) active.delete(svc);
  }

  const before = latest(sources.members, evaluation.at - 1);
  const newest = latest(sources.members);
  // A carried snapshot can explain an attachment but never certify the
  // current incident status in the absence of a new fold.
  const after = newest && newest.rows[0].carried == null ? newest : undefined;
  const prior = fires.length ? before?.rows.map(member) : undefined;
  const current = new Map<string, MemberState[]>();
  if (after && after.at > evaluation.at) {
    for (const m of after.rows.map(member)) {
      if (!current.has(m.id)) current.set(m.id, []);
      const group = current.get(m.id)!;
      if (group.some(other => other.service === m.service)) return { state: 'conflict' } as const;
      group.push(m);
    }
  }
  const open = new Set<string>();
  for (const [id, group] of current) {
    const expected = foldIncident(group, active, after!.at / 1000);
    if (!expected) incidents.unknown++;
    else if (group.some(m => m.status !== expected.status || m.severity !== expected.severity)) incidents.different++;
    else {
      incidents.matched++;
      if (expected.status === 'open') open.add(id);
    }
  }

  // Count at most one candidate per confirmed incident. This is a replay,
  // with no session client, durable queue or authority to dispatch a message.
  const candidates = new Set<string>();
  const attachments = latest(sources.attachments);
  const edges = attachments && latest(sources.edges, attachments.at);
  const neighbors = new Map<string, Set<string>>();
  function connect(a: string, b: string) {
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    neighbors.get(a)!.add(b);
  }
  if (fires.length && edges) {
    for (const edge of edges.rows) {
      const parent = text(edge.parent);
      const child = text(edge.child);
      connect(parent, child);
      connect(child, parent);
    }
  }
  // The read-only view runs a minute after the backend and can start late.
  // Bind the firing, job and event key to the same five-minute evaluation.
  const bucket = evaluationBucket(evaluation.at);
  for (const fire of fires) {
    const matches = attachments?.rows.filter(r => r.event_type === 'attached' && r.alert_event_id === fire.event_id);
    if (!prior || !attachments || attachments.at <= evaluation.at || matches?.length !== 1) {
      correlation.unknown++;
      continue;
    }
    const adjacent = edges && (neighbors.get(text(fire.svc)) ?? new Set<string>());
    const at = numeric(fire.source_time);
    const expected = correlateFire(text(fire.svc), at, attachments.at / 1000, prior, adjacent);
    if (!expected || at > attachments.at / 1000 || evaluationBucket(at * 1000) !== bucket ||
        evaluationId !== 'criblapm-eval:' + bucket) correlation.unknown++;
    else if (expected !== text(matches[0].incident_id)) correlation.different++;
    else {
      correlation.matched++;
      if (after && after.at > attachments.at && active.get(text(fire.svc)) && open.has(expected) &&
          current.get(expected)?.some(m => m.service === fire.svc)) candidates.add(expected);
    }
  }
  const partial = !current.size || alerts.unknown || correlation.unknown || incidents.unknown;
  return {
    state: partial ? 'partial' : 'compared', evaluatedAt: evaluation.at,
    alerts, differingFields, incidents, correlation, investigationCandidates: candidates.size,
  } as const;
}
