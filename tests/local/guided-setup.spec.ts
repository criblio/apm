import { expect, test, type Page } from '@playwright/test';
import { configureProvisioning } from '../../src/api/provisioningSettings';
import { getProvisioningPlan } from '../../src/api/provisionedSearches';
import { legacySeries } from '../../src/api/provisioner';
import manifest from '../../package.json' with { type: 'json' };

const span = {
  trace_id: '1a2b3c4d'.repeat(4), span_id: '1234567812345678', name: 'POST /reserve', service_name: 'reservations',
  _time: 1790000000, start_time_unix_nano: '1790000000000000000', end_time_unix_nano: '1790000000016000000', kind: 2,
};
const child = { ...span, span_id: 'b'.repeat(16), parent_span_id: span.span_id, service_name: 'inventory',
  name: 'check stock', kind: 'SPAN_KIND_SERVER', start_time_unix_nano: '1790000000005000000', end_time_unix_nano: '1790000000010000000' };
const secondary = { id: 'app-' + '3'.repeat(32), dataset: 'orders', name: 'Orders', kind: 'dataset', monitoring: true };
const secondaryPath = '/applications/' + secondary.id + '/monitor';
const eventId = 'apm_events_a' + secondary.id.slice(4);
async function setup(page: Page, installed = false, storageReady = installed, additional = false) {
  if (additional) await page.route('**/applications/**', async route => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><base href="/">') });
  });
  const now = 1790000012000;
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
  });
  const settings = storageReady ? { dataset: 'warehouse', eventDataset: 'apm_events' } : {};
  configureProvisioning(settings);
  const plan = installed ? getProvisioningPlan().filter(s => s.id !== legacySeries) : [];
  const jobs: { query: string; earliest: string; latest: string }[] = [];
  const writes: string[] = [];
  const state = { drop: false, empty: false, denied: false, noSpans: false, history: 0, rejectFirst: false, probes: 0 };
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    const list = (items: unknown[]) => route.fulfill({ json: { items, count: items.length, totalCount: items.length, offset: 0 } });
    if (path.endsWith('/endpoints/lifecycleStatus')) return route.fulfill({ json: {
      state: 'ready', schema: 1, version: manifest.version, preview: { state: 'preview', unchanged: plan.length, missing: 30 - plan.length,
        changed: 0, obsolete: 0, review: plan.length },
    } });
    if (path.endsWith('/search/jobs')) {
      if (request.method() === 'GET') {
        state.history++;
        if (state.denied) return route.fulfill({ status: 403 });
        return list(plan.map(({ id, query }) => ({ id: id + '.run', query, status: 'completed',
          timeCreated: now - 35000, timeCompleted: now - 32000 })));
      }
      jobs.push(request.postDataJSON());
      if (state.denied) return route.fulfill({ status: 403 });
      return list([{ id: String(jobs.length), status: 'completed' }]);
    }
    if (path.endsWith('/search/query')) {
      if (new URL(request.url()).searchParams.get('searchJobSource') === 'metrics') state.probes++;
      return route.fulfill({ contentType: 'application/x-ndjson',
        body: '{"isFinished":true,"totalEventCount":1}\n{"_kind":"sample","_time":1790000000,"_value":500}\n' });
    }
    if (path.includes('/jobs/') && path.endsWith('/results')) {
      const id = path.split('/').at(-2)!;
      if (id.endsWith('.run')) {
        const rows = id.includes('metric_requests') ? [{ searchJobId: id, status: 'Exporting complete',
          totalEventsOut: 6, totalEventsDropped: state.drop ? 1 : 0, totalBytesOut: 2048 }] : [];
        return route.fulfill({ body: [{ job: { id }, isFinished: true, offset: 0, totalEventCount: rows.length,
          persistedEventCount: rows.length }, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n' });
      }
      const { query } = jobs[Number(path.split('/').at(-2)) - 1];
      if (query.includes('| export to metrics')) {
        const stats = { searchJobId: id, status: 'Exporting complete', totalEventsOut: 3, totalEventsDropped: 0, totalBytesOut: 2048 };
        return route.fulfill({ body: '{"isFinished":true,"totalEventCount":1}\n' + JSON.stringify(stats) + '\n' });
      }
      const rows = state.empty ? [] : state.noSpans ? (query.includes('project _time | limit 1') ? [{ _time: span._time }] : [])
        : query.includes('severity_text') ? []
        : query.includes('trace_id ==') || query.includes('trace_id in') ? [span, child]
        : [{ ...span, name: 'GET /metrics', span_id: 'c'.repeat(16) }, span, child];
      return route.fulfill({ body: [JSON.stringify({ isFinished: true }), ...rows.map(r => JSON.stringify(r))].join('\n') + '\n' });
    }
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    if (additional) {
      if (path.endsWith('/kvstore/applications/registry')) return route.fulfill({ json: { version: 2, applications: [secondary] } });
      if (path.endsWith('/kvstore/settings/app')) return route.fulfill({ json: { dataset: 'warehouse', eventDataset: 'apm_events' } });
      if (path.endsWith('/kvstore/applications/' + secondary.id + '/settings')) {
        if (request.method() === 'PUT') Object.assign(settings, request.postDataJSON());
        return route.fulfill({ json: settings });
      }
      if (path.endsWith('/datasets/' + eventId)) return list([{ id: eventId, engine: 'test', type: 'cribl_search',
        provider: 'local', retentionPeriod: 30, description: 'Cribl APM - alert, incident and deployment history' }]);
    }
    if (path.endsWith('/kvstore/applications/registry')) return route.fulfill({ status: 404, json: { message: 'Key not found' } });
    if (path.endsWith('/kvstore/settings/app')) {
      if (request.method() === 'PUT') Object.assign(settings, request.postDataJSON());
      return route.fulfill({ json: settings });
    }
    if (path.endsWith('/search/saved')) {
      if (request.method() === 'POST') {
        if (state.rejectFirst && !plan.length) {
          state.rejectFirst = false;
          return route.fulfill({ status: 403 });
        }
        plan.push(request.postDataJSON());
        return list([plan.at(-1)]);
      }
      return list(plan);
    }
    if (path.includes('/search/saved/')) return route.fulfill({ status: 404, json: { status: 'error', message: 'Item not found' } });
    if (path.endsWith('/search/datasets')) {
      if (state.denied) return route.fulfill({ status: 403 });
      return list([{ id: 'warehouse' }, { id: 'metrics', managedBy: 'lhe_metrics' }, { id: 'apm_events' }]);
    }
    if (path.endsWith('/datasets/metrics')) return list([{ id: 'metrics', provider: 'local', type: 'cribl_search', engine: 'test', managedBy: 'lhe_metrics' }]);
    if (path.endsWith('/datasets/apm_events')) return list([{ id: 'apm_events', engine: 'test', type: 'cribl_search', provider: 'local',
      retentionPeriod: 30, description: 'Cribl APM - alert, incident and deployment history' }]);
    if (path.includes('/datasets/')) return list([{ id: path.split('/').at(-1), type: 'cribl_lake' }]);
    return list([]);
  });
  await page.goto(additional ? secondaryPath + '/setup' : installed ? '/configuration' : '/setup');
  if (storageReady) await expect(page.getByRole('heading', { name: 'Review the workload' }).locator('..')).toContainText('6,486');
  else await expect(page.getByRole('button', { name: 'Continue to event storage' })).toBeVisible();
  return { state, jobs, writes, plan, settings };
}

