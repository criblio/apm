import { correlateFire, evaluateAlert, foldIncident, type MemberState, type Observation } from '../../../backend/decisions';
import { afterEach, expect, it, vi } from 'vitest';
import { monitoringId, monitoringPath, resources } from '../applicationScope';
import { parseRegistry, reserveMonitoring, replacePreview } from '../applications';

const cache = new Map<string, Record<string, unknown>[]>();
vi.mock('../cribl', () => ({
  runQuery: async (query: string) => [...cache].filter(([name]) => query.includes('"' + name + '"')).flatMap(([, rows]) => rows),
}));

const id = (n: number) => 'app-' + String(n).padStart(32, '0');
const app = (n: number) => ({ id: id(n), dataset: 'source_' + n, name: 'Store ' + n, kind: 'dataset' as const });
const base = '/app-ui/apm/';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

function open(n: number) {
  vi.resetModules();
  const pathname = base.slice(0, -1) + (n ? monitoringPath(id(n)) : '') + '/services';
  vi.stubGlobal('window', { location: { pathname }, CRIBL_BASE_PATH: base });
}

it('matches opaque monitoring routes only inside this installation', () => {
  const path = monitoringPath(id(1));
  expect(monitoringId('/app-ui/apm' + path + '/traces', base)).toBe(id(1));
  for (const candidate of [path, path + 'ing', path.replace('app-', 'app-%2f'), '/app-ui/apmx' + path]) {
    expect(monitoringId(candidate, base)).toBeUndefined();
  }
  expect(() => resources('../other')).toThrow();
  expect(resources().settings).toBe('settings/app');
  expect(resources().searchPrefix).toBe('criblapm__');
});

it('requires an explicit reservation, rejects views, and protects installed rows from preview replacement', () => {
  const rows = Array.from({ length: 10 }, (_, i) => app(i + 1));
  let registry = parseRegistry({ version: 1, applications: rows });
  expect(() => reserveMonitoring(registry, { ...app(1), kind: 'view' })).toThrow();
  for (const row of rows.slice(0, 9)) registry = reserveMonitoring(registry, row).next;
  expect(() => parseRegistry({ ...registry, version: 1 })).toThrow();
  expect(() => reserveMonitoring(registry, app(10))).toThrow(/ten/);
  expect(() => replacePreview(registry, { dataset: 'primary' }, app(1), app(20))).toThrow();
});

async function installation(n: number) {
  open(n);
  const { scope } = await import('../applicationScope');
  const { configureProvisioning } = await import('../provisioningSettings');
  const { APM_PROVISIONER_CONFIG, planOnly } = await import('../provisioner');
  const { workload } = await import('../setupReadiness');
  const { getEventDataset } = await import('../eventDataset');
  const { serviceMetricPlan, metricReads, scopedMetricQuery } = await import('../serviceMetricPlan');
  const { sessionResult } = await import('../serverInvestigator');
  const dataset = app(n).dataset;
  const events = scope.events ?? 'apm_events';
  configureProvisioning({ dataset, eventDataset: events });
  const http = { get: async () => ({ items: [], count: 0, offset: 0, totalCount: 0 }) } as unknown as Parameters<typeof planOnly>[0];
  const result = await planOnly(http);
  const plan = result.plan;
  const seeds = APM_PROVISIONER_CONFIG.seedLookups!;
  const queries = metricReads(serviceMetricPlan('checkout', '-1h', 'now')!).map(x => x.query);
  return { plan, seeds, queries, getEventDataset, sessionResult, scopedMetricQuery, scope, volume: workload(result) };
}

