import { beforeEach, describe, expect, it, vi } from 'vitest';
import { savedSearchBody, savedSearchesPath } from '@criblio/app-utils/provisioner';
import { configureProvisioning } from '../provisioningSettings';
import { getHandoffPlan, incidentExport, prerequisites } from '../handoffPlan';
import { sources } from '../decisionInputs';
import { membershipSnapshot, recoveryDefinition, recoveryHours } from '../incidentRecovery';
import { verifyStagedMembership } from '../../../scripts/eventHistory';
import { prepareRecovery } from '../../../scripts/recoverIncidents';
import { onRequest } from '../../../backend/searchHandoff';
import { version } from '../../../package.json';

const now = Date.now();
const member = { svc: 'a', incident_id: 'i', opened_at: now / 1000 - 7200, first_seen: now / 1000 - 7100,
  last_fire_at: now / 1000 - 7000, inc_last_fire: now / 1000 - 7000, n_svcs: 2, fire_n: 1,
  title: 'service issue', root_service: 'a', severity: 'sev3', status: 'resolved',
  o_status: '', o_status_time: 0, o_severity: '' };
const context = { appId: 'apm', installationId: 'current' };
const load = () => getHandoffPlan(true).find(s => s.id === sources.members)!;
beforeEach(() => configureProvisioning({}));

