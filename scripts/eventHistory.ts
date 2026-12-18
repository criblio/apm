import { datasetPath } from '@criblio/app-utils/dataset-provisioner';
import { runGeneratedEventCanary } from '@criblio/app-utils/generated-events';
import { readExportStats } from '@criblio/app-utils/metrics-backfill';
import type { HttpClient } from '@criblio/app-utils/provisioner';
import { runSearchJob, SearchJobError } from '@criblio/app-utils/search-job';
import { alertSnapshotFields } from '../backend/alertTransport.js';
import { DEFAULT_EVENT_DATASET as target, getEventDataset } from '../src/api/eventDataset.js';
import {
  ALERT_EVENT_DATATYPE, DEPLOY_EVENT_DATATYPE, GENERATED_EVENTS, GENERATED_EVENT_SCHEMA_VERSION,
  INCIDENT_APP_PRODUCER, INCIDENT_GROUPER_PRODUCER, INVESTIGATION_PRODUCER, STORED_DATATYPE_EXPR,
} from '../src/api/generatedEventContract.js';
import { kqlDatasetId } from '../src/api/kqlSafety.js';
import { sources } from '../src/api/decisionInputs.js';
import { incidentStateFold } from '../src/api/queries.js';
import { membershipSnapshot, recoveryLimit } from '../src/api/incidentRecovery.js';
import { installedMembership } from './recoverIncidents.js';

// Only local, static messages may be shown by the CLI. Search and API
// exceptions can embed raw job data and must never pass through to stdout.
export class MigrationError extends Error {}

// The operator supplies a completed, half-open interval in epoch seconds. Reuse exactly
// those bounds on retries, including the half-open predicate across datasets.
export type EventWindow = { start: number; end: number };
type Row = Record<string, unknown>;
const maxRows = 5000;
const day = 86400;
const batchSeconds = 18 * 3600;

// Oldest first so retention cannot catch up with the tail. Only the
// explicit range command can request more than one hour at a time.
export function* historyBatches(range: EventWindow, retention: number, now = Date.now() / 1000) {
  checkWindow({ ...range, end: Math.min(range.end, range.start + 3600) }, retention, now);
  if (!Number.isSafeInteger(range.end) || range.end > now || range.end - range.start > 30 * day) {
    throw new MigrationError('Use a completed interval of at most 30 days.');
  }
  for (let start = range.start; start < range.end; start += batchSeconds) {
    yield { start, end: Math.min(start + batchSeconds, range.end) };
  }
}

export function checkWindow({ start, end }: EventWindow, retention: number, now = Date.now() / 1000) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(retention) ||
      start < now - retention * day + 300 || end > now || end <= start || end - start > 3600) {
    throw new MigrationError('Use a completed window of at most one hour inside retention with five minutes of margin.');
  }
}

// Only these product fields may leave the source. Never export _raw, original
// data_datatype, transport fields or attributes attached by an input pipeline.
const fields = [...alertSnapshotFields, 'incident_id', 'author', 'status', 'severity', 'root_service',
  'services', 'note', 'investigation_id', 'alert_event_id', 'title', 'trigger_event_id', 'conclusion',
  'version', 'first_seen', 'n_spans'];
const alert = 'tostring(datatype) == "' + ALERT_EVENT_DATATYPE + '"';
const supported = `isnotempty(event_id) and tolong(schema_version) == ${GENERATED_EVENT_SCHEMA_VERSION} and (
    (${alert} and record_kind == "evaluation" and producer == "${sources.alerts}" and isnotempty(alert_id))
    or (${alert} and record_kind == "incident" and producer in ("${INCIDENT_APP_PRODUCER}", "${INCIDENT_GROUPER_PRODUCER}") and isnotempty(incident_id))
    or (${alert} and record_kind == "investigation" and producer == "${INVESTIGATION_PRODUCER}" and isnotempty(investigation_id))
    or (datatype == "${DEPLOY_EVENT_DATATYPE}" and record_kind == "deploy" and producer == "criblapm__deploy_events"))`;

function scan(dataset: string, window: EventWindow) {
  const { start, end } = window;
  if (![start, end].every(Number.isSafeInteger) || end <= start || end - start > batchSeconds) throw new MigrationError('Invalid bounds.');
  return `dataset="${kqlDatasetId(dataset)}"
    | where _time >= ${start} and _time < ${end}
    | where ${STORED_DATATYPE_EXPR} in ("${ALERT_EVENT_DATATYPE}", "${DEPLOY_EVENT_DATATYPE}")
    | where isnull(is_canary) or tostring(is_canary) != "true"
    | project _time, ${fields.map(field => field === 'datatype' ? 'datatype=' + STORED_DATATYPE_EXPR : field).join(', ')}`;
}

