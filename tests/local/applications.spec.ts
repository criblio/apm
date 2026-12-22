import { test, expect, type Page } from '@playwright/test';

const shop = { id: 'app-' + '1'.repeat(32), name: 'Storefront', kind: 'dataset', dataset: 'shop' };
const orders = { id: 'app-' + '2'.repeat(32), name: 'Fulfillment', kind: 'view', dataset: 'orders_filtered' };
const existing = () => ({ version: 1, applications: [shop, orders] });
const link = (id: string) => '/applications/' + id;

async function setup(page: Page, registry?: { version: number; applications: (typeof shop & { monitoring?: boolean })[] }) {
  const flags = { deny: false, lost: false, registry, settings: { dataset: 'warehouse', eventDataset: 'apm_events' } };
  const jobs: string[] = [];
  const writes: string[] = [];
  const unexpected: string[] = [];
  await page.clock.setFixedTime(new Date(1790000012000));
  await page.addInitScript(() => {
    Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
  });
  // The Cribl shell supplies the installation base. Vite preview serves
  // relative assets directly and needs the equivalent on nested routes.
  await page.route('**/{applications,service}/**', async route => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><base href="/">') });
  });
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const list = (items: unknown[]) => route.fulfill({ json: { items, count: items.length, totalCount: items.length, offset: 0 } });
    if (path.endsWith('/search/jobs') && request.method() === 'POST') {
      jobs.push(request.postDataJSON().query);
      return list([{ id: String(jobs.length), status: 'completed' }]);
    }
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    if (request.method() === 'DELETE' && path.endsWith('/search/jobs/1')) return route.fulfill({ status: 204 });
    if (path.endsWith('/kvstore/applications/' + shop.id + '/settings')) {
      return route.fulfill({ status: 404, json: { message: 'Key not found' } });
    }
    if (path.endsWith('/kvstore/settings/app')) return route.fulfill({ json: flags.settings });
    if (path.endsWith('/kvstore/applications/registry')) {
      if (request.method() === 'PUT') {
        flags.registry = request.postDataJSON();
        if (flags.lost) return route.fulfill({ status: 504 });
      }
      return flags.registry ? route.fulfill({ json: flags.registry })
        : route.fulfill({ status: 404, json: { message: 'Key not found' } });
    }
    if (path.endsWith('/datasets/shop') || path.endsWith('/dataset/views/orders_filtered')) {
      return flags.deny ? route.fulfill({ status: 403 }) : list([{ id: path.split('/').at(-1) }]);
    }
    if (path.includes('/jobs/') && path.endsWith('/results')) {
      const query = jobs[Number(path.split('/').at(-2)) - 1];
      const trace = query.includes('dataset="shop"') ? 'a' : 'b';
      const span = { _time: 1790000000, name: 'POST /orders', service_name: 'checkout',
        trace_id: trace.repeat(32), span_id: '1'.repeat(16), kind: 2,
        start_time_unix_nano: '1790000000000000000', end_time_unix_nano: '1790000000016000000' };
      const rows = [span, { ...span, service_name: 'payments', span_id: '2'.repeat(16), parent_span_id: span.span_id }];
      return route.fulfill({ body: [JSON.stringify({ isFinished: true }), ...rows.map(row => JSON.stringify(row))].join('\n') + '\n' });
    }
    unexpected.push(path);
    return list([]);
  });
  return { flags, jobs, writes, unexpected };
}

async function draft(page: Page, view = false) {
  await page.getByRole('button', { name: 'Add application' }).click();
  await page.getByLabel('Application name').fill(view ? orders.name : shop.name);
  if (view) {
    await page.getByText('Dataset View', { exact: true }).click();
    await page.getByLabel('Dataset View ID').fill(orders.dataset);
  } else await page.locator('#dataset-input').fill(shop.dataset);
  await page.getByRole('button', { name: 'Review application' }).click();
}