describe('private incident recovery', () => {
  it('bounds the historical read, bypasses stale member caches and keeps normal provisioning incremental', () => {
    const fold = load();
    const hours = recoveryHours([member], now);
    const cold = recoveryDefinition(fold, hours);
    expect(hours).toBe(3);
    expect(cold.earliest).toBe('-3h');
    expect(cold.query).not.toMatch(/criblapm__incidents_state|\|\s*(export|send)\b/);
    expect(cold.query).toContain('first_seen=min(_time)');
    expect(cold.query).toContain('n_svcs_prev=dcount(svc)');
    expect(cold.query).not.toContain('tostring(prev_title), title');
    expect(load()).toEqual(fold);
    expect(fold.earliest).toBe('-1h');
    expect(prerequisites(sources.members)).toEqual([sources.alerts, sources.attachments]);
    expect(prerequisites(incidentExport)).toEqual([sources.members]);
    for (const n of [-1, 0, 1.2, 169, Infinity]) expect(() => recoveryDefinition(fold, n)).toThrow();
    expect(() => recoveryHours([{ ...member, first_seen: 1 }])).toThrow();
  });

  it.each(['match', 'changed', 'missing', 'drift', 'wrong owner', 'stale', 'wrong route'])(
    'verifies a private staged recovery without executing the installed definition (%s)', async issue => {
      const expected = load().query;
      const id = sources.members + '.run';
      const job = { id, query: expected, status: 'completed', isPrivate: true, appOwner: context,
        timeCreated: Date.now() - (issue === 'stale' ? 2_000_000 : 20_000), timeCompleted: Date.now() };
      const listing = { items: [job], count: 1, totalCount: 1, offset: 0 };
      const header = { job: { id }, offset: 0, isFinished: true, persistedEventCount: 1, totalEventCount: 1 };
      const page = (row: typeof member) => JSON.stringify(header) + '\n' + JSON.stringify(row);
      const other = { ...member, o_severity: 'sev1' };
      const responses = [listing, page(member),
        issue === 'missing' ? { ...header, persistedEventCount: 0, totalEventCount: 0 }
          : page(issue === 'changed' ? other : member),
        listing, page(issue === 'drift' ? other : member)];
      const http = {
        get: vi.fn(async () => responses.shift()),
        post: vi.fn(async (path: string, body: unknown) => {
          expect(path).toBe('/m/default_search/search/jobs');
          expect(body).toMatchObject({ isPrivate: true });
          return { items: [{ id: '123.read', status: 'completed' }] };
        }),
        patch: vi.fn(), del: vi.fn(),
      };
      if (issue !== 'wrong route') configureProvisioning({ eventDataset: 'apm_events' });
      const check = verifyStagedMembership(http, issue === 'wrong owner' ? 'another' : context.installationId, expected);
      if (issue === 'match') await expect(check).resolves.toEqual({ hours: 3, members: 1 });
      else await expect(check).rejects.toThrow();
      if (['stale', 'wrong owner', 'wrong route'].includes(issue)) expect(http.post).not.toHaveBeenCalled();
      else {
        expect(http.post).toHaveBeenCalledTimes(1);
        const body = http.post.mock.calls[0][1] as Record<string, unknown>;
        expect(body).toMatchObject({ isPrivate: true, earliest: '-3h', latest: 'now' });
        expect(body.query).toContain('dataset="apm_events"');
        expect(body.query).not.toMatch(/dataset="otel"|criblapm__incidents_state|\|\s*(export|send)\b/);
      }
      expect(http.patch).not.toHaveBeenCalled();
      expect(http.del).not.toHaveBeenCalled();
    });

  it('compares all carried fields, rejecting duplicate keys, missing data and changes in overrides', () => {
    const other = { ...member, svc: 'b' };
    expect(membershipSnapshot([member, other])).toBe(membershipSnapshot([other, member]));
    for (const key of Object.keys(member)) {
      expect(() => membershipSnapshot([{ ...member, [key]: undefined }])).toThrow();
    }
    expect(membershipSnapshot([member])).not.toBe(membershipSnapshot([{ ...member, o_status: 'closed' }]));
    expect(() => membershipSnapshot([])).toThrow();
    expect(() => membershipSnapshot([member, member])).toThrow();
  });

  it('only creates the exact recovery query with installed prerequisites', async () => {
    const fold = load(), seed = recoveryDefinition(fold, 3);
    const send = (changes: object) => onRequest(new Request('https://example.invalid', { method: 'POST',
      body: JSON.stringify({ action: 'recover', id: fold.id, hours: 3, installationId: 'current',
        version, expected: JSON.stringify(savedSearchBody(seed)), ...changes }) }), context);
    let created = false;
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (path.endsWith('settings/app')) return Response.json({});
      if (init.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual(savedSearchBody(seed));
        created = true;
        return Response.json({});
      }
      const want = getHandoffPlan(true).find(s => path.endsWith('/' + s.id))!;
      if (want.id === fold.id && !created) return Response.json({}, { status: 404 });
      return Response.json({ count: 1, items: [{ ...(want.id === fold.id ? seed : want), appOwner: context }] });
    });
    try {
      for (const change of [{ action: 'create' }, { hours: 4 }, { expected: 'foreign' }]) {
        expect((await send(change)).ok).toBe(false);
      }
      expect(created).toBe(false);
      expect((await send({})).status).toBe(200);
      expect(created).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(['match', 'drift', 'wrong owner', 'changed query', 'truncated'])('restores only verified state (%s)', async issue => {
    const fold = load(), seed = recoveryDefinition(fold, 3);
    const patch = vi.fn();
    let moved = false;
    const header = (id: string) => ({ job: { id }, offset: 0, isFinished: true, persistedEventCount: 1, totalEventCount: 1 });
    const listing = (items: unknown[]) => ({ items, count: items.length, offset: 0, totalCount: items.length });
    const http = {
      patch, del: vi.fn(),
      post: async () => listing([{ id: 'trial', status: 'completed' }]),
      get: async (url: string) => {
        if (url.includes('/notifications?')) return listing([]);
        if (url === savedSearchesPath(fold.id)) return listing([{ ...seed, appOwner: context }]);
        const id = fold.id + '.run';
        if (url.includes('/results?')) return JSON.stringify({ ...header(id),
          totalEventCount: moved && issue === 'truncated' ? 2 : 1 }) + '\n' +
          JSON.stringify(moved && issue === 'drift' ? { ...member, fire_n: 2 } : member);
        if (url.endsWith('/jobs/trial')) return listing([{ id: 'trial', status: 'completed' }]);
        return listing([{ ...(moved && issue !== 'changed query' ? seed : fold), id,
          user: 'operator', status: 'completed', isPrivate: true,
          timeCreated: Date.now() - (moved ? 0 : 30_000), timeCompleted: Date.now(),
          appOwner: moved && issue !== 'wrong owner' ? context : undefined }]);
      },
    };
    const proof = await prepareRecovery(http, 'current', 'operator');
    await proof.recheck();
    moved = true;
    if (issue === 'match') {
      await proof.finish();
      expect(patch).toHaveBeenCalledWith(savedSearchesPath(fold.id), savedSearchBody(fold));
    } else {
      await expect(proof.finish()).rejects.toThrow();
      expect(patch).not.toHaveBeenCalled();
    }
    expect(http.del).not.toHaveBeenCalled();
  });
});
