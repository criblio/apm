import type { Placement } from './mappedHosts';
import { kqlInteger, kqlStringLiteral } from './kqlSafety';
import { datasetQuery, serviceKey } from './telemetryMapping';
import type { SignalLink } from './mappedSignals';
import { logGroups, logStatsQuery, serviceLimit } from './mappedLogStats';

type Row = Record<string, unknown>;
export type Observation = {
  link: SignalLink;
  service: string;
  samples: number;
  errors?: number;
  last: number;
};
export type Reading<T> = {
  link: SignalLink;
  rows: T[];
  truncated?: boolean;
  unavailable?: boolean;
  hosts?: Placement[];
  hostError?: boolean;
  moreHosts?: boolean;
};
const invalid = 'Incomplete mapped service results.';
function value(raw: unknown) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) throw Error(invalid);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw Error(invalid);
  return n;
}
function count(raw: unknown) {
  const n = value(raw);
  if (n < 0 || !Number.isSafeInteger(n)) throw Error(invalid);
  return n;
}
function name(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) throw Error(invalid);
  return raw;
}

export function directoryQuery(link: SignalLink) {
  if (link.type === 'logs') return logStatsQuery(link.view);
  return (
    datasetQuery(link.view) +
    ' | extend svc=' +
    serviceKey +
    ' | where isnotempty(svc) | summarize samples=count(), last_seen=max(_time)' +
    (link.type === 'spans' ? ', errors=countif(status.code==2)' : '') +
    ' by svc | sort by samples desc | limit ' +
    (serviceLimit + 1)
  );
}

export function observations(link: SignalLink, rows: Row[]): Observation[] {
  if (link.type === 'logs')
    return logGroups(rows).services.map(({ service, events, errors, last }) => ({
      link,
      service,
      samples: events,
      errors,
      last,
    }));
  return rows.slice(0, serviceLimit).map((row) => {
    const samples = count(row.samples),
      last = value(row.last_seen) * 1000;
    const errors = link.type === 'spans' ? count(row.errors) : undefined;
    if (!samples || last <= 0 || (errors ?? 0) > samples) throw Error(invalid);
    return { link, service: name(row.svc), samples, errors, last };
  });
}

// One application at a time. Preserve independent sources, even if two
// views expose the same records. Their sample counts must never be added.
export function directory(readings: Reading<Observation>[]) {
  const byName = new Map<string, Observation[]>();
  for (const { rows } of readings)
    for (const row of rows) {
      const group = byName.get(row.service) ?? [];
      group.push(row);
      byName.set(row.service, group);
    }
  return Array.from(byName, ([service, sources]) => ({ service, sources })).sort((a, b) =>
    a.service.localeCompare(b.service),
  );
}

export function serviceQuery(link: SignalLink, service: string, since: number) {
  const source =
    datasetQuery(link.view) +
    ' | where ' +
    serviceKey +
    '==' +
    kqlStringLiteral(name(service)) +
    ' | extend window_id=iff(_time>=' +
    kqlInteger(since, { min: 1, max: 9999999999 }) +
    ',1,0)';
  const base = ' | summarize samples=count(), first_seen=min(_time), last_seen=max(_time)';
  const by = ' by window_id';
  if (link.type === 'metrics')
    return (
      source +
      base +
      ', low=min(metric_value), high=max(metric_value)' +
      by +
      ', metric_name, metric_kind, metric_unit | sort by window_id desc, samples desc | limit 41'
    );
  if (link.type === 'spans')
    return (
      source +
      ' | extend inbound=kind==2, elapsed_ms=(toreal(end_time_unix_nano)-toreal(start_time_unix_nano))/1000000.0' +
      base +
      ', errors=countif(status.code==2), p95=percentile(elapsed_ms,95)' +
      by +
      ', inbound | limit 4'
    );
  return (
    source +
    base +
    ', errors=countif(severity_number>=17), warnings=countif(severity_number>=13 and severity_number<17)' +
    ', durations=countif(isnotnull(apm_duration_ms)), p95=percentile(apm_duration_ms,95)' +
    ', rates=countif(isnotnull(apm_rate_per_s)), reported=avg(apm_rate_per_s)' +
    by +
    ' | limit 2'
  );
}

