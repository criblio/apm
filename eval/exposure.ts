import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { kqlDatasetId, kqlFiniteNumber } from '@criblio/app-utils/kql';
import { queryInstant } from '@criblio/app-utils/metrics';
import { createNodeMetricsTransport } from '@criblio/app-utils/provisioner';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { runQuery } from '../tests/helpers/apmApp.js';
import { describeLabels, promSelector } from '../src/api/metricExplorer.js';
import { nativeMetrics, nodeCatalog } from './nativeMetrics.js';
import type { Exposure } from './types.js';

// Only aggregate evidence leaves Search. Do not read tool arguments, request
// payloads, card details or session identifiers. Classify a slow request on
// the server span, since injected waits can be outside instrumented calls.
const server = 'span_kind in ("2", "server", "span_kind_server")';
const client = 'span_kind in ("3", "client", "span_kind_client")';
const probes = {
  // Distinguish the two reviewed injection signatures from routine
  // not-found responses and other database errors. Never read product IDs.
  product: `| where svc == "product-catalog" and ${server}
    | extend msg=tolower(tostring(status.message))
    | extend injected=(msg contains "product catalog fail feature flag" or (msg contains "could not read block" and msg contains "input/output error"))
    | summarize traffic=count(), hits=countif(failed and injected)`,
  // A changed probe result does not guarantee the caller lost its
  // connection. Require failing cart calls from the service we score.
  readiness: `| where svc == "checkout" and ${client}
    | where tolower(tostring(attributes['rpc.service'])) matches regex "(^|[.])cart(service)?$"
        or tolower(tostring(attributes['server.address'])) matches regex "^cart([.:]|$)"
        or tolower(tostring(attributes['net.peer.name'])) matches regex "^cart([.:]|$)"
    | summarize traffic=count(), hits=countif(failed)`,
  // A flag change alone does not prove that checkout stopped reaching
  // payment. A normal Charge error (e.g. a decline) is insufficient.
  unreachable: `| where svc == "checkout" and ${client}
    | where tolower(tostring(attributes['rpc.method'])) == "charge" or tolower(tostring(name)) endswith "/charge"
    | extend unreachable=(tolower(tostring(attributes['server.address'])) startswith "badaddress"
        or tolower(tostring(attributes['net.peer.name'])) startswith "badaddress"
        or tolower(tostring(status.message)) contains "badaddress"
        or tostring(attributes['rpc.grpc.status_code']) == "14"
        or tolower(tostring(attributes['rpc.response.status_code'])) in ("14","unavailable"))
    | summarize traffic=count(), hits=countif(failed and unreachable)`,
  slowChat: `| where svc == "agent"
    | summarize chats=countif(ai_op=="chat"), slow=countif(${server} and ms >= 4500) by trace_id
    | where chats > 0
    | summarize traffic=count(), hits=countif(slow > 0)`,
  loop: `| where svc == "agent"
    | summarize tools=countif(ai_op=="execute_tool"), failures=countif(${server} and failed) by trace_id
    | where tools > 0
    | summarize traffic=count(), hits=countif(tools >= 5 and failures > 0)`,
  shipping: `| where svc == "shipping" and ${server} and tostring(attributes['http.route']) == "/ship-order"
    | summarize traffic=count(), hits=countif(ms >= 4500)`,
  lock: `| where svc == "product-catalog" and ${client} and isnotempty(db)
    | summarize traffic=count(), hits=countif(ms >= 1000)`,
  memory: `| where svc == "cart"
    | summarize dbCalls=countif(${client} and db in ("redis","valkey")),
        oom=countif(tolower(tostring(status.message)) matches regex "(^|[^a-z])oom([^a-z]|$)|out of memory|maxmemory|noeviction"),
        failures=countif(${server} and failed) by trace_id
    | where dbCalls > 0
    | summarize traffic=count(), hits=countif(oom > 0 and failures > 0)`,
  consumer: `| where tostring(attributes['messaging.destination.name'])=="orders"
    | summarize traffic=countif(svc=="checkout" and span_kind in ("4","producer","span_kind_producer")),
        consumers=countif(svc=="fraud-detection" and span_kind in ("5","consumer","span_kind_consumer"))`,
};