test('adopt without writing, register and rename with confirmation, recover a lost PUT response', async ({ page }) => {
  const { flags, jobs, writes, unexpected } = await setup(page);
  await page.goto('/applications');
  await expect(page.getByRole('link', { name: 'warehouse' })).toHaveAttribute('href', '/applications/primary');
  await draft(page);
  await expect(page.getByRole('status').filter({ hasText: 'applications/registry' })).toContainText('Storefront');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await draft(page);
  expect(writes).toEqual([]);
  flags.lost = true;
  await page.getByRole('button', { name: 'Confirm addition' }).click();
  await expect(page.getByRole('link', { name: shop.name })).toBeVisible();
  flags.lost = false;
  const id = flags.registry!.applications[0].id;
  await page.getByRole('button', { name: 'Storefront' }).click();
  await expect(page.getByRole('heading', { name: 'Storefront settings' })).toBeVisible();
  await expect(page).toHaveURL('/applications');
  await page.getByLabel('Application name').fill('Online store');
  await page.getByRole('button', { name: 'Review rename' }).click();
  await page.getByRole('button', { name: 'Confirm rename' }).click();
  await expect(page.getByRole('link', { name: 'Online store' })).toHaveAttribute('href', link(id));
  await draft(page, true);
  await page.getByRole('button', { name: 'Confirm addition' }).click();
  await expect(page.getByRole('link', { name: orders.name })).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/applications.png' });
  await page.goto(link(id));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Online store' })).toBeVisible();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy application link' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  expect(writes).toEqual(Array(3).fill('PUT /api/v1/kvstore/applications/registry'));
  expect(jobs).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('browse view IDs across pages without exposing queries, review and cancel, then replace only this preview', async ({ page }) => {
  const { flags, jobs, writes } = await setup(page, { version: 1, applications: [shop] });
  let denied = true;
  await page.route('**/search/dataset/views?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('limit')).toBe('100');
    if (denied) return route.fulfill({ status: 403 });
    const offset = Number(params.get('offset'));
    return route.fulfill({ json: { items: [{ id: offset ? orders.dataset : 'first', query: 'secret definition' }], offset, totalCount: 2, count: 1 } });
  });
  await page.goto('/applications');
  await page.getByRole('button', { name: 'Storefront' }).click();
  await page.getByText('Dataset View', { exact: true }).click();
  const browse = page.getByRole('button', { name: 'Browse Dataset Views' });
  await browse.click();
  await expect(page.getByText(/Access denied listing Dataset Views/)).toBeVisible();
  await expect(page.getByLabel('Dataset View ID')).toBeEditable();
  denied = false;
  await browse.press('Enter');
  await page.getByRole('button', { name: 'More Dataset Views' }).click();
  await expect(page.getByText('secret definition')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'first' })).toBeVisible();
  const choice = page.getByRole('button', { name: orders.dataset });
  await expect(choice).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/view-browser.png' });
  await choice.click();
  await page.getByRole('button', { name: 'Review source change' }).click();
  await expect(page.getByText(/permanently retires/)).toContainText('cannot be undone');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Storefront' }).click();
  await page.getByText('Dataset View', { exact: true }).click();
  await page.getByLabel('Dataset View ID').fill(orders.dataset);
  await page.getByRole('button', { name: 'Review source change' }).click();
  await page.getByRole('button', { name: 'Replace preview' }).click();
  await expect(page.getByText('Saved settings for Storefront.')).toBeVisible();
  expect(flags.registry?.applications).toEqual([{ ...orders, name: 'Storefront', id: expect.stringMatching(/^app-/) }]);
  await page.goto(link(shop.id));
  await expect(page.getByRole('alert')).toContainText('unavailable');
  expect(writes).toEqual(['PUT /api/v1/kvstore/applications/registry']);
  expect(jobs).toEqual([]);
});

test('view readers can check overlapping windows without definition access or fallback to a dataset', async ({ page }) => {
  const { jobs, writes, unexpected } = await setup(page, existing());
  let deny = false;
  await page.route('**/dataset/views/' + orders.dataset, route => route.fulfill({
    json: { items: [{ id: orders.dataset, query: '', earliest: '-1h' }], count: 1 },
  }));
  const windows: { start: number; end: number }[] = [];
  await page.route('**/search/jobs', async route => {
    if (deny) return route.fulfill({ status: 403, json: { message: 'Access denied' } });
    const { earliest, latest } = route.request().postDataJSON();
    windows.push({ start: Number(earliest), end: Number(latest) });
    return route.fallback();
  });
  await page.route('**/jobs/*/results?*', route => {
    const { start, end } = windows.at(-1)!;
    const events = end - start;
    const row = { events, timed: events, spans: events, connected: events - 10, recent: events / 2,
      first_seen: start, last_seen: end - 1 };
    return route.fulfill({ body: '{}\n' + JSON.stringify(row) + '\n' });
  });
  await page.goto(link(orders.id));
  await expect(page.getByText(/limits the time range/)).toBeVisible();
  expect(jobs).toEqual([]);
  const check = page.getByRole('button', { name: 'Check view coverage' });
  await check.press('Enter');
  await expect(page.getByText('590 of 600 spans')).toBeVisible();
  expect(windows.map(w => w.end - w.start)).toEqual([600, 300]);
  expect(windows[0].end).toBe(windows[1].end);
  expect(jobs.map(q => q.split('"')[1])).toEqual([orders.dataset, orders.dataset]);
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/view-coverage.png' });
  await page.evaluate(() => document.body.classList.add('dark'));
  await page.setViewportSize({ width: 410, height: 820 });
  deny = true;
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Access denied');
  await expect(page.getByRole('alert')).toContainText('stale');
  await expect(page.getByText('590 of 600 spans')).toBeVisible();
  expect([...writes, ...unexpected]).toEqual([]);
});

