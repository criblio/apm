import { readServiceEvidence } from '../../eval/investigatorParity';
import { expect, test, type Page } from '@playwright/test';
import { installPreviewBase, openCopilotPrompt } from '../helpers/apmApp';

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

const query = 'dataset="my_spans" | summarize requests=count() | limit 1';
function evidence(sample = false) {
  const calls = (id: string, path: string, rows: object[], body?: object) => [
    { role: 'assistant', tool_calls: [{ id, function: {
      name: 'cribl_api', arguments: JSON.stringify({ method: body ? 'POST' : 'GET', path, body }),
    } }] },
    { role: 'tool', tool_call_id: id, content: '200\n' + rows.map(row => JSON.stringify(row)).join('\n') },
  ];
  const base = '/m/default_search/search/';
  const params = new URLSearchParams({ query: 'sum(sum_over_time(criblapm_requests_total{svc="checkout"}[5m])) by (outcome)',
    earliest: '-30m', latest: 'now', searchJobSource: 'metrics', step: '300' });
  const jobs = base + 'jobs';
  const job = { id: 'tracejob', timeCreated: 100, timeCompleted: 4100, status: 'completed' };
  const samples = [51, 63, 27, 32, 72, 63, 55].map((_value, i) => ({
    _time: 1700000000 + i * 300, _kind: 'sample', outcome: 'ok', _value,
  }));
  const root = { service_name: 'checkout', trace_id: 'c'.repeat(32), span_id: 'd'.repeat(16),
    parent_span_id: '', start_time_unix_nano: 1700000000000000000, end_time_unix_nano: 1700000000450000000,
    name: 'SubmitOrder', kind: 2, status_code: '0', body: 'private result' };
  const child = { ...root, service_name: 'payment', span_id: 'e'.repeat(16), parent_span_id: root.span_id,
    name: 'Authorize', status_code: '2', start_time_unix_nano: 1700000000020000000, end_time_unix_nano: 1700000000430000000 };
  return [
    ...(sample ? [
      ...calls('sample', jobs, [{ items: [{ ...job, id: 'requests' }] }], {
        query: 'dataset="my_spans" | project _time, name, duration_ms, trace_id, status_code | limit 5',
        earliest: '-15m', latest: 'now',
      }),
      ...calls('sampleRows', jobs + '/requests/results?offset=0&limit=5', [
        { isFinished: true, totalEventCount: 5 },
        ...[46.246656, 44.905216, 43.8144, 39.96416, 35.27936].map((duration_ms, i) => ({
          _time: 1700000000.975 - i * 5, name: 'example.CheckoutService/PlaceOrder', duration_ms,
          status_code: i === 1 ? 2 : 0, trace_id: String(i + 1).repeat(32),
        })),
      ]),
    ] : []),
    ...calls('trend', base + 'query?' + params, [{ isFinished: true, totalEventCount: samples.length }, ...samples]),
    ...calls('create', jobs, [{ items: [job] }], { query: 'dataset="my_spans" | where trace_id=="' + root.trace_id +
      '" | project service_name, trace_id, name, span_id, parent_span_id, start_time_unix_nano, end_time_unix_nano | limit 25',
    earliest: '-30m', latest: 'now' }),
    ...calls('read', jobs + '/tracejob/results?offset=0&limit=25', [{ isFinished: true, job, totalEventCount: 4 },
      { span_id: child.span_id, trace_id: child.trace_id, service_name: child.service_name, body: 'private result' },
      root, child, child]),
  ];
}