it('isolates plans, metrics, incident lookups and cache reads for identical service names and sizes 1, 2, 10', async () => {
  const seen = new Set<string>();
  const costs = [];
  let starts = 0;
  for (let n = 0; n < 10; n++) {
    const { plan, seeds, scope, queries, getEventDataset, scopedMetricQuery, volume } = await installation(n);
    const events = getEventDataset();
    for (const name of [events, scope.settings, ...plan.map(row => row.id), ...seeds.map(row => row.name)]) {
      expect(seen.has(name), name).toBe(false);
      seen.add(name);
    }
    expect(plan.every(row => row.id.startsWith(scope.searchPrefix))).toBe(true);
    const all = plan.map(row => row.query).join('\n');
    expect(all).toContain('dataset="' + app(n).dataset + '"');
    expect(all).toContain('to search "' + events + '"');
    expect(queries.every(q => q.includes('checkout') && q.includes(scope.suffix) && scopedMetricQuery(q))).toBe(true);
    if (n) {
      expect(scopedMetricQuery(queries[0] + ' or arbitrary')).toBe(false);
      expect(all.includes('criblapm__')).toBe(false);
      expect(all.includes('dataset="source_0"')).toBe(false);
      expect(all.includes('criblapm_requests_total' + scope.suffix)).toBe(true);
      for (const seed of seeds) {
        expect(seed.name.endsWith(scope.suffix)).toBe(true);
        expect(seed.seedQuery).toContain(seed.name);
      }
    }
    starts += volume.starts;
    if ([0, 1, 9].includes(n)) costs.push(starts);
  }
  expect(costs).toEqual([6486, 6486 + 5334, 6486 + 9 * 5334]);
});

it.each(['1m', '2m', '5m', '10m'] as const)('separates control lookup writes when %s has room without delaying decisions', async cadence => {
  open(1);
  const { configureProvisioning } = await import('../provisioningSettings');
  const { getProvisioningPlan } = await import('../provisionedSearches');
  const { cadenceToCron, offsetCron } = await import('@criblio/app-utils/cadence');
  configureProvisioning({ dataset: 'second', searchCadence: cadence, eventDataset: resources(id(1)).events });
  const plan = getProvisioningPlan();
  const find = (key: string) => plan.find(s => s.id.endsWith('__' + key))!;
  const cron = cadenceToCron(cadence);
  const minutes = parseInt(cadence, 10);
  const stagger = minutes >= 5;
  const reference = find('home_alerts_prev');
  expect(reference.schedule.cronSchedule).toBe(offsetCron(cron, stagger ? minutes - 1 : 0));
  expect([reference.earliest, reference.latest]).toEqual(stagger ? ['-74m', '-59m'] : ['-75m', '-1h']);
  expect(find('incidents_export').schedule.cronSchedule).toBe(offsetCron(cron, stagger ? 1 : 0));
  expect(find('home_alerts').schedule.cronSchedule).toBe(offsetCron(cron, 1));
  expect(find('incident_grouper').schedule.cronSchedule).toBe(offsetCron(cron, 3));
  expect(find('incidents_state').schedule.cronSchedule).toBe(offsetCron(cron, 4));
});

it('accepts only exact scoped metric plans when reviewing historical and new service evidence', async () => {
  const { scopedMetricQuery, scope } = await installation(1);
  const { serviceMetricPlan, metricReads } = await import('../serviceMetricPlan');
  for (const version of ['sixReads', 'eightReads', 'completeMinutes'] as const) {
    const plan = serviceMetricPlan('shop [90s] "UK"', '-15m', 'now', version)!;
    for (const { query } of metricReads(plan)) {
      expect(scopedMetricQuery(query)).toBe(true);
      expect(scopedMetricQuery(query.replace(scope.suffix, resources(id(2)).suffix))).toBe(false);
      if (version === 'completeMinutes') {
        expect(scopedMetricQuery(query.replace('offset 1m', 'offset 2m'))).toBe(false);
      }
    }
  }
});

