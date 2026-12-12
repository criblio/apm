import { expect, test } from '@playwright/test';
import { investigationPrompt } from '../helpers/apmApp';

test('Copilot accepts a question, displays the reply and starts fresh', async ({ page }) => {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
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
