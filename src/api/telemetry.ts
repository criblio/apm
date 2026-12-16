import { kqlBracketField, kqlFieldKey } from './kqlSafety';
import { relativeTimeMs } from '@criblio/app-utils/time';
import type { JaegerTrace, OperationSummary } from './types';

// Keep probes in health statistics, but don't use one as the example
// customer request for a whole service. Explicit operation drills are separate.
export const PROBE_OPERATION_PATTERN = '^((get|head|options) +)?/?(actuator/)?(metrics|prometheus|healthz?|healthcheck|readyz?|livez?|readiness|liveness)([/?#]|$)';
const probeOperation = new RegExp(PROBE_OPERATION_PATTERN, 'i');
export function isProbeOperation(name: string) {
  return probeOperation.test(name.trim());
}

export function preferredApplicationOperation(operations: OperationSummary[]) {
  return operations.filter(op => op.requests > 0 && op.operation && op.operation.length <= 180 &&
    !/[\r\n]/.test(op.operation) && !isProbeOperation(op.operation))
    .sort((a, b) => b.errors - a.errors || b.p95Us - a.p95Us || b.requests - a.requests)[0]?.operation;
}

// Only semantic conventions have global aliases. Keep the observed spellings
// intact for exact filtering, including when two SDKs emit different names.
export const conventions = {
  'http.method': ['http.request.method', 'http.method'],
  'http.status': ['http.response.status_code', 'http.status_code'],
  'http.route': ['http.route', 'url.template', 'http.target'],
  'user.agent': ['user_agent.original', 'http.user_agent'],
  'rpc.system': ['rpc.system.name', 'rpc.system'],
  'rpc.method': ['rpc.method'],
  'db.system': ['db.system.name', 'db.system'],
  'db.operation': ['db.operation.name', 'db.operation'],
  'messaging.system': ['messaging.system'],
  'messaging.destination': ['messaging.destination.name', 'messaging.destination'],
  'messaging.operation': ['messaging.operation.type', 'messaging.operation'],
  'gen_ai.operation': ['gen_ai.operation.name'],
  'gen_ai.model': ['gen_ai.request.model', 'gen_ai.response.model'],
  'gen_ai.provider': ['gen_ai.provider.name', 'gen_ai.system'],
  'peer': ['server.service.name', 'service.peer.name', 'peer.service', 'server.address', 'net.peer.name'],
  'session': ['session.id'],
  'user': ['user.id', 'enduser.id'],
} as const;
type Convention = keyof typeof conventions;

export function semanticExpr(role: Convention): string {
  const keys = conventions[role].map(key => `attributes${kqlBracketField(key)}`);
  return keys.length === 1 ? keys[0] : `coalesce(${keys.join(', ')})`;
}

export function attributeExpr(attr: string): string {
  const key = kqlFieldKey(attr);
  if (key === 'name' || key === 'kind') return `tostring(${key})`;
  // Shortcuts cover both generations in a single search. Raw keys remain exact.
  if (key === '@http.method' || key === '@http.status' || key === '@rpc.system') {
    return `tostring(${semanticExpr(key.slice(1) as Convention)})`;
  }
  const resource = key.startsWith('k8s.') || (key.startsWith('service.') && key !== 'service.peer.name');
  return `tostring(${resource ? 'resource.' : ''}attributes${kqlBracketField(key)})`;
}

const standard = new Map<string, string>();
for (const [role, keys] of Object.entries(conventions)) {
  for (const key of keys) standard.set(key, role);
}
const business = ['product.id', 'order.id', 'payment.amount', 'quantity', 'category', 'items.count', 'item.count', 'flood.count'];
export function tokens(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1.$2').toLowerCase().split(/[._:/\s-]+/).join('.');
}

export function attributeRole(key: string): string | undefined {
  const exact = standard.get(key);
  if (exact) return exact;
  const path = '.' + tokens(key);
  const suffix = business.find(role => path.endsWith('.' + role));
  return suffix === 'items.count' ? 'item.count' : suffix;
}

// For discovery and search only. Never combine measurements on a text
// match, since units, labels and aggregation temporality may differ.
export function metricRole(key: string): string | undefined {
  const parts = tokens(key).split('.');
  if (parts.includes('jvm') || parts.includes('dotnet') || key.toLowerCase().includes('aspnetcore') ||
      parts.includes('runtime')) return 'runtime';
  if (parts.includes('latency') || parts.includes('duration')) return 'latency';
  if (parts.includes('errors') || parts.includes('failures')) return 'errors';
  return undefined;
}