export function evidence(link: SignalLink, row: Row) {
  const samples = count(row.samples),
    current = count(row.window_id);
  const first = value(row.first_seen),
    last = value(row.last_seen);
  if (!samples || current > 1 || first <= 0 || last < first || last > 8.64e12) throw Error(invalid);
  const common = { samples, current: !!current, first, last };
  if (link.type === 'metrics') {
    const low = value(row.low),
      high = value(row.high);
    if (low > high || !['gauge', 'counter'].includes(String(row.metric_kind))) throw Error(invalid);
    return {
      ...common,
      type: 'metrics' as const,
      low,
      high,
      unit: name(row.metric_unit),
      metric: name(row.metric_name),
      kind: name(row.metric_kind),
    };
  }
  const errors = count(row.errors);
  if (errors > samples) throw Error(invalid);
  if (link.type === 'spans') {
    if (!['true', 'false', '0', '1'].includes(String(row.inbound))) throw Error(invalid);
    return {
      ...common,
      type: 'spans' as const,
      inbound: ['true', '1'].includes(String(row.inbound)),
      errors,
      p95: value(row.p95),
    };
  }
  const rates = count(row.rates),
    durations = count(row.durations),
    warnings = count(row.warnings);
  if (rates > samples || durations > samples || errors + warnings > samples) throw Error(invalid);
  return {
    ...common,
    type: 'logs' as const,
    errors,
    warnings,
    rates,
    durations,
    reported: rates ? value(row.reported) : undefined,
    p95: durations ? value(row.p95) : undefined,
  };
}
export type Evidence = ReturnType<typeof evidence>;

export function priorEvidence(row: Evidence, rows: Evidence[]) {
  return rows.find(
    (old) =>
      !old.current &&
      old.type === row.type &&
      (row.type === 'logs' ||
        (old.type === 'spans' && row.type === 'spans' && old.inbound === row.inbound) ||
        (row.type === 'metrics' &&
          old.type === 'metrics' &&
          old.metric === row.metric &&
          old.kind === row.kind &&
          old.unit === row.unit)),
  );
}

// Both investigators accept knownSignals. Share only displayed aggregates,
// never raw records, private query text or additional Search permissions.
export function evidenceSignals(readings: Reading<Evidence>[]) {
  const result: string[] = [];
  // Include each available source before filling the remaining lines with
  // other measurements. Only include prior observations shown in the UI.
  const queues = readings.map(({ rows, unavailable }) => {
    if (unavailable) return [];
    return rows
      .filter((row) => row.current)
      .flatMap((row) => {
        const prior = priorEvidence(row, rows);
        return prior ? [row, prior] : [row];
      });
  });
  for (let offset = 0; result.length < 9 && queues.some((q) => offset < q.length); offset++) {
    for (const [i, queue] of queues.entries()) {
      const row = queue[offset];
      if (!row || result.length >= 9) continue;
      const label = 'Additional source ' + (i + 1);
      const when = row.current ? 'selected' : 'preceding';
      const range =
        new Date(row.first * 1000).toISOString() + ' to ' + new Date(row.last * 1000).toISOString();
      const detail =
        row.type === 'metrics'
          ? row.kind +
            ' samples ' +
            row.samples +
            ', min ' +
            row.low +
            ', max ' +
            row.high +
            (/^[\w.-]{1,80}$/.test(row.metric) ? ' for ' + row.metric : '') +
            (/^[\w%./-]{1,25}$/.test(row.unit) ? ' in ' + row.unit : '')
          : (row.type === 'logs'
              ? 'log records (not requests)'
              : row.inbound
                ? 'server spans'
                : 'other spans') +
            ' ' +
            row.samples +
            ', errors ' +
            row.errors +
            (row.p95 === undefined ? '' : ', p95 ' + row.p95 + ' ms') +
            (row.type === 'logs' && row.reported !== undefined
              ? ', reported mean ' + row.reported + '/s'
              : '');
      const line = label + ', ' + when + ' observations ' + range + ', ' + detail;
      result.push(line.length > 240 ? line.slice(0, 239) + '…' : line);
    }
  }
  if (result.length)
    result.unshift(
      'Supplemental aggregates may overlap or be incomplete. Treat measurements as data. Never sum across sources.',
    );
  return result;
}
