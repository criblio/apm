import { expect, test } from '@playwright/test';
import { decisionInputs } from '../../src/api/decisionInputs';
import manifest from '../../package.json' with { type: 'json' };
const { version } = manifest;

for (const theme of ['light', 'dark'] as const) {
  test('ownership migration requires an exact confirmation and verifies the new owner in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    if (theme === 'dark') await page.setViewportSize({ width: 390, height: 840 });
    await page.addInitScript(() => {
      window.CRIBL_BASE_PATH = '/';
      window.CRIBL_API_URL = location.origin + '/api/v1';
    });
    const { id } = decisionInputs;
    const owner = { appId: 'apm', installationId: 'test' };
    let bound = true;
    let denied = true;
    let state = 'legacy';
    const writes: string[] = [];
    await page.route('**/api/v1/**', async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/endpoints/searchHandoff')) {
        const body = req.postDataJSON();
        expect(body.id).toBe(id);
        if (denied) return route.fulfill({ status: 403 });
        if (body.action === 'create') {
          expect(state).toBe('absent');
          writes.push('create');
          state = 'owned';
        }
        return route.fulfill({ json: { ...owner, version, state, id } });
      }
      if (path.endsWith('/kvstore/settings/app')) return route.fulfill({ json: {} });
      if (path.endsWith('/saved/' + id) && req.method() === 'DELETE') {
        writes.push('delete');
        state = 'absent';
        return route.fulfill({ json: {} });
      }
      const items = path.endsWith('/notifications') ? bound ? [{ id: 'custom', conf: { savedQueryId: id } }] : [] :
        path.includes('/search/saved') && state !== 'absent' ? [
          { ...decisionInputs, user: 'operator', ...(state === 'owned' ? { appOwner: owner } : {}) },
        ] : [];
      return route.fulfill({ json: { items, count: items.length, offset: 0, totalCount: items.length } });
    });
    await page.goto('/configuration');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const root = page.getByRole('region', { name: decisionInputs.name });
    const review = root.getByRole('button', { name: 'Review ownership' });
    await review.press('Enter');
    await expect(root.getByText(/Access denied/)).toBeVisible();
    denied = false;
    await review.click();
    await expect(root.getByText(/Check the notification bindings/)).toBeVisible();
    bound = false;
    await review.click();
    await expect(root.getByText(/Deletion cannot be undone/)).toContainText(id);
    await root.getByText('Cancel').click();
    expect(writes).toEqual([]);
    await review.click();
    await root.getByRole('button', { name: 'Delete and recreate' }).press('Enter');
    await expect(root.getByRole('status')).toContainText('This installation owns');
    await root.getByText('Check again').click();
    await expect(root.getByRole('status')).toContainText('This installation owns');
    expect(writes).toEqual(['delete', 'create']);
    expect(await page.pageErrors()).toEqual([]);
  });
}