export function metricMatches(name: string, query: string): boolean {
  const parts = tokens(name).split('.');
  const role = metricRole(name);
  const terms = tokens(query).split('.').filter(Boolean);
  return terms.length > 0 && terms.every(term => parts.includes(term) || role === term);
}

// A limit over a broad window can miss one end of a rollout. Reserve
// samples for the first and last five minutes as well as the interior.
export function sampleWindows(earliest: string, latest: string): [string, string][] {
  const ms = latest === 'now' ? relativeTimeMs(earliest) : 0;
  if (!ms || ms < 900_000) return [[earliest, latest]];
  const firstEnd = `-${ms / 1000 - 300}s`;
  return [['-5m', latest], [earliest, firstEnd], [firstEnd, '-5m']];
}

export function attributeChoices(rows: Record<string, unknown>[], fallback: readonly string[]) {
  const keys = new Map<string, number>();
  for (const row of rows) {
    const key = row.attr_name;
    if (typeof key !== 'string' || /(?:token|cookie|secret|password|authorization|api[._-]?key|headers?\.|messages?|instructions|prompt|completion)/i.test(key)) continue;
    try { if (kqlFieldKey(key) !== key) continue; } catch { continue; }
    keys.set(key, (keys.get(key) ?? 0) + (Number(row.n_spans_with_key) || 0));
  }
  const ranked = [...keys.keys()].sort((a, b) =>
    Number(standard.has(b)) - Number(standard.has(a)) ||
    (keys.get(b)! - keys.get(a)!) || a.localeCompare(b));
  // Only probe recognized input dimensions. Never probe arbitrary observed
  // fields (which can include payloads), user IDs, or generated text.
  const candidates = ranked.filter(key => {
    const role = attributeRole(key);
    return role && !['session', 'user', 'user.agent', 'http.status'].includes(role);
  });
  const custom = candidates.filter(key => !standard.has(key)).sort((a, b) =>
    Number(attributeRole(b)?.endsWith('.id')) - Number(attributeRole(a)?.endsWith('.id')));
  const primary = candidates.filter(key => standard.has(key));
  // Keep explicit aliases in the filter URL. Avoid guessing a join from
  // weak clues like a shared final "count" or "category" token.
  const aliases: string[] = [];
  for (const role of ['product.id', 'order.id', 'payment.amount']) {
    const matching = custom.filter(key => attributeRole(key) === role);
    if (matching.length > 1 && matching.length <= 8) aliases.push(matching.join(','));
  }
  const inputs = custom.filter(key => attributeRole(key) !== 'payment.amount');
  const reserved = inputs.length >= 5 ? 3 : 4;
  const probes = (primary.length || inputs.length)
    ? ['name', ...primary.slice(0, reserved), ...inputs, ...primary.slice(reserved)].slice(0, 9)
    : fallback;
  return { probes, suggestions: [...new Set(['name', 'kind', ...aliases, ...ranked, ...fallback])] };
}

const kinds = ['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'];
export function kindName(value: unknown): string {
  const name = String(value).toLowerCase().replace(/^span_kind_/, '');
  return kinds.includes(name) ? name : (/^[0-5]$/.test(name) ? kinds[Number(name)] : 'unknown');
}

export function protocol(attrs: Record<string, unknown>): string | undefined {
  for (const family of ['gen_ai', 'messaging', 'db', 'rpc', 'http']) {
    if (Object.keys(attrs).some(key => key.startsWith(family + '.'))) return family;
  }
  return undefined;
}

// An unstamped child belongs to its trace. Conflicting identifiers cannot
// safely link two users. Expose only local ordinal labels to the results UI.
export function sessionGroups(traces: Iterable<JaegerTrace>): Map<string, number> {
  const ids = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const trace of traces) {
    const sessions = new Set<string>();
    for (const span of trace.spans) {
      for (const tag of span.tags) {
        if (tag.key === 'session.id' && typeof tag.value === 'string' && tag.value.trim()) sessions.add(tag.value);
      }
    }
    if (sessions.size !== 1) continue; // remain separate by trace ID
    const [id] = sessions;
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    groups.set(trace.traceID, ids.get(id)!);
  }
  return groups;
}