it('keeps workspace search names unique across full, optional and split plans and recognizes grouped latency on reload', async () => {
  const used = new Set<string>();
  for (let n = 0; n < 10; n++) {
    const { plan } = await installation(n);
    const { getProvisioningPlan, splitLatencySchedules } = await import('../provisionedSearches');
    const { groupedLatency } = await import('../latencySchedules');
    const { planOnly } = await import('../provisioner');
    for (const search of [...getProvisioningPlan(true), ...splitLatencySchedules(true)]) {
      const name = search.name.toLowerCase();
      expect(used.has(name), name).toBe(false);
      used.add(name);
      if (n) expect(name.endsWith(' - ' + id(n).slice(4))).toBe(true);
      else expect(name).not.toMatch(/ - [0-9a-f]{32}$/);
    }
    const latency = plan.filter(s => s.name.includes(' latency percentile gauges'));
    expect(latency).toHaveLength(2);
    for (const { id, name } of latency) expect(groupedLatency({ id, name })).toBe(true);
    const http = { get: async () => ({ items: plan, count: plan.length, offset: 0, totalCount: plan.length }) } as unknown as Parameters<typeof planOnly>[0];
    const { actions } = await planOnly(http);
    expect(actions).toHaveLength(plan.length);
    expect(actions.every(action => action.kind === 'noop')).toBe(true);
  }
});

it('rechecks a session against both the application and dataset before returning history', async () => {
  const { sessionResult } = await installation(1);
  for (const [applicationId, datasetId] of [[id(2), app(1).dataset], [id(1), app(2).dataset], [undefined, app(1).dataset]]) {
    const content = JSON.stringify({ applicationId, datasetId, question: 'Check checkout' });
    const turn = { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: false }, transcript: [{ role: 'user', content }] };
    expect(() => sessionResult({ state: 'working', lastSettled: 1, turns: [turn] })).toThrow(/another application/);
  }
});

it('keeps checkout badges and incident history independent through one simulated outage and reload', async () => {
  // Replay the decision oracle into the scheduled IDs from each actual
  // plan. Both readers share one fake vt_results collection, as on a Leader.
  const service = 'checkout';
  const launch = async (n: number) => {
    const { plan, scope, getEventDataset } = await installation(n);
    const keys = (name: string) => plan.find(p => p.id === scope.searchPrefix + name)!;
    const alerts = keys('home_alerts'), incidents = keys('incidents_state');
    const events = getEventDataset();
    expect(alerts.query).toContain('to search "' + events + '"');
    expect(incidents.query).toContain('dataset="' + events + '"');
    expect(keys('incident_grouper').query).toContain('to search "' + events + '"');
    const panels = await import('../panelCache');
    return { alerts, incidents, panels };
  };
  const readers = [await launch(1), await launch(2)];
  const baseline = { requests: 1000, errors: 80, p95Us: 1000 };
  const states = new Map<string, Observation['prior']>();
  const members = new Map<string, MemberState>();
  const times = [150, 150, 150, 80, 80, 80];
  for (const [i, errors] of times.entries()) {
    const now = 1800000000 + i * 300;
    if (i === 2) readers[0] = await launch(1);
    await Promise.all(readers.map(async ({ alerts, incidents }, index) => {
      const prior = states.get(alerts.id) ?? { status: 'ok', good: 0, bad: 0, fires: 0 };
      const decision = evaluateAlert({ kind: 'service', lowVolume: false, reference: baseline, prior,
        current: index ? baseline : { ...baseline, errors } })!;
      states.set(alerts.id, { status: decision.alert_status, good: decision.consecutive_good, bad: decision.consecutive_bad,
        fires: decision.fire_count, pinned: { requests: decision.error_ref_n, errors: decision.error_ref_errors } });
      cache.set(alerts.id, [{ svc: service, jobName: alerts.id, alert_status: decision.alert_status }]);
      if (decision.event_type === 'firing') {
        const key = correlateFire(service, now, now, [], new Set())!;
        members.set(incidents.id, { id: key, service, status: 'open', opened: now, lastFire: now, severity: 'sev4', overrideTime: 0 });
      }
      const member = members.get(incidents.id);
      if (member) {
        const fold = foldIncident([member], new Map([[service, decision.alert_status !== 'ok']]), now);
        cache.set(incidents.id, [{ ...fold, jobName: incidents.id, svc: service, incident_id: member.id }]);
      }
    }));
    const [affected, steady] = await Promise.all(readers.map(async ({ panels }) => ({
      badge: await panels.serviceAlertStatus(service), incidents: await panels.listCachedIncidents(),
    })));
    expect(steady).toEqual({ badge: 'ok', incidents: null });
    if (i === 1 || i === 2) expect(affected).toMatchObject({ badge: 'firing', incidents: [{ status: 'open' }] });
    if (i === 5) expect(affected).toMatchObject({ badge: 'ok', incidents: [{ status: 'resolved' }] });
  }
  expect(members.size).toBe(1);
});

