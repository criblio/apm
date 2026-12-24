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
    if (path.endsWith('/kvstore/applications/' + shop.id + '/settings') ||
        path.endsWith('/kvstore/applications/' + orders.id + '/signals')) {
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
  await page.getByRole('button', { name: 'Storefront', exact: true }).click();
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
  await page.getByRole('button', { name: 'Storefront', exact: true }).click();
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
  await page.getByRole('button', { name: 'Storefront', exact: true }).click();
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
  await expect(page.getByRole('button', { name: shop.name, exact: true })).toBeFocused();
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

async function mappingFixture(page: Page) {
  const setupState = await setup(page, existing());
  const requests: string[] = [];
  const now = Math.floor(1790000012 / 60) * 60 - 240;
  const saved = new Map<string, unknown>();
  const state = { empty: false, mismatch: false, denied: false, hidden: false, message: '', saved, requests, ...setupState };
  const views = new Map<string, Record<string,string>>();
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/api/v1/')[1];
    const method = request.method();
    const list = (items: unknown[], status = 200) => route.fulfill({ status, json: { count: items.length, items } });
    const absent = () => route.fulfill({ status: 404, json: { status: 'error', message: "Item '" + path.split('/').at(-1) + "' not found" } });
    if (path.endsWith('/datasets/input')) return list([{ id: 'input', type: 'cribl_search' }]);
    if (/\/datasets\/mapped_logs(?:_v2)?$/.test(path)) return absent();
    if (/\/dataset\/views\/mapped_logs(?:_v2)?$/.test(path)) {
      const view = views.get(path.split('/').at(-1)!);
      if (state.denied) return route.fulfill({status: 403});
      return view ? list([state.hidden ? { ...view, query: '' } : view]) : absent();
    }
    if (path.endsWith('/dataset/views') && method === 'POST') {
      requests.push(method + ' ' + path);
      const view = request.postDataJSON();
      views.set(view.id,view);
      return route.fulfill({ status: 504 });
    }
    if (path.endsWith('/signals')) {
      if (method === 'PUT') { requests.push(method + ' ' + path); saved.set(path, request.postDataJSON()); }
      return saved.has(path) ? route.fulfill({json:saved.get(path)}) :
        route.fulfill({status:404,json:{message:'Key not found'}});
    }
    if (path.startsWith('agents/telemetry-mapper/sessions')) {
      if (method === 'POST') {
        state.message = request.postDataJSON().message;
        return list([{ sessionId: 'one' }], 202);
      }
      return list([{ sessionId:'one', state:'idle', lastSettled:1, turns:[{
        seq:1, inboxProgress:{ lastMessageSeq:1, messageDone:true }, transcript:[
          { role:'user', content:state.message },
          { role:'assistant', content:JSON.stringify({fields:{service:0,body:1,severity:2}}) },
        ],
      }] }]);
    }
    if (path.includes('/jobs/') && path.endsWith('/results')) {
      const query = state.jobs[Number(path.split('/').at(-2)) - 1];
      const fromView = query.startsWith('dataset="mapped_logs"');
      const narrow = state.jobs.filter(q => q === query).length % 2 === 0;
      const first = now - (narrow ? 150 : 500);
      const rows = state.empty ? []
        : query.includes('summarize events=count()') && query.includes('by bucket=bin') ?
          Array.from({length:30},(_,i) => ({bucket:now-(30-i)*60,events:35+i,errors:i===21 ? 3 : 0,warnings:i%4}))
        : query.includes('summarize events=count()') ? [
          {svc:'checkout',events:1080,errors:3,warnings:26,last_seen:now-64},
          {svc:'orders',events:405,errors:0,warnings:17,last_seen:now-72}]
        : fromView && query.includes('summarize by svc') ? [{svc:'checkout'},{svc:'orders'}]
        : !fromView && query.includes('limit 200') ? [{ appname:'checkout', message:'sensitive sample', level:'warn', password:'unsafe',
          duration_ms:120,requests_per_minute:180,hostname:'worker',host_id:'worker-id',metric_name:'cpu', value:21, trace_id:'a'.repeat(32), span_id:'b'.repeat(16), start_ns:1, end_ns:2, name:'call', kind:2, status_code:0 }]
        : query.includes('summarize total') ? [{ total: 41, scoped:38 }]
        : query.includes('summarize mapped') ? [{ mapped:narrow?10:30, valid_rows:narrow?10:30,
            issues: fromView && state.mismatch ? 2 : 1, first_seen:first,last_seen:now-30,recent:10 }]
        : query.includes('summarize by svc') ? [{svc:'orders'}]
        : query.includes('by bucket=bin') ? [{bucket:now-120,reading:1},{bucket:now-60,reading:2}]
        : query.includes('summarize samples') ? [{ svc:'checkout', samples:30, errors:1,
            name:'call', metric_name:'cpu', metric_kind:'gauge', metric_unit:'1', low:0, high:0.2 }]
        : [{ _time:now-30, service_name:'checkout', body:'Verified log result',
          ...(query.includes('severity_number >= 17') ? {severity_number:17, severity_text:'3'}
            : {severity_number:5, severity_text:'7'}) }];
      return route.fulfill({ body: [{isFinished:true},...rows].map(r=>JSON.stringify(r)).join('\n')+'\n' });
    }
    return route.fallback();
  });
  return state;
}