// Hash each field separately with an explicit null marker so embedded
// separators in service names and notes cannot shift column boundaries.
export function fingerprintQuery(dataset: string, window: EventWindow, archived = false) {
  const digests = fields.map(f => `iff(isnull(${f}), "-", hash_sha256(tostring(${f})))`);
  // A legacy evaluator can measure a traffic bin twice. For reviewed
  // archival pairs only, prove equality of every field except measurements
  // of request volume and rate. The full digest below still covers them.
  const stable = digests.filter((_, i) =>
    !['curr_requests', 'prev_requests', 'curr_error_rate', 'prev_error_rate'].includes(fields[i]));
  const decision = archived ? `, decision_hash=iff(record_kind == "evaluation" and event_type == "evaluated",
      hash_sha256(strcat(${stable.join(', ')})), "")` : '';
  return `${scan(dataset, window)}
    | project stamp=toreal(_time), key_hash=hash_sha256(tostring(event_id)),
      supported=iff(${supported},1,0), payload_hash=hash_sha256(strcat(${digests.join(', ')}))${decision}
    | limit ${maxRows + 1}`;
}

// Search can return projected fields as text even for numeric and boolean
// input. Restore the product types at the export boundary, preserving nulls
// and any legacy value that would change its fingerprint on conversion.
const numericFields = new Set([
  'schema_version', 'evaluated_at', 'curr_requests', 'curr_errors', 'curr_p95_us',
  'prev_requests', 'prev_errors', 'prev_p95_us', 'curr_error_rate', 'prev_error_rate',
  'prev_bad', 'prev_good', 'prev_fire_count', 'prior_ref_n', 'prior_ref_errors',
  'consecutive_bad', 'consecutive_good', 'fire_count', 'error_ref_n', 'error_ref_errors',
  'first_seen', 'n_spans',
]);
const booleanFields = new Set(['is_bad', 'is_persistent', 'low_volume']);

function exportField(field: string) {
  if (numericFields.has(field)) {
    return `${field}=iff(tostring(toreal(${field})) == tostring(${field}), toreal(${field}), ${field})`;
  }
  if (booleanFields.has(field)) {
    return `${field}=iff(tostring(${field}) in ("true","false"), tostring(${field}) == "true", ${field})`;
  }
  return field;
}

export function copyQuery(source: string, window: EventWindow, archived = false) {
  if (kqlDatasetId(source) === target) throw new MigrationError('Cannot copy history into itself.');
  return `${scan(source, window)}
    | where ${supported}${archived ? '\n    | extend original_stamp=toreal(_time)' : ''}
    | join kind=leftanti (
        ${scan(target, window)}
        | project event_id${archived ? ', original_stamp=toreal(_time)' : ''}
      ) on event_id${archived ? ', original_stamp' : ''}
    | project _time, dataset="${target}", ${fields.map(exportField).join(', ')}
    | limit ${maxRows}
    | export tee=false to search "${target}"`;
}

export function indexWindow(rows: Row[], window: EventWindow, archived = false) {
  if (rows.length > maxRows) throw new MigrationError('Too many events. Review a shorter window.');
  const index = new Map<string, string>();
  const first = new Map<string, { stamp: number; decision: unknown }>();
  for (const { stamp, key_hash: key, payload_hash: payload, supported: valid, decision_hash: decision } of rows) {
    if (valid !== 1 || typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp < window.start ||
        stamp >= window.end || typeof key !== 'string' || typeof payload !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(key) || !/^[0-9a-f]{64}$/i.test(payload)) {
      throw new MigrationError('Unsupported producer, schema, time or event identity. Review the source before migrating.');
    }
    const prior = first.get(key);
    if (prior) {
      if (!archived || stamp >= Date.now() / 1000 - day || prior.stamp === stamp ||
          Math.floor(prior.stamp / 300) !== Math.floor(stamp / 300) ||
          typeof decision !== 'string' || !/^[0-9a-f]{64}$/i.test(decision) || prior.decision !== decision) {
        throw new MigrationError('Duplicate event ID. Resolve before copying.');
      }
      prior.decision = null; // never accept a third observation
    } else first.set(key, { stamp, decision });
    index.set(key + '/' + stamp, payload);
  }
  return index;
}

