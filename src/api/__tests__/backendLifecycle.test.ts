import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewSearches } from '../../../backend/preview';
import { getProvisioningPlan } from '../provisionedSearches';
import { configureProvisioning } from '../provisioningSettings';
import { version } from '../../../package.json';
import { onRequest as status } from '../../../backend/status';
import { onRequest as upgrade } from '../../../backend/upgrade';
import { onRequest as uninstall } from '../../../backend/uninstall';

const context = { appId: 'apm', invocationId: 'test' };
const path = '/api/v1/kvstore/lifecycle/status';
const post = (data: unknown) => new Request('https://example.invalid', {
  method: 'POST', body: JSON.stringify(data),
});
const upgradeEvent = { appId: 'apm', event: 'upgrade', fromVersion: '0.18.3', toVersion: version };
const uninstallEvent = { appId: 'apm', event: 'uninstall', version };
const missing = () => Response.json({ message: 'Key not found' }, { status: 404 });

function transport() {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return fetch.mockImplementation(async (url: string) => {
    if (url === '/api/v1/kvstore/settings/app') return missing();
    if (url === '/api/v1/m/default_search/search/saved?limit=200&offset=0') {
      return Response.json({ count: 0, totalCount: 0, offset: 0, items: [] });
    }
    throw new Error('Unexpected request');
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('APM lifecycle', () => {
  it('bootstraps only the fixed status key and ignores forged invocation fields', async () => {
    const http = transport().mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await status(post({ ...uninstallEvent, scheduledFor: 'now',
      path: '/api/v1/kvstore/settings/app', serverInvestigations: true }), context);
    expect(await response.json()).toEqual({ schema: 1, version, state: 'ready',
      preview: { state: 'preview', missing: 34, unchanged: 0, changed: 0, review: 0, obsolete: 0 } });
    expect(http.mock.calls).toEqual([[path], [path, {
      method: 'PUT', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ schema: 1, version }),
    }], ['/api/v1/kvstore/settings/app', expect.any(Object)],
    ['/api/v1/m/default_search/search/saved?limit=200&offset=0', expect.objectContaining({ method: 'GET' })]]);
  });

  it('compares configured plans without exposing inventory or leaking state across calls', async () => {
    const settings = { dataset: 'custom', searchCadence: '2m', lowVolumeMode: true, metricsEmit: false };
    configureProvisioning(settings);
    const rows = getProvisioningPlan();
    const items = [...rows, { id: 'criblapm__old' }, { id: 'unrelated' }];
    const http = transport().mockResolvedValueOnce(Response.json(settings))
      .mockResolvedValueOnce(Response.json({ count: items.length, totalCount: items.length, offset: 0, items }));
    expect(await previewSearches()).toEqual({
      state: 'preview', unchanged: rows.length, review: rows.length, missing: 0, obsolete: 1, changed: 0,
    });
    expect(await previewSearches()).toMatchObject({ missing: 34 });
    expect(getProvisioningPlan().some(row => row.query.includes('dataset="otel"'))).toBe(true);
    expect(http.mock.calls.every(([, init]) => !init.method || init.method === 'GET')).toBe(true);
  });

  it('keeps readiness independent of permission denial and never guesses after a broken settings read', async () => {
    const http = transport().mockResolvedValueOnce(Response.json({ schema: 1, version }))
      .mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response('private', { status: 403 }))
      .mockResolvedValueOnce(new Response('private', { status: 503 }));
    const response = await upgrade(post(upgradeEvent), context);
    expect(await response.json()).toEqual({ schema: 1, version, state: 'ready', preview: { state: 'denied' } });
    expect(await previewSearches()).toEqual({ state: 'unavailable' });
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('updates a previous marker once and tolerates repeated upgrades', async () => {
    const http = transport().mockResolvedValueOnce(Response.json({ schema: 1, version: '0.18.3' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ schema: 1, version }));
    for (let i = 0; i < 2; i++) expect((await upgrade(post(upgradeEvent), context)).ok).toBe(true);
    expect(http).toHaveBeenCalledTimes(7);
  });

  it('recovers on the next tick after an interrupted migration', async () => {
    const http = transport().mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response());
    expect((await upgrade(post(upgradeEvent), context)).status).toBe(503);
    expect((await status(post({ scheduledFor: 'now' }), context)).ok).toBe(true);
    expect(http).toHaveBeenCalledTimes(6);
  });

  it.each([
    new Response('<html>wrong route</html>', { status: 404 }),
    Response.json({ message: 'Not Found' }, { status: 404 }),
    new Response('sensitive', { status: 403 }),
    Response.json({ schema: 2, version }),
    new Response('malformed'),
  ])('refuses to overwrite inaccessible or incompatible state %#', async response => {
    const http = transport().mockResolvedValueOnce(response);
    const result = await status(post({}), context);
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ state: 'unavailable' });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched events and leaves all resources alone during uninstall', async () => {
    const http = transport();
    expect((await status(new Request('https://example.invalid'), context)).status).toBe(405);
    expect((await upgrade(post(uninstallEvent), context)).status).toBe(400);
    expect((await upgrade(post({ ...upgradeEvent, appId: 'other' }), context)).status).toBe(400);
    expect((await uninstall(post(upgradeEvent), context)).status).toBe(400);
    for (let i = 0; i < 2; i++) expect((await uninstall(post(uninstallEvent), context)).status).toBe(204);
    expect(http).not.toHaveBeenCalled();
  });
});
