import { expect, test } from '@playwright/test';
import { configureProvisioning } from '../../src/api/provisioningSettings';
import { getProvisioningPlan } from '../../src/api/provisionedSearches';
import { alertView, desiredPolicy } from '../../src/api/alertAuthority';

for (const theme of ['light', 'dark'] as const) {
  test('Lake spans and separate metrics show affected panels and skip default acceleration in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() => {
      Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
    });
    const settings = { dataset: 'otel_lake' };
    configureProvisioning(settings);
    const view = alertView(desiredPolicy());
    const items = getProvisioningPlan().map(s => s.id === view.id
      ? { ...view, appOwner: { appId: 'apm', installationId: 'test' } }
      : /metric_(req_lat_|edge_calls|status_class)/.test(s.id)
      ? { ...s, query: s.query.replaceAll('otel_lake', 'otel') } : s);
    const paths: string[] = [];
    let denied = false;
    await page.route('**/api/v1/**', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      paths.push(request.method() + ' ' + pathname);
      if (pathname.endsWith('/kvstore/settings/app')) return route.fulfill({ json: settings });
      if (pathname.endsWith('/search/saved')) return route.fulfill({ json: {
        items, count: items.length, totalCount: items.length, offset: 0,
      } });
      if (pathname.endsWith('/datasets/otel_lake')) return denied
        ? route.fulfill({ status: 403 })
        : route.fulfill({ json: { items: [{ id: settings.dataset, type: 'cribl_lake' }] } });
      if (pathname.endsWith('/search/query')) return route.fulfill({ body: '{"isFinished":true,"totalEventCount":0}\n' });
      if (pathname.endsWith('/search/jobs')) return route.fulfill({ json: { items: [{ id: 'j', status: 'completed' }] } });
      return route.fulfill({ json: { items: [], status: 'completed' } });
    });
    await page.goto('/services');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const banner = page.getByText(/Review 3 scheduled searches/);
    for (const text of ['otel_lake', 'service latency', 'service dependencies', 'status mix']) {
      await expect(banner).toContainText(text);
    }
    await expect(page.getByText(/Dataset acceleration not configured/)).toHaveCount(0);
    await page.getByRole('link', { name: 'Open settings' }).press('Enter');
    await expect(page.locator('#provisioning')).toContainText('Backend functions evaluate alerts.');
    await expect(page.getByText('Dataset acceleration', { exact: true })).toHaveCount(0);
    const setup = page.locator('#source-compatibility');
    await expect(setup).toContainText('Search Engine dataset');
    await expect(setup.getByRole('button')).toHaveCount(0);
    const history = page.locator('#metrics-backfill');
    await history.getByRole('button', { name: 'Backfill last 24h' }).press('Enter');
    await expect(history.getByRole('status')).toContainText('from otel_lake to metrics');
    await history.getByRole('button', { name: 'Cancel' }).press('Enter');
    await expect(history.getByRole('button', { name: 'Write metrics' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview plan' }).press('Enter');
    await expect(page.locator('#provisioning')).toContainText('criblapm__metric_edge_calls');
    denied = true;
    await page.reload();
    await expect(setup).toContainText('App Settings → Permissions');
    denied = false;
    await setup.getByRole('button', { name: 'Retry dataset check' }).press('Enter');
    await expect(setup).toContainText('Cribl Lake');
    expect(paths.filter(p => /datasets\/otel$|dataset-rulesets|^(PUT|PATCH|DELETE) /.test(p))).toEqual([]);
    expect(await page.pageErrors()).toEqual([]);
  });
}