export function compareWindow(original: Map<string, string>, staged: Map<string, string>) {
  for (const [id, fingerprint] of staged) {
    if (original.get(id) !== fingerprint) throw new MigrationError('Unexpected event, timestamp or payload in destination.');
  }
  return { source: original.size, destination: staged.size, missing: original.size - staged.size };
}

// The app wildcard applies to both IDs. For a transfer we also require an
// exact match of direct user and team permissions. Fail closed on unknown ACLs.
export async function checkEventAccess(http: HttpClient, source: string) {
  for (const suffix of ['/acl', '/acl/teams']) {
    for (const id of [kqlDatasetId(source), target]) {
      const page = await http.get(datasetPath(id) + suffix) as { count: number; items: unknown[] };
      if (page?.count !== 0 || !Array.isArray(page.items) || page.items.length) {
        throw new MigrationError('Direct dataset grants require separate access review before copying.');
      }
    }
  }
}

// Check the persisted result header on every page. A short or missing response
// must not certify an empty dataset or authorize re-export.
export function historyJob(http: HttpClient, query: string, window: EventWindow) {
  return privateJob(http, query, String(window.start), String(window.end));
}

async function privateJob(http: HttpClient, query: string, earliest: string, latest: string) {
  let total: number | undefined;
  let offset = 0;
  const rows = await runSearchJob({
    post: (path, body) => http.post(path, { ...(body as Row), isPrivate: true }),
    async get(path) {
      const data = await http.get(path);
      if (!path.includes('/results?')) return data;
      // The framework's Node client parses a header-only page as a JSON
      // object. Accept that shape only when it proves zero persisted rows.
      const [first, ...lines] = typeof data === 'string' ? data.trim().split('\n') : [];
      const head = first ? JSON.parse(first) : data;
      if (head?.isFinished !== true || head.offset !== offset || !Number.isSafeInteger(head.totalEventCount) ||
          (!first && head.totalEventCount !== 0) ||
          head.persistedEventCount !== head.totalEventCount || (total !== undefined && head.totalEventCount !== total)) {
        throw new MigrationError('Incomplete history results.');
      }
      total = head.totalEventCount;
      offset += lines.length;
      return data;
    },
  }, query, { earliest, latest,
    limit: maxRows + 1, pageSize: 1000, timeoutMs: 120_000, pollIntervalMs: 1000 }).catch(async err => {
    // A client timeout does not cancel the Leader job. Stop only this
    // invocation's verified read. Preserve the receipt for ambiguous exports.
    if (err instanceof SearchJobError && err.kind === 'timeout' && err.jobId) {
      await cancelTimedOutRead(http, err.jobId, query).catch(() => {});
    }
    throw err;
  });
  if (total !== rows.length || offset !== total) throw new MigrationError('Truncated history window.');
  return rows;
}

export async function cancelTimedOutRead(http: HttpClient, id: string, query: string) {
  if (!/^\d+\.[a-zA-Z0-9_-]+$/.test(id) || !query.startsWith('dataset="') ||
      /\|\s*(?:export|send)\b/i.test(query)) return;
  const path = '/m/default_search/search/jobs/' + id;
  const page = await http.get(path) as { items?: Row[] };
  const job = page?.items?.[0];
  if (page?.items?.length === 1 && job?.id === id && job.query === query && job.isPrivate === true &&
      (job.status === 'running' || job.status === 'queued')) await http.post(path + '/cancel', undefined);
}

// This is a separate, explicit write. The pre-cutover canary must be
// visible exactly once per datatype and absent from the original dataset.
export async function checkStagedEvents(http: HttpClient, source: string) {
  const verdict = await runGeneratedEventCanary(GENERATED_EVENTS,
    (query, earliest, latest) => privateJob(http, query, earliest, latest),
    { dataset: target, attempts: 4, pollMs: 2000 });
  if (!verdict.ok || verdict.rows !== GENERATED_EVENTS.datatypes.length) {
    throw new MigrationError('Could not verify marked events in the new log dataset.');
  }
  const originals = await privateJob(http, GENERATED_EVENTS.canaryRead(verdict.canaryId, source), '-15m', 'now');
  if (originals.length !== 1 || originals[0].rows !== 0) throw new MigrationError('Could not exclude unexpected routing.');
  return { rows: verdict.rows, types: verdict.types };
}

