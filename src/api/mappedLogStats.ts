import { kqlInteger } from './kqlSafety';
import { datasetQuery, serviceKey } from './telemetryMapping';

export const serviceLimit = 500;
// A day at 15-minute resolution covers up to 97 partial or full bins.
export const bucketLimit = 100;

export function logStatsQuery(view: string, seconds?: number) {
  const source = datasetQuery(view) + ' | where isnotnull(body) and isnotnull(severity_number)';
  const counts = ' | summarize events=count(), errors=countif(severity_number>=17),' +
    ' warnings=countif(severity_number>=13 and severity_number<17)';
  if (seconds !== undefined) {
    return source + counts + ' by bucket=bin(_time, ' + kqlInteger(seconds, { min: 1, max: 900 }) +
      's) | sort by bucket asc | limit ' + bucketLimit;
  }
  return source + ' | extend svc=' + serviceKey + ' | where isnotempty(svc)' + counts +
    ', last_seen=max(_time) by svc | sort by errors desc, events desc | limit ' + (serviceLimit + 1);
}

type Row = Record<string, unknown>;
const invalid = 'Search returned incomplete log counts. Check the mapped view and retry.';

function counts(row: Row) {
  const read = (value: unknown) => {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Error(invalid);
    return value;
  };
  const events = read(row.events), errors = read(row.errors), warnings = read(row.warnings);
  if (events === 0 || errors + warnings > events) throw Error(invalid);
  return { events, errors, warnings };
}

function time(v: unknown) {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^\d+(\.\d+)?$/.test(v))) throw Error(invalid);
  const ms = Number(v) * 1000;
  if (!(ms > 0) || !Number.isFinite(new Date(ms).getTime())) throw Error(invalid);
  return ms;
}

export function logBuckets(rows: Row[]) {
  if (rows.length >= bucketLimit) throw Error(invalid);
  return rows.map(row => ({ t: time(row.bucket), ...counts(row) }));
}

export function logGroups(rows: Row[]) {
  const services = rows.slice(0, serviceLimit).map(row => {
    if (typeof row.svc !== 'string' || !row.svc.trim()) throw Error(invalid);
    return { service: row.svc, last: time(row.last_seen), ...counts(row) };
  });
  return { services, truncated: rows.length > serviceLimit };
}
