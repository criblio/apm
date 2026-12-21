import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureProvisioning } from '../provisioningSettings';
import { getMetricEmitters, getProvisioningPlan, SEED_LOOKUPS } from '../provisionedSearches';
import { alertView, desiredPolicy, installedPolicy } from '../alertAuthority';
import { inspectEventStorage, prepareEventDataset, provisionEventStorage } from '../eventStorage';
import { getEventDataset, newEventDataset } from '../eventDataset';
import { APM_PROVISIONER_CONFIG, planOnly, readInstalledBindings } from '../provisioner';
import { metricReads, serviceMetricPlan } from '../serviceMetricPlan';
import { buildSeedPrompt } from '../agentContext';
import { investigationTools } from '../agentToolDefs';
import { applyAppSettings } from '../appSettings';
import { alertEvaluator, alertHistory, alertObservations, incidentEvents, incidentStateFold,
  investigationEvents, noiseBudgetByService, recentDeployEvents } from '../queries';
import { previewQuery } from '../../../eval/alertReplay';

const split = { dataset: 'federated', eventDataset: 'apm_events' };
const target = { id: 'apm_events', provider: 'local', engine: 'test', retentionPeriod: 30, type: 'cribl_search',
  description: 'Cribl APM - alert, incident and deployment history' };
const path = '/m/default_search/search/datasets';
const missing = new Error(`GET ${path}/apm_events failed (404): {"status":"error","message":"Item 'apm_events' not found"}`);
function fixture() {
  const datasets = new Map<string, Record<string, unknown>>([
    ['federated', { id: 'federated', type: 'cribl_lake' }],
    ['metrics', { ...target, id: 'metrics', managedBy: 'lhe_metrics' }],
  ]);
  const http = {
    get: vi.fn(async (route: string) => {
      if (route.includes('/search/saved/')) {
        throw Error('GET ' + route + ' failed (404): {"status":"error","message":"Item not found"}');
      }
      if (route.endsWith('engines/test')) return {
        items: [{ id: target.engine, effectiveStatus: 'ready', metricsDatasetId: 'metrics' }],
      };
      const entry = datasets.get(route.slice(path.length + 1));
      if (!entry) throw missing;
      return { items: [entry] };
    }),
    post: vi.fn(async () => { datasets.set(target.id, target); return {}; }),
    patch: vi.fn(), del: vi.fn(),
  };
  return { http, datasets };
}

afterEach(() => configureProvisioning({}));

