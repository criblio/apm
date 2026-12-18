import { expect, test } from '@playwright/test';
import { getHandoffPlan } from '../../src/api/handoffPlan';
import { configureProvisioning } from '../../src/api/provisioningSettings';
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
    configureProvisioning({});
    const [target] = getHandoffPlan();
    const { id } = target;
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
          { ...target, user: 'operator', ...(state === 'owned' ? { appOwner: owner } : {}) },
        ] : [];
      return route.fulfill({ json: { items, count: items.length, offset: 0, totalCount: items.length } });
    });
    await page.goto('/configuration');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const root = page.getByRole('region', { name: target.name });
    const review = root.getByRole('button', { name: 'Review ownership' });
    const another = page.locator('#ownership section').nth(1).getByRole('button', { name: 'Review ownership' });
    await review.press('Enter');
    await expect(root.getByText(/Access denied/)).toBeVisible();
    denied = false;
    await review.click();
    await expect(root.getByText(/Check the notification bindings/)).toBeVisible();
    bound = false;
    await review.click();
    await expect(root.getByText(/Deletion cannot be undone/)).toContainText(id);
    await expect(another).toBeDisabled();
    await root.getByText('Cancel').click();
    await expect(another).toBeEnabled();
    expect(writes).toEqual([]);
    await review.click();
    await root.getByRole('button', { name: 'Delete and recreate' }).press('Enter');
    await expect(root.getByRole('status')).toContainText('This installation owns');
    await expect(another).toBeEnabled();
    await root.getByText('Check again').click();
    await expect(root.getByRole('status')).toContainText('This installation owns');
    expect(writes).toEqual(['delete', 'create']);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('the writer requires fresh inputs and warns about detecting alerts before confirmation', async ({ page }) => {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  configureProvisioning({});
  const plan = getHandoffPlan();
  const target = plan.find(item => item.id === 'criblapm__home_alerts')!;
  const owner = { appId: 'apm', installationId: 'test' };
  const searches = plan.map(item => ({
    ...item, user: 'original', appOwner: item.id === target.id ? undefined : owner,
  }));
  let running = true;
  const mutations: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/endpoints/searchHandoff') && req.postDataJSON().action === 'inspect') {
      return route.fulfill({ json: { ...owner, id: target.id, version, state: 'legacy' } });
    }
    if (req.method() !== 'GET' && /searchHandoff|search\/saved/.test(path)) mutations.push(req.method());
    const respond = (items: unknown[]) => route.fulfill({ json: { count: items.length, totalCount: items.length, offset: 0, items } });
    if (path.endsWith('/kvstore/settings/app')) return route.fulfill({ json: {} });
    if (path.endsWith('/search/saved')) return respond(searches);
    if (path.includes('/system/lookups/')) return respond([{ id: path.split('/').pop() }]);
    if (path.endsWith('/search/jobs')) return respond(searches.map(row => ({
      ...row, id: row.id + '.run', status: running ? 'running' : 'completed', isPrivate: true,
      timeCreated: Date.now() - 60_000, timeCompleted: Date.now() - 5_000,
    })).sort((a, b) => b.timeCreated - a.timeCreated));
    if (path.endsWith('/results')) {
      const header = { isFinished: true, job: { id: path.split('/').at(-2) }, offset: 0, totalEventCount: 1 };
      return route.fulfill({ body: JSON.stringify(header) + '\n' + JSON.stringify({ svc: 'test' }) });
    }
    return respond([]);
  });
  await page.goto('/configuration');
  const panel = page.getByRole('region', { name: target.name });
  const review = panel.getByRole('button', { name: 'Review ownership' });
  await review.click();
  await expect(panel.getByText(/Check the latest private run/)).toBeVisible();
  await expect(panel.getByText('Delete and recreate')).toHaveCount(0);
  running = false;
  await review.click();
  await expect(panel.getByText(/failed transfer can interrupt detection/)).toContainText(target.id);
  await panel.getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(mutations).toEqual([]);
});
