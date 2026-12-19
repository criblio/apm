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
async function setup(page: Page, installed = false) {
  const now = 1790000012000;
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    Object.assign(window, { CRIBL_BASE_PATH: '/', CRIBL_API_URL: location.origin + '/api/v1' });
  });
  const settings = installed ? { dataset: 'warehouse', eventDataset: 'apm_events' } : {};
  configureProvisioning(settings);
  const plan = installed ? getProvisioningPlan().filter(s => s.id !== legacySeries) : [];
  const jobs: { query: string; earliest: string; latest: string }[] = [];
  const writes: string[] = [];
  const state = { drop: false, empty: false, denied: false, noSpans: false, history: 0 };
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
    if (path.endsWith('/search/query')) return route.fulfill({ contentType: 'application/x-ndjson',
      body: '{"isFinished":true,"totalEventCount":1}\n{"_kind":"sample","_time":1790000000,"_value":500}\n' });
    if (path.includes('/jobs/') && path.endsWith('/results')) {
      const id = path.split('/').at(-2)!;
      if (id.endsWith('.run')) {
        const rows = id.includes('metric_requests') ? [{ searchJobId: id, status: 'Exporting complete',
          totalEventsOut: 6, totalEventsDropped: state.drop ? 1 : 0, totalBytesOut: 2048 }] : [];
        return route.fulfill({ body: [{ job: { id }, isFinished: true, offset: 0, totalEventCount: rows.length,
          persistedEventCount: rows.length }, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n' });
      }
      const { query } = jobs[Number(path.split('/').at(-2)) - 1];
      const rows = state.empty ? [] : state.noSpans ? (query.includes('project _time | limit 1') ? [{ _time: span._time }] : [])
        : query.includes('severity_text') ? []
        : query.includes('trace_id ==') || query.includes('trace_id in') ? [span, child]
        : [{ ...span, name: 'GET /metrics', span_id: 'c'.repeat(16) }, span, child];
      return route.fulfill({ body: [JSON.stringify({ isFinished: true }), ...rows.map(r => JSON.stringify(r))].join('\n') + '\n' });
    }
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path);
    if (path.endsWith('/kvstore/settings/app')) {
      if (request.method() === 'PUT') Object.assign(settings, request.postDataJSON());
      return route.fulfill({ json: settings });
    }
    if (path.endsWith('/search/saved')) return list(plan);
    if (path.endsWith('/datasets/metrics')) return list([{ id: 'metrics', provider: 'local', type: 'cribl_search', engine: 'test', managedBy: 'lhe_metrics' }]);
    if (path.endsWith('/datasets/apm_events')) return list([{ id: 'apm_events', engine: 'test', type: 'cribl_search', provider: 'local',
      retentionPeriod: 30, description: 'Cribl APM - alert, incident and deployment history' }]);
    if (path.includes('/datasets/')) return list([{ id: path.split('/').at(-1), type: 'cribl_lake' }]);
    return list([]);
  });
  await page.goto('/configuration');
  await expect(page.getByRole('heading', { name: 'Review the workload' }).locator('..')).toContainText('6,486');
  return { state, jobs, writes };
}

for (const theme of ['light', 'dark'] as const) {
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
  const { writes } = await setup(page);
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
