// End-to-end smoke test: load the deployed APM pack and assert the
// app shell rendered. This is the "is the build alive?" check that
// future specs will extend.
//
// The Cribl Cloud workspace shell wraps the pack inside an iframe at
// `/app-ui/apm/`. `gotoApm` waits for the iframe to attach; `apmFrame`
// returns a FrameLocator scoped to the iframe so locators reach the
// app's nav and content. Main-page locators only see the workspace
// shell chrome and won't find anything the APM app renders.

import { test, expect } from '@playwright/test';
import manifest from '../package.json' with { type: 'json' };
import { apmFrame, gotoApm } from './helpers/apmApp';
const { version } = manifest;

test('APM app shell renders on Cribl Cloud', async ({ page }) => {
  await gotoApm(page, '/');
  const apm = apmFrame(page);

  // Capra VerticalNavigation items are button-driven (not raw anchors) so
  // role-based link selectors would miss a correctly rendered shell.
  await expect(apm.getByText('Overview', { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(apm.getByText('Services', { exact: true }).first()).toBeVisible();
  await expect(apm.getByText('Investigate', { exact: true }).first()).toBeVisible();
  const expected = process.env.APM_EXPECT_FRONTEND_ENTRY;
  if (expected) {
    const entries = await apm.locator('script[src]').evaluateAll(scripts =>
      scripts.map(script => new URL((script as HTMLScriptElement).src).pathname.split('/').pop()));
    expect(entries, 'Loaded entry differs from the pack. Bump the app version before deploying changed assets.').toContain(expected);
  }
});

test('Configuration verifies the deployed backend and has no external investigation setup', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoApm(page, '/configuration');
  const apm = apmFrame(page);
  await expect(apm.getByText('Setup status', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    const retry = apm.getByRole('button', { name: 'Retry backend' });
    if (await retry.isVisible()) await retry.click();
    await expect(apm.getByText(`APM ${version} backend ready.`, { exact: true })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 120_000, intervals: [3000, 5000, 10000] });
  await expect(apm.locator('#dataset-input')).toBeEnabled();
  const source = apm.locator('#dataset');
  const help = source.getByText('Connect an OpenTelemetry agent or Collector');
  await help.press('Enter');
  await expect(source.getByRole('link', { name: /Collector quickstart/ })).toBeVisible();
  await help.press('Enter');
  await expect(apm.locator('#provisioning').getByRole('button', { name: 'Preview plan' })).toBeEnabled({ timeout: 15_000 });
  const preview = apm.getByText(/^(Saved searches \(read-only\)|Backend Search access denied|Saved-search preview unavailable)/);
  await expect(preview).toBeVisible();
  console.log('Lifecycle preview', await preview.innerText());
  await expect(preview).toHaveText(/^Saved searches \(read-only\) · [1-9]\d* matching, 0 not visible, 0 changed, 0 obsolete\./);
  await expect(apm.locator('input[aria-labelledby="server-heading"]')).toBeEnabled();
  await expect(apm.getByText(/GoatTown/i)).toHaveCount(0);
  await expect(apm.getByLabel(/connected-app token/i)).toHaveCount(0);
});
