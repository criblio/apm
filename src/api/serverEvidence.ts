import { scopedMetricQuery } from './serviceMetricPlan';
// Render only matched ARE REST responses. Never execute a stored call, render
// model-supplied chart data, or expose the raw transcript to the component.
import { createRunMetricsQueryTool, type ToolResultUi } from '@criblio/app-utils/agent-tools';
import type { InvestigatorToolCallEntry } from '@criblio/app-utils/investigator';
import { investigationKql } from './investigationKql';
import type { RunSearchUi } from './agentTools';
import { reviewTraceLimit, reviewTraceTemplate } from './queries';

const root = '/m/default_search/search/';
const jobs = root + 'jobs';
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
function object(value: unknown): Row | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return; }
  }
  if (isRow(value)) return value;
}

export function toolEntry(id: string, name: string, ui: ToolResultUi): InvestigatorToolCallEntry {
  const args = JSON.stringify({ description: ui.description, query: ui.query });
  return {
    kind: 'toolCall', id, turnId: id, needsApproval: false, status: 'done',
    call: { id, function: { name, arguments: args } },
    result: { id, name, content: '', ui },
  };
}

// ARE returns a status line before the REST body. Only project approved
// diagnostic columns from rows. Attributes, user data and payloads stay out.
const columns = new Set([
  'trace_id', 'span_id', 'parent_span_id', 'service_name', 'svc', 'operation', 'name', 'kind',
  'start_time_unix_nano', 'end_time_unix_nano', 'duration_ms', 'status_code', '_time',
  'requests', 'errors', 'error_rate', 'p95_ms', 'spans', 'count_', 'count',
]);
function projection(row: Row) {
  const safe: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!columns.has(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) safe[key] = value;
    if (typeof value === 'string' && value.length <= 200) safe[key] = value;
  }
  if (typeof safe.status_code === 'number') safe.status_code = String(safe.status_code);
  if (safe.span_id && !safe.service_name && safe.svc) safe.service_name = safe.svc;
  return safe;
}

// A lookup by trace ID can also match logs with span IDs. Keep the original
// Search result intact. Only omit untimed companion records for a known
// span in this exact trace. Never hide a conflicting or incomplete span.
export function traceEvidence(ui: ToolResultUi) {
  if (ui.kind !== 'search' || !Array.isArray(ui.rows) || !ui.rows.length) return;
  const { rows, description } = ui as RunSearchUi;
  const traceId = rows[0].trace_id;
  if (typeof traceId !== 'string' || !traceId) return;
  const spans: Row[] = [];
  const related: string[] = [];
  const timestamp = (v: unknown) => (typeof v === 'number' || typeof v === 'string' && !!v.trim()) &&
    Number.isFinite(Number(v));
  for (const row of rows) {
    if (row.trace_id !== traceId || typeof row.span_id !== 'string' || !row.span_id) return;
    if (!row.name && !row.kind && !row.status_code && !row.start_time_unix_nano && !row.end_time_unix_nano) {
      related.push(row.span_id);
      continue;
    }
    if (typeof row.name !== 'string' || !row.name || typeof row.service_name !== 'string' || !row.service_name ||
        !timestamp(row.start_time_unix_nano) || !timestamp(row.end_time_unix_nano)) return;
    spans.push(row);
  }
  if (!spans.length) return;
  const ids = new Set(spans.map(row => row.span_id));
  if (related.some(id => !ids.has(id))) return;
  // Priority is only for selection under the Search cap. Display in time order.
  spans.sort((a, b) => Number(a.start_time_unix_nano) - Number(b.start_time_unix_nano));
  const limit = Number((ui as RunSearchUi).query?.match(/\|\s*limit\s+(\d+)\s*$/i)?.[1] ?? 25);
  return { spans, traceId, description, related: related.length, limit, capped: rows.length >= limit };
}

