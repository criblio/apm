import { services } from './queries';
import { verifySource, type Application } from './applications';
import { runQuery } from './cribl';
import { compileMapping, profileFields, datasetQuery, scopeFilter, totalsQuery, groupsQuery, type Mapping, type Profile, type Signal } from './telemetryMapping';
import type { ViewWindow } from './viewCoverage';

function read(query: string, range: ViewWindow, limit: number, signal: AbortSignal) {
  return runQuery(query, String(range.start), String(range.end), limit, signal);
}

// Keep both intervals fixed across slow reviews and allow four minutes for ingestion.
export function sampleRange(minutes: number) {
  const end = Math.floor(Date.now() / 60000) * 60 - 240;
  return { start: end - minutes * 60, end };
}

export async function inspectFields(dataset: string, minutes: number, signal: AbortSignal) {
  if (![10, 30, 60].includes(minutes)) throw Error('Choose a sample interval.');
  await verifySource({ id: '', dataset, name: '', kind: 'dataset' }, signal);
  const range = sampleRange(minutes);
  const profile = profileFields(await read(datasetQuery(dataset) + ' | limit 200', range, 200, signal));
  if (!profile.fields.length) throw Error('No usable scalar fields in this sample. Try a longer interval or another source.');
  return { profile, range };
}

export async function discoverServices(app: Application, range: ViewWindow, signal: AbortSignal) {
  if (app.kind !== 'dataset') throw Error('Choose a direct dataset to discover service names.');
  await verifySource(app, signal);
  const rows = await read(services(undefined, app.dataset) + ' | limit 100', range, 100, signal);
  const names = rows.map(row => row.svc).filter((name): name is string =>
    typeof name === 'string' && !!name && name.trim() === name && name.length <= 100 && !/[\p{Cc}\p{Cf}]/u.test(name));
  if (!names.length) throw Error('No service names on spans in this interval. You can still enter a service manually.');
  return names;
}

function count(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Error('Search returned an invalid count.');
  return value;
}

export async function measureMapping(query: string, type: Signal, range: ViewWindow, signal: AbortSignal) {
  const mid = Math.floor((range.start + range.end) / 2);
  async function check(start: number) {
    const rows = await read(totalsQuery(query, type, mid), { start, end: range.end }, 1, signal);
    if (!rows.length || !count(rows[0].mapped)) throw Error('No mapped events in one of the two intervals. Review the fields, filter or sample length.');
    const row = rows[0];
    const first = Number(row.first_seen), last = Number(row.last_seen);
    const mapped = count(row.mapped), recent = count(row.recent), issues = count(row.issues);
    if (rows.length !== 1 || count(row.valid_rows) !== mapped || issues > mapped || recent > mapped ||
        !(start <= first && first <= last && last < range.end)) throw Error('Search did not confirm the mapped fields and event times.');
    return { mapped, first, last, recent, issues };
  }
  const full = await check(range.start);
  const half = await check(mid);
  if (full.recent !== half.mapped || full.last !== half.last || full.first >= mid || half.recent !== half.mapped ||
      full.issues < half.issues) throw Error('The two intervals disagree or cover only one half. Refresh the sample or choose a longer interval.');
  return { full, half };
}

export async function previewMapping(dataset: string, { profile, range }: { profile: Profile; range: ViewWindow },
    plan: Mapping, signal: AbortSignal) {
  const query = compileMapping(dataset, profile, plan);
  const type = plan.type;
  const predicate = scopeFilter(profile, plan);
  const counts = await read(datasetQuery(dataset) + ' | summarize total=count()' +
    (predicate ? ', scoped=countif(' + predicate + ')' : '') + ' | limit 1', range, 1, signal);
  if (counts.length !== 1) throw Error('Could not confirm input volume.');
  const total = count(counts[0].total), scoped = predicate ? count(counts[0].scoped) : total;
  const measured = await measureMapping(query, type, range, signal);
  if (scoped > total || measured.full.mapped > scoped) throw Error('Input counts changed during preview. Refresh the sample.');
  if (type === 'metrics' && plan.metricType === 'counter' && measured.full.issues) {
    throw Error('Counter samples contain negative values. Review the metric type and scope.');
  }
  const groups = await read(groupsQuery(query, type), range, 20, signal);
  if (!groups.length || groups.some(row => typeof row.svc !== 'string' || !row.svc.trim() || !count(row.samples))) {
    throw Error('Could not confirm service assignments. Check the service identity.');
  }
  return { query, type, range, measured, total, scoped, groups };
}

export type MappingPreview = Awaited<ReturnType<typeof previewMapping>>;
