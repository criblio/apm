import { assertReadOnlyKql, kqlBracketField, kqlDatasetId, kqlInteger, kqlStringLiteral } from './kqlSafety';

export const signals = ['logs', 'metrics', 'spans'] as const;
export type Signal = typeof signals[number];
export const roles = {
  service: 'Service identity', body: 'Log message', severity: 'Severity', metric: 'Metric name', value: 'Numeric value',
  trace: 'Trace ID', span: 'Span ID', parent: 'Parent span ID', operation: 'Operation', start: 'Start time (epoch ns)',
  end: 'End time (epoch ns)', kind: 'Span kind (1–5)', status: 'Status code (0–2)',
};
export type Role = keyof typeof roles;
export const forSignal: Record<Signal, Role[]> = {
  logs: ['service', 'body', 'severity'],
  metrics: ['service', 'metric', 'value'],
  spans: ['service', 'trace', 'span', 'parent', 'operation', 'start', 'end', 'kind', 'status'],
};
export type Picks = Partial<Record<Role, number>>;
export type Mapping = {
  type: Signal; fields: Picks; filter?: number; equals: string; fixedService: string;
  hostId?: number; hostName?: number; duration?: number; rate?: number;
  durationUnit?: 's' | 'ms' | 'us' | 'ns'; rateUnit?: 's' | 'min';
  severity: 'syslog' | 'otel' | 'text'; unit: string; scale: string; metricType: 'gauge' | 'counter';
};
export type Field = { path: string[]; type: string; count: number };
export type Profile = { fields: Field[]; rows: number; clipped: boolean };

const denied = /(?:password|passwd|credential|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|__proto__|prototype|constructor)/i;
const usable = (key: string) => /^[a-zA-Z_][a-zA-Z\d_.-]{0,63}$/.test(key) &&
  !denied.test(key) && !/^_(?!metric$|value$)/.test(key) && key !== 'dataset';

// Only scalar field metadata survives profiling. Never retain values or
// interpret a literal dotted key as a nested path.
export function profileFields(rows: Record<string, unknown>[]): Profile {
  const fields = new Map<string, Field>();
  let clipped = false;
  function visit(row: Record<string, unknown>, parent: string[]) {
    for (const [key, value] of Object.entries(row)) {
      if (!usable(key) || value == null || Array.isArray(value)) continue;
      const path = [...parent, key];
      if (typeof value === 'object') {
        if (path.length < 4) visit(value as Record<string, unknown>, path);
        continue;
      }
      const id = JSON.stringify(path);
      const field = fields.get(id);
      if (field) {
        field.count++;
        if (field.type !== typeof value) field.type = 'mixed';
      } else if (fields.size < 120) fields.set(id, { path, type: typeof value, count: 1 });
      else clipped = true;
    }
  }
  for (const row of rows) visit(row, []);
  return { fields: [...fields.values()], rows: rows.length, clipped };
}

const aliases: Record<Role, string[]> = {
  service: ['resource.attributes.service.name', 'service.name', 'service_name', 'service', 'svc', 'appname', 'application', 'program'],
  body: ['body', 'message', 'msg', 'log', 'line', 'text'], severity: ['severity_number', 'severity', 'level', 'severity_text', 'log.level'],
  metric: ['_metric', 'metric_name', 'metric', 'name'], value: ['_value', 'value', 'measurement'],
  trace: ['trace_id', 'traceid'], span: ['span_id', 'spanid'], parent: ['parent_span_id', 'parentspanid'],
  operation: ['name', 'operation', 'span_name'], start: ['start_time_unix_nano', 'start_ns'],
  end: ['end_time_unix_nano', 'end_ns'], kind: ['kind', 'span_kind'], status: ['status.code', 'status_code', 'otel_status'],
};

