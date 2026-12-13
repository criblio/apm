import { expect, test } from '@playwright/test';

for (const empty of [false, true]) {
  test(`Service Map never treats a ${empty ? 'missing' : 'slow'} current read as a fleet outage`, async ({ page }) => {
    await page.addInitScript(() => {
      window.CRIBL_BASE_PATH = '/';
      window.CRIBL_API_URL = location.origin + '/api/v1';
    });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let priorRead = false;
    let pending = false;
    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith('/search/query')) return route.fulfill({ json: {} });
      const q = url.searchParams.get('query') ?? '';
      const counter = q.includes('criblapm_requests_total') && !url.searchParams.has('step');
      const current = url.searchParams.get('latest') === 'now';
      if (counter && current) {
        pending = true;
        await gate;
      }
      const services = current ? (empty ? [] : ['catalog', 'cart', 'payment']) : ['catalog', 'cart', 'payment', 'missing'];
      const rows = counter ? services.flatMap(svc => [
        { _kind: 'sample', svc, outcome: 'ok', _time: 1000, _value: 920 },
        { _kind: 'sample', svc, outcome: 'error', _time: 1000, _value: 80 },
      ]) : [];
      await route.fulfill({
        contentType: 'application/x-ndjson',
        body: [{ isFinished: true, totalEventCount: rows.length }, ...rows].map(row => JSON.stringify(row)).join('\n') + '\n',
      });
      if (counter && !current) priorRead = true;
    });
    await page.goto('/map');
    try {
      await expect.poll(() => pending && priorRead).toBe(true);
      await expect(page.getByText(/needing attention/)).toHaveCount(0);
    } finally {
      release();
    }
    if (empty) {
      await expect(page.getByText(/Some data is unavailable/)).toBeVisible();
      await expect(page.getByText(/needing attention/)).toHaveCount(0);
    } else {
      await expect(page.getByText('1 needing attention', { exact: true })).toBeVisible();
    }
  });
}
