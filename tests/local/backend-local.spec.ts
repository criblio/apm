import { expect, test } from '@playwright/test';
import manifest from '../../package.json' with { type: 'json' };
const { version } = manifest;

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Configuration handles lifecycle failures without contacting a retired provider (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    if (colorScheme === 'dark') await page.setViewportSize({ width: 390, height: 780 });
    await page.addInitScript(() => {
      window.CRIBL_BASE_PATH = '/';
      window.CRIBL_API_URL = location.origin + '/api/v1';
    });
    const requests: string[] = [];
    let mode = 'denied';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      requests.push(url.href);
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (!url.pathname.startsWith('/api/v1')) return route.continue();
      if (url.pathname.endsWith('/endpoints/lifecycleStatus')) {
        expect(route.request().method()).toBe('POST');
        if (mode === 'denied') return route.fulfill({ status: 403 });
        if (mode === 'unavailable') return route.fulfill({ status: 503 });
        return route.fulfill({ json: { state: 'ready', schema: 1, version: mode,
          preview: colorScheme === 'dark' ? { state: 'denied' } : {
            state: 'preview', unchanged: 34, missing: 0, changed: 0, obsolete: 0, review: 34,
          } } });
      }
      if (url.pathname.endsWith('/kvstore/settings/app')) {
        return route.fulfill({ json: { serverInvestigations: true } });
      }
      if (url.pathname.endsWith('/search/jobs')) {
        return route.fulfill({ json: { items: [{ id: 'job', status: 'completed' }] } });
      }
      return route.fulfill({ json: { items: [], status: 'completed' } });
    });
    await page.goto('/configuration');
    if (colorScheme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    await expect(page.getByText(/Access denied\. Ask an administrator/)).toBeVisible();
    await expect(page.locator('input[aria-labelledby="server-heading"]')).not.toBeChecked();
    await expect(page.getByText(/GoatTown/i)).toHaveCount(0);
    await expect(page.getByLabel(/connected-app token/i)).toHaveCount(0);
    await expect(page.getByText(/Error alerts compare the last 15 minutes/)).toBeVisible();
    const lowVolume = page.locator('#low-volume input');
    await lowVolume.focus();
    await expect(lowVolume).toBeFocused();
    await expect(lowVolume).not.toBeChecked();
    mode = '0.18.3';
    await page.getByRole('button', { name: 'Retry backend' }).click();
    await expect(page.getByText(/Check the backend deployment/)).toBeVisible();
    mode = version;
    await page.getByRole('button', { name: 'Retry backend' }).press('Enter');
    await expect(page.getByText(`APM ${version} backend ready.`)).toBeVisible();
    await expect(page.getByText(colorScheme === 'dark' ? /Backend Search access denied/ : /34 matching.*34 need ownership review/)).toBeVisible();
    mode = 'unavailable';
    await page.getByRole('button', { name: 'Check backend' }).click();
    await expect(page.getByText(/Last successful check/)).toBeVisible();
    if (colorScheme === 'light') await expect(page.getByText(/Last successful preview .*34 matching/)).toBeVisible();
    expect(requests.filter(url => /goattown|agents\/apm|notification-targets|alerts\/fire/i.test(url))).toEqual([]);
    expect(await page.pageErrors()).toEqual([]);
  });
}
