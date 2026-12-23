import { traceWindow } from '../utils/spans';
import { runQuery } from './cribl';
import { kqlDatasetId, kqlSpanId, kqlTraceId } from './kqlSafety';
import { previewActivity, previewLimit, previewSpans, reviewTraceLimit, reviewTraceTemplate } from './queries';
import { isProbeOperation, kindName } from './telemetry';
import { toJaegerTraces } from './transform';

export function validSource(id: string) {
  try {
    return kqlDatasetId(id) === id && !/^metrics(?:_|$)/i.test(id);
  } catch { return false; }
}

type Row = Record<string, unknown>;
type Sample = { service: string; namespace: string; trace: string; span: string; time: number; inbound: boolean; probe: boolean };
const namespaceOf = (row: Row) => typeof row.scope_ns === 'string' ? row.scope_ns.trim() : '';
export const sampleLabel = ({ namespace, service }: Pick<Sample, 'namespace' | 'service'>) =>
  namespace ? namespace + ' / ' + service : service;
export const sampleKey = (sample: Sample) => JSON.stringify([sample.namespace, sample.service]);
const numeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v))
  ? Number(v) : NaN;

function usable(row: Row, problems: Set<string>, window?: { start: number; end: number }): Sample | undefined {
  const service = typeof row.service_name === 'string' ? row.service_name.trim() : '';
  const kind = kindName(row.kind);
  const start = numeric(row.start_time_unix_nano);
  const end = numeric(row.end_time_unix_nano);
  const time = numeric(row._time);
  const { trace_id: trace, span_id: span, parent_span_id: parent } = row;
  const invalid = [];
  if (typeof row.name !== 'string' || !row.name.trim()) invalid.push('operation name');
  if (!service) invalid.push('resource.attributes[service.name]');
  if (kind === 'unknown' || kind === 'unspecified') invalid.push('span kind');
  if (!(start >= 1e18 && start <= end && end < 1e19)) invalid.push('nanosecond start, end or duration');
  if (window && !(time >= window.start && time < window.end)) invalid.push('_time in the requested window (seconds)');
  if (typeof trace !== 'string' || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(trace) || /^0+$/.test(trace)) invalid.push('trace ID');
  if (typeof span !== 'string' || !/^[0-9a-f]{16}$/i.test(span) || /^0+$/.test(span)) invalid.push('span ID');
  if (parent != null && parent !== '' && (typeof parent !== 'string' || !/^[0-9a-f]{16}$/i.test(parent) || parent === span)) invalid.push('parent ID');
  if (invalid.length) {
    invalid.forEach(issue => problems.add(issue));
    return;
  }
  return { service, namespace: namespaceOf(row), trace: String(trace), span: String(span), time,
    probe: isProbeOperation(String(row.name)), inbound: kind === 'server' || kind === 'consumer' };
}

export async function previewSource(dataset: string, minutes: 15 | 60 | 360 | 1440, signal: AbortSignal, service?: string) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - minutes * 60;
  const window = [String(start), String(end)] as const;
  const rows = await runQuery(previewSpans(dataset,service), ...window, previewLimit, signal);
  const problems = new Set<string>();
  if (!rows.length && !service) {
    const activity = await runQuery(previewActivity(dataset), ...window, 1, signal);
    if (activity.length) problems.add('start_time_unix_nano and end_time_unix_nano');
  }
  const samples = rows.map(row => usable(row, problems, { start, end })).filter(s => s !== undefined)
    .sort((a, b) => b.time - a.time);
  const requests = samples.filter(s => s.inbound);
  const focus = requests.find(s => !s.probe) ?? requests[0] ?? samples[0];
  const examples = new Map<string, Sample>();
  for (const candidate of [...requests.filter(s => !s.probe), ...requests, ...samples]) {
    const key = sampleKey(candidate);
    if (!examples.has(key)) examples.set(key, candidate);
  }
  return {
    focus, minutes, end, total: rows.length, valid: samples.length, issues: [...problems],
    services: examples.size, examples: [...examples.values()], requests: requests.length,
    newest: samples[0]?.time,
  };
}

export async function previewTrace(dataset: string, focus: Sample, signal: AbortSignal) {
  if (focus.trace !== focus.trace.trim() || focus.span !== focus.span.trim()) throw Error('Unexpected sample ID');
  kqlTraceId(focus.trace);
  kqlSpanId(focus.span);
  const query = reviewTraceTemplate(dataset, true).replace('{trace_id}', focus.trace).replace('{span_id}', focus.span);
  const window = traceWindow(String(Math.floor(focus.time)));
  if (!window) throw Error('Invalid sample time');
  const rows = await runQuery(query, window.earliest, window.latest, reviewTraceLimit, signal);
  const issues = new Set<string>();
  const usableRows = rows.filter(r => r.trace_id === focus.trace && usable(r, issues));
  if (!usableRows.some(r => r.span_id === focus.span && r.service_name === focus.service && namespaceOf(r) === focus.namespace)) return;
  const [trace] = toJaegerTraces(usableRows.map(r => ({
    ...r, service_name: sampleLabel({ namespace: namespaceOf(r), service: String(r.service_name) }),
  })));
  return { trace, incomplete: rows.length === reviewTraceLimit || usableRows.length !== rows.length };
}

export function previewError(error: unknown) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : '';
  if (/\b40[13]\b|forbidden|access denied/i.test(message)) {
    const action = message.startsWith('POST ') ? 'submit a Search job' : 'read Search jobs and results';
    return 'Access denied. Ask an administrator for permission to ' + action + ' on this dataset in App Settings → Permissions.';
  }
  if (/timed out|timeout/i.test(message)) return 'Search timed out. Check the engine and try the 15-minute window.';
  return 'Could not verify telemetry. Check the dataset, engine and failed job in Search History, then retry.';
}