async function setup(page: Page, enabled = true, approval = false, listSize = 0) {
  await installPreviewBase(page);
  const posts: string[] = [];
  const calls: string[] = [];
  const messages: string[] = [];
  const classifications: string[] = [];
  const state = { eventDataset: 'apm_events', listStatus: 200, readStatus: 200, drop: false, running: false, enabled, denySave: false, approval,
    intent: { mode: 'continue', service: '' },
    stopped: false, loseStop: false, awaitingTurn: false, sample: false, lostMessage: false, hideMessages: false, evidence: false, incomplete: false, unsafe: false, lostDecision: false, decisions: [] as string[], writes: 0 };
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  await page.route('**/api/v1/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/ai/q/agents/local_search')) {
      const body = req.postDataJSON();
      expect(body.context).toEqual({ resources: { availableDatasets: [] }, files: {} });
      classifications.push(body.messages[0].content);
      expect(body.tools.map((tool: { id: string }) => tool.id)).toEqual(['route_investigation']);
      const fn = { name: 'route_investigation', arguments: JSON.stringify(state.intent) };
      return route.fulfill({ contentType: 'application/x-ndjson',
        body: JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'decision', function: fn }] }) + '\n' });
    }
    if (path.endsWith('/kvstore/settings/app')) {
      if (req.method() === 'PUT') {
        state.writes++;
        if (state.denySave) return route.fulfill({ status: 403, json: {} });
        const settings = JSON.parse(req.postData()!);
        expect(settings.dataset).toBe('my_spans');
        expect(settings.searchCadence).toBe('5m');
        expect(settings.serverInvestigations).toBeUndefined();
        state.enabled = settings.areInvestigations;
        return route.fulfill({ status: 200, body: '' });
      }
      return route.fulfill({ json: { dataset: 'my_spans', eventDataset: state.eventDataset, searchCadence: '5m', serverInvestigations: true, areInvestigations: state.enabled } });
    }
    if (!path.startsWith(list)) return route.fulfill({ status: 403, json: {} });
    calls.push(req.method() + ' ' + path);
    if (path === list + '/one/cancel') {
      expect(req.method()).toBe('POST');
      expect(req.postDataJSON()).toEqual({});
      state.stopped = true;
      state.running = false;
      if (state.loseStop) return route.abort('failed');
      return route.fulfill({ status: 200, json: { items: [{}] } });
    }
    if (path === list + '/one/messages') {
      expect(req.method()).toBe('POST');
      messages.push(req.postDataJSON().message);
      if (state.lostMessage) return route.abort('failed');
      return route.fulfill({ status: 202, json: { items: [{ messageId: 'm' + messages.length, state: 'working' }] } });
    }
    if (path === list + '/one/approvals/held') {
      expect(req.method()).toBe('POST');
      const { decision } = req.postDataJSON();
      state.decisions.push(decision);
      state.approval = false;
      if (state.lostDecision) return route.abort('failed');
      return route.fulfill({ json: { items: [{ id: 'held', status: decision === 'approve' ? 'approved' : 'rejected', decision: { by: {}, at: '2026-12-14T10:00:00Z' } }] } });
    }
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
      for (let index = 0; index < listSize; index++) items.push({
        sessionId: 'older' + index, state: 'inactive', createdAt: new Date(Date.UTC(2026, 10, 30 - index)).toISOString(),
      });
      return route.fulfill({ status: state.listStatus, json: { items, count: items.length } });
    }
    expect(path).toBe(list + '/one');
    if (state.awaitingTurn) return route.fulfill({ json: { items: [{
      state: 'working', lastSettled: 0, turns: [],
    }] } });
    const body = JSON.stringify({ query, earliest: '-30m', latest: 'now' });
    const turns = [
      { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: false },
        transcript: [{ role: 'user', content: posts[0] }, { role: 'tool', content: 'private result' }, ...(state.sample ? evidence(true).slice(0, 4) : []), ...(state.evidence ? evidence().slice(0, state.incomplete ? -2 : undefined) : [])] },
      ...(approval ? [{ seq: 2, inboxProgress: { lastMessageSeq: 1, messageDone: true },
        transcript: [{ kind: 'heldCall', toolCallId: 'tool', approvalId: 'held' }] }] : []),
      ...(!state.approval && !state.running ? [{ seq: approval ? 3 : 2, inboxProgress: { lastMessageSeq: approval ? 2 : 1, messageDone: true },
        interrupted: state.stopped,
        transcript: state.stopped ? [] : [{ role: 'assistant', content: JSON.stringify(report) }] }] : []),
      ...(!state.hideMessages && !state.running ? messages.map((content, i) => ({
        seq: i + (approval ? 4 : 3), inboxProgress: { lastMessageSeq: i + (approval ? 3 : 2), messageDone: true },
        transcript: [{ role: 'user', content }, { role: 'assistant', content: JSON.stringify({
          ...report, headline: 'Answer ' + (i + 2), conclusion: 'Checkout calls are the next thing to check.',
        }) }],
      })) : []),
    ];
    return route.fulfill({ status: state.readStatus, json: { count: 1, items: [{
      state: state.running ? 'working' : 'idle', hostStatus: 'ready', lastSettled: turns.length, turns,
      approvalMode: 'ask', approvals: state.approval ? [{ id: 'held', method: state.unsafe ? 'DELETE' : 'POST',
        path: '/api/v1/a/apm/m/default_search/search/jobs', status: 'pending', body, bodyBytes: body.length }] : [],
    }] } });
  });
  await page.goto('/investigate?investigation=legacy');
  if (enabled) await expect(page.getByRole('radio', { name: 'Server' })).toBeChecked();
  else {
    await expect(page.getByText('Cribl APM Copilot')).toBeVisible();
    expect(calls).toHaveLength(0);
  }
  return { state, posts, calls, messages, classifications };
}