test('switch between same-named services in two tabs, including a view and browser history', async ({ page, context }) => {
  const other = await context.newPage();
  const a = await setup(page, existing());
  const b = await setup(other, existing());
  await page.goto(link(shop.id));
  await other.goto(link(orders.id));
  await page.evaluate(() => document.body.classList.add('dark'));
  for (const tab of [page, other]) {
    await tab.getByRole('button', { name: 'Check last 15 minutes' }).click();
    await expect(tab.getByText('Sample from checkout', { exact: false })).toBeVisible();
    await tab.getByRole('button', { name: 'Preview trace' }).click();
    await expect(tab.getByRole('region', { name: 'Sample trace' })).toContainText('POST /orders');
    await expect(tab.getByText('Open service')).toHaveCount(0);
    await expect(tab.getByRole('navigation').getByText('Service Map')).toHaveCount(0);
  }
  await expect(page.getByText('a'.repeat(32))).toBeVisible();
  await expect(other.getByText('b'.repeat(32))).toBeVisible();
  await other.getByRole('button', { name: /Sampled service/ }).click();
  await other.getByRole('option', { name: 'payments' }).click();
  await expect(other.getByText('Sample from payments', { exact: false })).toBeVisible();
  await expect(other.getByRole('region', { name: 'Sample trace' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Applications' }).press('Enter');
  const target = page.getByRole('menuitem', { name: /Fulfillment/ });
  await expect(target).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/switch.png' });
  await target.click();
  await expect(page).toHaveURL(link(orders.id));
  await expect(page.getByText('a'.repeat(32))).toHaveCount(0);
  await page.getByRole('button', { name: 'Check last hour' }).click();
  await expect(page.getByText('b'.repeat(32))).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: shop.name })).toBeVisible();
  await expect(page.getByText('b'.repeat(32))).toHaveCount(0);
  await expect(other.getByText('b'.repeat(32))).toBeVisible();
  expect(a.jobs.map(q => q.split('"')[1])).toEqual(['shop', 'shop', 'orders_filtered']);
  expect(b.jobs.map(q => q.split('"')[1])).toEqual(['orders_filtered', 'orders_filtered']);
  expect([...a.writes, ...b.writes, ...a.unexpected, ...b.unexpected]).toEqual([]);
});

test('do not replace another editor’s changes or recover a broken registry by writing defaults', async ({ page }) => {
  const { flags, writes } = await setup(page);
  await page.goto('/applications');
  await draft(page);
  flags.registry = existing();
  await page.getByRole('button', { name: 'Confirm addition' }).click();
  await expect(page.getByRole('alert')).toContainText('changed');
  flags.registry.version = 3;
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Could not read');
  await expect(page.getByRole('button', { name: 'Add application' })).toHaveCount(0);
  flags.registry = existing();
  await page.getByRole('button', { name: 'Retry registry' }).click();
  await expect(page.getByRole('link', { name: shop.name })).toBeVisible();
  expect(writes).toEqual([]);
});

