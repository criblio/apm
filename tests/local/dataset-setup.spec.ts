import { expect, test } from '@playwright/test';
import { configureProvisioning } from '../../src/api/provisioningSettings';
import { getProvisioningPlan } from '../../src/api/provisionedSearches';
import { alertView, desiredPolicy } from '../../src/api/alertAuthority';

for (const theme of ['light', 'dark'] as const) {
  test('Lake spans and separate metrics show affected panels and skip default acceleration in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() => {
      window.CRIBL_BASE_PATH = '/';
      window.CRIBL_API_URL = location.origin + '/api/v1';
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
    const banner = page.getByText(/Review 5 scheduled searches/);
    for (const text of ['otel_lake', 'service latency', 'service dependencies', 'status mix']) {
      await expect(banner).toContainText(text);
    }
    await expect(page.getByText(/Dataset acceleration not configured/)).toHaveCount(0);
    await page.getByRole('link', { name: 'Open settings' }).press('Enter');
    await expect(page.locator('#provisioning')).toContainText('Backend functions evaluate alerts.');
    const setup = page.locator('#dataset-acceleration');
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
