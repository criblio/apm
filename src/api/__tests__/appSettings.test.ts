/**
 * APM's settings live at `settings/app` (not the framework `/settings`
 * module's default `settings` key) and are read and written through the
 * framework's `/settings` module with `{ key: 'settings/app' }`.
 *
 * A 404 from the KV store and a 404 from an unmatched route mean opposite
 * things, and only one of them is absence. `saveAppSettings` merges onto
 * whatever is stored, so if a misroute read as "nothing stored yet" the
 * next save would replace every persisted setting — dataset, cadence,
 * filter rules, source repos — with whatever partial was in flight. The
 * response shapes below are what Cribl staging actually returns.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KvError } from '@criblio/app-utils/kv';
import { getCurrentDataset, setCurrentDataset } from '@criblio/app-utils/dataset';
import { getSearchCadence } from '@criblio/app-utils/cadence';
import {
  SETTINGS_KEY,
  areInvestigations,
  applyAppSettings,
  loadAppSettings,
  loadDatasetAndApplySettings,
  saveAppSettings,
} from '../appSettings';
import { getStreamFilterEnabled, setStreamFilterEnabled } from '../streamFilter';
import { getLowVolumeMode, setLowVolumeMode } from '../lowVolumeMode';
import { getMetricsRead, setMetricsRead } from '../metricsRead';
import { getMetricsEmit, setMetricsEmit } from '../metricsEmit';

const KEY_MISSING = () => new Response(JSON.stringify({ message: 'Key not found' }), {
  status: 404,
  headers: { 'content-type': 'application/json' },
});
const HTML_404 = () => new Response('<!DOCTYPE html><html><head><title>Error</title></head></html>', {
  status: 404,
  headers: { 'content-type': 'text/html; charset=utf-8' },
});
const json = (v: unknown) => new Response(JSON.stringify(v), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

function stubFetch(...responses: Array<() => Response>) {
  vi.stubGlobal('window', { CRIBL_API_URL: '/api/v1' });
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return next();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadAppSettings', () => {
  it('reads settings/app, not the framework settings key', async () => {
    const fetchMock = stubFetch(() => json({ dataset: 'main' }));
    await expect(loadAppSettings()).resolves.toEqual({ dataset: 'main' });
    expect(SETTINGS_KEY).toBe('settings/app');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/kvstore/settings/app');
  });

  it('treats the store\'s own not-found as absence — nothing saved, and no framework default dataset', async () => {
    stubFetch(KEY_MISSING);
    await expect(loadAppSettings()).resolves.toEqual({});
  });

  it('throws a routing-failure KvError on an HTML 404 from the web shell', async () => {
    stubFetch(HTML_404);
    const err = await loadAppSettings().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KvError);
    expect((err as KvError).isRoutingFailure).toBe(true);
    expect((err as KvError).key).toBe('settings/app');
  });

  it('throws on a JSON 404 whose message is not the store\'s', async () => {
    stubFetch(() => new Response(JSON.stringify({ message: 'Not Found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }));
    await expect(loadAppSettings()).rejects.toBeInstanceOf(KvError);
  });
});

describe('saveAppSettings', () => {
  it('merges the partial over what is stored and writes it back as text/plain JSON', async () => {
    const fetchMock = stubFetch(
      () => json({ dataset: 'main', searchCadence: '10m', alertNotificationTargets: ['x'], serverInvestigations: true }),
      () => new Response('', { status: 200 }),
    );
    await saveAppSettings({ lowVolumeMode: true });
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/kvstore/settings/app');
    expect(init.method).toBe('PUT');
    expect((init.headers as Record<string, string>)['content-type']).toBe('text/plain');
    // Retired pre-v0.12 keys are dropped on the way through.
    expect(JSON.parse(init.body as string)).toEqual({
      dataset: 'main',
      searchCadence: '10m',
      lowVolumeMode: true,
    });
  });

  it('writes just the partial when nothing is stored yet', async () => {
    const fetchMock = stubFetch(KEY_MISSING, () => new Response('', { status: 200 }));
    await saveAppSettings({ dataset: 'otel' });
    const init = fetchMock.mock.calls[1][1] as unknown as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ dataset: 'otel' });
  });

  it('aborts without writing when the read was misrouted', async () => {
    const fetchMock = stubFetch(HTML_404);
    await expect(saveAppSettings({ dataset: 'otel' })).rejects.toBeInstanceOf(KvError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when the write is rejected', async () => {
    stubFetch(KEY_MISSING, () => new Response('nope', { status: 500, headers: { 'content-type': 'text/plain' } }));
    await expect(saveAppSettings({ dataset: 'otel' })).rejects.toBeInstanceOf(KvError);
  });
});

describe('applyAppSettings', () => {
  it('applies active settings and ignores the retired investigation flag', () => {
    applyAppSettings({
      dataset: '  main ',
      filterLongPollTraces: false,
      searchCadence: '10m',
      lowVolumeMode: true,
      metricsRead: false,
      metricsEmit: false,
      serverInvestigations: true,
    });
    expect(getCurrentDataset()).toBe('main');
    expect(getStreamFilterEnabled()).toBe(false);
    expect(getSearchCadence()).toBe('10m');
    expect(getLowVolumeMode()).toBe(true);
    expect(getMetricsRead()).toBe(false);
    expect(getMetricsEmit()).toBe(false);
    expect(areInvestigations.get()).toBe(false);
  });

  it('requires a fresh boolean opt-in and ignores stale settings reads', async () => {
    applyAppSettings({ areInvestigations: true });
    expect(areInvestigations.get()).toBe(true);
    const signal = AbortSignal.abort();
    stubFetch(() => json({ areInvestigations: false }));
    await expect(loadDatasetAndApplySettings({ signal })).rejects.toThrow();
    expect(areInvestigations.get()).toBe(true);
    applyAppSettings({ serverInvestigations: true });
    expect(areInvestigations.get()).toBe(false);
  });

  it('leaves each default alone when a field is missing or not the opt-in value', () => {
    setStreamFilterEnabled(true);
    setLowVolumeMode(false);
    setMetricsRead(true);
    setMetricsEmit(true);
    applyAppSettings({ dataset: '   ', filterLongPollTraces: true, lowVolumeMode: false });
    expect(getCurrentDataset()).toBe('main'); // unchanged from the test above
    expect(getStreamFilterEnabled()).toBe(true);
    expect(getLowVolumeMode()).toBe(false);
    expect(getMetricsRead()).toBe(true);
    expect(getMetricsEmit()).toBe(true);
    applyAppSettings(null);
    expect(getMetricsRead()).toBe(true);
  });
});

describe('loadDatasetAndApplySettings (DatasetProvider loadDataset)', () => {
  it('applies the saved flags and returns the dataset, from one read', async () => {
    setLowVolumeMode(false);
    const fetchMock = stubFetch(() => json({ dataset: ' default_spans ', lowVolumeMode: true, serverInvestigations: true }));
    await expect(loadDatasetAndApplySettings()).resolves.toBe(' default_spans ');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getLowVolumeMode()).toBe(true);
  });

  it('returns undefined when nothing is saved, leaving the defaults', async () => {
    setCurrentDataset('otel');
    stubFetch(KEY_MISSING);
    await expect(loadDatasetAndApplySettings()).resolves.toBeUndefined();
    expect(getCurrentDataset()).toBe('otel');
  });

  it('rejects with the KvError on a misroute, applying nothing', async () => {
    setLowVolumeMode(false);
    stubFetch(HTML_404);
    await expect(loadDatasetAndApplySettings()).rejects.toBeInstanceOf(KvError);
    expect(getLowVolumeMode()).toBe(false);
  });
});

describe('server and CLI settings transports', () => {
  it('uses the same key and forwards cancellation without a browser', async () => {
    const signal = new AbortController().signal;
    const reader = vi.fn(async () => json({ dataset: 'custom' }));
    await expect(loadAppSettings({ reader, signal })).resolves.toEqual({ dataset: 'custom' });
    expect(reader).toHaveBeenCalledWith('settings/app', expect.objectContaining({ signal }));
  });

  it('defaults only when the scoped KV key is absent', async () => {
    await expect(loadAppSettings({ reader: async () => KEY_MISSING() })).resolves.toEqual({});
    for (const response of [HTML_404(), new Response(null, { status: 403 }), json([]), json(null)]) {
      await expect(loadAppSettings({ reader: async () => response })).rejects.toBeInstanceOf(KvError);
    }
  });
});