type Probe = keyof typeof probes;
export function exposureQuery(probe: Probe, activatedAt?: number) {
  if (activatedAt !== undefined && (!Number.isSafeInteger(activatedAt) || activatedAt <= 0)) {
    throw new Error('Invalid activation time');
  }
  // Ignore messages already being processed as the consumer unsubscribes.
  const since = activatedAt === undefined ? 0 : activatedAt + (probe === 'consumer' ? 60_000 : 0);
  return `dataset="${kqlDatasetId(getCurrentDataset())}"
    | where isnotnull(end_time_unix_nano) and isnotempty(tostring(trace_id))
    | where toreal(start_time_unix_nano)/1000000.0 >= ${kqlFiniteNumber(since, { min: 0 })}
    | extend svc=tostring(resource.attributes['service.name']), span_kind=tolower(tostring(kind)),
        ai_op=tostring(attributes['gen_ai.operation.name']),
        db=tolower(tostring(coalesce(attributes['db.system.name'], attributes['db.system']))),
        failed=(tostring(status.code)=="2"),
        ms=(toreal(end_time_unix_nano)-toreal(start_time_unix_nano))/1000000.0
    ${probes[probe]}`;
}

function count(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function exposureReason(probe: Probe, row: Record<string, unknown> | undefined, active: boolean) {
  const traffic = count(row?.traffic);
  const evidence = count(row?.[probe === 'consumer' ? 'consumers' : 'hits']);
  if (traffic === undefined || traffic < 3 || evidence === undefined ||
      (probe !== 'consumer' && evidence > traffic)) return 'Insufficient target traffic or telemetry';
  const affected = probe === 'consumer' ? evidence === 0 : evidence >= 2;
  if (active && !affected) return 'No verified post-activation effect';
  if (!active && affected) return 'Target already shows the fault signature';
}

export function traceProbe(probe: Probe): Exposure {
  return async activatedAt => {
    const rows = await runQuery(exposureQuery(probe, activatedAt), '-7m', 'now', 1);
    return { reason: exposureReason(probe, rows[0], activatedAt !== undefined) };
  };
}

export const cartOverflow: Exposure = async activatedAt => {
  const catalog = nodeCatalog();
  const names = (await nativeMetrics(catalog)).filter(name =>
    /^(?:[a-zA-Z_:][a-zA-Z0-9_:]*_)?cart_get_cart_latency(?:_seconds|_milliseconds)?$/.test(name));
  if (!names.length || names.length > 8) return { reason: 'Missing or ambiguous cart latency metric family' };
  const transport = createNodeMetricsTransport(criblCredentialsFromEnv());
  let observed = false;
  for (const metric of names) {
    const { services, serviceLabel } = describeLabels(await catalog.series(metric, AbortSignal.timeout(30_000)));
    if (!serviceLabel || !services.includes('cart')) continue;
    const selector = promSelector(metric, 'cart', serviceLabel);
    const rows = await queryInstant(`count(${selector}) by (otel_metric_overflow)`,
      { transport, earliest: '-5m', latest: 'now' });
    if (rows.some(row => row._value > 0)) observed = true;
    if (rows.some(row => row.labels.otel_metric_overflow === 'true' && row._value > 0 &&
        (activatedAt === undefined || row._time * 1000 >= activatedAt))) {
      return activatedAt === undefined ? { reason: 'Cardinality overflow already present' } : { metric };
    }
  }
  if (!observed) return { reason: 'No active cart latency series' };
  return activatedAt === undefined ? {} : { reason: 'No verified cart overflow series' };
};
