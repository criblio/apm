import {
  compileMapping,
  fieldExpression,
  roles,
  suggest,
  type Mapping,
  type Profile,
  type Role,
  type Signal,
} from './telemetryMapping';

export type Recipe = { dataset: string; profile: Profile; plan: Mapping };
const optional = ['filter', 'hostId', 'hostName', 'duration', 'rate'] as const;

// Read only the small language emitted by compileMapping. Recompilation is
// the acceptance test. Never run stored text or copy private filters to KV.
export function recoverMapping(query: string, type: Signal): Recipe | undefined {
  if (query.length > 65536) return;
  try {
    const [source, , columns] = query.split('\n');
    const dataset = /^dataset="([^"]+)"/.exec(source)?.[1];
    if (!dataset || !columns) return;
    const profile: Profile = { fields: [], rows: 0, clipped: false };
    const plan = suggest(profile, type);
    const field = (s: string) => {
      const path = Array.from(s.matchAll(/[\w.-]+/g), (m) => m[0]);
      const index = profile.fields.push({ path, count: 0, type: 'saved' }) - 1;
      if (fieldExpression(profile, index) !== s) throw Error('Unsupported path');
      return index;
    };
    const filter = / \| where tostring\(([^)]+)\)==(.+)$/.exec(source);
    if (filter) {
      plan.filter = field(filter[1]);
      plan.equals = JSON.parse(filter[2]);
    }
    const service = columns.split('"service.name",')[1];
    if (service.startsWith('"')) plan.fixedService = JSON.parse(/^"(?:[^"\\]|\\.)*"/.exec(service)![0]);
    else plan.fields.service = field(/^tostring\(([^)]+)\)/.exec(service)![1]);
    for (const [role, key] of [
      ['hostId', 'host.id'],
      ['hostName', 'host.name'],
    ] as const) {
      const raw = columns.split(',"' + key + '",tostring(')[1];
      if (raw) plan[role] = field(raw.split(')')[0]);
    }
    const pick = (role: Role, marker: string) => {
      plan.fields[role] = field(columns.split(', ' + marker)[1].split(')')[0]);
    };
    if (type === 'logs') {
      pick('body', 'body=tostring(');
      pick('severity', 'severity_text=tostring(');
      plan.severity = columns.includes('severity_number=tolong(')
        ? 'otel'
        : columns.includes('severity_number=case(tolower(')
          ? 'text'
          : 'syslog';
      for (const [role, column] of [
        ['duration', 'apm_duration_ms'],
        ['rate', 'apm_rate_per_s'],
      ] as const) {
        const expr = columns.split(', ' + column + '=')[1];
        if (!expr) continue;
        plan[role] = field(/^iff\(tostring\(([^)]+)\)/.exec(expr)![1]);
        const scale = Number(/\*([^,]+),real/.exec(expr)![1]);
        if (role === 'duration')
          plan.durationUnit = scale === 1000 ? 's' : scale === 1 ? 'ms' : scale === 0.001 ? 'us' : 'ns';
        else plan.rateUnit = scale === 1 ? 's' : 'min';
      }
    } else if (type === 'metrics') {
      pick('metric', 'metric_name=tostring(');
      pick('value', 'metric_value=toreal(');
      const units =
        /metric_value=toreal\([^)]+\)\*([^,]+), metric_unit="([^"]+)", metric_kind="(counter|gauge)"$/.exec(
          columns,
        )!;
      plan.scale = units[1];
      plan.unit = units[2];
      plan.metricType = units[3] === 'counter' ? 'counter' : 'gauge';
    } else {
      pick('operation', 'name=tostring(');
      pick('trace', 'trace_id=tolower(tostring(');
      pick('span', 'span_id=tolower(tostring(');
      if (columns.includes(', parent_span_id=')) pick('parent', 'parent_span_id=tolower(tostring(');
      pick('start', 'start_time_unix_nano=tostring(');
      pick('end', 'end_time_unix_nano=tostring(');
      pick('kind', 'kind=tolong(');
      pick('status', 'status=bag_pack("code",tolong(');
    }
    if (compileMapping(dataset, profile, plan) === query) return { dataset, profile, plan };
  } catch {
    /* Unrecognized definition. Only display the verified query. */
  }
}

export function assignments({ profile, plan }: Recipe) {
  const result = new Map<string, string>();
  const put = (role: string, index?: number) => {
    if (index !== undefined) result.set(role, fieldExpression(profile, index));
  };
  put('Limit to field', plan.filter);
  if (plan.filter !== undefined) result.set('Equals exactly', plan.equals);
  if (plan.fixedService) result.set('Assigned service', plan.fixedService);
  for (const [key, index] of Object.entries(plan.fields)) put(roles[key as Role], index);
  put('Host ID', plan.hostId);
  put('Host name', plan.hostName);
  if (plan.type === 'logs') {
    result.set('Severity format', plan.severity);
    put('Duration (' + plan.durationUnit + ')', plan.duration);
    put('Rate (per ' + plan.rateUnit + ')', plan.rate);
  }
  if (plan.type === 'metrics')
    result.set('Conversion', plan.metricType + ' × ' + plan.scale + ' → ' + plan.unit);
  return result;
}

// Sampling order is unstable. Rebind by exact path, including dotted literal
// keys. Missing optional fields must not silently disappear on the next save.
export function rebind(recipe: Recipe, sample: Profile): Mapping {
  function index(old: number) {
    const path = recipe.profile.fields[old].path;
    const found = sample.fields.findIndex((f) => JSON.stringify(f.path) === JSON.stringify(path));
    if (found < 0)
      throw Error(
        'Missing saved field ' +
          fieldExpression(recipe.profile, old) +
          '. Try a longer interval or choose remapping from scratch.',
      );
    return found;
  }
  const plan = { ...recipe.plan, fields: { ...recipe.plan.fields } };
  for (const [key, value] of Object.entries(plan.fields)) plan.fields[key as Role] = index(value);
  for (const key of optional) if (plan[key] !== undefined) plan[key] = index(plan[key]);
  return plan;
}