for (const theme of ['light', 'dark'] as const) {
  test('map a log view in ' + theme + ', recover without duplicate creation and isolate on-demand reads', async ({ page }) => {
    if (theme === 'dark') await page.setViewportSize({width:430,height:880});
    await page.emulateMedia({colorScheme:theme});
    const state = await mappingFixture(page);
    await page.goto('/applications');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const button = (name: string) => page.getByRole('button', { name, exact:true });
    await button('Map telemetry').focus();
    await page.keyboard.press('Enter');
    await page.locator('#dataset-input').fill('input');
    await button('Inspect fields').click();
    await expect(page.getByLabel('Service identity')).toHaveValue('0');
    await expect(page.getByLabel('Duration unit')).toHaveValue('ms');
    await expect(page.getByLabel('Rate unit')).toHaveValue('min');
    await expect(page.getByRole('combobox',{name:'Host ID',exact:true})).not.toHaveValue('');
    if (theme === 'light') {
      await page.getByText('Optional ARE suggestions', {exact:false}).click();
      await button('Ask ARE to suggest fields').click();
      await expect(page.getByText(/Review the 3 ARE suggestions/)).toBeVisible();
      expect(state.message).not.toMatch(/sensitive sample|checkout|password|unsafe/);
    }
    await button('Preview mapping').click();
    await page.getByLabel('New Dataset View ID').fill('mapped_logs');
    await expect(page.getByRole('table', {name:'Mapped service samples'})).toContainText('checkout');
    expect(state.requests).toEqual([]);
    if (process.env.APM_GUIDE_SHOTS) await page.screenshot({path:process.env.APM_GUIDE_SHOTS + '/mapping-'+theme+'.png',fullPage:true});
    state.mismatch = true;
    await button('Create private view').click();
    await expect(page.getByText(/differ from preview/)).toBeVisible();
    state.mismatch = false;
    await button('Check again').click();
    await expect(page.getByLabel('Destination')).toBeVisible();
    expect(state.requests).toEqual(['POST m/default_search/search/dataset/views']);
    if (theme === 'light') await page.getByLabel('Destination').selectOption('primary');
    else await page.getByLabel('New application name').fill('Log preview');
    await button('Review link').click();
    await expect(page.getByText(/Members need access/)).toBeVisible();
    expect(state.saved.size).toBe(0);
    await button('Confirm link').click();
    await expect(page.getByRole('heading', { name:'Log overview' })).toBeVisible();
    await expect(page.getByRole('table',{name:'Log events by service'})).toContainText('checkout');
    expect(state.saved.size).toBe(1);
    expect(JSON.stringify([...state.saved.values()])).not.toMatch(/message|sensitive sample|checkout/);
    await button('Back to applications').click();
    if (theme === 'light') {
      expect(state.writes).toEqual([]);
      await button('Data sources for warehouse').click();
      await page.getByRole('link',{name:'Explore',exact:true}).click();
    } else {
      await page.getByRole('link',{name:'Open Log preview'}).click();
    }
    const nav = page.getByRole('navigation');
    const navItem = (name:string) => nav.getByRole('button', {name,exact:true});
    const table = page.getByRole('table',{name:'Log events by service'});
    await expect(table).toContainText('checkout');
    await expect(page.getByText('1,485',{exact:true})).toBeVisible();
    for (const item of ['Overview','Services','Logs','Errors']) await expect(navItem(item)).toBeVisible();
    for (const item of ['Service Map','Traces','Alerts','Investigate','Configuration']) await expect(navItem(item)).toHaveCount(0);
    if (process.env.APM_GUIDE_SHOTS) await page.screenshot({path:process.env.APM_GUIDE_SHOTS + '/log-overview-'+theme+'.png',fullPage:true});
    const sessionStart = state.jobs.length;
    await navItem('Services').press('Enter');
    await page.getByLabel('Filter services').fill('check');
    await expect(table).not.toContainText('orders');
    await table.getByRole('link', {name:'Open error logs for checkout'}).click();
    await expect(page.getByRole('heading',{name:'Error logs'})).toBeVisible();
    await expect(page.getByText('Verified log result')).toBeVisible();
    expect(state.jobs.some(q => q.includes('=="checkout"') && q.includes('severity_number >= 17'))).toBe(true);
    await navItem('Logs').click();
    await expect(page.getByText('Verified log result')).toBeVisible();
    await expect(page.getByText('DEBUG',{exact:true})).toBeVisible();
    const message = page.getByRole('button',{name:'Verified log result'});
    await message.press('Enter');
    await expect(message).toHaveAttribute('aria-expanded','true');
    await expect(page.getByRole('option',{name:'orders'})).toBeAttached();
    const filtersStart = state.jobs.length;
    await page.getByRole('combobox',{name:'Service',exact:true}).selectOption('checkout');
    await page.getByPlaceholder('free-text substring').fill('declined');
    await button('Apply').click();
    await expect.poll(() => state.jobs.some(q => q.includes('=="checkout"') && q.includes('contains "declined"'))).toBe(true);
    await expect(page.getByText('Verified log result')).toBeVisible();
    expect(state.jobs.slice(filtersStart).some(q => q.includes('summarize by svc'))).toBe(false);
    await navItem('Errors').click();
    await expect(page.getByText('Verified log result')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading',{name:'Error logs'})).toBeVisible();
    await expect(page.getByText('Verified log result')).toBeVisible();
    await navItem('Overview').click();
    await expect(table).toBeVisible();
    await expect(button('Refresh')).toBeEnabled();
    expect(state.jobs.slice(sessionStart).every(q=>q.startsWith('dataset="mapped_logs"'))).toBe(true);
    const count = state.jobs.length;
    state.hidden = true;
    await button('Refresh').click();
    await expect(page.getByText(/definition is hidden/).first()).toBeVisible();
    await expect(table).toContainText('checkout');
    await expect(page.getByText(/may be stale/).first()).toBeVisible();
    state.denied = true;
    await button('Refresh').click();
    await expect(page.getByText(/Access denied/).first()).toBeVisible();
    expect(state.jobs.length).toBe(count);
    state.denied = state.hidden = false;
    state.empty = true;
    await button('Refresh').click();
    await expect(page.getByText(/No log events returned/)).toBeVisible();
    await expect(table).toHaveCount(0);
    const current = new URL(page.url());
    const before = state.jobs.length;
    await page.goto(current.pathname.replace('/mapped_logs/', '/warehouse/'));
    await expect(page.getByRole('alert')).toContainText('unavailable');
    expect(state.jobs.length).toBe(before);
    expect(state.unexpected).toEqual([]);
    if (theme === 'dark') expect(state.message).toBe('');
  });
}

test('select a known service for a filtered metric stream and chart only the linked view', async ({ page }) => {
  const state = await mappingFixture(page);
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  await page.goto('/applications');
  await button('Map telemetry').click();
  await page.getByText('Metric events',{exact:true}).click();
  await page.locator('#dataset-input').fill('input');
  await button('Inspect fields').click();
  await page.getByLabel('Limit to field').selectOption('0');
  await page.getByLabel('Equals exactly').fill('order_worker');
  await page.getByText('Assign this filter to a service', {exact:false}).click();
  await page.getByLabel('Application to search').selectOption(shop.id);
  await button('Find services').click();
  await page.getByLabel('Observed service').selectOption('orders');
  expect(state.jobs.at(-1)).toContain('dataset="shop"');
  await page.getByLabel('Output unit').fill('1');
  await page.getByLabel('Multiply values by').fill('0.01');
  await button('Preview mapping').click();
  await page.getByLabel('New Dataset View ID').fill('mapped_logs');
  expect(state.jobs.at(-1)).toContain('tostring(appname)=="order_worker"');
  expect(state.jobs.at(-1)).toContain('bag_pack("service.name","orders","host.id",tostring(host_id)');
  await button('Create private view').click();
  await expect(page.getByLabel('Destination')).toHaveValue(shop.id);
  await button('Review link').click();
  await button('Confirm link').click();
  await expect(page.getByRole('heading',{name:'cpu',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Metric details'}).getByRole('table')).toContainText('avg');
  await expect(button('Cribl Metrics')).toHaveCount(0);
  await page.getByLabel('Aggregation').selectOption('max');
  await expect.poll(()=>state.jobs.at(-1)).toContain('reading=max(metric_value)');
  expect(state.jobs.at(-1)).toContain('dataset="mapped_logs"');
  expect(state.jobs.at(-1)).toContain('metric_name=="cpu"');
  expect(state.unexpected).toEqual([]);
});

test('preserve the reviewed span projection if the operator cannot check a view ID', async ({ page }) => {
  const state = await mappingFixture(page);
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  await page.goto('/applications');
  await button('Map telemetry').click();
  await page.getByText('Spans', {exact:true}).click();
  await page.locator('#dataset-input').fill('input');
  await button('Inspect fields').click();
  await button('Preview mapping').click();
  await page.getByLabel('New Dataset View ID').fill('mapped_logs');
  state.denied = true;
  await button('Create private view').click();
  await expect(page.getByText(/Access denied/)).toBeVisible();
  await expect(page.getByRole('table', { name:'Mapped service samples' })).toContainText('call');
  expect(state.requests).toEqual([]);
  expect(state.jobs.at(-1)).toContain('trace_id=tolower');
  await button('Edit mapping').click();
  await expect(page.getByRole('combobox', {name:'Trace ID', exact:true})).toHaveValue('9');
});

for (const theme of ['light','dark'] as const) test('combine mapped signals into one scoped service in '+theme, async ({page}) => {
  const {createHash} = await import('node:crypto');
  const {jobs, writes, unexpected} = await setup(page,existing());
  const queries:Record<string,string> = { app_logs:'log "host.id"', app_metrics:'gauge', app_spans:'trace' };
  const links = ['logs','metrics','spans'].map(type=>({view:'app_'+type,type,
    digest:createHash('sha256').update(queries['app_'+type]).digest('hex')}));
  const point={first_seen:1789999100,last_seen:1790000000,samples:180,window_id:1};
  let denied=false;
  const metrics:string[]=[];
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url());
    const path=url.pathname;
    if(path.endsWith('/applications/'+shop.id+'/signals'))return route.fulfill({json:{
      version:1,applicationId:shop.id,dataset:shop.dataset,links}});
    if(path.includes('/dataset/views/')){
      const id=path.split('/').at(-1)!;
      if(denied && id==='app_spans')return route.fulfill({status:403});
      return route.fulfill({json:{items:[{id,query:queries[id]}]}});
    }
    if(path.endsWith('/search/query')){
      const query=url.searchParams.get('query')!;
      metrics.push(query);
      const cpu=query.includes('cpu');
      return route.fulfill({body:JSON.stringify({_kind:'sample',_time:1789999700,_value:cpu?0.83:0.34,
        host_id:'worker-42',host_name:'node-a',state:cpu?'idle':'used'})+'\n'});
    }
    if(!path.endsWith('/results'))return route.fallback();
    const q=jobs[Number(path.split('/').at(-2))-1];
    const logs=q.includes('app_logs'), spans=q.includes('app_spans');
    const rows=q.includes('summarize samples=count() by metric_name') ? [{metric_name:'cpu',metric_unit:'%',metric_kind:'gauge',samples:9}]
      : q.includes('summarize by svc') ? [{svc:'checkout'}]
      : q.includes('by bucket=bin') ? [{bucket:point.last_seen,reading:33}]
      : q.includes('=="worker"') && (spans||logs) ? [] : q.includes('by machine, label') ? [{...point,machine:'worker-42',label:'node-a'}]
      : q.includes('window_id') ? logs ? [
        {...point,errors:7,warnings:8,durations:120,rates:120,p95:380,reported:12},
        {...point,window_id:0,errors:1,warnings:3,durations:88,rates:99,p95:102,reported:8}]
      : spans ? [{...point,inbound:true,errors:2,p95:211}] :
        [{...point,metric_kind:'gauge',metric_name:'cpu',metric_unit:'%',low:22,high:48}]
      : logs ? [{svc:'checkout',events:180,errors:7,warnings:8,last_seen:point.last_seen}]
      : [{svc:'checkout',...point,errors:2},...(!spans?[{svc:'worker',...point}]:[])];
    return route.fulfill({body:[{isFinished:true},...rows].map(r=>JSON.stringify(r)).join('\n')+'\n'});
  });
  await page.emulateMedia({colorScheme:theme});
  await page.goto(link(shop.id)+'/signals');
  if(theme==='dark')await page.evaluate(()=>document.body.classList.add('dark'));
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const table=page.getByRole('table',{name:'Mapped services'});
  await expect(table.getByRole('row')).toHaveCount(3);
  for(const name of ['Services','Metrics','Logs','Traces'])await expect(button(name)).toBeVisible();
  await table.getByRole('link',{name:'worker',exact:true}).click();
  await expect(page.getByText('Request health unknown',{exact:true})).toBeVisible();
  await expect(page.getByText('Metric events · observed',{exact:true})).toBeVisible();
  await expect(page.getByText('Logs · no evidence',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'All services'}).click();
  await expect(table.getByRole('row')).toHaveCount(3);
  expect(jobs).toHaveLength(9);
  await table.getByRole('link',{name:'checkout',exact:true}).press('Enter');
  await expect(page.getByText('Errors on server spans',{exact:true})).toBeVisible();
  await expect(page.getByText('380 ms',{exact:true})).toBeVisible();
  await expect(page.getByText('12/s',{exact:true})).toBeVisible();
  await expect(page.getByText(/cpu · gauge · 22 – 48/)).toBeVisible();
  await expect(page.getByText('211 ms',{exact:true})).toBeVisible();
  expect(metrics).toHaveLength(0);
  await button('Check host metrics').click();
  await expect(page.getByText('CPU busy 17% · Memory used 34%')).toBeVisible();
  expect(metrics).toHaveLength(2);
  expect(metrics.every(q=>q.includes('host_id="worker-42"'))).toBe(true);
  if(process.env.APM_GUIDE_SHOTS)await page.screenshot({path:process.env.APM_GUIDE_SHOTS+'/unified-'+theme+'.png',fullPage:true});
  await page.getByRole('link',{name:'Chart metrics'}).click();
  await expect(page.getByRole('combobox',{name:'Service',exact:true})).toHaveValue('checkout');
  await expect(page.getByRole('link',{name:'View service'})).toHaveAttribute('href',/signals\/app_metrics\/services\?.*checkout/);
  await page.goBack();
  await page.getByRole('link',{name:'Inspect trace'}).click();
  await expect(page.getByText(/Sampling spans from checkout/)).toBeVisible();
  denied=true;
  await page.goBack();
  await expect(page.getByText(/app_spans unavailable/)).toBeVisible();
  await expect(page.getByText(/request impact unknown/)).toBeVisible();
  await expect(page.getByText('380 ms',{exact:true})).toBeVisible();
  await button('Add telemetry').click();
  await expect(page.getByText(/Adding telemetry to Storefront for checkout/)).toBeVisible();
  expect(jobs.every(q=>q.startsWith('dataset="app_'))).toBe(true);
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('connect a second shape with a different alias from a mapped service without replacing its existing view', async ({page})=>{
  const {createHash}=await import('node:crypto');
  const state=await mappingFixture(page);
  const key='kvstore/applications/'+orders.id+'/signals';
  const query='reviewed logs';
  const old={view:orders.dataset,type:'logs',digest:createHash('sha256').update(query).digest('hex')};
  state.saved.set(key,{version:1,applicationId:orders.id,dataset:orders.dataset,links:[old]});
  await page.route('**/api/v1/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path.endsWith('/dataset/views/'+orders.dataset))return route.fulfill({json:{items:[{id:orders.dataset,query}]}});
    if(path.endsWith('/results')){
      const q=state.jobs[Number(path.split('/').at(-2))-1];
      if(q.includes('window_id')){
        const common={first_seen:1789999100,last_seen:1790000000,samples:5,window_id:1};
        const rows=q.includes('by machine, label') ? [] : q.includes('orders_filtered') ?
          [{...common,rates:0,durations:0,warnings:1,errors:0}] :
          [{...common,metric_name:'load',metric_unit:'1',metric_kind:'gauge',low:0.3,high:0.5}];
        return route.fulfill({body:[{isFinished:true},...rows].map(r=>JSON.stringify(r)).join('\n')+'\n'});
      }
    }
    return route.fallback();
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto(link(orders.id)+'/signals/orders_filtered/services?service=checkout');
  await expect(page.getByText('Logs · observed')).toBeVisible();
  await button('Add telemetry').click();
  await page.getByText('Metric events',{exact:true}).click();
  await page.locator('#dataset-input').fill('input');
  await button('Inspect fields').click();
  await page.getByLabel('Limit to field').selectOption('0');
  await page.getByLabel('Equals exactly').fill('worker-alias');
  await button('Assign to checkout').click();
  await page.getByLabel('Output unit').fill('1');
  await button('Preview mapping').click();
  await page.getByLabel('New Dataset View ID').fill('mapped_logs');
  expect(state.jobs.at(-1)).toContain('bag_pack("service.name","checkout"');
  await button('Create private view').click();
  await expect(page.getByLabel('Destination')).toHaveValue(orders.id);
  await button('Review link').click();
  await button('Confirm link').click();
  await expect(page.getByText('Metric events · observed')).toBeVisible();
  await expect(page.getByText('Logs · observed')).toBeVisible();
  await expect(page.getByText('Spans · unlinked')).toBeVisible();
  await expect(page.getByRole('heading',{name:'checkout'})).toBeVisible();
  expect(state.saved.get(key)).toMatchObject({links:[old,{type:'metrics',view:'mapped_logs'}]});
  expect(state.requests).toEqual(['POST m/default_search/search/dataset/views','PUT '+key]);
  expect(state.writes).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) test('edit an existing private mapping, restore and unlink in '+theme, async ({page})=>{
  const state=await mappingFixture(page);
  await page.emulateMedia({colorScheme:theme});
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto('/applications');
  if(theme==='dark') await page.evaluate(()=>document.body.classList.add('dark'));
  await btn('Storefront').click();
  await page.getByRole('link',{name:'Data sources',exact:true}).click();
  await btn('Add source').click();
  await page.locator('#dataset-input').fill('input');
  await btn('Inspect fields').click();
  await page.getByLabel('Limit to field').selectOption('0');
  await page.getByLabel('Equals exactly').fill('private-filter');
  await page.getByLabel('Assign one service').fill('checkout');
  await btn('Preview mapping').click();
  await page.getByLabel('New Dataset View ID').fill('mapped_logs');
  await btn('Create private view').click();
  await btn('Review link').click();
  await btn('Confirm link').click();
  await expect(page.getByText('Saved mapped_logs for Storefront.')).toBeVisible();
  await page.setViewportSize({width:1280,height:940});
  await page.reload();
  if (theme==='dark') await page.evaluate(()=>document.body.classList.add('dark'));
  await expect(page.locator('body')).toHaveClass(theme==='dark'?/\bdark\b/:/^(?!.*\bdark\b)/);
  await btn('Manage mapped_logs').press('Enter');
  await expect(page.getByText('private-filter',{exact:true})).toBeVisible();
  const checks = state.jobs.length;
  await btn('Test mapping').click();
  await expect(page.getByText(/last five minutes matched/)).toBeVisible();
  expect(state.jobs.slice(checks).map(q=>q.split(' |')[0])).toEqual(['dataset="mapped_logs"','dataset="mapped_logs"']);
  await expect(page.getByText('checkout',{exact:true})).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({path:process.env.APM_GUIDE_SHOTS + '/sources-'+theme+'.png',fullPage:true});
  await page.getByText('Generated KQL').click();
  await expect(page.locator('pre')).toContainText('dataset="input"');
  await btn('Edit mapping').click();
  await expect(page.locator('#dataset-input')).toHaveValue('input');
  await btn('Inspect fields').click();
  await expect(page.getByLabel('Equals exactly')).toHaveValue('private-filter');
  await expect(page.getByLabel('Rate unit')).toHaveValue('min');
  await page.getByLabel('Rate unit').selectOption('s');
  await btn('Preview mapping').click();
  await page.getByLabel('New Dataset View ID').fill('mapped_logs_v2');
  await btn('Create private view').click();
  await expect(page.getByLabel('Destination')).toBeDisabled();
  await btn('Review link').click();
  await btn('Confirm replacement').click();
  await btn('Manage mapped_logs_v2').click();
  await expect(page.getByText('Rate (per s)')).toBeVisible();
  await page.getByRole('combobox',{name:'Revision',exact:true}).selectOption('0');
  await btn('Restore revision').click();
  await btn('Confirm restore').click();
  await expect(page.getByText('Restored mapped_logs for Storefront.')).toBeVisible();
  await btn('Manage mapped_logs').click();
  await btn('Unlink source').click();
  await btn('Cancel').click();
  await btn('Unlink source').click();
  await btn('Confirm unlink').click();
  await expect(page.getByText('Unlinked mapped_logs for Storefront.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link',{name:'Explore services'})).toHaveCount(0);
  state.hidden=true;
  await btn('Manage mapped_logs_v2').click();
  await expect(page.getByRole('alert')).toContainText('hidden');
  await expect(btn('Edit mapping')).toHaveCount(0);
  await btn('Restore revision').click();
  await btn('Confirm restore').click();
  await expect(page.getByRole('alert')).toContainText('hidden');
  expect(JSON.stringify([...state.saved.values()])).not.toMatch(/private-filter|checkout|input/);
  expect(state.requests.filter(r=>r.startsWith('PUT'))).toHaveLength(4);
  expect(state.requests.filter(r=>r.startsWith('POST'))).toHaveLength(2);
  expect(state.writes).toEqual([]);
});

test('the regular request catalog, overview and map use only the chosen span view', async ({page})=>{
  const {createHash}=await import('node:crypto');
  const {jobs,writes}=await setup(page,existing());
  const path=link(orders.id)+'/signals/'+orders.dataset;
  const query='span projection';
  const digest=createHash('sha256').update(query).digest('hex');
  const calls:string[]=[];
  let drift=false;
  await page.route('**/api/v1/**',async route=>{
    const p=new URL(route.request().url()).pathname;
    if(p.endsWith('/signals'))return route.fulfill({json:{version:1,applicationId:orders.id,dataset:orders.dataset,
      links:[{type:'spans',view:orders.dataset,digest}]}});
    if(p.includes('/dataset/views/'))return route.fulfill({json:{items:[{id:orders.dataset,query:drift?'changed':query}]}});
    if(p.endsWith('/search/query')||p.includes('/agents/'))calls.push(p);
    if(!p.endsWith('/results'))return route.fallback();
    const q=jobs[Number(p.split('/').at(-2))-1];
    const row={svc:'payments',requests:208,errors:9,p50_us:140,p95_us:60000,p99_us:90000,last_seen:1790000000};
    const rows=q.includes('join kind=inner')?[{parent:'checkout',child:'payments',callCount:200,errorCount:9,p95DurUs:60000}]:
      q.includes('bucket=bin')?[{...row,bucket:1789999800}]:[{...row,window_id:1},{...row,requests:202,errors:0,window_id:0}];
    return route.fulfill({body:[{isFinished:true},...rows].map(r=>JSON.stringify(r)).join('\n')+'\n'});
  });
  await page.goto(path+'/health?range=-1h');
  const table=page.getByRole('table',{name:'Service health'});
  await expect(page.getByRole('status').filter({hasText:'Mapped server spans'})).toBeVisible();
  await expect(table.getByRole('link',{name:'payments'})).toHaveAttribute('href',/orders_filtered\/services\?service=payments&range=-1h/);
  await expect(table).toContainText('60');
  await expect(page.getByRole('button',{name:'Investigate'})).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button',{name:'Overview'}).click();
  await expect(page.getByText('Request Rate',{exact:true})).toBeVisible();
  await expect(page.getByText('Recent alert history')).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button',{name:'Service Map'}).click();
  await page.getByRole('tab',{name:'Graph',exact:true}).click();
  await expect(page.getByRole('tabpanel')).toContainText('payments');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy','false');
  expect(jobs.some(q=>q.includes('join kind=inner')&&q.split('dataset="orders_filtered"').length===3)).toBe(true);
  expect(jobs.every(q=>q.includes('dataset="orders_filtered"')&&!/warehouse|vt_results/.test(q))).toBe(true);
  expect(calls).toEqual([]);
  expect(writes.filter(w=>!w.startsWith('DELETE '))).toEqual([]);
  const count=jobs.length;
  drift=true;
  await page.goto(path+'/health?range=-1h');
  await expect(page.getByText(/Service data failed to load/)).toBeVisible();
  expect(jobs).toHaveLength(count);
});