for (const theme of ['light', 'dark'] as const) {
  test('reconnect a previous installation without recreating searches in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { settings, writes, plan } = await setup(page, true);
    const original = JSON.stringify(plan);
    delete settings.dataset;
    delete settings.eventDataset;
    Object.assign(settings, { custom: 'preserve' });
    await page.goto('/');
    const card = page.getByRole('region', { name: 'Reconnect existing APM history' });
    await expect(card).toContainText('APM expects events in otel');
    await expect(card).toContainText('apm_events');
    await expect(card).toContainText('warehouse');
    await expect(page.locator('#provisioning, #event-storage')).toHaveCount(0);
    await card.getByText('Installed searches and datasets').press('Enter');
    await expect(card.getByText('criblapm__home_alerts')).toBeVisible();
    await card.getByRole('button', { name: 'Review recovery' }).press('Enter');
    await expect(card.getByRole('status')).toContainText('settings/app');
    await card.getByRole('button', { name: 'Cancel' }).press('Enter');
    expect(writes).toEqual([]);
    await card.getByRole('button', { name: 'Review recovery' }).click();
    await card.getByRole('button', { name: 'Confirm and reconnect' }).press('Enter');
    await expect(page.locator('#dataset-input')).toHaveValue('warehouse');
    await expect(page.locator('#event-storage')).toContainText('Verified apm_events');
    await expect(page.locator('#provisioning').getByRole('button', { name: 'Preview plan' })).toBeEnabled();
    await page.reload();
    await expect(page.locator('#event-storage')).toContainText('Verified apm_events');
    expect(settings).toEqual({ dataset: 'warehouse', eventDataset: 'apm_events', custom: 'preserve' });
    expect(writes).toEqual(['PUT /api/v1/kvstore/settings/app']);
    expect(JSON.stringify(plan)).toBe(original);
  });

  test('sample a draft source and inspect its trace before any setup writes in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { state, jobs, writes } = await setup(page);
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const input = page.getByLabel('Dataset name', { exact: true });
    const card = page.locator('#dataset');
    const check = card.getByRole('button', { name: 'Check last 15 minutes' });
    await input.fill('bad|query');
    await expect(check).toBeDisabled();
    await input.fill('warehouse');
    expect(jobs).toEqual([]);
    expect(state.history).toBe(0);
    await card.getByText('Try an example without connecting data').press('Enter');
    const example = card.getByRole('region', { name: 'Synthetic example' });
    await expect(example.getByRole('button')).toHaveCount(2);
    await example.getByRole('button').last().press('Enter');
    await expect(example.getByRole('button').last()).toHaveAttribute('aria-pressed', 'true');
    await card.getByText('Try an example without connecting data').press('Enter');
    expect(jobs).toEqual([]);
    expect(writes).toEqual([]);
    await check.press('Enter');
    await expect(card).toContainText('Sample from reservations');
    expect(jobs[0].query).toMatch(/^dataset="warehouse"/);
    expect(Number(jobs[0].latest) - Number(jobs[0].earliest)).toBe(900);
    await expect(card.getByRole('link', { name: 'Open trace' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Preview trace' }).press('Enter');
    const tree = card.getByRole('region', { name: 'Sample trace' });
    await expect(tree.getByRole('button')).toHaveCount(2);
    await tree.getByRole('button').last().press('Enter');
    await expect(card).toContainText('inventory · check stock · 5.00 ms');
    expect(jobs[1]).toMatchObject({ earliest: '1789999910', latest: '1790000090' });
    expect(jobs[1].query).toContain('dataset="warehouse"');
    expect(jobs[1].query).toContain(span.span_id);
    if (process.env.APM_GUIDE_SHOTS) await card.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/trace-' + theme + '.png' });
    state.denied = true;
    await check.press('Enter');
    await expect(card.getByRole('alert')).toContainText('Access denied');
    await expect(tree).toBeVisible();
    await input.fill('archive');
    await expect(tree).toHaveCount(0);
    await expect(card).not.toContainText(span.trace_id);
    state.denied = false;
    state.empty = true;
    await card.getByRole('button', { name: 'Check last hour' }).press('Enter');
    await expect(card).toContainText('No events returned');
    state.empty = false;
    state.noSpans = true;
    await check.press('Enter');
    await expect(card).toContainText('Events arrived without span timestamps');
    expect(writes).toEqual([]);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('verify installed jobs, keep stale results on denial, then open a time-pinned trace', async ({ page }) => {
  const { state, jobs, writes } = await setup(page, true);
  const runs = page.getByRole('button', { name: 'Check recent runs' });
  await runs.press('Enter');
  await expect(page.getByText('15 of 15 scheduled runs verified at last check.')).toBeVisible();
  state.denied = true;
  await runs.press('Enter');
  await expect(page.getByText(/Previous results are stale/)).toBeVisible();
  expect(state.history).toBe(2);
  state.denied = false;
  await page.getByRole('button', { name: 'Check last 15 minutes' }).press('Enter');
  const open = page.getByRole('link', { name: 'Open trace' });
  await expect(open).toHaveAttribute('href', '/trace/' + span.trace_id + '?at=1790000000');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.getByRole('button', { name: 'Copy trace link' }).press('Enter');
  await expect(page.getByLabel('Trace link to copy')).toHaveValue(page.url().split('/configuration')[0] + '/trace/' + span.trace_id + '?at=1790000000');
  await open.press('Enter');
  await expect(page.getByText(/Three-minute sample centered on/)).toBeVisible();
  for (const job of jobs.filter(j => j.query.includes(span.trace_id))) {
    expect(job).toMatchObject({ earliest: '1789999910', latest: '1790000090' });
  }
  expect(jobs.filter(j => j.query.includes(span.trace_id))).toHaveLength(2);
  expect(writes).toEqual([]);
  expect(await page.pageErrors()).toEqual([]);
});

test('verify data independently of job completion and preserve evidence after a dropped export', async ({ page }) => {
  const { state, jobs, writes } = await setup(page, true);
  const check = page.getByRole('button', { name: 'Check recent runs' });
  await check.click();
  await expect(page.getByText('Request metrics · Verified')).toBeVisible();
  await expect(page.getByText('Alert history · Needs review')).toBeVisible();
  await expect(page.getByText('Incident membership · Verified')).toBeVisible();
  await expect(page.getByText(/Confirmed empty incident snapshot/)).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await check.locator('..').screenshot({ path: process.env.APM_GUIDE_SHOTS + '/data.png' });
  state.drop = true;
  await check.click();
  await expect(page.getByText('Request metrics · Needs review')).toBeVisible();
  await expect(page.getByText(/Last verified .*6 samples/)).toBeVisible();
  expect(jobs).toEqual([]);
  expect(writes).toEqual([]);
});

test('schedule choices are confirmed separately and survive reload without creating searches', async ({ page }) => {
  const { writes } = await setup(page, false, true);
  const card = page.locator('#workload-heading').locator('..');
  await card.getByText('Optional schedules', { exact: true }).press('Enter');
  await card.getByLabel('Messaging dependencies').press('Space');
  await expect(card).toContainText('criblapm__metric_messaging');
  expect(writes).toEqual([]);
  await card.getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(writes).toEqual([]);
  for (const [name, count] of [['Messaging dependencies', '5,622'], ['Alert comparison diagnostics', '5,334']]) {
    const choice = card.getByLabel(name);
    if (!await choice.isVisible()) await card.getByText('Optional schedules', { exact: true }).press('Enter');
    await choice.press('Space');
    await card.getByRole('button', { name: 'Save schedule choice' }).press('Enter');
    await expect(card).toContainText(count);
  }
  expect(writes).toEqual(['PUT /api/v1/kvstore/settings/app', 'PUT /api/v1/kvstore/settings/app']);
  await page.reload();
  await expect(card).toContainText('5,334');
  await card.getByText('Review access and workspace changes').press('Enter');
  await card.getByRole('button', { name: 'Review owners and bindings' }).click();
  await expect(card).toContainText('No visible APM notification bindings');
  await expect(card).not.toContainText('criblapm__metric_messaging');
  expect(writes).toHaveLength(2);
});

test('setup retries immediately, preserves the draft and never infers a new install from a failed list', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
  });
  const writes: string[] = [];
  let lists = 0;
  let checks = 0;
  let resolveStalled!: () => void;
  const stalled = new Promise<void>(resolve => { resolveStalled = resolve; });
  await page.route('**/api/v1/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/endpoints/lifecycleStatus')) {
      expect(route.request().method()).toBe('POST');
      checks++;
      return route.fulfill({ json: { state: 'ready', version: manifest.version, schema: 1,
        preview: { state: 'preview', missing: 30, unchanged: 0, changed: 0, obsolete: 0, review: 0 } } });
    }
    if (route.request().method() !== 'GET') writes.push(pathname);
    if (pathname.endsWith('/search/saved')) {
      const n = ++lists;
      if (n === 1) return route.fulfill({ status: 403, body: 'private information' });
      if (n === 2) return route.fulfill({ json: { items: [], count: 0, totalCount: 1, offset: 0 } });
      if (n === 3) {
        await stalled;
        return route.fulfill({ status: 403 });
      }
      return route.fulfill({ json: { items: [], count: 0, totalCount: 0, offset: 0 } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/configuration');
  const source = page.locator('#dataset');
  const retry = source.getByRole('button', { name: 'Retry setup check' });
  const next = source.getByRole('button', { name: 'Open setup guide' });
  await expect(source.getByRole('alert')).toContainText('Saved search access denied');
  await expect(source).not.toContainText('private information');
  await source.getByLabel('Dataset name').fill('orders');
  await expect(source.getByRole('button', { name: 'Check last hour' })).toBeEnabled();
  await expect(next).toHaveCount(0);
  await retry.press('Enter');
  await expect(source.getByRole('alert')).toContainText('incomplete');
  await expect(next).toHaveCount(0);
  await retry.press('Enter');
  await expect.poll(() => lists).toBe(3);
  await expect(source).toContainText('Checking saved searches now');
  await page.clock.fastForward(10_001);
  await expect(source.getByRole('alert')).toContainText('too long');
  await expect(page.locator('#provisioning, #event-storage')).toHaveCount(0);
  await retry.press('Enter');
  await expect(next).toBeEnabled();
  resolveStalled();
  await expect.poll(() => checks).toBe(4);
  await expect(source.getByLabel('Dataset name')).toHaveValue('orders');
  await expect(next).toBeEnabled();
  expect(lists).toBe(4);
  await next.press('Enter');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(source.getByLabel('Dataset name')).toHaveValue('orders');
  expect(writes).toEqual([]);
  expect(await page.pageErrors()).toEqual([]);
});

test('recovery stops on changed writers, settings and denied storage access', async ({ page }) => {
  const { settings, plan, writes } = await setup(page, true);
  settings.eventDataset = 'other_history';
  await page.reload();
  const card = page.getByRole('region', { name: 'Reconnect existing APM history' });
  const review = card.getByRole('button', { name: 'Review recovery' });
  const confirm = card.getByRole('button', { name: 'Confirm and reconnect' });
  const retry = card.getByRole('button', { name: 'Retry setup check' });
  await review.click();
  const deploy = plan.find(row => row.id === 'criblapm__deploy_events')!;
  const original = deploy.query;
  deploy.query = original.replaceAll('apm_events', 'split_output');
  await confirm.click();
  await expect(card.getByRole('alert')).toContainText('searches changed');
  await retry.click();
  await expect(card).toContainText('split_output');
  await expect(review).toHaveCount(0);
  deploy.query = original;
  await retry.click();
  await review.click();
  await page.route('**/search/datasets/apm_events', route => route.fulfill({ status: 403 }));
  await confirm.click();
  await expect(card.getByRole('alert')).toContainText('Could not read apm_events');
  await page.unroute('**/search/datasets/apm_events');
  await retry.click();
  await review.click();
  settings.dataset = 'changed_elsewhere';
  await confirm.click();
  await expect(card.getByRole('alert')).toContainText('Dataset settings changed');
  expect(writes).toEqual([]);
});

test('an unconfirmed settings write is never replayed during recovery', async ({ page }) => {
  const { settings } = await setup(page, true);
  delete settings.eventDataset;
  let puts = 0;
  await page.route('**/kvstore/settings/app', route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    puts++;
    return route.fulfill({ json: {} });
  });
  await page.reload();
  const card = page.getByRole('region', { name: 'Reconnect existing APM history' });
  await card.getByRole('button', { name: 'Review recovery' }).click();
  await card.getByRole('button', { name: 'Confirm and reconnect' }).click();
  await expect(card.getByRole('alert')).toContainText('Could not confirm the update');
  await expect(page.locator('#provisioning')).toHaveCount(0);
  await card.getByRole('button', { name: 'Retry setup check' }).click();
  await expect(card.getByRole('button', { name: 'Review recovery' })).toBeEnabled();
  expect(puts).toBe(1);
});

test('a fresh install opens setup once without running dashboard searches or taking over deep links', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
  });
  const writes: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== 'GET' && !pathname.endsWith('/endpoints/lifecycleStatus')) writes.push(pathname);
    if (pathname.endsWith('/kvstore/settings/app')) return route.fulfill({ json: {} });
    return route.fulfill({ json: { items: [], count: 0, totalCount: 0, offset: 0 } });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Cribl APM' })).toBeVisible();
  await expect(page).toHaveURL(/\/setup$/);
  expect(writes).toEqual([]);
  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(sections).toHaveCount(0);
  await page.getByRole('button', { name: 'Exit to Configuration' }).press('Enter');
  await expect(page).toHaveURL(/\/configuration$/);
  await expect(sections).toBeVisible();
  await expect(page.locator('#setup-status')).toBeVisible();
  await page.getByRole('button', { name: 'Open setup guide' }).press('Enter');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(sections).toHaveCount(0);
  await page.getByText('Overview', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Open setup guide' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/traces');
  await expect(page.getByRole('link', { name: 'Open setup guide' })).toBeVisible();
  await expect(page).toHaveURL(/\/traces$/);
});