// Optional measurements are proposals. Never infer a unit from the magnitude
// of a value, and leave competing candidates for explicit selection.
export function enrichment(profile: Profile, type: Signal) {
  const find = (pattern: RegExp) => {
    const candidates = profile.fields.flatMap((f,i) =>
      pattern.test(f.path.join('.')) && ['number','string'].includes(f.type) ? [i] : []);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const hostId = find(/^(?:resource\.attributes\.)?host[._]id$/i);
  const hostName = find(/^(?:resource\.attributes\.)?host[._]?name$/i);
  if (type !== 'logs') return { hostId, hostName };
  const duration = find(/(?:^|[._])(?:duration|latency|elapsed|response[._]?time)(?:[._]?(?:ms|us|ns|s|seconds|milliseconds|microseconds|nanoseconds))?$/i);
  const rate = find(/(?:^|[._])(?:rate|rps|qps|(?:request|operation|event)s?[._]?(?:rate|per[._]?(?:second|minute|sec|min)))$/i);
  const name = (i?: number) => profile.fields[i ?? -1]?.path.at(-1)?.toLowerCase() ?? '';
  const durationUnit: Mapping['durationUnit'] = /(?:ms|milliseconds)$/.test(name(duration)) ? 'ms'
    : /(?:us|microseconds)$/.test(name(duration)) ? 'us'
    : /(?:ns|nanoseconds)$/.test(name(duration)) ? 'ns'
    : /(?:[._]s|seconds)$/.test(name(duration)) ? 's' : undefined;
  const rateUnit: Mapping['rateUnit'] = /(?:rps|qps|second|sec)$/.test(name(rate)) ? 's' :
    /(?:min|minute)$/.test(name(rate)) ? 'min' : undefined;
  return { hostId, hostName, duration, durationUnit, rate, rateUnit };
}

export function suggest(profile: Profile, type: Signal): Mapping {
  const fields: Picks = {};
  const names = profile.fields.map(field => field.path.join('.').toLowerCase());
  for (const role of forSignal[type]) {
    for (const name of aliases[role]) {
      const index = names.indexOf(name);
      if (index >= 0) { fields[role] = index; break; }
    }
  }
  const severity = names[fields.severity ?? -1];
  return { ...enrichment(profile, type), type, fields, fixedService: '', equals: '', unit: '', scale: '1', metricType: 'gauge',
    severity: severity === 'severity_number' ? 'otel' : severity === 'severity' && names.includes('facility') ? 'syslog' : 'text' };
}

export function fieldExpression(profile: Profile, index?: number) {
  const path = index !== undefined && Number.isInteger(index) && profile.fields[index]?.path;
  if (!path || !path.length || !path.every(usable)) throw Error('Choose an observed field for each required role.');
  const [head, ...tail] = path;
  return (/^[a-zA-Z_]\w*$/.test(head) ? head : kqlBracketField(head)) + tail.map(kqlBracketField).join('');
}

export function scopeFilter(profile: Profile, plan: Mapping) {
  if (plan.filter === undefined) return '';
  if (!plan.equals.trim() || plan.equals.length > 128 || /[\p{Cc}\p{Cf}]/u.test(plan.equals)) throw Error('Enter an exact, non-secret scope value.');
  return 'tostring(' + fieldExpression(profile, plan.filter) + ')==' + kqlStringLiteral(plan.equals);
}

export function compileMapping(dataset: string, profile: Profile, plan: Mapping) {
  const field = (role: Role) => fieldExpression(profile, plan.fields[role]);
  const text = (role: Role) => 'tostring(' + field(role) + ')';
  const predicate = scopeFilter(profile, plan);
  const source = datasetQuery(dataset) + (predicate ? ' | where ' + predicate : '');
  const fixed = plan.fixedService.trim();
  if (fixed && (plan.filter === undefined || fixed.length > 100 || /[\p{Cc}\p{Cf}]/u.test(fixed))) {
    throw Error('A fixed service needs an exact scope filter and a valid service name.');
  }
  const service = fixed ? kqlStringLiteral(fixed) : text('service');
  const host = (key: string, index?: number) => index === undefined ? '' :
    ',' + kqlStringLiteral(key) + ',tostring(' + fieldExpression(profile, index) + ')';
  const resource = 'resource=bag_pack("attributes",bag_pack("service.name",' + service +
    host('host.id', plan.hostId) + host('host.name', plan.hostName) + '))';
  const predicates = ['isnotnull(_time)', 'isnotempty(' + service + ')', service + '!="-"' ];
  let columns: string[];
  if (plan.type === 'logs') {
    const level = text('severity');
    let number: string;
    if (plan.severity === 'text') {
      const labels = [['trace'], ['debug'], ['info','information','notice'], ['warn','warning'], ['err','error'], ['fatal','critical','crit','emerg','emergency','alert']];
      predicates.push('tolower(' + level + ') in (' + labels.flat().map(kqlStringLiteral).join(',') + ')');
      number = 'case(' + labels.slice(0,-1).map((group, i) => 'tolower(' + level + ') in (' +
        group.map(kqlStringLiteral).join(',') + '),' + (1 + 4*i)).join(',') + ',21)';
    } else {
      const syslog = plan.severity === 'syslog';
      const codes = Array.from({ length: syslog ? 8 : 24 }, (_, i) => String(syslog ? i : i + 1));
      predicates.push(level + ' in (' + codes.map(kqlStringLiteral).join(',') + ')');
      number = syslog ? 'case(' + [23,22,21,17,13,10,9].map((n, i) => level + '=="' + i + '",' + n).join(',') + ',5)' : 'tolong(' + level + ')';
    }
    predicates.push('isnotempty(' + text('body') + ')');
    columns = [resource, 'body=' + text('body'), 'severity_text=' + level, 'severity_number=' + number];
    // Preserve missing and invalid measurements as absent. They should never
    // become zeros or exclude otherwise usable logs.
    const measurement = (name: string, index: number, factor?: number) => {
      if (!factor || !Number.isFinite(factor)) throw Error('Choose the units for the selected log measurements.');
      const v = 'tostring(' + fieldExpression(profile, index) + ')';
      columns.push(name + '=iff(' + v + ' matches regex "^[0-9]+([.][0-9]+)?$",toreal(' + v + ')*' + factor + ',real(null))');
    };
    if (plan.duration !== undefined) measurement('apm_duration_ms', plan.duration,
      plan.durationUnit && { s: 1000, ms: 1, us: 0.001, ns: 0.000001 }[plan.durationUnit]);
    if (plan.rate !== undefined) measurement('apm_rate_per_s', plan.rate,
      plan.rateUnit && { s: 1, min: 1 / 60 }[plan.rateUnit]);
  } else if (plan.type === 'metrics') {
    const scale = Number(plan.scale);
    if (!Number.isFinite(scale) || scale <= 0 || !/^[a-zA-Z0-9%{}/._-]{1,30}$/.test(plan.unit)) throw Error('Enter a positive multiplier and an output unit such as ms or 1.');
    predicates.push('isnotempty(' + text('metric') + ')', 'isnotnull(toreal(' + field('value') + '))');
    // Avoid reserved metric fields and indirect references in saved views.
    columns = [resource, 'metric_name=' + text('metric'), 'metric_value=toreal(' + field('value') + ')*' + scale,
      'metric_unit=' + kqlStringLiteral(plan.unit), 'metric_kind=' + kqlStringLiteral(plan.metricType)];
  } else {
    const parent = plan.fields.parent === undefined ? undefined : text('parent');
    const hex = (value: string, length: number) => '(' + value + ' matches regex "^[0-9A-Fa-f]{' + length + '}$" and ' + value + '!="' + '0'.repeat(length) + '")';
    predicates.push(hex(text('trace'),32), hex(text('span'),16), 'isnotempty(' + text('operation') + ')',
      text('start')+' matches regex "^[1-9][0-9]{18}$"', text('end')+' matches regex "^[1-9][0-9]{18}$"',
      text('end')+'>='+text('start'), text('kind')+' in ("1","2","3","4","5")', text('status')+' in ("0","1","2")');
    if (parent) predicates.push('(isempty(' + parent + ') or (' + hex(parent,16) + ' and tolower(' + parent + ')!=tolower(' + text('span') + ')))');
    columns = [resource, 'name='+text('operation'), 'trace_id=tolower('+text('trace')+')', 'span_id=tolower('+text('span')+')',
      ...(parent ? ['parent_span_id=tolower('+parent+')'] : []), 'start_time_unix_nano='+text('start'), 'end_time_unix_nano='+text('end'),
      'kind=tolong('+field('kind')+')', 'status=bag_pack("code",tolong('+field('status')+'))'];
  }
  return assertReadOnlyKql(source+'\n| where '+predicates.join(' and ')+'\n| project _time, '+columns.join(', '), [dataset]);
}

const classified = {
  logs: 'isnotempty(tostring(body)) and severity_number >= 1 and severity_number <= 24',
  metrics: 'isnotempty(metric_name) and isnotnull(metric_value) and isnotempty(metric_unit) and isnotempty(metric_kind)',
  spans: 'isnotempty(trace_id) and isnotempty(span_id) and isnotempty(name) and isnotnull(kind) and isnotnull(status.code) and isnotnull(start_time_unix_nano) and isnotnull(end_time_unix_nano)',
};
const issue = { logs: 'severity_number>=17', spans: 'status.code==2', metrics: 'metric_value<0' };

export function totalsQuery(query: string, type: Signal, midpoint: number) {
  return query + ' | extend svc=' + serviceKey +
    ' | summarize mapped=count(), valid_rows=countif(isnotnull(_time) and isnotempty(svc) and ' + classified[type] +
    '), issues=countif(' + issue[type] + '), first_seen=min(_time), last_seen=max(_time), recent=countif(_time>=' +
    kqlInteger(midpoint, { min: 1, max: 9999999999 }) + ') | limit 1';
}

export function groupsQuery(query: string, type: Signal, service = '') {
  const where = service ? ' | where svc==' + kqlStringLiteral(service) : '';
  const grouping = type === 'metrics' ? ', metric_name, metric_unit, metric_kind' : type === 'spans' ? ', name' : '';
  const measure = type === 'metrics' ? ', low=min(metric_value), high=max(metric_value)' : ', errors=countif(' + issue[type] + ')';
  return query + ' | extend svc=' + serviceKey + where + ' | summarize samples=count()' + measure +
    ' by svc' + grouping + ' | sort by samples desc | limit 20';
}

export const datasetQuery = (id: string) => 'dataset=' + kqlStringLiteral(kqlDatasetId(id));
export const serviceKey = "tostring(resource.attributes['service.name'])";

export function metricTrend(view: string, service: string, name: string, unit: string, kind: string, step: 60 | 300 = 60) {
  if (!service || !name || !unit || !['gauge', 'counter'].includes(kind)) throw Error('Incomplete metric identity.');
  return datasetQuery(view) + ' | where ' + serviceKey + '==' + kqlStringLiteral(service) +
    ' and metric_name==' + kqlStringLiteral(name) + ' and metric_unit==' + kqlStringLiteral(unit) +
    ' and metric_kind==' + kqlStringLiteral(kind) +
    ' | summarize low=min(metric_value), high=max(metric_value) by bucket=bin(_time, ' + kqlInteger(step,{min:60,max:300}) + 's) | sort by bucket asc | limit 361';
}