for (const theme of ['light', 'dark'] as const) {
  test('manual Server mode creates once and reopens a report in ' + theme, async ({ page }) => {
    if (theme === 'dark') await page.setViewportSize({ width: 430, height: 820 });
    await page.emulateMedia({ colorScheme: theme });
    const { posts } = await setup(page);
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const server = page.getByRole('radio', { name: 'Server' });
    await server.press('Space');
    if (theme === 'dark') await page.getByRole('button', { name: 'Show investigations' }).click();
    await expect(page.getByText('No server investigations yet.')).toBeVisible();
    await expect(page.getByText('Dataset · my_spans')).toBeVisible();
    const workspace = page.locator('main > div').filter({ has: server });
    await workspace.screenshot({ path: test.info().outputPath('start.png') });
    await page.getByText('Which downstream calls are failing right now?').click();
    const composer = page.getByLabel('Server investigation question', { exact: true });
    await expect(composer).toBeEditable();
    expect(posts).toHaveLength(0);
    if (theme === 'dark') await page.getByRole('button', { name: 'Collapse panel' }).click();
    await composer.fill(question);
    await composer.press('Enter');
    await expect(page.getByText(report.headline)).toBeVisible();
    await expect(page).toHaveURL(/\/investigate\/one$/);
    expect(JSON.parse(posts[0])).toMatchObject({ datasetId: 'my_spans', question, earliest: '-30m', latest: 'now' });
    expect(JSON.parse(posts[0]).preamble).toContain("tostring(resource.attributes['service.name'])");
    await expect(page.getByText(report.evidence[0].finding)).toBeVisible();
    await expect(page.getByText(report.nextSteps[0])).toBeVisible();
    await workspace.screenshot({ path: test.info().outputPath('report.png') });
    await expect(page.getByText('private result')).toHaveCount(0);
    await expect(await openCopilotPrompt(page)).toBeEditable();
    await expect(page.getByText('Cribl APM Copilot')).toBeVisible();
    await server.click();
    if (theme === 'dark') await page.getByRole('button', { name: 'Show investigations' }).click();
    await page.getByRole('button', { name: /idle/i }).click();
    await expect(page.getByText(report.headline)).toBeVisible();
    await page.getByRole('button', { name: 'New investigation' }).click();
    await expect(composer).toBeEditable();
    await expect(page).toHaveURL(/\/investigate$/);
    expect(posts).toHaveLength(1);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('session access errors keep Copilot available and read retries do not resend', async ({ page }) => {
  const { state, posts } = await setup(page);
  state.listStatus = 403;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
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

test('Configuration requires opt-in, confirms a shared change, preserves other settings and survives reload', async ({ page }) => {
  const { state, calls } = await setup(page, false);
  await expect(page.getByRole('radio', { name: 'Server' })).toHaveCount(0);
  await page.goto('/configuration');
  const toggle = page.locator('input[aria-labelledby="server-heading"]');
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await toggle.press('Space');
  const confirm = page.getByRole('button', { name: 'Enable server investigations' });
  await expect(confirm).toBeVisible();
  expect(state.writes).toBe(0);
  await page.locator('#server-investigations').screenshot({ path: test.info().outputPath('setup.png') });
  await page.locator('#server-investigations').getByRole('button', { name: 'Cancel' }).click();
  expect(state.writes).toBe(0);
  await toggle.press('Space');
  state.denySave = true;
  await confirm.click();
  await expect(page.getByText(/Could not confirm the change/)).toBeVisible();
  await expect(toggle).not.toBeChecked();
  state.denySave = false;
  await confirm.click();
  await expect(toggle).toBeChecked();
  expect(calls).toHaveLength(0);
  await page.goto('/investigate');
  await expect(page.getByLabel('Server investigation question')).toBeEditable();
  await page.goto('/configuration');
  await toggle.press('Space');
  await page.getByRole('button', { name: 'Disable server investigations' }).click();
  await expect(toggle).not.toBeChecked();
  await page.goto('/investigate');
  await expect(page.getByText('Cribl APM Copilot')).toBeVisible();
  expect(state.writes).toBe(3);
});

test('left picker filters, collapses, pages and reopens an automatic Search without replaying either write', async ({ page }) => {
  const { state, posts } = await setup(page, true, true, 21);
  const sidebar = page.getByRole('complementary', { name: 'Recent sessions' });
  const main = page.getByRole('region', { name: 'Server investigation', exact: true });
  expect((await sidebar.boundingBox())!.x).toBeLessThan((await main.boundingBox())!.x);
  await expect(sidebar.locator('time')).toHaveCount(20);
  await sidebar.getByRole('button', { name: 'Load older' }).click();
  await expect(sidebar.locator('time')).toHaveCount(21);
  await sidebar.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(sidebar.getByLabel('Search sessions')).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Show investigations' }).click();
  const composer = page.getByLabel('Server investigation question');
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page.getByText(report.headline)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve once' })).toHaveCount(0);
  expect(state.decisions).toEqual(['approve']);
  await page.getByText('1 Search approved automatically').click();
  await expect(page.getByText(query)).toBeVisible();
  await expect(page.getByText('private result')).toHaveCount(0);
  await sidebar.getByLabel('Search sessions').fill('checkout');
  await expect(sidebar.locator('time')).toHaveCount(1);
  await page.locator('main > div').filter({ has: sidebar }).screenshot({ path: test.info().outputPath('review.png') });
  await sidebar.getByRole('button', { name: 'New investigation' }).click();
  await sidebar.getByRole('button', { name: /checkout get slower/ }).click();
  await expect(page.getByText(report.headline)).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(state.decisions).toEqual(['approve']);
});

for (const mode of ['rejected', 'lost'] as const) {
  test('a ' + mode + ' approval receives one decision only', async ({ page }) => {
    const { state } = await setup(page, true, true);
    state.unsafe = mode === 'rejected';
    state.lostDecision = mode === 'lost';
    const composer = page.getByLabel('Server investigation question');
    await composer.fill(question);
    await composer.press('Enter');
    if (state.unsafe) {
      await expect(page.getByRole('button', { name: 'Reject' })).toBeVisible();
      expect(state.decisions).toHaveLength(0);
      await expect(page.getByRole('button', { name: 'Approve once' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Reject' }).click();
    } else {
      await page.getByRole('button', { name: 'Check again' }).click();
    }
    await expect(page.getByText(report.headline)).toBeVisible();
    expect(state.decisions).toEqual([state.unsafe ? 'reject' : 'approve']);
  });
}

test('history state alone drafts the question and time window without starting a session or Copilot', async ({ page }) => {
  await page.addInitScript(() => {
    history.replaceState({ usr: { seed: { question: 'Investigate the alert', service: 'payments', earliest: '-45m' } } }, '');
  });
  const { posts } = await setup(page);
  const composer = page.getByLabel('Server investigation question');
  await expect(composer).toHaveText('Investigate the alert');
  await expect(page.getByText('-45m to now')).toBeVisible();
  expect(posts).toHaveLength(0);
  await composer.press('Enter');
  await expect(page.getByText(report.headline)).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0])).toMatchObject({ service: 'payments', earliest: '-45m' });
});

for (const theme of ['light', 'dark'] as const) {
  test('Server replays measured metrics and trace using Copilot cards in ' + theme, async ({ page }) => {
    const { state, posts } = await setup(page);
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    state.evidence = true;
    const composer = page.getByLabel('Server investigation question');
    await composer.fill(question);
    await composer.press('Enter');
    const main = page.getByRole('region', { name: 'Server investigation', exact: true });
    await expect(main.getByText('Authorize', { exact: true })).toBeVisible();
    await expect(main.getByText(/2 spans .* 1 error\b/)).toBeVisible();
    await expect(main.getByText(/1 duplicate span row omitted/)).toBeVisible();
    await expect(main.getByText(/1 related record without span timings omitted/)).toBeVisible();
    await expect(main.getByText(/Investigation summary/)).toBeVisible();
    await expect(main.getByText(/sum_over_time/)).toBeVisible();
    await expect(main.getByText(/private result/)).toHaveCount(0);
    await expect(main.locator('svg path[d]').first()).toBeVisible();
    const evidence = await readServiceEvidence(page);
    expect(evidence.traces).toEqual([{ spans: 2, containsOperation: false }]);
    expect(evidence.metrics.some(m => m.populated)).toBe(true);
    await page.setViewportSize({ width: 1260, height: 1260 });
    await page.locator('main > div').filter({ has: main }).screenshot({ path: test.info().outputPath('evidence-' + theme + '.png') });
    const sidebar = page.getByRole('complementary', { name: 'Recent sessions' });
    await sidebar.getByRole('button', { name: 'New investigation' }).click();
    await sidebar.getByRole('button', { name: /checkout get slower/ }).click();
    await expect(main.getByText('Authorize', { exact: true })).toBeVisible();
    await expect(main.getByText(/1 related record without span timings omitted/)).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('an early server report with a missing Search result is visibly partial', async ({ page }) => {
  const { state } = await setup(page);
  state.evidence = true;
  state.incomplete = true;
  const composer = page.getByLabel('Server investigation question');
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page.getByText(/Partial investigation/)).toBeVisible();
  await expect(page.getByText('Partial', { exact: true })).toBeVisible();
  await expect(page.getByText(/sum_over_time/)).toBeVisible();
  await expect(page.getByText('Authorize', { exact: true })).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test('compact request sample and ongoing conversation in ' + theme, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 910 });
    await page.emulateMedia({ colorScheme: theme });
    const { state, posts, messages } = await setup(page);
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    state.sample = state.running = true;
    const first = page.getByLabel('Server investigation question');
    await first.fill(question);
    await first.press('Enter');
    const main = page.getByRole('region', { name: 'Server investigation', exact: true });
    const composer = main.getByLabel('Follow up in this investigation');
    const sample = main.getByRole('region', { name: 'Request sample' });
    await expect(sample.getByText('46.25 ms')).toBeVisible();
    await expect(sample.locator('time').first()).toHaveAttribute('datetime', '2023-11-14T22:13:20.975Z');
    await expect(sample.getByText('Unset').first()).toBeVisible();
    await expect(sample.getByText('Error', { exact: true })).toBeVisible();
    await expect(sample.getByText('1'.repeat(32))).toHaveCount(0);
    await expect(composer).toBeEditable();
    await page.locator('main > div').filter({ has: main }).screenshot({ path: test.info().outputPath(theme + '.png') });
    const cells = sample.locator('tbody td');
    expect(await cells.count()).toBe(25);
    expect(await cells.evaluateAll(nodes => nodes.every(el => el.getBoundingClientRect().height <= 32 &&
      getComputedStyle(el).whiteSpace === 'nowrap' && parseFloat(getComputedStyle(el).fontSize) <= 13))).toBe(true);
    await sample.getByRole('button', { name: 'Full values' }).press('Enter');
    await expect(sample.getByText('1'.repeat(32))).toBeVisible();
    await expect(sample.getByText('example.CheckoutService/PlaceOrder').first()).toBeVisible();
    await sample.getByText('View query').press('Enter');
    await expect(sample.locator('pre')).toContainText('project _time');
    const prompt = 'Focus on the slowest order.';
    await composer.fill(prompt);
    if (theme === 'dark') await main.getByRole('button', { name: 'Send', exact: true }).click();
    else await composer.press('Enter');
    const choice = main.getByRole('dialog', { name: 'Send follow-up' });
    await expect(choice.getByRole('button', { name: 'Stop and send' })).toBeEnabled();
    await expect(choice).toContainText(prompt);
    expect(messages).toHaveLength(0);
    await choice.getByRole('button', { name: 'Queue message' }).click();
    await expect(main.getByText('Queued in this session')).toBeVisible();
    expect(JSON.parse(messages[0])).toMatchObject({ followUp: true, datasetId: 'my_spans', question: prompt });
    expect(messages).toHaveLength(1);
    state.running = false;
    await expect(main.getByText('Answer 2')).toBeVisible({ timeout: 8500 });
    await expect(main.getByText(report.headline)).toBeVisible();
    await expect(composer).toBeEditable();
    state.hideMessages = true;
    await composer.fill(prompt);
    await composer.press('Enter');
    await expect(main.getByText('Sent · Waiting for the agent')).toBeVisible();
    expect(messages).toHaveLength(2);
    expect(messages[1]).not.toBe(messages[0]);
    state.hideMessages = false;
    await expect(main.getByText('Answer 3')).toBeVisible({ timeout: 8500 });
    const side = page.getByRole('complementary', { name: 'Recent sessions' });
    await side.getByRole('button', { name: 'New investigation' }).click();
    await side.getByRole('button', { name: /checkout get slower/ }).click();
    await expect(main.getByRole('article')).toHaveCount(3);
    await expect(main.getByText(prompt, { exact: true })).toHaveCount(2);
    await expect(main.getByText('private result')).toHaveCount(0);
    await page.setViewportSize({ width: 430, height: 820 });
    await page.getByRole('button', { name: 'Collapse panel' }).click();
    await page.screenshot({ path: test.info().outputPath('mobile.png') });
    await expect(composer).toBeInViewport();
    expect(await main.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
    expect(posts).toHaveLength(1);
    expect(messages).toHaveLength(2);
    expect(await page.pageErrors()).toEqual([]);
  });
}

for (const scenario of ['interruption', 'approval', 'ambiguous'] as const) {
  test('Recent sessions reopens a follow-up after ' + scenario + ' without replaying writes', async ({ page }) => {
    const { state, posts, messages } = await setup(page, true, false, 1);
    const initial = { role: 'user', content: JSON.stringify({ datasetId: 'my_spans', question }) };
    const next = { role: 'user', content: JSON.stringify({
      datasetId: 'my_spans', question: 'Check the payment service.', followUp: true, messageKey: 'guidance',
    }) };
    const answer = { role: 'assistant', content: JSON.stringify(report) };
    const evidenceRows = evidence(true).slice(0, 4);
    const interrupted = scenario === 'interruption';
    const decision = scenario === 'approval';
    const turns = [
      { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: !interrupted }, interrupted, transcript: [
        initial, ...evidenceRows, ...(decision ? [{ kind: 'heldCall', approvalId: 'prior', toolCallId: 'job' }] : []),
      ] },
      { seq: 2, inboxProgress: { lastMessageSeq: interrupted ? 2 : decision ? 3 : 5, messageDone: true }, transcript: [
        ...(interrupted ? [initial] : decision ? [{ role: 'tool', tool_call_id: 'job', content: 'private result' }] : []),
        next, answer,
      ] },
    ];
    const methods: string[] = [];
    await page.route('**/agents/apm/sessions/older0**', route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { items: [{ sessionId: 'older0', state: 'inactive', lastSettled: 2, turns }] } });
    });
    const side = page.getByRole('complementary', { name: 'Recent sessions' });
    const main = page.getByRole('region', { name: 'Server investigation', exact: true });
    for (let round = 0; round < 2; round++) {
      await side.locator('button[aria-pressed]').first().click();
      await expect(main.getByText(report.headline)).toBeVisible();
      await expect(main.getByText(question, { exact: true })).toHaveCount(1);
      await expect(main.getByText('46.25 ms')).toBeVisible();
      await expect(main.getByText('Check the payment service.', { exact: true })).toHaveCount(1);
      await expect(main.getByText('private result')).toHaveCount(0);
      if (interrupted) await expect(main.getByText(/Answer stopped/)).toBeVisible();
      const composer = main.getByLabel('Follow up in this investigation');
      if (scenario === 'ambiguous') {
        await expect(main.getByText(/Read-only history/)).toBeVisible();
        await expect(composer).toHaveCount(0);
      } else await expect(composer).toBeEditable();
      if (round === 0) {
        await main.getByText('Check the payment service.', { exact: true }).scrollIntoViewIfNeeded();
        await main.screenshot({ path: test.info().outputPath('reopen-' + scenario + '.png') });
      }
      await side.getByRole('button', { name: 'New investigation' }).click();
    }
    expect(methods).toEqual(['GET', 'GET']);
    expect([...posts, ...messages, ...state.decisions]).toEqual([]);
  });
}

test('checking a lost follow-up response reads the same session without retrying the write', async ({ page }) => {
  const { state, posts, messages } = await setup(page, true, true);
  const first = page.getByLabel('Server investigation question');
  await first.fill(question);
  await first.press('Enter');
  await expect(page.getByText(report.headline)).toBeVisible();
  const follow = page.getByLabel('Follow up in this investigation');
  state.lostMessage = true;
  await follow.fill('What happened?');
  await follow.press('Enter');
  await expect(page.getByText(/Your message may have arrived/)).toBeVisible();
  await page.getByRole('button', { name: 'Check session' }).click();
  await expect(page.getByText('Answer 2')).toBeVisible();
  expect(state.decisions).toEqual(['approve']);
  expect(messages).toHaveLength(1);
  expect(posts).toHaveLength(1);
});


for (const redirect of [false, true]) {
  test('interrupt the active answer and ' + (redirect ? 'send a replacement' : 'preserve evidence'), async ({ page }) => {
    const { state, calls, messages, posts } = await setup(page);
    state.running = state.sample = true;
    if (redirect) await page.evaluate(() => document.body.classList.add('dark'));
    const first = page.getByLabel('Server investigation question');
    await first.fill(question);
    await first.press('Enter');
    const composer = page.getByLabel('Follow up in this investigation');
    const instruction = 'Focus on payment calls instead.';
    const label = redirect ? 'Stop and send' : 'Stop answer';
    if (redirect) await composer.fill(instruction);
    const action = page.getByRole('button', { name: label, exact: true });
    await action.click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toContainText(question);
    await confirm.getByRole('button', { name: redirect ? 'Keep editing' : 'Keep working' }).press('Enter');
    await expect(confirm).toHaveCount(0);
    expect(state.stopped).toBe(false);
    if (redirect) await composer.press('Enter');
    else await action.press('Enter');
    if (redirect) await expect(confirm).toContainText(instruction);
    await confirm.screenshot({ path: test.info().outputPath(redirect ? 'redirect.png' : 'stop.png') });
    await confirm.getByRole('button', { name: label }).click();
    await expect(page.getByText(/Answer stopped/)).toBeVisible();
    await expect(page.getByText('46.25 ms')).toBeVisible();
    await expect(page.getByText(report.headline)).toHaveCount(0);
    expect(calls.filter(c => c.endsWith('/cancel'))).toHaveLength(1);
    expect(posts).toHaveLength(1);
    await expect(composer).toBeEditable();
    if (!redirect) {
      await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
      expect(messages).toHaveLength(0);
      await composer.fill(instruction);
      await composer.press('Enter');
    }
    await expect(page.getByText('Answer 2')).toBeVisible();
    expect(messages).toHaveLength(1);
    expect(JSON.parse(messages[0]).question).toBe(instruction);
    const cancel = calls.indexOf('POST ' + list + '/one/cancel');
    const send = calls.indexOf('POST ' + list + '/one/messages');
    expect(calls.slice(cancel + 1, send)).toContain('GET ' + list + '/one');
    await expect(page.getByText(/Answer stopped/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Answer stopped/)).toBeVisible();
    await expect(page.getByText('Answer 2')).toBeVisible();
    await expect(composer).toBeEditable();
    await composer.fill('What about retries?');
    await composer.press('Enter');
    await expect(page.getByText('Answer 3')).toBeVisible();
    expect(messages.map(m => JSON.parse(m).question)).toEqual([instruction, 'What about retries?']);
    expect(calls.filter(c => c.endsWith('/cancel'))).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('Send before the first tool result waits for a verified answer before offering interruption', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 820 });
  const { state, calls, messages } = await setup(page);
  state.running = state.awaitingTurn = true;
  const first = page.getByLabel('Server investigation question');
  await first.fill(question);
  await first.press('Enter');
  const main = page.getByRole('region', { name: 'Server investigation', exact: true });
  const composer = main.getByLabel('Follow up in this investigation');
  await composer.fill('Check payment calls first.');
  const arrow = main.getByRole('button', { name: 'Send', exact: true });
  await arrow.click();
  const choice = main.getByRole('dialog', { name: 'Send follow-up' });
  const stop = choice.getByRole('button', { name: 'Stop and send' });
  await expect(stop).toBeDisabled();
  await expect(choice.getByRole('button', { name: 'Queue message' })).toBeEnabled();
  state.awaitingTurn = false;
  await expect(stop).toBeEnabled({ timeout: 8000 });
  await expect(stop).toBeInViewport();
  await expect(choice.getByRole('button', { name: 'Queue message' })).toBeInViewport();
  await expect(choice).toContainText(question);
  await page.keyboard.press('Escape');
  await expect(choice).toHaveCount(0);
  await expect(composer).toContainText('Check payment calls first.');
  expect(messages).toHaveLength(0);
  expect(calls.some(c => c.endsWith('/cancel'))).toBe(false);
  await arrow.click();
  await choice.screenshot({ path: test.info().outputPath('choice-mobile.png') });
  await stop.click();
  await expect(main.getByText('Answer 2')).toBeVisible();
  expect(calls.filter(c => c.endsWith('/cancel'))).toHaveLength(1);
  expect(messages).toHaveLength(1);
});

for (const timeout of [false, true]) {
  test('a stalled interruption leaves navigation usable until ' + (timeout ? 'timeout' : 'Stop waiting'), async ({ page }) => {
    await page.clock.install();
    const { state, messages, calls } = await setup(page);
    state.running = state.sample = true;
    const gate = Promise.withResolvers<void>();
    let attempts = 0;
    await page.route('**/one/cancel', async route => {
      attempts++;
      await gate.promise;
      await route.fulfill({ json: {} }).catch(() => {});
    });
    const first = page.getByLabel('Server investigation question');
    await first.fill(question);
    await first.press('Enter');
    const composer = page.getByLabel('Follow up in this investigation');
    await expect(page.getByText('46.25 ms')).toBeVisible();
    await composer.fill('Look at the trace instead.');
    await composer.press('Enter');
    const choice = page.getByRole('dialog');
    await choice.getByRole('button', { name: 'Stop and send' }).click();
    await expect.poll(() => attempts).toBe(1);
    await expect(choice).toHaveCount(0);
    await expect(page.getByText('Waiting for Cribl to confirm the stop…')).toBeVisible();
    const side = page.getByRole('complementary', { name: 'Recent sessions' });
    await side.getByRole('button', { name: 'Collapse panel' }).click();
    await side.getByRole('button', { name: 'Show investigations' }).click();
    if (timeout) await page.clock.fastForward(15_100);
    else await page.getByRole('button', { name: 'Stop waiting' }).press('Enter');
    await expect(page.getByText(/Your follow-up was not sent/)).toBeVisible();
    await expect(composer).toContainText('Look at the trace instead.');
    state.stopped = true;
    state.running = false;
    const before = calls.length;
    gate.resolve();
    await page.clock.fastForward(3000);
    expect(calls).toHaveLength(before);
    await page.getByRole('button', { name: 'Check session' }).click();
    await expect(page.getByText(/Answer stopped/)).toBeVisible();
    await expect(page.getByText('46.25 ms')).toBeVisible();
    await expect(composer).toBeEditable();
    expect(attempts).toBe(1);
    expect(messages).toHaveLength(0);
    expect(state.decisions).toHaveLength(0);
  });
}

for (const lost of [false, true]) {
  test('keep guidance unsent when ' + (lost ? 'the stop response is lost' : 'the answer finishes first'), async ({ page }) => {
    const { state, calls, messages } = await setup(page);
    state.running = true;
    state.loseStop = lost;
    const first = page.getByLabel('Server investigation question');
    await first.fill(question);
    await first.press('Enter');
    const composer = page.getByLabel('Follow up in this investigation');
    await composer.fill('Look at the trace instead.');
    await page.getByRole('button', { name: 'Stop and send' }).click();
    if (!lost) state.running = false;
    await page.getByRole('dialog').getByRole('button', { name: 'Stop and send' }).click();
    await expect(page.getByText(/Your follow-up was not sent/)).toBeVisible();
    await page.getByRole('button', { name: 'Check session' }).click();
    await expect(page.getByText(lost ? /Answer stopped/ : report.headline)).toBeVisible();
    await expect(composer).toContainText('Look at the trace instead.');
    expect(messages).toHaveLength(0);
    expect(calls.filter(c => c.endsWith('/cancel'))).toHaveLength(lost ? 1 : 0);
    expect(state.decisions).toHaveLength(0);
  });
}

test('a start-over blocks the prior session link before exposing a question or deciding its Search', async ({ page }) => {
  const { posts, state, calls } = await setup(page, true, true);
  state.eventDataset = 'apm_events_r1234567890abcdef';
  posts.push(JSON.stringify({ datasetId: 'my_spans', question }));
  await page.goto('/investigate/one');
  await expect(page.getByText(/another application or an earlier setup/)).toBeVisible();
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Follow up in this investigation')).toHaveCount(0);
  expect(calls.some(call => call.startsWith('POST'))).toBe(false);
  expect(state.decisions).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test('a direct link opens history with a usable composer and redacted copy actions in ' + theme, async ({ page }) => {
    await page.setViewportSize({ width: 1540, height: 1000 });
    const { posts, messages, calls, state } = await setup(page);
    posts.push(JSON.stringify({ datasetId: 'my_spans', question, earliest: '-30m', latest: 'now' }));
    state.stopped = true;
    messages.push(JSON.stringify({ datasetId: 'my_spans', question: 'What changed in payment?', followUp: true, messageKey: 'privateKey' }));
    await page.addInitScript(() => {
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (text: string) => { copied = text; },
        readText: async () => copied,
      } });
    });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/investigate/one');
    if (theme === 'dark') await page.evaluate(() => document.body.classList.add('dark'));
    const main = page.getByRole('region', { name: 'Server investigation', exact: true });
    await expect(main.getByText('Answer 2')).toBeVisible();
    await expect(main.getByText(/Answer stopped/)).toHaveCount(1);
    await expect(main.getByLabel('Follow up in this investigation')).toBeEditable();
    await expect(main.getByRole('button', { name: /Resume/ })).toHaveCount(0);
    await main.getByRole('button', { name: 'Copy link' }).press('Enter');
    await expect(main.getByText(/Link copied/)).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    await main.getByRole('button', { name: 'Copy diagnostics' }).press('Enter');
    await expect(main.getByText(/Diagnostics copied/)).toBeVisible();
    const summary = await page.evaluate(() => navigator.clipboard.readText());
    expect(summary).not.toMatch(/private|payment|my_spans|checkout|sessionId|tool_call_id/i);
    expect(JSON.parse(summary).turns).toEqual([
      { seq: 1, lastMessageSeq: 1, messageDone: false, interrupted: false, events: ['question 1', 'tool result'] },
      { seq: 2, lastMessageSeq: 1, messageDone: true, interrupted: true, events: [] },
      { seq: 3, lastMessageSeq: 2, messageDone: true, interrupted: false, events: ['question 2', 'assistant'] },
    ]);
    await main.screenshot({ path: test.info().outputPath('linked-' + theme + '.png') });
    await page.getByRole('button', { name: 'New investigation' }).click();
    await expect(page).toHaveURL(/\/investigate$/);
    await expect(page.getByLabel('Server investigation question', { exact: true })).toBeEditable();
    await page.goBack();
    await expect(page).toHaveURL(/\/investigate\/one$/);
    await expect(main.getByText('Answer 2')).toBeVisible();
    expect(calls.filter(c => c.endsWith('/one'))).toEqual(['GET ' + list + '/one', 'GET ' + list + '/one']);
    expect(calls.every(c => c.startsWith('GET '))).toBe(true);
  });
}

