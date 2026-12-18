import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindEventStorage } from '../../../scripts/readSettings';

vi.mock('@criblio/app-utils/auth', () => ({ getCachedBearerToken: vi.fn(async () => '') }));

const credentials = { baseUrl: '', clientId: '', clientSecret: '' };
const selected = { dataset: 'federated', metricsRead: true, other: { keep: 1 } };
const destination = 'apm_events';
const bound = { ...selected, eventDataset: destination };
const kvPath = '/api/v1/a/apm/kvstore/settings/app';

function mockSettings(...responses: Response[]) {
  const requests: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    const response = responses.shift();
    if (!response) throw Error('Unexpected request');
    return response;
  });
  return requests;
}

afterEach(() => vi.unstubAllGlobals());

describe('first-install CLI event storage binding', () => {
  it('preserves existing settings and verifies the new binding with a separate read', async () => {
    const requests = mockSettings(Response.json(selected), new Response(), Response.json(bound));
    await bindEventStorage(credentials, selected, destination);
    expect(requests).toEqual([
      { method: 'GET', url: kvPath },
      { method: 'PUT', url: kvPath, body: bound },
      { method: 'GET', url: kvPath },
    ]);
  });

  it('distinguishes an absent settings key from an unavailable store', async () => {
    const missing = Response.json({ message: 'Key not found' }, { status: 404 });
    const first = mockSettings(missing, new Response(), Response.json({ eventDataset: destination }));
    await bindEventStorage(credentials, {}, destination);
    expect(first[1].body).toEqual({ eventDataset: destination });
    const denied = mockSettings(new Response('', { status: 403 }));
    await expect(bindEventStorage(credentials, {}, destination)).rejects.toThrow();
    expect(denied.map(row => row.method)).toEqual(['GET']);
  });

  it('stops on changed settings or an unconfirmed write without retrying', async () => {
    const changed = mockSettings(Response.json({ ...selected, lowVolumeMode: true }));
    await expect(bindEventStorage(credentials, selected, destination)).rejects.toThrow('changed');
    expect(changed.map(row => row.method)).toEqual(['GET']);
    const stale = mockSettings(Response.json(selected), new Response(), Response.json(selected));
    await expect(bindEventStorage(credentials, selected, destination)).rejects.toThrow('confirm');
    expect(stale.map(row => row.method)).toEqual(['GET', 'PUT', 'GET']);
  });
});