// Validate identity across batch and process boundaries. Group by the
// actual ID so approximate distinct counts cannot hide a duplicate.
export async function checkStagedIds(http: HttpClient, minimum: number, days: number, repeats = 0) {
  if (!Number.isSafeInteger(minimum) || minimum < 1 || !Number.isSafeInteger(days) || days < 1) {
    throw new MigrationError('Check the reviewed history totals.');
  }
  const query = `dataset="${target}"
    | where ${STORED_DATATYPE_EXPR} in ("${ALERT_EVENT_DATATYPE}", "${DEPLOY_EVENT_DATATYPE}")
    | where isnull(is_canary) or tostring(is_canary) != "true"
    | summarize copies=count() by event_id=tostring(event_id)
    | summarize ids=count(), events=sum(copies), ambiguous=countif(copies > 2 or isempty(event_id))
    | limit 1`;
  const rows = await privateJob(http, query, '-' + days + 'd', 'now');
  const row = rows[0];
  if (rows.length !== 1 || !Number.isSafeInteger(row.ids) || Number(row.events) < minimum ||
      row.events !== Number(row.ids) + repeats || row.ambiguous !== 0) {
    throw new MigrationError('Check for missing or duplicate event IDs in the staged history.');
  }
  return row.ids;
}

// Require a fresh private state before and after the cold read. The CLI
// supplies the installed query for validation only. Never execute it here.
export async function verifyStagedMembership(http: HttpClient, installation: string, originalQuery: string) {
  if (getEventDataset() !== target || !originalQuery) throw new MigrationError('Check staged incident routing.');
  const snapshot = () => installedMembership(http, installation, originalQuery);
  const before = await snapshot();
  const query = incidentStateFold('recovery') + ' | limit ' + (recoveryLimit + 1);
  const rebuilt = await privateJob(http, query, '-' + before.hours + 'h', 'now');
  if (rebuilt.length !== before.members || membershipSnapshot(rebuilt) !== before.snapshot) {
    throw new MigrationError('Staged incident membership differs. Keep the original writer.');
  }
  if ((await snapshot()).snapshot !== before.snapshot) {
    throw new MigrationError('Incident state advanced during verification. Compare again.');
  }
  return { hours: before.hours, members: before.members };
}

// Search can emit progress deltas and only the final chunk on completion.
// Some runs give a single cumulative total. Neither shape replaces readback.
export function verifyExportReceipt(rows: Row[], expected: number) {
  const reports = rows.filter(row => row.status !== 'Begin exporting' || 'eventsOut' in row || 'eventsDropped' in row);
  const complete = reports.filter(row => row.status === 'Exporting complete');
  const stats = readExportStats(complete);
  if (complete.length !== 1 || !stats || reports.some(row =>
    (row.status !== 'Exporting complete' && row.status !== 'Exporting') ||
    !Number.isSafeInteger(row.eventsOut) || Number(row.eventsOut) < 0 ||
    (row.eventsDropped !== undefined && row.eventsDropped !== 0) ||
    Object.keys(readExportStats([row])?.dropReasons ?? {}).length > 0) ||
      (stats.eventsOut !== expected && reports.reduce((sum, row) => sum + Number(row.eventsOut), 0) !== expected)) {
    throw new MigrationError('Ambiguous export. Review the same window without writing before any further action.');
  }
}

export async function transferWindow(http: HttpClient, source: string, window: EventWindow,
    approve?: () => Promise<void>, seen?: Set<string>, archived = false) {
  if (archived && window.end > Date.now() / 1000 - day) throw new MigrationError('Retries must be at least a day old.');
  const read = async (id: string) => indexWindow(
    await historyJob(http, fingerprintQuery(id, window, archived), window), window, archived);
  const original = await read(source);
  if (seen) {
    for (const id of new Set([...original.keys()].map(key => key.slice(0, 64)))) {
      if (seen.has(id)) throw new MigrationError('Event ID repeated across history windows.');
      seen.add(id);
    }
  }
  const before = compareWindow(original, await read(target));
  if (!approve || !before.missing) return before;
  await approve();
  const receipt = await historyJob(http, copyQuery(source, window, archived), window);
  verifyExportReceipt(receipt, before.missing);
  const after = compareWindow(original, await read(target));
  if (after.missing) throw new MigrationError('Incomplete copy. Allow for ingestion and review the same window.');
  return after;
}
