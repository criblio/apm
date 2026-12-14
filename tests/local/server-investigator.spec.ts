import { expect, test, type Page } from '@playwright/test';

const list = '/api/v1/agents/apm/sessions';
const question = 'Why did checkout get slower in the last 30 minutes?';
const report = {
  headline: 'Checkout slowed during payment authorization',
  conclusion: 'The payment call accounts for most of the extra request time. Error rates stayed stable.',
  confidence: 'medium',
  evidence: [{ source: 'Checkout spans', window: 'Last 30 minutes', finding: 'Payment p95 increased from 92 ms to 410 ms.' }],
  gaps: ['Database metrics were unavailable.'],
  nextSteps: ['Compare the slow payment traces with the previous deployment.'],
};

async function setup(page: Page) {
  const posts: string[] = [];
  const calls: string[] = [];
  const state = { listStatus: 200, readStatus: 200, drop: false, running: false };
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  await page.route('**/api/v1/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/kvstore/settings/app')) {
      return route.fulfill({ json: { dataset: 'my_spans', serverInvestigations: true } });
    }
    if (!path.startsWith(list)) return route.fulfill({ status: 403, json: {} });
    calls.push(req.method() + ' ' + path);
    if (req.method() === 'POST') {
      expect(path).toBe(list);
      posts.push(req.postDataJSON().message);
      if (state.drop) return route.abort('failed');
      return route.fulfill({ status: 202, json: { count: 1, items: [{
        sessionId: 'one', workspaceId: 'test', state: 'working', messageId: 'first',
      }] } });
    }
    expect(req.method()).toBe('GET');
    if (path === list) {
      const items = posts.length ? [{ sessionId: 'one', state: state.running ? 'working' : 'idle', createdAt: '2026-12-14T10:00:00Z' }] : [];
      return route.fulfill({ status: state.listStatus, json: { items, count: items.length } });
    }
    expect(path).toBe(list + '/one');
    return route.fulfill({ status: state.readStatus, json: { count: 1, items: [{
      state: state.running ? 'working' : 'idle', hostStatus: 'ready', lastSettled: 2,
      turns: [
        { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: false },
          transcript: [{ role: 'user', content: posts[0] }, { role: 'tool', content: 'private result' }] },
        { seq: 2, inboxProgress: { lastMessageSeq: 1, messageDone: true },
          transcript: [{ role: 'assistant', content: JSON.stringify(report) }] },
      ],
    }] } });
  });
  await page.goto('/investigate?investigation=legacy');
  await expect(page.getByText('Cribl APM Copilot')).toBeVisible();
  expect(calls).toHaveLength(0);
  return { state, posts, calls };
}

for (const theme of ['light', 'dark'] as const) {
  test('manual Server mode creates once and reopens a report in ' + theme, async ({ page }) => {
    if (theme === 'dark') await page.setViewportSize({ width: 430, height: 820 });
    await page.emulateMedia({ colorScheme: theme });
    const { posts } = await setup(page);
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const server = page.getByRole('radio', { name: 'Server' });
    await server.press('Space');
    await expect(page.getByText('No server investigations yet.')).toBeVisible();
    await expect(page.getByText('Dataset · my_spans')).toBeVisible();
    const workspace = page.locator('main > div').filter({ has: server });
    await workspace.screenshot({ path: test.info().outputPath('start.png') });
    await page.getByText('Which downstream calls are failing right now?').click();
    const composer = page.getByLabel('Server investigation question', { exact: true });
    await expect(composer).toBeEditable();
    expect(posts).toHaveLength(0);
    await composer.fill(question);
    await composer.press('Enter');
    await expect(page.getByText(report.headline)).toBeVisible();
    expect(JSON.parse(posts[0])).toEqual({ datasetId: 'my_spans', question, earliest: '-30m', latest: 'now' });
    await expect(page.getByText(report.evidence[0].finding)).toBeVisible();
    await expect(page.getByText(report.nextSteps[0])).toBeVisible();
    await workspace.screenshot({ path: test.info().outputPath('report.png') });
    await expect(page.getByText('private result')).toHaveCount(0);
    await page.getByRole('radio', { name: 'Copilot' }).click();
    await expect(page.getByText('Cribl APM Copilot')).toBeVisible();
    await server.click();
    await page.getByRole('button', { name: /idle/i }).click();
    await expect(page.getByText(report.headline)).toBeVisible();
    await page.getByRole('button', { name: 'New investigation' }).click();
    await expect(composer).toBeEditable();
    expect(posts).toHaveLength(1);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('session access errors keep Copilot available and read retries do not resend', async ({ page }) => {
  const { state, posts } = await setup(page);
  state.listStatus = 403;
  await page.getByRole('radio', { name: 'Server' }).click();
  await expect(page.getByText(/Listing sessions requires access/)).toBeVisible();
  state.listStatus = 200;
  state.readStatus = 503;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByText('No server investigations yet.')).toBeVisible();
  const composer = page.getByLabel('Server investigation question', { exact: true });
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page.getByText(/Reading the investigation failed/)).toBeVisible();
  state.readStatus = 200;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText(report.headline)).toBeVisible();
  expect(posts).toHaveLength(1);
});

test('a dropped creation response is never replayed', async ({ page }) => {
  const { state, posts } = await setup(page);
  state.drop = true;
  await page.getByRole('radio', { name: 'Server' }).click();
  const composer = page.getByLabel('Server investigation question', { exact: true });
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page.getByText(/run may have started/)).toBeVisible();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('button', { name: /idle/i })).toBeVisible();
  expect(posts).toHaveLength(1);
});