test('a new operator can discover a Lake source, preview a request and verify the install before the first tick', async ({ page }) => {
  const { state, jobs, writes, plan } = await setup(page);
  const source = page.locator('#dataset');
  await source.getByText('Connect an OpenTelemetry agent or Collector').press('Enter');
  await expect(source.getByText('Example Collector configuration')).toBeVisible();
  await expect(source.getByRole('link', { name: /Collector quickstart/ })).toHaveAttribute('href', /connect-opentelemetry.md$/);
  const browse = source.getByRole('button', { name: 'Browse datasets' });
  state.denied = true;
  await browse.press('Enter');
  await expect(source).toContainText('Enter a dataset ID');
  await expect(source.getByLabel('Dataset name')).toBeEnabled();
  state.denied = false;
  await browse.press('Enter');
  const choices = source.getByRole('group', { name: 'Available datasets' });
  await expect(choices.getByRole('button')).toHaveCount(1);
  await choices.getByRole('button', { name: 'warehouse' }).press('Enter');
  await source.getByRole('button', { name: 'Check last 15 minutes' }).press('Enter');
  await source.getByRole('button', { name: 'Preview trace' }).press('Enter');
  await expect(source.getByRole('region', { name: 'Sample trace' })).toBeVisible();
  expect(writes).toEqual([]);
  await source.getByRole('button', { name: 'Continue to event storage' }).press('Enter');
  await page.getByRole('button', { name: 'Set up event storage' }).press('Enter');
  await page.getByRole('button', { name: 'Use existing dataset' }).press('Enter');
  await expect(page.locator('#workload-heading')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Unprovision all' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Preview plan' }).press('Enter');
  await page.locator('#provisioning').getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(writes).toEqual(['PUT /api/v1/kvstore/settings/app']);
  await page.getByRole('button', { name: 'Preview plan' }).press('Enter');
  await page.getByRole('button', { name: 'Create 30 searches' }).press('Enter');
  await expect(page.locator('#metrics-heading')).toBeFocused();
  await expect(page.locator('#metrics-backfill')).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/setup-metrics.png' });
  await page.getByRole('button', { name: 'Skip for now' }).press('Enter');
  expect(state.probes).toBe(0);
  await expect(page.getByRole('heading', { name: 'Setup complete' })).toBeFocused();
  await expect(page.getByText(/Backfill skipped/)).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/complete.png' });
  expect(new Set(plan.map(p => p.id)).size).toBe(30);
  expect(writes.slice(1)).toEqual(Array(30).fill('POST /api/v1/m/default_search/search/saved'));
  expect(jobs.slice(2).every(job => job.query.startsWith('print x=1 | lookup'))).toBe(true);
  expect(state.history).toBe(0);
  await expect(page.getByRole('link', { name: 'Find traces' })).toHaveAttribute('href', '/traces');
  await expect(page.locator('#metrics-backfill')).toBeHidden();
  await expect(page.locator('#dataset')).toBeHidden();
  await expect(page.locator('#event-storage')).toBeHidden();
  await expect(page.locator('#dataset-acceleration')).toHaveCount(0);
  expect(await page.pageErrors()).toEqual([]);
});

