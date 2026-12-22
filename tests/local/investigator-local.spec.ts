import { serviceMetricPlan } from '../../src/api/serviceMetricPlan';
import { preparedReview, readServiceEvidence } from '../../eval/investigatorParity';
import { expect, test } from '@playwright/test';
import { investigationPrompt } from '../helpers/apmApp';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
});

test('Copilot accepts a question, displays the reply and starts fresh', async ({ page }) => {
  const prompts: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/kvstore/settings/app')) return route.fulfill({ json: { serverInvestigations: true } });
    if (path.endsWith('/ai/q/agents/local_search')) {
      prompts.push(request.postData() ?? '');
      const reply = { role: 'assistant', content: 'Checkout latency is stable.' };
      return route.fulfill({ body: JSON.stringify(reply) + '\n' });
    }
    if (path.endsWith('/search/jobs')) {
      return route.fulfill({ json: { items: [{ id: 'mock-job', status: 'completed' }] } });
    }
    if (path.endsWith('/results')) {
      return route.fulfill({ body: '{"isFinished":true,"totalEventCount":0}\n' });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/investigate?investigation=legacy');
  const welcome = page.getByText('Cribl APM Copilot', { exact: true });
  await expect(welcome).toBeVisible();
  await expect(page.getByText('Which services have elevated error rates right now?')).toBeVisible();
  const composer = investigationPrompt(page);
  const question = 'Check checkout latency';
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page.getByText('Checkout latency is stable.')).toBeVisible();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(question);
  await page.getByRole('button', { name: 'New investigation' }).click();
  await expect(welcome).toBeVisible();
  await expect(composer).toBeEditable();
});

test('a scoped Copilot review skips fleet reads and keeps historical bounds and signals', async ({ page }) => {
  const prompts: string[] = [];
  let preflight = 0;
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/ai/q/agents/local_search')) {
      prompts.push(request.postData() ?? '');
      return route.fulfill({ body: '{"role":"assistant","content":"Scoped review."}\n' });
    }
    if (path.endsWith('/search/jobs') || path.endsWith('/search/query')) {
      preflight++;
      return route.abort();
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/compare');
  await expect(page.getByPlaceholder('trace id').first()).toBeVisible();
  preflight = 0;
  await page.evaluate(() => {
    const seed = { service: 'store', earliest: '1797524700', latest: '1797525600', serviceReview: {},
      knownSignals: ['Synthetic service signal'], question: 'What is currently wrong with this service?' };
    history.pushState({ usr: { seed }, key: 'review', idx: (history.state?.idx ?? 0) + 1 }, '', '/investigate');
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  });
  await expect(page.getByText('Scoped review.')).toBeVisible();
  expect(preflight).toBe(0);
  expect(prompts).toHaveLength(1);
  const plan = serviceMetricPlan('store', '1797524700', '1797525600')!;
  const question = 'What is currently wrong with this service?';
  expect(preparedReview(prompts[0], question, plan)).toBe(true);
  expect(preparedReview(prompts[0].replaceAll(' offset 1m', ''), question, plan)).toBe(false);
  for (const token of ['Synthetic service signal', '1797524700', '1797525600', 'Service review.']) {
    expect(prompts[0]).toContain(token);
  }
});

test('Copilot keeps the waterfall and retries only a disconnected reply', async ({ page }) => {
  const traceId = '0123456789abcdef0123456789abcdef';
  const requests: string[] = [];
  const searches: Array<{ query: string; earliest: string; latest: string }> = [];
  const call = (id: string, name: string, args: object) => ({
    role: 'assistant', tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/ai/q/agents/local_search')) {
      requests.push(request.postData() ?? '');
      if (requests.length === 3) return route.abort('failed');
      const reply = requests.length === 1
        ? call('a', 'run_search', { query: 'cribl dataset=otel earliest=-1h latest=now | project trace_id, iso_time', description: 'Failing spans' })
        : requests.length === 2
          ? call('b', 'render_trace', { traceId, description: 'Representative request' })
          : { role: 'assistant', content: 'The evidence is intact.' };
      return route.fulfill({ body: JSON.stringify(reply) + '\n' });
    }
    if (path.endsWith('/search/jobs') && request.method() === 'POST') {
      const job = request.postDataJSON();
      const id = job.query.includes('project trace_id, iso_time') ? 'sample'
        : job.query.includes(traceId) ? 'waterfall' : 'preflight';
      if (id !== 'preflight') searches.push(job);
      return route.fulfill({ json: { items: [{ id, status: 'completed' }] } });
    }
    if (path.endsWith('/results')) {
      const rows = path.endsWith('/sample/results')
        ? [{ trace_id: traceId, iso_time: '2023-11-14T22:13:20.000Z' }]
        : path.endsWith('/waterfall/results') ? [{
          trace_id: traceId, span_id: '0123456789abcdef', service_name: 'api', name: 'GET orders',
          start_time_unix_nano: '1700000000000000000', end_time_unix_nano: '1700000000005000000',
        }] : [];
      return route.fulfill({ body: [{ isFinished: true }, ...rows].map(r => JSON.stringify(r)).join('\n') });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/investigate');
  const composer = investigationPrompt(page);
  await composer.fill('Inspect a failed request');
  await composer.press('Enter');
  await expect(page.getByText('The evidence is intact.')).toBeVisible();
  await expect(page.getByText('GET orders', { exact: true })).toBeVisible();
  await expect(page.getByText('dataset="otel" | project trace_id, iso_time', { exact: true })).toBeVisible();
  await expect(page.getByText(/-1h to now · 1 row ·/)).toBeVisible();
  const axis = page.getByRole('group', { name: 'Elapsed time' });
  expect((await readServiceEvidence(page)).traces).toEqual([{ spans: 1, containsOperation: false }]);
  const ticks = await axis.locator(':scope > :visible').evaluateAll(labels =>
    labels.map(label => {
      const range = document.createRange();
      range.selectNodeContents(label);
      const { left, right } = range.getBoundingClientRect();
      return { left, right, lines: range.getClientRects().length };
    }));
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  for (const [index, tick] of ticks.entries()) {
    expect(tick.lines).toBe(1);
    if (index > 0) expect(tick.left).toBeGreaterThan(ticks[index - 1].right);
  }
  await expect(page.getByText(/query must use an explicit|network error|Failed to fetch/)).toHaveCount(0);
  expect(requests).toHaveLength(4);
  expect(requests[2]).toContain('Spans: 1');
  expect(requests[3]).toBe(requests[2]);
  expect(searches).toHaveLength(2);
  expect(searches[0]).toMatchObject({ query: 'dataset="otel" | project trace_id, iso_time', earliest: '-1h', latest: 'now' });
  expect(searches[1]).toMatchObject({ earliest: '1699999700000', latest: '1700000300000' });
});
