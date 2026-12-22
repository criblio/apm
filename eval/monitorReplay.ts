import { alertSnapshotFields } from '../backend/alertTransport.js';
import { resources } from '../src/api/applicationScope.js';
import { ALERT_EVENT_DATATYPE, generatedDatatypePredicate } from '../src/api/generatedEventContract.js';
import { assertReadOnlyKql, kqlDatasetId, kqlStringLiteral } from '../src/api/kqlSafety.js';
import { historyCoverage, linksFire, replayHistory } from './alertReplay.js';

type Row = Record<string, unknown>;
type Window = { start: number; end: number };
type Role = 'affected' | 'control';
const cap = 1000;

// Collect attachments separately from evaluations. Filtering them by svc loses
// real attachments (they use services), and joining across stores is unsafe:
// the same service has identical evaluation and event IDs in both stores.
export function monitorQuery(dataset: string, service: string, { start, end }: Window) {
  const source = kqlDatasetId(dataset);
  if (!service.trim() || ![start, end].every(t => Number.isSafeInteger(t) && t > 0 && t % 300 === 0) ||
      end <= start || end - start > 6 * 3600 || end > Date.now() / 1000) throw Error('Invalid monitor window.');
  return assertReadOnlyKql(`dataset="${source}"
    | where _time >= ${start} and _time < ${end}
    | where ${generatedDatatypePredicate(ALERT_EVENT_DATATYPE)}
    | where isnull(is_canary) or tostring(is_canary) != "true"
    | where (record_kind == "evaluation" and (svc == ${kqlStringLiteral(service)} or alert_id == ${kqlStringLiteral('auto:health:' + service)}))
         or (record_kind == "incident" and event_type == "attached")
    | project _time, ${alertSnapshotFields.join(', ')}, services, incident_id, alert_event_id, author
    | limit ${cap + 1}`, [source]);
}

export function scoreMonitor(rows: Row[], service: string, { start, end }: Window, role: Role, appId?: string) {
  const writer = resources(appId).searchPrefix + 'home_alerts';
  const evaluations = rows.filter(r => r.record_kind === 'evaluation');
  const history = evaluations.filter(r => r.alert_id === 'auto:health:' + service).sort((a, b) => Number(a._time) - Number(b._time));
  const { expected, focused } = historyCoverage(history, start, end, service);
  const ids = new Set(history.map(r => r.event_id));
  const attachments = rows.filter(r => r.record_kind === 'incident' && r.event_type === 'attached' &&
    (ids.has(r.alert_event_id) || (r.services === service && String(r.alert_event_id).endsWith(':auto:health:' + service))));
  const fired = history.filter(r => r.event_type === 'firing');
  const cleared = history.filter(r => r.event_type === 'resolved');
  const failures: string[] = [];
  if (rows.length > cap) failures.push('truncated results');
  if (!expected || history.length !== expected || focused !== expected) failures.push('incomplete or duplicate cycles');
  if (evaluations.some(r => r.producer !== writer || r.svc !== service)) {
    failures.push('unexpected producer or service');
  }
  // Require recorded inputs on every cycle. Never infer policy from today's
  // settings or allow a silent service to pass as a healthy control.
  const replay = replayHistory(history, false, service);
  if (replay.matched !== expected || replay.completeInputs !== expected || replay.different ||
      Object.values(replay.skipped).some(Boolean)) failures.push('unverified decisions');
  if (history.some(r => !(Number(r.curr_requests) > 0 && Number(r.prev_requests) > 0))) failures.push('missing traffic');
  const healthy = (r?: Row) => r?.alert_status === 'ok' && r.event_type === 'evaluated' && r.prev_status === 'ok';
  if (role === 'control') {
    if (evaluations.some(r => !healthy(r)) || attachments.length ||
        rows.some(r => r.record_kind === 'incident' && r.services === service)) failures.push('control changed');
  } else {
    if (!healthy(history[0]) || !healthy(history.at(-1))) failures.push('missing baseline or stable recovery');
    if (fired.length !== 1 || cleared.length !== 1 || fired[0].signal_type !== 'error_rate' ||
        Number(fired[0]._time) >= Number(cleared[0]._time)) failures.push('expected one error-rate fire and recovery');
    if (attachments.length !== 1 || !fired.length || !linksFire(attachments[0], fired[0])) failures.push('unverified attachment');
  }
  const timestamp = (row?: Row) => Number.isFinite(Number(row?._time)) ? Number(row?._time) : undefined;
  return { role, expected, focused, matched: replay.matched, fires: fired.length, resolutions: cleared.length,
    attachments: attachments.length, firedAt: timestamp(fired[0]), resolvedAt: timestamp(cleared[0]), failures };
}

export async function replayMonitors(read: (query: string) => Promise<Row[]>, primary: string,
  service: string, window: Window, controlId?: string) {
  const control = resources(controlId).events;
  if (controlId !== undefined && (!control || control === kqlDatasetId(primary))) throw Error('Separate event stores required.');
  const affected = scoreMonitor(await read(monitorQuery(primary, service, window)), service, window, 'affected');
  const healthy = control
    ? scoreMonitor(await read(monitorQuery(control, service, window)), service, window, 'control', controlId)
    : undefined;
  return { ...window, affected, control: healthy, isolation: !healthy ? 'untested' :
    affected.failures.length || healthy.failures.length ? 'failed' : 'passed' };
}