test('switch while results are still in flight on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 820 });
  const { jobs, writes, unexpected } = await setup(page, existing());
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/jobs/1/results*', async route => {
    pending.resolve();
    await release.promise;
    await route.fallback();
  });
  await page.goto(link(shop.id));
  await page.getByRole('button', { name: 'Check last 15 minutes' }).click();
  try {
    await pending.promise;
    await page.getByRole('button', { name: 'Applications' }).click();
    await page.getByRole('menuitem', { name: /Fulfillment/ }).click();
    await expect(page.getByRole('heading', { name: orders.name })).toBeVisible();
  } finally { release.resolve(); }
  await page.getByRole('button', { name: 'Check last 15 minutes' }).click();
  await expect(page.getByText('b'.repeat(32))).toBeVisible();
  await expect(page.getByText('a'.repeat(32))).toHaveCount(0);
  expect(jobs.map(q => q.split('"')[1])).toEqual(['shop', 'orders_filtered']);
  // The framework cancels the abandoned preview job on navigation.
  expect(writes).toEqual(['DELETE /api/v1/m/default_search/search/jobs/1']);
  expect(unexpected).toEqual([]);
});

test('reject inaccessible registrations and a changed installation between review and confirmation', async ({ page }) => {
  const { flags, writes, jobs } = await setup(page);
  await page.goto('/applications');
  flags.deny = true;
  await draft(page, true);
  await page.getByRole('button', { name: 'Confirm addition' }).click();
  await expect(page.getByRole('alert')).toContainText('Access denied');
  flags.deny = false;
  await page.getByRole('button', { name: 'Review application' }).click();
  flags.settings.dataset = 'switched';
  await page.getByRole('button', { name: 'Confirm addition' }).click();
  await expect(page.getByRole('alert')).toContainText('changed');
  expect([...writes, ...jobs]).toEqual([]);
});

test('unknown links, unsupported subpages and denied sources never fall back to installed data', async ({ page }) => {
  const { flags, jobs, writes, unexpected } = await setup(page, existing());
  await page.goto(link('shop'));
  await expect(page.getByRole('alert')).toContainText('unavailable');
  await page.goto(link(shop.id) + '/services');
  await expect(page.getByRole('alert')).toContainText('unavailable');
  flags.deny = true;
  await page.goto(link(orders.id));
  await expect(page.getByRole('alert')).toContainText('Access denied');
  await expect(page.getByRole('button', { name: 'Check last hour' })).toHaveCount(0);
  expect([...jobs, ...writes, ...unexpected]).toEqual([]);
});

