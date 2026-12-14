import { expect, test } from '@playwright/test';
import { apmFrame, gotoApm, installApmHostGlobals } from './helpers/apmApp';

test('nightly metrics responses populate APM views', async ({ page }) => {
  await installApmHostGlobals(page);
  await gotoApm(page, '/');
  const app = apmFrame(page);

  await app.getByText('Services', { exact: true }).first().click();
  await expect(app.getByRole('table', { name: 'Service health' }).locator('tbody tr').first()).toBeVisible({ timeout: 20_000 });

  await app.getByText('Metrics', { exact: true }).first().click();
  const panel = app.getByLabel('Metric details');
  await expect(panel.getByRole('table').locator('tbody tr').first()).toBeVisible({ timeout: 20_000 });
  await expect(panel.locator('svg:has(path[d])').first()).toBeVisible();
});