test('a link never approves a held Search on load and offers manual copy if clipboard access fails', async ({ page }) => {
  const { posts, calls, state } = await setup(page, true, true);
  posts.push(JSON.stringify({ datasetId: 'my_spans', question }));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto('/investigate/one');
  await expect(page.getByText('Waiting for Search')).toBeVisible();
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByLabel('Text to copy')).toHaveValue(page.url());
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  expect(calls.every(c => c.startsWith('GET '))).toBe(true);
  await page.getByRole('button', { name: 'Enable scoped Searches' }).click();
  await expect(page.getByText(report.headline)).toBeVisible();
  expect(state.decisions).toEqual(['approve']);
});

test('disabled, inaccessible and malformed session links stay inert', async ({ page }) => {
  const { calls, state } = await setup(page, false);
  await page.goto('/investigate/one');
  await expect(page.getByText(/This link needs server investigations/)).toBeVisible();
  expect(calls).toHaveLength(0);
  state.enabled = true;
  state.readStatus = 403;
  await page.reload();
  await expect(page.getByText(/This account cannot open/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeDisabled();
  state.readStatus = 404;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText(/Investigation unavailable/)).toBeVisible();
  await page.goto('/investigate/a%2Fb');
  await expect(page.getByText(/Invalid session ID/)).toBeVisible();
  expect(calls.filter(c => c !== 'GET ' + list)).toEqual(['GET ' + list + '/one', 'GET ' + list + '/one']);
});

for (const running of [true, false]) {
  test('switching subject starts a clean service review ' + (running ? 'after a confirmed stop' : 'from completed history'), async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 980 });
    const { state, calls, posts, messages, classifications } = await setup(page);
    state.running = running;
    const service = running ? 'ad' : 'inventory-sync.v2';
    const replacement = running ? 'Investigate the ad service instead.' : 'Can you do the same review for inventory-sync.v2 over the last 40 minutes?';
    state.intent = { mode: 'review_service', service };
    posts.push(JSON.stringify({
      datasetId: 'my_spans', question, service: 'checkout', serviceReview: { preferredOperation: 'PlaceOrder' },
      earliest: '-6h', latest: 'now', knownSignals: ['private result'], incidentId: 'oldIncident', operation: 'PlaceOrder',
      topology: [{ parent: 'checkout', child: 'payment' }],
    }));
    const fresh: string[] = [];
    await page.route('**/agents/apm/sessions', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      calls.push('create');
      fresh.push(route.request().postDataJSON().message);
      return route.fulfill({ status: 202, json: { items: [{ sessionId: 'new-review' }] } });
    });
    await page.route('**/agents/apm/sessions/new-review', route => {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({ json: { items: [{ sessionId: 'new-review', state: 'working', lastSettled: 1,
        turns: [{ seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: false },
          transcript: [{ role: 'user', content: fresh[0] }] }] }] } });
    });
    await page.goto('/investigate/one');
    const main = page.getByRole('region', { name: 'Server investigation', exact: true });
    if (!running) await expect(main.getByText(report.headline)).toBeVisible();
    const composer = main.getByLabel('Follow up in this investigation');
    await composer.fill(replacement);
    await composer.press('Enter');
    if (running) {
      const dialog = main.getByRole('dialog');
      await expect(dialog).toContainText(question);
      expect(classifications).toHaveLength(0);
      await dialog.getByRole('button', { name: 'Stop and send' }).click();
    }
    await expect(page).toHaveURL(/\/investigate\/new-review$/);
    await expect(main.getByText(replacement, { exact: true })).toBeVisible();
    await expect(main.getByText(question)).toHaveCount(0);
    expect(classifications).toHaveLength(1);
    expect(JSON.parse(classifications[0])).toMatchObject({ currentService: 'checkout', message: replacement });
    expect(classifications[0]).not.toMatch(/private result|oldIncident|my_spans|PlaceOrder|slower in the last/);
    expect(messages).toHaveLength(0);
    expect(fresh).toHaveLength(1);
    const seed = JSON.parse(fresh[0]);
    const earliest = running ? '-6h' : '-40m';
    expect(seed).toMatchObject({ datasetId: 'my_spans', service, question: replacement, earliest, latest: 'now',
      serviceReview: { task: expect.stringContaining('eight PromQL') }, metricsRead: true });
    expect(seed.metricPlan.current.calls).toHaveLength(4);
    expect(seed.metricPlan.baseline.calls).toHaveLength(2);
    expect(seed.metricPlan.current.earliest).toBe(earliest);
    expect(seed.metricPlan.baseline.latest).toBe(earliest);
    for (const { method, path } of [...seed.metricPlan.current.calls, ...seed.metricPlan.totals.calls, ...seed.metricPlan.baseline.calls]) {
      expect(method).toBe('GET');
      const query = new URLSearchParams(path.split('?')[1]).get('query');
      expect(query).toContain('="' + service + '"');
      expect(query).toContain('] offset 1m');
      expect(query).not.toContain('checkout');
    }
    expect(seed.preamble).toContain("resource.attributes['service.name']");
    for (const key of ['followUp', 'messageKey', 'operation', 'knownSignals', 'topology', 'incidentId']) {
      expect(seed).not.toHaveProperty(key);
    }
    expect(seed.serviceReview).not.toHaveProperty('preferredOperation');
    expect(calls.filter(call => call.endsWith('/cancel'))).toHaveLength(running ? 1 : 0);
    if (running) {
      const cancel = calls.indexOf('POST ' + list + '/one/cancel');
      expect(calls.slice(cancel + 1, calls.indexOf('create'))).toContain('GET ' + list + '/one');
    }
    await page.goBack();
    await expect(page).toHaveURL(/\/investigate\/one$/);
    await expect(main.getByText(running ? /Answer stopped/ : report.headline)).toBeVisible();
    expect(fresh).toHaveLength(1);
    expect(classifications).toHaveLength(1);
  });
}