test('backfill needs confirmation and fills only the missing history before the first sample', async ({ page }) => {
  const { writes, jobs } = await setup(page, true);
  const probes: string[] = [];
  let resume!: () => void;
  const pause = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/search/query?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('searchJobSource')).toBe('metrics');
    expect(params.get('datasetId')).toBe('metrics');
    probes.push(params.get('query')!);
    if (probes.length === 1) await pause;
    // Only the requests family needs an export, covering its first 10 minutes.
    const sample = { _kind: 'sample', _time: 1789913580 + (probes.length === 1 ? 600 : 0), _value: 1 };
    await route.fulfill({ contentType: 'application/x-ndjson',
      body: '{"isFinished":true,"totalEventCount":1}\n' + JSON.stringify(sample) + '\n' });
  });
  await page.getByRole('button', { name: 'Open setup guide' }).press('Enter');
  await expect(page.locator('#metrics-heading')).toBeFocused();
  const backfill = page.getByRole('button', { name: 'Backfill last 24h' });
  await backfill.press('Enter');
  const panel = page.locator('#metrics-backfill');
  await expect(panel.getByRole('status')).toContainText('warehouse');
  await expect(panel.getByRole('status')).toContainText('can’t be undone');
  await panel.getByRole('button', { name: 'Cancel' }).press('Enter');
  await backfill.press('Enter');
  expect(probes).toEqual([]);
  expect(jobs).toEqual([]);
  await panel.getByRole('button', { name: 'Write metrics' }).click();
  await expect(panel.getByRole('status')).toContainText('Checking metric 1');
  await expect(panel.getByRole('button', { name: 'Skip for now' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Backfilling…' })).toBeDisabled();
  resume();
  await expect(panel.getByRole('status')).toContainText('Exported 3 metric samples');
  expect(probes.length).toBeGreaterThan(1);
  expect(jobs).toEqual([{ query: expect.stringContaining('dataset="warehouse"'), earliest: '1789913580', latest: '1789914180' }]);
  expect(jobs[0].query).toContain('| export to metrics');
  await page.getByRole('button', { name: 'Finish setup' }).press('Enter');
  await expect(page.locator('#finish-heading')).toBeFocused();
  expect(writes).toEqual([]);
});

for (const change of ['source', 'schedule']) {
  test('backfill refuses a changed ' + change + ' and directs the operator to Configuration', async ({ page }) => {
    const { settings, plan, jobs, writes, state } = await setup(page, true);
    await page.goto('/setup');
    await page.getByRole('button', { name: 'Backfill last 24h' }).click();
    if (change === 'source') settings.dataset = 'changed';
    else plan[0].query += ' | limit 1';
    await page.getByRole('button', { name: 'Write metrics' }).click();
    await expect(page.locator('#metrics-backfill').getByRole('alert')).toContainText('No backfill jobs started');
    await page.getByRole('button', { name: 'Review configuration' }).click();
    await expect(page).toHaveURL(/\/configuration$/);
    expect(state.probes).toBe(0);
    expect(jobs).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('a narrow guide shows optional progress and leaves missing export stats unverified', async ({ page }) => {
  const { jobs } = await setup(page, true);
  await page.setViewportSize({ width: 390, height: 840 });
  let requests = 0;
  await page.route('**/search/query?**', async route => {
    const sample = { _kind: 'sample', _time: 1789913580 + (requests++ === 0 ? 60 : 0), _value: 1 };
    await route.fulfill({ body: '{"isFinished":true,"totalEventCount":1}\n' + JSON.stringify(sample) + '\n' });
  });
  await page.route('**/search/jobs/*/results?**', route => route.fulfill({ body: '{"isFinished":true,"totalEventCount":0}\n' }));
  await page.goto('/setup');
  await expect(page.getByText('Step 4 of 4 · Metrics (optional)')).toBeVisible();
  if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/narrow.png' });
  expect(await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.getByRole('button', { name: 'Backfill last 24h' }).click();
  await page.getByRole('button', { name: 'Write metrics' }).click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByText(/unverified: no stats/)).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.locator('#finish-heading')).toBeFocused();
  expect(jobs).toHaveLength(1);
});

test('disabled metric export skips the optional step', async ({ page }) => {
  const { settings, plan, jobs, writes, state } = await setup(page, true);
  Object.assign(settings, { metricsEmit: false });
  configureProvisioning(settings);
  plan.splice(0, plan.length, ...getProvisioningPlan().filter(row => row.id !== legacySeries));
  await page.goto('/setup');
  await expect(page.locator('#finish-heading')).toBeFocused();
  await expect(page.locator('#metrics-backfill')).toHaveCount(0);
  expect(state.probes).toBe(0);
  expect(jobs).toEqual([]);
  expect(writes).toEqual([]);
});

test('first-install confirmation cannot apply a changed source', async ({ page }) => {
  const { settings, writes, jobs } = await setup(page, false, true);
  await page.getByRole('button', { name: 'Preview plan' }).click();
  settings.dataset = 'elsewhere';
  await page.getByRole('button', { name: 'Create 30 searches' }).click();
  await expect(page.locator('#provisioning')).toContainText('installation changed');
  expect(writes).toEqual([]);
  expect(jobs).toEqual([]);
});

test('a partial install shows the failed ID and never reports success or replays a write', async ({ page }) => {
  const { state, plan, writes } = await setup(page, false, true);
  state.rejectFirst = true;
  await page.getByRole('button', { name: 'Preview plan' }).click();
  await page.getByRole('button', { name: 'Create 30 searches' }).click();
  await expect(page.getByText(/Setup is incomplete/)).toContainText('criblapm__');
  await expect(page.getByRole('heading', { name: 'Setup complete' })).toHaveCount(0);
  expect(plan).toHaveLength(29);
  expect(writes).toHaveLength(30);
});

async function existingWorkspace(page: Page, existing?: Awaited<ReturnType<typeof setup>>) {
  const fixture = existing ?? await setup(page, true);
  const { plan, writes } = fixture;
  const state = { binding: false, denied: false, oldReads: 0 };
  let created: { id: string } | undefined;
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const id = path.split('/').at(-1)!;
    const list = (items: unknown[]) => route.fulfill({ json: { items, count: items.length, totalCount: items.length, offset: 0 } });
    if (path.endsWith('/notifications')) {
      return list(state.binding ? [{ id: 'bound', conf: { savedQueryId: plan[0].id } }] : []);
    }
    if (path.includes('/search/saved/')) {
      const index = plan.findIndex(row => row.id === id);
      if (index >= 0) {
        if (req.method() !== 'DELETE') return list([plan[index]]);
        writes.push('DELETE ' + id);
        if (state.denied) return route.fulfill({ status: 403 });
        plan.splice(index, 1);
        return list([]);
      }
    }
    if (path.endsWith('/search/datasets') && req.method() === 'POST') {
      created = req.postDataJSON();
      writes.push('CREATE ' + created!.id);
      return list([created]);
    }
    if (path.endsWith('/engines/test')) return list([{ id: 'test', effectiveStatus: 'ready', metricsDatasetId: 'metrics' }]);
    if (path.includes('/datasets/apm_events_r') || (path.includes('/datasets/apm_events_a') && id !== eventId)) {
      if (created?.id === id) return list([created]);
      return route.fulfill({ status: 404, json: { status: 'error', message: "Item '" + id + "' not found" } });
    }
    if (path.endsWith('/datasets/warehouse')) {
      state.oldReads++;
      return route.fulfill({ status: 403 });
    }
    return route.fallback();
  });
  return { ...fixture, state };
}

for (const mode of ['existing', 'reinstall', 'already saved', 'settings only', 'partial reinstall'] as const) {
  test('change the source and complete a fresh setup from ' + mode, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode === 'existing' ? 'dark' : 'light' });
    const { settings, plan, writes, state, jobs } = await existingWorkspace(page);
    const ids = plan.map(row => row.id);
    if (mode === 'reinstall') {
      delete settings.dataset;
      delete settings.eventDataset;
    }
    if (mode === 'already saved') settings.dataset = 'new_lake';
    if (mode === 'settings only') {
      plan.length = ids.length = 0;
      delete settings.eventDataset;
    }
    if (mode === 'partial reinstall') {
      const i = plan.findIndex(s => s.id === 'criblapm__deploy_events');
      plan.splice(i, 1);
      ids.splice(i, 1);
      delete settings.eventDataset;
    }
    Object.assign(settings, { custom: 'preserve' });
    await page.reload();
    const input = page.locator('#dataset-input');
    const review = page.getByRole('button', { name: 'Review changes' });
    const confirm = page.getByRole('button', { name: 'Start over with new_lake' });
    if (mode === 'reinstall') {
      await expect(page.locator('#dataset ~ #event-recovery')).toBeVisible();
      await expect(input).toHaveValue('warehouse');
    }
    if (mode !== 'already saved') await input.fill('new_lake');
    await expect(input).toHaveValue('new_lake');
    await expect(review).toBeVisible();
    state.oldReads = 0;
    await review.press('Enter');
    await expect(confirm).toBeEnabled();
    await expect(page.locator('#event-recovery, #event-storage, #provisioning')).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Searches to delete' }).getByRole('listitem')).toHaveCount(ids.length);
    if (process.env.APM_GUIDE_SHOTS && mode === 'reinstall') {
      await page.locator('#dataset').screenshot({ path: process.env.APM_GUIDE_SHOTS + '/change-source.png' });
    }
    await input.fill('another_source');
    await expect(confirm).toHaveCount(0);
    await input.fill('new_lake');
    await expect(confirm).toHaveCount(0);
    await review.click();
    await expect(confirm).toBeEnabled();
    expect(writes).toEqual([]);
    await confirm.press('Enter');
    await expect(page.locator('#workload-heading')).toBeFocused();
    expect(settings).toEqual({ dataset: 'new_lake', eventDataset: expect.stringMatching(/^apm_events_r[0-9a-f]{16}$/), custom: 'preserve' });
    expect(writes[0]).toBe('CREATE ' + settings.eventDataset);
    if (ids.length) expect(writes[1]).toBe('DELETE criblapm__home_alerts');
    expect(writes.slice(1, -1).sort()).toEqual(ids.map(id => 'DELETE ' + id).sort());
    expect(writes.at(-1)).toBe('PUT /api/v1/kvstore/settings/app');
    expect(plan).toEqual([]);
    await page.reload();
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.locator('#workload-heading').locator('..')).toContainText('new_lake');
    await page.getByRole('button', { name: 'Preview plan' }).click();
    await page.getByRole('button', { name: 'Create 30 searches' }).click();
    await page.getByRole('button', { name: 'Skip for now' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Setup complete' })).toBeFocused();
    const suffix = settings.eventDataset!.slice('apm_events'.length);
    expect(plan).toHaveLength(30);
    expect(JSON.stringify(plan)).not.toContain('warehouse');
    expect(plan.find(row => row.id === 'criblapm__home_alerts')?.query).toContain('to search "' + settings.eventDataset + '"');
    expect(plan.find(row => row.id === 'criblapm__metric_requests')?.query).toContain('criblapm_requests_total' + suffix);
    expect(jobs.filter(job => job.query.includes('lookup')).every(job => job.query.includes(suffix))).toBe(true);
    expect(state.oldReads).toBe(0);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('Manage applications opens settings and uses the same irreversible installed reset', async ({ page }) => {
  const { plan, settings, writes } = await existingWorkspace(page);
  await page.goto('/applications');
  // Enter the Capra grid through its roving tab stop before activating the name.
  await page.getByRole('button', { name: 'Add application' }).press('Tab');
  await expect(page.getByRole('row', { name: /Installed/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'warehouse', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Monitoring settings' })).toHaveAttribute('href', '/configuration');
  await page.locator('#dataset-input').fill('new_lake');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await expect(page.getByText('This change cannot be undone.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Searches to delete' }).getByRole('listitem')).toHaveCount(plan.length);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#dataset-input')).toHaveValue('warehouse');
  expect(writes).toEqual([]);
  await page.locator('#dataset-input').fill('new_lake');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Start over with new_lake' }).click();
  await expect(page.locator('#workload-heading')).toBeFocused();
  expect(settings.dataset).toBe('new_lake');
  expect(plan).toHaveLength(0);
  expect(settings.eventDataset).toMatch(/^apm_events_r/);
});

test('start over refuses notification bindings, allows cancellation and detects changes at confirmation', async ({ page }) => {
  const { plan, settings, writes, state } = await existingWorkspace(page);
  const input = page.locator('#dataset-input');
  const review = page.getByRole('button', { name: 'Review changes' });
  await input.fill('new_lake');
  state.binding = true;
  await review.click();
  await expect(page.locator('#dataset').getByRole('alert')).toContainText('Notifications');
  state.binding = false;
  await review.click();
  await page.locator('#dataset').getByRole('button', { name: 'Cancel' }).click();
  await expect(input).toHaveValue('warehouse');
  await input.fill('new_lake');
  await review.click();
  await expect(page.getByRole('button', { name: 'Start over with new_lake' })).toBeEnabled();
  plan[1].query += ' | limit 1';
  await page.getByRole('button', { name: 'Start over with new_lake' }).click();
  await expect(page.locator('#dataset').getByRole('alert')).toContainText('searches changed');
  expect(writes).toEqual([]);
  expect(settings.dataset).toBe('warehouse');
});

test('a denied deletion stops the reset without changing shared settings or retrying', async ({ page }) => {
  const { settings, writes, state } = await existingWorkspace(page);
  state.denied = true;
  await page.locator('#dataset-input').fill('new_lake');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Start over with new_lake' }).click();
  await expect(page.locator('#dataset').getByRole('alert')).toContainText('Could not confirm removal of criblapm__home_alerts');
  expect(writes).toHaveLength(2);
  expect(settings).toEqual({ dataset: 'warehouse', eventDataset: 'apm_events' });
});

for (const theme of ['light', 'dark'] as const) {
  test('additional monitoring isolates settings, schedules and telemetry in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { writes, plan, jobs, settings } = await setup(page, false, false, true);
    await page.evaluate(theme => window.postMessage({ type: 'CRIBL_APP_LAYOUT', theme }, location.origin), theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.style.colorScheme)).toBe(theme);
    await expect(page.locator('#dataset-input')).toHaveCount(0);
    await page.getByRole('button', { name: 'Continue to event storage' }).press('Enter');
    await page.getByRole('button', { name: 'Set up event storage' }).press('Enter');
    await expect(page.getByRole('region', { name: 'APM event storage' })).toContainText(eventId);
    expect(writes).toEqual([]);
    await page.getByRole('button', { name: 'Use existing dataset' }).press('Enter');
    await expect(page.locator('#workload-heading')).toBeFocused();
    expect(settings).toMatchObject({ dataset: 'orders', eventDataset: eventId });
    await expect(page.getByRole('heading', { name: 'Review the workload' }).locator('..')).toContainText('5,334');
    if (process.env.APM_GUIDE_SHOTS) await page.screenshot({ path: process.env.APM_GUIDE_SHOTS + '/monitor-' + theme + '.png' });
    await page.getByRole('button', { name: 'Preview plan' }).press('Enter');
    await page.getByRole('button', { name: 'Create 26 searches' }).press('Enter');
    await expect(page.locator('#metrics-heading')).toBeFocused();
    expect(plan).toHaveLength(26);
    expect(plan.every(p => p.id.startsWith('apm_' + secondary.id.slice(4) + '__'))).toBe(true);
    const queries = plan.map(p => p.query).join('\n');
    expect(queries).toContain('dataset="orders"');
    expect(queries).toContain('to search "' + eventId + '"');
    expect(queries).not.toMatch(/criblapm__|warehouse/);
    expect(jobs.every(job => job.query.includes('_a' + secondary.id.slice(4)))).toBe(true);
    expect(writes).toEqual(['PUT /api/v1/kvstore/applications/' + secondary.id + '/settings',
      ...Array(26).fill('POST /api/v1/m/default_search/search/saved')]);
    await page.goto(secondaryPath + '/configuration');
    await expect(page.getByRole('heading', { name: 'Scheduled results' })).toBeVisible();
    await expect(page.locator('#ownership, #setup-status')).toHaveCount(0);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('reset one monitored application, preserve its neighbors and expire old links', async ({ page }) => {
  const fixture = await setup(page, false, false, true);
  const { plan, writes, settings } = fixture;
  await page.getByRole('button', { name: 'Continue to event storage' }).click();
  await page.getByRole('button', { name: 'Set up event storage' }).click();
  await page.getByRole('button', { name: 'Use existing dataset' }).click();
  await page.getByRole('button', { name: 'Preview plan' }).click();
  await page.getByRole('button', { name: 'Create 26 searches' }).click();
  await expect(page.locator('#metrics-heading')).toBeFocused();
  writes.length = 0;
  const { state } = await existingWorkspace(page, fixture);
  const other = { ...secondary, id: 'app-' + '4'.repeat(32), dataset: 'shipping', name: 'Shipping' };
  let registry = { version: 2, applications: [secondary, other] };
  await page.route('**/kvstore/applications/registry', async route => {
    if (route.request().method() === 'PUT') {
      writes.push('PUT registry');
      registry = route.request().postDataJSON();
    }
    return route.fulfill({ json: registry });
  });
  await page.goto(secondaryPath + '/configuration');
  await page.locator('#dataset-input').fill('new_lake');
  const review = page.getByRole('button', { name: 'Review changes' });
  state.binding = true;
  await review.click();
  await expect(page.getByText(/Check Notifications in Search/)).toBeVisible();
  state.binding = false;
  await review.click();
  await expect(page.getByLabel('Searches to delete').getByRole('listitem')).toHaveCount(26);
  expect(writes).toEqual([]);
  const previous = plan.map(row => row.id);
  await page.getByRole('button', { name: 'Start over with new_lake' }).click();
  const next = page.getByRole('link', { name: 'Continue setup' });
  await expect(next).toBeVisible();
  const changed = registry.applications.find(row => row.dataset === 'new_lake')!;
  expect(changed.name).toBe(secondary.name);
  expect(changed.id).not.toBe(secondary.id);
  expect(registry.applications).toContainEqual(other);
  expect(settings).toEqual({ dataset: 'orders', eventDataset: eventId });
  expect(writes[0]).toBe('CREATE apm_events_a' + changed.id.slice(4));
  expect(writes.slice(1, -1).sort()).toEqual(previous.map(id => 'DELETE ' + id).sort());
  expect(writes.at(-1)).toBe('PUT registry');
  await expect(next).toHaveAttribute('href', new URL('/applications/' + changed.id + '/monitor/setup', page.url()).href);
  await page.reload();
  await expect(page.getByText(/Could not verify this application/)).toBeVisible();
});