async function metricCard(id: string, path: string, body: string, status: string) {
  const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  const query = params.get('query');
  const earliest = params.get('earliest');
  const latest = params.get('latest');
  const step = params.has('step') ? Number(params.get('step')) : undefined;
  if (params.has('jobId') || params.has('queryId') || params.has('force') ||
      params.get('searchJobSource') !== 'metrics' || !query || !earliest || !latest ||
      query.length > 1500 || !scopedMetricQuery(query) || query.trimStart().startsWith('.') || !query.includes('criblapm_') ||
      (step !== undefined && (!Number.isSafeInteger(step) || step < 1))) return;
  const description = query.includes('latency') ? 'Latency (ms)' : 'Requests by outcome';
  const title = query.includes('edge_') ? 'Dependency · ' + description : description;
  const args = { query, earliest, latest, step, description: step ? title : `${title} · ${earliest} → ${latest}` };
  const name = 'run_metrics_query';
  if (status !== '200') {
    const error = status === '403'
      ? 'Metrics read denied. Ask an administrator to check the agent’s Search query permission.'
      : 'Metrics request failed (HTTP ' + status + '). This chart is unavailable.';
    return toolEntry(id, name, { ...args, kind: 'metrics', error });
  }
  // Reuse Copilot's NDJSON decoder and series builder against captured
  // bytes only. Reopening a session must never run a query a second time.
  const tool = createRunMetricsQueryTool({ transport: async () => {
    // Keep the framework's completeness checks. Drop all dimensions other
    // than the same bounded set used by the RED and dependency queries.
    return body.trim().split('\n').map(line => {
      const row = object(line);
      if (!row || row._kind !== 'sample') return line;
      const { _kind, _time, _value, svc, operation, parent, child, outcome, quantile, status_class } = row;
      return JSON.stringify({ _kind, _time, _value, svc, operation, parent, child, outcome, quantile, status_class });
    }).join('\n');
  } });
  const { ui } = await tool({ id, name, arguments: JSON.stringify(args) });
  if (!ui) return;
  if (ui.error) return toolEntry(id, name, { ...args, kind: 'metrics', error: 'Incomplete metrics response. This chart is unavailable.' });
  // An exact empty receipt is different from an empty series after
  // decoding, for example an invalid sample or incomplete response.
  if (step && /_over_time\(criblapm_edge_/.test(query) && !body.trim().includes('\n')) {
    const header = object(body);
    if (header?.isFinished === true && header.totalEventCount === 0 && isRow(header.job) &&
        header.job.status === 'completed' && header.error == null && header.job.error == null) {
      return toolEntry(id, name, { ...args, kind: 'metrics', emptyDependency: true, rows: [],
        note: 'No dependency samples in this window. Downstream health is unknown.' });
    }
  }
  return toolEntry(id, name, ui);
}

interface Job {
  query: string;
  earliest: string;
  latest: string;
  start?: number;
  durationMs?: number;
}

function searchCard(id: string, job: Job, body: string, trace?: { id: string; span: string }) {
  const [head, ...lines] = body.trim().split('\n');
  const meta = object(head);
  if (!meta || meta.isFinished !== true || (isRow(meta.job) && meta.job.id && meta.job.id !== id) ||
      !Number.isSafeInteger(meta.totalEventCount) || meta.totalEventCount !== lines.length ||
      lines.length > (trace ? reviewTraceLimit : 25) || (meta.offset != null && meta.offset !== 0)) return;
  const rows: Row[] = [];
  for (const line of lines) {
    const row = object(line);
    if (!row) return;
    const shown = projection(row);
    if (!Object.keys(shown).length) return;
    rows.push(shown);
  }
  const { query, earliest, latest } = job;
  if (trace && (rows.some(row => row.trace_id !== trace.id) || !rows.some(row => row.span_id === trace.span))) return;
  const description = rows.length && rows.every(row => row.span_id && row.service_name) ? 'Request path' : 'Search evidence';
  return toolEntry(id, 'run_search', { kind: 'search', description, query, earliest, latest,
    durationMs: job.durationMs ?? 0, rows, rowCount: rows.length });
}

/** Only bind a trace from a matched, completed result in this exchange.
 * Require absolute seconds around that sample and exact projected fields. */
function bindTrace(dataset: string, query: string, earliest: string, latest: string, samples: Row[]) {
  if (!/^\d{10}$/.test(earliest) || !/^\d{10}$/.test(latest)) return;
  const start = Number(earliest), end = Number(latest);
  if (!(end > start && end - start <= 180)) return;
  const template = reviewTraceTemplate(dataset);
  for (const row of samples) {
    const { trace_id: id, span_id: span, _time } = row;
    if (typeof id !== 'string' || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(id) ||
        typeof span !== 'string' || !/^[0-9a-f]{16}$/i.test(span) ||
        !(Number(_time) >= start && Number(_time) < end)) continue;
    const expected = template.replace('{trace_id}', id).replace('{span_id}', span);
    if (query.trim().replace(/\s+/g, ' ') === expected) return { id, span };
  }
}

function* evidence(entries: unknown[], dataset: string, created: Map<string, Job>, samples: Row[]) {
  const calls = new Map<string, Row>();
  for (const entry of entries) {
    if (!isRow(entry)) continue;
    if (entry.role === 'assistant' && Array.isArray(entry.tool_calls)) {
      for (const call of entry.tool_calls) {
        if (!isRow(call) || typeof call.id !== 'string' || !isRow(call.function) || call.function.name !== 'cribl_api') continue;
        const args = object(call.function.arguments);
        if (args) calls.set(call.id, args);
      }
    }
    if (entry.role !== 'tool' || typeof entry.tool_call_id !== 'string' || typeof entry.content !== 'string') continue;
    const args = calls.get(entry.tool_call_id);
    calls.delete(entry.tool_call_id);
    if (!args || typeof args.path !== 'string' || !/^\d{3}\r?\n/.test(entry.content)) continue;
    const status = entry.content.slice(0, 3);
    const path = args.path;
    const body = entry.content.slice(entry.content.indexOf('\n') + 1);
    if (args.method === 'GET' && path.startsWith(root + 'query?')) {
      yield { metric: { id: entry.tool_call_id, path, body, status } };
      continue;
    }
    if (status !== '200' || !path.startsWith(jobs)) continue;
    const parts = path.split('?')[0].slice(jobs.length).split('/');
    if (args.method === 'GET' && parts.length === 3 && parts[2] === 'results') {
      const id = parts[1];
      const job = created.get(id);
      if (job) {
        const trace = bindTrace(dataset, job.query, job.earliest, job.latest, samples);
        const card = searchCard(id, job, body, trace);
        if (card) {
          created.delete(id);
          const ui = card.result?.ui;
          if (!trace && ui?.kind === 'search' && Array.isArray(ui.rows) && ui.rows.length <= 5 &&
              /\|\s*limit\s+[1-5]\s*$/i.test(job.query)) samples.push(...ui.rows);
          yield { card };
        }
      }
      continue;
    }
    const items = object(body)?.items;
    if (!Array.isArray(items) || items.length !== 1 || !isRow(items[0])) continue;
    const item = items[0];
    const id = item.id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(id)) continue;
    if (path === jobs && args.method === 'POST') {
      const request = object(args.body);
      if (!request || typeof request.query !== 'string' || !request.earliest || !request.latest) continue;
      try { investigationKql(request.query, [dataset]); } catch { continue; }
      created.set(id, { query: request.query, earliest: String(request.earliest), latest: String(request.latest) });
    } else if (args.method !== 'GET' || path !== jobs + '/' + id) continue;
    const job = created.get(id);
    if (!job) continue;
    if (typeof item.timeCreated === 'number') job.start = item.timeCreated;
    if (job.start && typeof item.timeCompleted === 'number') job.durationMs = Math.max(0, item.timeCompleted - job.start);
  }
}

export function matchesSampledTrace(entries: unknown[], dataset: string, query: string, earliest: string, latest: string) {
  const samples: Row[] = [];
  // Replay the same validated job and result pairs without decoding charts.
  for (const item of evidence(entries, dataset, new Map(), samples)) {
    if (item.card && bindTrace(dataset, query, earliest, latest, samples)) return true;
  }
  return false;
}

export async function serverEvidence(entries: unknown[], dataset: string) {
  const created = new Map<string, Job>();
  const cards: InvestigatorToolCallEntry[] = [];
  for (const item of evidence(entries, dataset, created, [])) {
    if (item.metric) {
      const { id, path, body, status } = item.metric;
      const card = await metricCard(id, path, body, status);
      if (card) cards.push(card);
    } else cards.push(item.card);
    if (cards.length >= 14) break;
  }
  const failedMetrics = cards.filter(card => card.result?.ui?.kind === 'metrics' && card.result.ui.error).length;
  return { cards, missingResults: created.size + failedMetrics, incompleteSearch: created.size > 0 };
}