test('uncertain scope preserves the draft and requires an explicit choice before writing', async ({ page }) => {
  const { state, posts, messages, classifications } = await setup(page);
  state.intent = { mode: 'review_service', service: 'invented' };
  posts.push(JSON.stringify({ datasetId: 'my_spans', question }));
  await page.goto('/investigate/one');
  await page.evaluate(() => document.body.classList.add('dark'));
  const main = page.getByRole('region', { name: 'Server investigation', exact: true });
  const composer = main.getByLabel('Follow up in this investigation');
  const ambiguous = 'Could we check the other one?';
  await composer.fill(ambiguous);
  await composer.press('Enter');
  const dialog = main.getByRole('dialog', { name: 'Choose investigation scope' });
  await expect(dialog).toBeVisible();
  await dialog.screenshot({ path: test.info().outputPath('scope.png') });
  expect(messages).toHaveLength(0);
  expect(posts).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(composer).toContainText(ambiguous);
  await main.getByRole('button', { name: 'Choose scope' }).press('Enter');
  await dialog.getByRole('button', { name: 'Continue here' }).press('Enter');
  await expect(main.getByText('Answer 2')).toBeVisible();
  expect(classifications).toHaveLength(1);
  expect(messages).toHaveLength(1);
  expect(JSON.parse(messages[0])).toMatchObject({ question: ambiguous, followUp: true });
});