test('activate monitoring separately, browse the registered source and fail closed on a retired link', async ({ page }) => {
  const { flags, jobs, writes } = await setup(page, existing());
  // The original installation can persist only its event destination.
  Reflect.deleteProperty(flags.settings, 'dataset');
  await page.goto('/applications');
  // Enter the grid through its tab stop. Forcing focus on a nested
  // button can race the grid's initial focus on the installed row.
  const enterStorefront = async (direction: 'ArrowRight' | 'ArrowLeft') => {
    await page.getByRole('button', { name: 'Add application' }).press('Tab');
    await expect(page.getByRole('row', { name: /Installed/ })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('row', { name: /Storefront/ })).toBeFocused();
    await page.keyboard.press(direction);
  };
  await enterStorefront('ArrowRight');
  await expect(page.getByRole('button', { name: shop.name })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Storefront settings' })).toBeVisible();
  await page.getByRole('button', { name: 'Set up monitoring' }).press('Enter');
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Confirm monitoring setup' }).press('Enter');
  const open = page.getByRole('link', { name: 'Open Storefront' });
  const path = link(shop.id) + '/monitor/';
  await expect(open).toHaveAttribute('href', new URL(path, page.url()).href);
  expect(flags.registry).toMatchObject({ version: 2, applications: [{ ...shop, monitoring: true }, orders] });
  await enterStorefront('ArrowLeft');
  await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(path + 'setup');
  await expect(page.getByText(/Registered telemetry dataset/)).toContainText('shop');
  flags.registry = existing();
  await page.reload();
  await expect(page.getByText(/Could not verify this application/)).toBeVisible();
  await expect(page.locator('#dataset-input')).toHaveCount(0);
  expect(jobs).toEqual([]);
  expect(writes).toEqual(['PUT /api/v1/kvstore/applications/registry']);
});

test('two monitored applications keep checkout counts and firing badges separate across reloads', async ({ page, context }) => {
  const other = await context.newPage();
  const suffix = '_a' + shop.id.slice(4);
  const prefix = 'apm_' + shop.id.slice(4) + '__';
  const path = link(shop.id) + '/monitor';
  const registry = { version: 2, applications: [{ ...shop, monitoring: true }] };
  const now = 1790000012;
  let outage = true;

  async function monitor(tab: Page) {
    const { jobs, writes } = await setup(tab, registry);
    const metrics: string[] = [];
    const result = (rows: object[]) => ({
      contentType: 'application/x-ndjson',
      body: [{ isFinished: true, totalEventCount: rows.length }, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n',
    });
    await tab.route('**/kvstore/applications/' + shop.id + '/settings', route =>
      route.fulfill({ json: { dataset: 'shop', eventDataset: 'apm_events' + suffix } }));
    // Responses depend solely on the requested resources. Both tabs can
    // see both mock datasets, just like a member with access to both.
    await tab.route('**/search/query?**', route => {
      const query = new URL(route.request().url()).searchParams.get('query') ?? '';
      metrics.push(query);
      const series = /\bcriblapm_requests_total\w*/.exec(query)?.[0];
      const requests = series === 'criblapm_requests_total' ? 111 : series === 'criblapm_requests_total' + suffix ? 222 : 0;
      return route.fulfill(result(requests ? [{
        _kind: 'sample', _value: requests, _time: now, svc: 'checkout', outcome: 'ok', operation: 'POST /orders',
      }] : []));
    });
    await tab.route('**/search/jobs/*/results?**', route => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2);
      const query = jobs[Number(id) - 1];
      const secondary = query.includes('"' + prefix + 'home_alerts"');
      return route.fulfill(result(secondary || query.includes('"criblapm__home_alerts"') ? [{
        jobId: (now * 1000) + '.now', svc: 'checkout', alert_status: secondary && outage ? 'firing' : 'ok',
      }] : []));
    });
    return { metrics, jobs, writes };
  }

  const primary = await monitor(page);
  const second = await monitor(other);
  const detail = '/service/checkout?range=-15m';
  await Promise.all([page.goto(detail), other.goto(path + detail)]);
  for (const recovering of [false, true]) {
    if (recovering) {
      outage = false;
      await Promise.all([page.reload(), other.reload()]);
    }
    await expect(page.getByText(/^111 requests/)).toBeVisible();
    await expect(other.getByText(/^222 requests/)).toBeVisible();
    await expect(page.getByTestId('alert-badge')).toHaveCount(0);
    if (!recovering) await expect(other.getByTestId('alert-badge')).toHaveText('firing');
    else await expect(other.getByTestId('alert-badge')).toHaveCount(0);
    for (const [state, name] of [[primary, 'criblapm__'], [second, prefix]] as const) {
      await expect.poll(() => state.jobs.filter(q => q.includes('"' + name + 'home_alerts"')).length)
        .toBeGreaterThanOrEqual(recovering ? 2 : 1);
      expect(state.writes).toEqual([]);
      expect(state.metrics.flatMap(q => q.match(/\bcriblapm_\w+/g) ?? [])
        .every(metric => metric.endsWith(suffix) === (state === second))).toBe(true);
    }
    expect(second.jobs.join('\n')).not.toMatch(/criblapm__|dataset="(?:warehouse|apm_events|otel)"/);
    expect(primary.jobs.join('\n')).not.toContain(shop.id.slice(4));
  }
});

test('Cribl delivers the monitoring bookmark after iframe load with an implicit primary dataset', async ({ page }) => {
  const { flags, jobs, writes } = await setup(page, { version: 2, applications: [{ ...shop, monitoring: true }] });
  Reflect.deleteProperty(flags.settings, 'dataset');
  const route = link(shop.id) + '/monitor/setup';
  await page.route('**/host-fixture', req => req.fulfill({ contentType: 'text/html',
    body: '<iframe src="/" title="APM"></iframe>' }));
  await page.goto('/host-fixture');
  const frame = page.frames().find(item => item.parentFrame() === page.mainFrame())!;
  await frame.evaluate(path => {
    history.replaceState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, route);
  const wizard = page.frameLocator('iframe').getByText(/Registered telemetry dataset/);
  await expect(wizard).toContainText(shop.dataset);
  expect(new URL(frame.url()).pathname).toBe(route);
  expect(jobs).toEqual([]);
  expect(writes).toEqual([]);
  await frame.evaluate(() => {
    history.replaceState({}, '', '/applications');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.frameLocator('iframe').getByRole('button', { name: 'Add application' })).toBeVisible();
  expect(jobs).toEqual([]);
  expect(writes).toEqual([]);
});