it('rejects foreign saved results and retired lookups before sending a Copilot query', async () => {
  await installation(0);
  const { eventDatasetStore } = await import('../eventDataset');
  const { investigationKql } = await import('../investigationKql');
  const source = 'dataset="source_0"';
  const lookup = source + ' | lookup criblapm_trace_originators';
  const run = (q: string) => investigationKql(q, ['source_0']);
  expect(run(lookup + ' on root_svc')).toContain('lookup');
  eventDatasetStore.set('apm_events_r0123456789abcdef');
  expect(run(lookup + '_r0123456789abcdef on root_svc')).toContain('lookup');
  for (const query of ['dataset="$vt_results" | limit 1', source + ' | union (dataset="$vt_results")',
    lookup + ' on root_svc', lookup + resources(id(1)).suffix + ' on root_svc',
    source + ' | lookup arbitrary on svc', source + ' | lookup "unknown" on svc']) {
    expect(() => run(query)).toThrow(/current/);
  }
});

it('checks every derived selector against the current primary generation in both investigators', async () => {
  const { queries, scopedMetricQuery } = await installation(0);
  const { eventDatasetStore } = await import('../eventDataset');
  const { metricReads, serviceMetricPlan } = await import('../serviceMetricPlan');
  eventDatasetStore.set('apm_events_r0123456789abcdef');
  const current = metricReads(serviceMetricPlan('checkout', '-1h', 'now')!);
  expect(current.every(({ query }) => query.includes('_r0123456789abcdef') && scopedMetricQuery(query))).toBe(true);
  expect(scopedMetricQuery('.catalog cpu')).toBe(true);
  expect(scopedMetricQuery('http_requests{svc="criblapm_example"}')).toBe(true);
  for (const query of [queries[0], current[0].query + ' or ' + queries[0],
    '{svc="checkout"}', 'sum(http_requests) or {svc="checkout"}', '{__name__=~"criblapm_.*"}', current[0].query.replace('0123456789abcdef', 'fedcba9876543210')]) {
    expect(scopedMetricQuery(query), query).toBe(false);
  }
  eventDatasetStore.set(undefined);
  expect(scopedMetricQuery(current[0].query)).toBe(false);
});

it('keeps native metrics and investigator reads bound to the registration', async () => {
  const primary = await installation(0);
  const { metricInScope: original } = await import('../eventDataset');
  const second = await installation(1);
  const { metricInScope: secondary } = await import('../eventDataset');
  const { createApmToolExecutors } = await import('../agentTools');
  const { investigationTools } = await import('../agentToolDefs');
  const { buildSeedPrompt } = await import('../agentContext');
  const prompt = buildSeedPrompt({ question: 'Review', service: 'checkout' });
  expect(prompt).toContain(second.scope.suffix);
  expect(prompt).not.toMatch(/\$vt_results|\.catalog cpu|\| lookup criblapm/);
  expect(JSON.stringify(investigationTools())).not.toContain('.catalog');
  const metric = 'criblapm_requests_total';
  expect(original('shared_cpu')).toBe(true);
  expect(original(metric + second.scope.suffix)).toBe(false);
  expect(secondary('shared_cpu')).toBe(false);
  expect(secondary(metric)).toBe(false);
  expect(secondary(metric + second.scope.suffix)).toBe(true);
  expect(secondary(metric + resources(id(2)).suffix)).toBe(false);
  const metricsTransport = vi.fn();
  const tools = createApmToolExecutors({ metricsTransport });
  for (const query of [primary.queries[0], '.catalog cpu', second.queries[1] + ' + shared_cpu']) {
    const result = await tools.executeToolCall({ id: 'req', name: 'run_metrics_query',
      arguments: JSON.stringify({ query, earliest: '-1h', latest: 'now' }) });
    expect(result.content).toMatch(/current application/);
  }
  expect(metricsTransport).not.toHaveBeenCalled();
});