test('a lost restart receipt never resends the replacement in either session', async ({ page }) => {
  const { posts, calls, state, messages } = await setup(page);
  posts.push(JSON.stringify({ datasetId: 'my_spans', question }));
  state.intent = { mode: 'new_question', service: '' };
  state.drop = true;
  await page.goto('/investigate/one');
  const composer = page.getByLabel('Follow up in this investigation');
  await composer.fill('New topic. Investigate the database outage.');
  await composer.press('Enter');
  await expect(page.getByText(/run may have started/)).toBeVisible();
  await page.getByRole('button', { name: 'Check session' }).click();
  await expect(composer).toContainText('database outage');
  expect(calls.filter(c => c.startsWith('POST'))).toEqual(['POST ' + list]);
  expect(messages).toHaveLength(0);
});

test('abandoning intent detection after stopping never sends a late model decision', async ({ page }) => {
  const { state, posts, calls, messages } = await setup(page);
  state.running = true;
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/ai/q/agents/local_search', async route => {
    await response;
    await route.fallback();
  });
  const initial = page.getByLabel('Server investigation question');
  await initial.fill(question);
  await initial.press('Enter');
  const composer = page.getByLabel('Follow up in this investigation');
  await expect(page.getByRole('button', { name: 'Stop answer', exact: true })).toBeVisible();
  await composer.fill('Investigate the email service instead.');
  await composer.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Stop and send' }).click();
  await expect(page.getByText(/Checking whether this is a new investigation/)).toBeVisible();
  await page.getByRole('button', { name: 'Stop waiting' }).click();
  release();
  await expect(page.getByText(/The answer stopped. Your follow-up was not sent/)).toBeVisible();
  await page.getByRole('button', { name: 'Check session' }).click();
  await expect(page.getByText(/Answer stopped/)).toBeVisible();
  await expect(composer).toContainText('email service');
  expect(calls.filter(c => c.startsWith('POST'))).toEqual(['POST ' + list, 'POST ' + list + '/one/cancel']);
  expect(messages).toHaveLength(0);
  expect(posts).toHaveLength(1);
});
