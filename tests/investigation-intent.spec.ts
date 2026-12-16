import { expect, test } from '@playwright/test';
import { apmFrame, gotoApm } from './helpers/apmApp';

// Exercise the installed classifier with real model responses. No customer
// transcript, agent execution, Search job or shared setting is needed.
test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });
test.describe.configure({ retries: 0 });
test('Copilot interprets changes of subject independently of the service name', async ({ page }) => {
  test.skip(process.env.APM_EVAL_INVESTIGATION_INTENT !== '1', 'Explicit opt-in required for model quota');
  test.setTimeout(150_000);
  const examples = [
    ['Investigate the ad service instead.', 'review:ad'],
    ['Wrong service. Give ledger-worker.v2 the same health check.', 'review:ledger-worker.v2'],
    ['Look at the request traces instead of those logs.', 'continue'],
    ['Compare these calls with the ones to inventory.', 'continue'],
    ['Start this investigation over from scratch.', 'review:checkout'],
    ['New topic. Investigate the database outage across all services.', 'new'],
  ];
  const message = JSON.stringify({ datasetId: 'fixture', service: 'checkout', earliest: '-6h', latest: 'now',
    question: 'Investigate checkout.' });
  const content = JSON.stringify({ headline: 'Example', conclusion: 'Example', evidence: [], confidence: 'low', gaps: [], nextSteps: [] });
  const snapshot = { sessionId: 'fixture', state: 'idle', lastSettled: 1, turns: [
    { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: true },
      transcript: [{ role: 'user', content: message }, { role: 'assistant', content }] },
  ] };
  const actions: string[] = [];
  let requests = 0;
  await page.route(/\/search\/(query|jobs)([/?]|$)/, route => route.abort());
  await page.route(/\/kvstore\/settings\/app/, route => route.fulfill({
    json: { dataset: 'fixture', areInvestigations: true, metricsRead: true },
  }));
  await page.route(/\/agents\/apm\/sessions/, route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET') {
      return route.fulfill({ json: { items: path.endsWith('/fixture') ? [snapshot] : [] } });
    }
    // Inspect the intended destination, then simulate a failed receipt.
    // Never forward an ARE request, even if routing fails.
    const body = JSON.parse(req.postDataJSON().message);
    actions.push(path.endsWith('/fixture/messages') && body.followUp ? 'continue'
      : !path.endsWith('/sessions') ? 'unexpected'
      : body.serviceReview && body.metricPlan ? 'review:' + body.service : 'new');
    return route.fulfill({ status: 503, json: {} });
  });
  await page.route(/\/ai\/q\/agents\/local_search/, route => {
    const req = route.request().postDataJSON();
    const input = JSON.parse(req.messages[0].content);
    const context = req.context;
    if (!Array.isArray(context?.resources?.availableDatasets) || context.resources.availableDatasets.length ||
        Object.keys(context.files ?? {}).length || requests >= examples.length || req.tools.length !== 1 || req.tools[0].id !== 'route_investigation' ||
        req.messages.length !== 1 || input.currentService !== 'checkout' || input.message !== examples[requests][0]) {
      return route.abort();
    }
    requests++;
    return route.continue();
  });
  for (const [index, [text, expected]] of examples.entries()) {
    await gotoApm(page, '/investigate/fixture');
    const prompt = apmFrame(page).getByLabel('Follow up in this investigation');
    await prompt.fill(text);
    await prompt.press('Enter');
    // Keep every case independent. A manual fallback must fail that case
    // without shifting the remaining response indexes or hiding other failures.
    const before = actions.length;
    const fallback = apmFrame(page).getByRole('dialog', { name: 'Choose investigation scope' });
    await expect.poll(async () => actions.length > before || await fallback.isVisible(),
      { timeout: 12_000 }).toBe(true);
    expect.soft(actions[before] ?? 'clarify', 'Synthetic case ' + (index + 1)).toBe(expected);
    expect.soft(actions.length - before).toBe(1);
  }
  expect(requests).toBe(examples.length);
});