describe('APM event storage provisioning', () => {
  it('previews without a write and re-reads after creating only the dedicated log dataset', async () => {
    const { http } = fixture();
    const plan = await inspectEventStorage(http, split.dataset);
    expect(plan.action).toBe('create');
    expect(http.post).not.toHaveBeenCalled();
    expect(await provisionEventStorage(http, split.dataset, plan)).toBe(target.id);
    const next = await inspectEventStorage(http, split.dataset);
    expect(next.action).toBe('reuse');
    await provisionEventStorage(http, split.dataset, next);
    expect(http.post).toHaveBeenCalledExactlyOnceWith(path, {
      type: target.type, provider: target.provider, id: target.id, description: target.description,
      engine: 'test', retentionPeriod: 30, expectedRelativeTimeRange: { earliest: '-30d', latest: '1d' },
    });
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
  });

  it.each([{ type: 'cribl_lake' }, { description: 'other' }, { engine: 'other' },
    { managedBy: 'lhe_metrics' }, { engineDeleted: true }, { provider: 'other' }])('refuses collisions %j', async patch => {
    const { http, datasets } = fixture();
    datasets.set(target.id, { ...target, ...patch });
    await expect(inspectEventStorage(http, split.dataset)).rejects.toThrow('Cannot use');
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([[], [{ id: 'test', effectiveStatus: 'starting', metricsDatasetId: 'metrics' }],
    [{ id: 'test', effectiveStatus: 'ready', metricsDatasetId: 'metrics' }, { id: 'second' }]].map(items => ({ items })))(
    'does not guess the target engine on ambiguous or unavailable results %j', async ({ items }) => {
      const { http } = fixture();
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async url => url.includes('/engines/') ? { items } : read(url));
      await expect(inspectEventStorage(http, split.dataset)).rejects.toThrow('ready lakehouse');
      expect(http.post).not.toHaveBeenCalled();
    });

  it('checks the writer IDs independently of an empty inventory before any create or reuse', async () => {
    const { http } = fixture();
    const plan = await inspectEventStorage(http, split.dataset);
    http.get.mockResolvedValueOnce({ items: [target] });
    await expect(provisionEventStorage(http, split.dataset, plan)).rejects.toThrow('criblapm__home_alerts');
    http.get.mockRejectedValueOnce(Error('403'));
    await expect(provisionEventStorage(http, split.dataset, plan)).rejects.toThrow('Search permissions');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('stages storage separately from the running installation and never rewrites its settings', async () => {
    const { http } = fixture();
    const plan = await inspectEventStorage(http, split.dataset);
    await prepareEventDataset(http, split.dataset, plan);
    const after = await inspectEventStorage(http, split.dataset);
    expect(after).toMatchObject({ action: 'reuse', retentionDays: 30, engine: 'test' });
    await prepareEventDataset(http, split.dataset, after);
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith(path, expect.objectContaining({ engine: 'test', retentionPeriod: 30 }));
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
  });

  it.each([undefined, 0, 6, 7.1])('stops on missing or short retention %s', async retentionPeriod => {
    const { http, datasets } = fixture();
    datasets.set(target.id, { ...target, retentionPeriod });
    await expect(inspectEventStorage(http, split.dataset)).rejects.toThrow('retention');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refuses a missing configured store and changed state between confirmation and apply', async () => {
    const { http, datasets } = fixture();
    await expect(inspectEventStorage(http, split.dataset, target.id)).rejects.toThrow('Could not read');
    const plan = await inspectEventStorage(http, split.dataset);
    datasets.set(target.id, target);
    await expect(provisionEventStorage(http, split.dataset, plan)).rejects.toThrow('changed');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('does not retry or switch settings after ambiguous creation or missing read-back', async () => {
    const { http } = fixture();
    const plan = await inspectEventStorage(http, split.dataset);
    http.post.mockResolvedValueOnce({});
    await expect(provisionEventStorage(http, split.dataset, plan)).rejects.toThrow('verify');
    expect(http.post).toHaveBeenCalledTimes(1);
    http.post.mockRejectedValueOnce(Error('timeout'));
    await expect(provisionEventStorage(http, split.dataset, plan)).rejects.toThrow('confirm');
    expect(http.post).toHaveBeenCalledTimes(2);
  });

  it.each(['(403): denied', '(404): <html>', '(404): {"error":"Unknown endpoint"}'])('fails closed on %s', async reason => {
    const { http } = fixture();
    const read = http.get.getMockImplementation()!;
    http.get.mockImplementation(async url => {
      if (url.endsWith('/apm_events')) throw Error('GET ' + url + ' failed ' + reason);
      return read(url);
    });
    await expect(inspectEventStorage(http, split.dataset)).rejects.toThrow('Could not read');
    expect(http.post).not.toHaveBeenCalled();
  });
});

describe('independent telemetry and event datasets', () => {
  it('starts with isolated lookups, history and metrics even on a return to the same source', () => {
    configureProvisioning(split);
    const original = getProvisioningPlan();
    const first = newEventDataset();
    const second = newEventDataset();
    expect(first).not.toBe(second);
    for (const eventDataset of [first, second]) {
      const suffix = eventDataset.slice('apm_events'.length);
      configureProvisioning({ ...split, eventDataset });
      const plan = getProvisioningPlan();
      const all = plan.map(row => row.query).join('\n');
      expect(all).toContain('to search "' + eventDataset + '"');
      expect(all).not.toContain('"apm_events"');
      for (const { name } of SEED_LOOKUPS) {
        const seed = APM_PROVISIONER_CONFIG.seedLookups?.find(s => s.name === name + suffix);
        expect(seed?.seedQuery).toContain('to lookup ' + name + suffix);
        expect(all).toContain('to lookup ' + name + suffix);
        expect(all).not.toMatch(new RegExp('\\b' + name + '\\b'));
      }
      for (const { metricName, query } of getMetricEmitters()) {
        expect(metricName.endsWith(suffix)).toBe(true);
        expect(query).toContain(metricName);
        expect(all).toContain(metricName);
      }
      const policy = desiredPolicy();
      const row = { ...alertView(policy), appOwner: { appId: 'apm', installationId: 'one' } };
      expect(installedPolicy(row, 'one')).toEqual(policy);
      for (const read of metricReads(serviceMetricPlan('store', '-1h', 'now')!)) expect(read.query).toContain(suffix);
      const prompt = buildSeedPrompt({ question: 'Check the service' });
      expect(prompt).toContain('criblapm_op_baselines' + suffix);
      expect(prompt).toContain('criblapm_requests_total' + suffix);
      expect(JSON.stringify(investigationTools())).toContain('criblapm_requests_total' + suffix);
    }
    configureProvisioning(split);
    expect(getProvisioningPlan()).toEqual(original);
    expect(APM_PROVISIONER_CONFIG.seedLookups).toEqual(SEED_LOOKUPS);
  });

  it('blocks in-place provisioning when only the saved telemetry source has changed', async () => {
    configureProvisioning(split);
    const items = getProvisioningPlan();
    configureProvisioning({ ...split, dataset: 'new_lake' });
    const http = { ...fixture().http, get: async () => ({ items, count: items.length, totalCount: items.length, offset: 0 }) };
    await expect(planOnly(http)).rejects.toThrow('Installed searches use federated');
    expect(http.del).not.toHaveBeenCalled();
  });

  it('routes event readers, writers, replay and mixed queries without affecting telemetry or metrics', () => {
    configureProvisioning({ dataset: split.dataset });
    const legacy = getProvisioningPlan();
    const original = alertView(desiredPolicy());
    configureProvisioning(split);
    const plan = getProvisioningPlan();
    const changed = plan.filter((r, i) => r.query !== legacy[i].query);
    expect(changed.map(s => s.id)).toEqual(['home_alerts', 'alert_history', 'incident_grouper',
      'incidents_state', 'deploy_events', 'noise_budget'].map(id => 'criblapm__' + id));
    expect(plan.filter(r => r.query.includes('export to metrics')).every(r =>
      r.query.includes('dataset="federated"') && !r.query.includes('apm_events'))).toBe(true);
    for (const query of [alertHistory(), incidentEvents(), incidentStateFold('recovery'), investigationEvents(),
      noiseBudgetByService(), recentDeployEvents()]) {
      expect(query).toContain('dataset="apm_events"');
      expect(query).not.toContain('dataset="federated"');
    }
    for (const query of [alertObservations(), alertEvaluator(), changed.find(s => s.id.endsWith('deploy_events'))!.query]) {
      expect(query).toContain('dataset="federated"');
      expect(query).toContain('dataset="apm_events"');
      expect(query).not.toContain('export tee=true to search "federated"');
    }
    expect(previewQuery(alertEvaluator(), target.id, split.dataset)).not.toContain('| export');
    const policy = desiredPolicy();
    const row = { ...alertView(policy), appOwner: { appId: 'apm', installationId: 'one' } };
    expect(installedPolicy(row, 'one')).toEqual(policy);
    expect(installedPolicy({ ...row, description: row.description + ' changed' }, 'one')).toBeUndefined();
    configureProvisioning({ dataset: split.dataset });
    expect(alertView(desiredPolicy())).toEqual(original);
    expect(getProvisioningPlan()).toEqual(legacy);
    applyAppSettings(split);
    expect(getEventDataset()).toBe(target.id);
  });

  it('blocks silent changes of the installed history destination', async () => {
    configureProvisioning(split);
    const items = getProvisioningPlan();
    const http = { get: async () => ({ items, count: items.length, totalCount: items.length, offset: 0 }),
      del: vi.fn(), patch: vi.fn(), post: vi.fn() };
    configureProvisioning({ ...split, eventDataset: 'somewhere_else' });
    await expect(planOnly(http)).rejects.toThrow('Event destination changed');
    expect(http.post).not.toHaveBeenCalled();
    expect(http.patch).not.toHaveBeenCalled();
  });

  it.each([
    { dataset: 'old_source', eventDataset: 'old_source', backend: false },
    { ...split, backend: false },
    { ...split, backend: true },
  ])('recovers the installed dataset pair from $dataset and $eventDataset with backend=$backend', async ({ dataset, eventDataset, backend }) => {
    configureProvisioning({ dataset, eventDataset });
    const items = getProvisioningPlan().map(row => backend && row.id === 'criblapm__home_alerts'
      ? { ...alertView(desiredPolicy()), appOwner: { appId: 'apm', installationId: 'previous' } } : row);
    configureProvisioning({});
    const http = { ...fixture().http, get: async () => ({ items, count: items.length, totalCount: items.length, offset: 0 }) };
    const result = await readInstalledBindings(http, 'otel');
    expect(result.backend).toBe(backend);
    expect(result.conflict?.recovery).toEqual({ dataset, eventDataset });
    expect(result.conflict?.bindings).toHaveLength(3);
    expect(getEventDataset()).toBe('otel');
    await expect(planOnly(http)).rejects.toThrow(/criblapm__home_alerts/);
    expect(http.post).not.toHaveBeenCalled();
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.del).not.toHaveBeenCalled();
  });

  it.each(['missing', 'unsafe', 'other source'])('refuses to infer history from a %s deployment search', async scenario => {
    configureProvisioning(split);
    const items = getProvisioningPlan().filter(r => scenario !== 'missing' || r.id !== 'criblapm__deploy_events');
    const deploy = items.find(r => r.id === 'criblapm__deploy_events');
    if (deploy) deploy.query = scenario === 'unsafe' ? deploy.query.replaceAll('apm_events', 'private text')
      : deploy.query.replace('federated', 'another_source');
    const http = { ...fixture().http, get: async () => ({ items, count: items.length, totalCount: items.length, offset: 0 }) };
    const { conflict } = await readInstalledBindings(http, 'otel');
    expect(conflict).toBeDefined();
    expect(conflict?.recovery).toBeUndefined();
    expect(JSON.stringify(conflict)).not.toContain('private text');
  });

  it.each(['', 'metrics', 'metrics_shared', 'x" | export', null, 42])('rejects invalid destinations %j', eventDataset => {
    expect(() => configureProvisioning({ ...split, eventDataset })).toThrow();
  });
});