for (const mode of ['light', 'dark', 'blank', 'lost-response'] as const) {
  const theme = mode === 'dark' ? 'dark' : 'light';
  const blank = mode === 'blank' || mode === 'lost-response';
  test('first install verifies event storage before provisioning in ' + mode, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() => {
      Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
    });
    let settings: Record<string, unknown> | undefined = blank ? undefined : { dataset: 'lake_spans', lowVolumeMode: true };
    const engine = { type: 'cribl_search', engine: 'test', provider: 'local' };
    let saved: Record<string, unknown> | undefined;
    let denied = !blank;
    const writes: string[] = [];
    await page.route('**/api/v1/**', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (request.method() !== 'GET' && !/\/(?:search\/jobs|endpoints\/lifecycleStatus)$/.test(pathname)) writes.push(request.method() + ' ' + pathname);
      if (pathname.endsWith('/kvstore/settings/app')) {
        if (request.method() === 'PUT') settings = JSON.parse(request.postData()!);
        if (!settings) return route.fulfill({ status: 404, json: { message: 'Key not found' } });
        return route.fulfill({ json: settings });
      }
      if (pathname.endsWith('/search/saved')) return route.fulfill({ json: { items: [], count: 0, totalCount: 0, offset: 0 } });
      if (pathname.includes('/search/saved/')) return route.fulfill({
        status: 404, json: { status: 'error', message: 'Item not found' },
      });
      if (pathname.endsWith('/datasets/otel')) return route.fulfill({
        status: 404, json: { status: 'error', message: "Item 'otel' not found" },
      });
      if (pathname.endsWith('/datasets/lake_spans')) return route.fulfill({ json: { items: [{ id: 'lake_spans', type: 'cribl_lake' }] } });
      if (pathname.endsWith('/datasets/metrics')) return route.fulfill({ json: { items: [{ ...engine, id: 'metrics', managedBy: 'lhe_metrics' }] } });
      if (pathname.endsWith('/local_search/engines/test')) return route.fulfill({ json: {
        items: [{ id: 'test', effectiveStatus: 'ready', metricsDatasetId: 'metrics' }],
      } });
      if (pathname.endsWith('/datasets/apm_events')) {
        if (denied) return route.fulfill({ status: 403 });
        if (saved) return route.fulfill({ json: { items: [saved] } });
        return route.fulfill({ status: 404, json: { status: 'error', message: "Item 'apm_events' not found" } });
      }
      if (pathname.endsWith('/search/datasets') && request.method() === 'POST') {
        saved = { ...engine, ...request.postDataJSON() };
        if (mode === 'lost-response') return route.fulfill({ status: 504 });
        return route.fulfill({ json: { items: [saved] } });
      }
      if (pathname.endsWith('/search/query')) return route.fulfill({ body: '{"isFinished":true,"totalEventCount":0}\n' });
      if (pathname.endsWith('/search/jobs')) return route.fulfill({ json: { items: [{ id: 'j', status: 'completed' }] } });
      return route.fulfill({ json: { items: [], status: 'completed' } });
    });
    await page.goto(blank ? '/' : '/setup');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const storage = page.locator('#event-storage');
    const preview = page.getByRole('button', { name: 'Preview plan' });
    await expect(page.getByRole('heading', { name: 'Set up Cribl APM' })).toBeVisible();
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.locator('#metrics-backfill, #provisioning, #event-storage, #dataset-acceleration')).toHaveCount(0);
    expect(writes).toEqual([]);
    await expect(page.getByRole('button', { name: 'Continue to event storage' })).toBeEnabled();
    if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/setup-' + theme + '.png' });
    await page.getByRole('button', { name: 'Continue to event storage' }).press('Enter');
    await expect(page.locator('#event-heading')).toBeFocused();
    await expect(storage.getByRole('alert')).toContainText(blank ? 'otel' : 'Permissions');
    await expect(preview).toHaveCount(0);
    if (blank) {
      await page.getByRole('button', { name: 'Previous' }).press('Enter');
      await expect(storage).toHaveCount(0);
      const input = page.getByLabel('Dataset name', { exact: true });
      await input.fill('lake|invalid');
      await expect(page.getByRole('button', { name: 'Continue to event storage' })).toBeDisabled();
      await input.fill('lake_spans');
      await page.getByRole('button', { name: 'Continue to event storage' }).press('Enter');
    } else {
      denied = false;
      await storage.getByRole('button', { name: 'Retry storage check' }).press('Enter');
    }
    const setup = storage.getByRole('button', { name: 'Set up event storage' });
    await setup.press('Enter');
    await expect(storage.getByRole('status')).toContainText('settings/app');
    await storage.getByRole('button', { name: 'Cancel' }).press('Enter');
    expect(writes).toEqual([]);
    await setup.press('Enter');
    await expect(storage.getByRole('status')).toContainText('lake_spans');
    if (blank) {
      await page.getByRole('button', { name: 'Previous' }).press('Enter');
      await expect(storage).toHaveCount(0);
      const input = page.locator('#dataset-input');
      await input.fill('otel');
      await expect(storage.getByRole('button', { name: 'Create dataset' })).toHaveCount(0);
      await input.fill('lake_spans');
      await page.getByRole('button', { name: 'Continue to event storage' }).press('Enter');
      await setup.press('Enter');
      expect(writes).toEqual([]);
    }
    await storage.getByRole('button', { name: 'Create dataset' }).press('Enter');
    if (mode === 'lost-response') {
      await expect(storage.getByRole('alert')).toContainText('Could not confirm creation');
      await expect(preview).toHaveCount(0);
      expect(settings).toBeUndefined();
      await storage.getByRole('button', { name: 'Retry storage check' }).press('Enter');
      await setup.press('Enter');
      await storage.getByRole('button', { name: 'Use existing dataset' }).press('Enter');
    }
    await expect(storage).toContainText('Verified apm_events');
    await expect(preview).toBeVisible();
    await page.getByRole('button', { name: 'Previous' }).press('Enter');
    await expect(storage).toBeVisible();
    await page.getByRole('button', { name: 'Continue to searches' }).press('Enter');
    await expect(preview).toBeVisible();
    expect(settings).toEqual({ dataset: 'lake_spans', eventDataset: 'apm_events', ...(!blank && { lowVolumeMode: true }) });
    expect(saved).toMatchObject({ id: 'apm_events', engine: 'test', retentionPeriod: 30, type: 'cribl_search', provider: 'local' });
    await page.reload();
    await expect(storage).toContainText('Verified apm_events');
    await expect(page.locator('#dataset-acceleration, #metrics-backfill')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check recent runs' })).toHaveCount(0);
    await expect(setup).toHaveCount(0);
    saved = undefined;
    await page.reload();
    await expect(storage.getByRole('alert')).toContainText('apm_events');
    await expect(setup).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    expect(writes).toEqual(['POST /api/v1/m/default_search/search/datasets', 'PUT /api/v1/kvstore/settings/app']);
    expect(await page.pageErrors()).toEqual([]);
  });
}
