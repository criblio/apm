import { test, expect, type Page } from '@playwright/test';

const ids = ['a', 'b', 'c'].map(k => k.repeat(32));
async function fixture(page: Page, denied = false) {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  const jobs = new Map<string, string>();
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/search/jobs') && request.method() === 'POST') {
      const { query, latest } = request.postDataJSON();
      if (denied && query.includes('bag_keys(attributes)')) {
        return route.fulfill({ status: 403, json: { message: 'denied' } });
      }
      const id = String(jobs.size + 1);
      jobs.set(id, query.includes('bag_keys(attributes)') ? (latest === 'now' ? 'new' : 'old') : query);
      return route.fulfill({ json: { items: [{ id, status: 'completed' }] } });
    }
    if (url.pathname.endsWith('/results')) {
      const q = jobs.get(url.pathname.split('/').at(-2)!) ?? '';
      let rows: object[] = [];
      if (q === 'new' || q === 'old') {
        rows = [{ attr_name: q === 'new' ? 'vendor.product.id' : 'product.id', n_spans_with_key: 7 },
          { attr_name: 'gen_ai.input.messages' }];
      } else if (q.includes('trace_id in (')) {
        rows = ids.map((trace_id, i) => ({
          trace_id, span_id: trace_id.slice(0, 16), name: 'handle', service_name: 'shop',
          start_time_unix_nano: 1000, end_time_unix_nano: 3000,
          attributes: [JSON.stringify({ 'session.id': 'private-identifier' }), '{}',
            { 'session.id': 'private-identifier' }][i],
        }));
      } else if (q.includes('trace_start_ns')) rows = ids.map(trace_id => ({ trace_id }));
      return route.fulfill({
        contentType: 'application/x-ndjson',
        body: [{ isFinished: true, totalEventCount: rows.length }, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n',
      });
    }
    return route.fulfill({ json: {} });
  });
  return jobs;
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`mixed attributes and partial sessions in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const jobs = await fixture(page);
    await page.goto('/traces?lookback=-1h');
    await expect(page.locator('#apm-attr-suggestions option[value="product.id"]')).toHaveCount(1);
    await expect(page.locator('#apm-attr-suggestions option[value="vendor.product.id"]')).toHaveCount(1);
    await expect(page.locator('#apm-attr-suggestions option[value="gen_ai.input.messages"]')).toHaveCount(0);
    await page.getByRole('button', { name: /Add filter/ }).click();
    const group = await page.locator('#apm-attr-suggestions option[value*=","]').getAttribute('value');
    await page.getByLabel('filter attribute').last().fill(group!);
    await page.getByLabel('filter value').last().fill('sample');
    await page.getByRole('button', { name: 'Find Traces' }).click();
    const control = page.getByRole('checkbox', { name: 'Group by session' });
    await expect(control).toBeVisible();
    await control.press('Space');
    await expect(page.getByText('Session 1', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Trace only')).toBeVisible();
    await expect(page.locator('tbody tr').last()).toContainText(ids[1]);
    await expect(page.getByText('private-identifier')).toHaveCount(0);
    expect([...jobs.values()].some(q => q.includes('trace_start_ns') &&
      q.includes("['product.id']") && q.includes("['vendor.product.id']") && q.includes(' or '))).toBe(true);
  });
}

test('attribute discovery denied leaves filters and search usable', async ({ page }) => {
  await fixture(page, true);
  await page.goto('/traces');
  await expect(page.getByText(/Some data is unavailable/)).toBeVisible();
  await expect(page.locator('#apm-attr-suggestions option[value="http.route"]')).toHaveCount(1);
  await page.getByRole('button', { name: /Add filter/ }).click();
  await page.getByLabel('filter attribute').last().fill('http.route');
  await page.getByLabel('filter value').last().fill('/test');
  await expect(page.getByRole('button', { name: 'Find Traces' })).toBeEnabled();
});
