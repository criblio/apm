import { expect, test } from '@playwright/test';
import { scoreInvestigation } from '../../eval/investigation';

function summary(answer: string) {
  return `<div class="chat__summaryCard"><div>Redis from a tool</div>
    <div class="chat__summaryConclusion"><div>Conclusion</div><div>${answer}</div></div></div>`;
}

test('only a new Investigator conclusion can match', async ({ page }) => {
  await page.setContent(`<div>Investigate Redis</div>${summary('Redis failed')}`);
  const score = (answer: string) => scoreInvestigation(page, async () => {
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), summary(answer));
  }, 'redis', 1000);
  expect(await score('No change observed')).toEqual({ completed: true, mentionsRootCause: false, score: 0 });
  expect(await score('Failures point to Redis')).toEqual({ completed: true, mentionsRootCause: true, score: 1 });
  expect(await scoreInvestigation(page, async () => {}, 'redis', 100))
    .toEqual({ completed: false, mentionsRootCause: false, score: 0, failure: 'timeout' });
});

test('only a new terminal error ends an investigation and its text stays private', async ({ page }) => {
  await page.setContent('<div class="chat__errorBanner">old error</div>');
  const run = (html: string) => scoreInvestigation(page, async () => {
    await page.evaluate(content => document.body.insertAdjacentHTML('beforeend', content), html);
  }, 'redis', 1000);
  expect(await run('<div class="chat__toolResultError">failed read</div>' + summary('Redis timeout')))
    .toEqual({ completed: true, mentionsRootCause: true, score: 1 });
  expect(await run('<div class="chat__errorBanner">private error with Redis</div>'))
    .toEqual({ completed: false, mentionsRootCause: false, score: 0, failure: 'Investigator error' });
  expect(await run('<div class="chat__errorBanner" role="alert">private error</div>'))
    .toEqual({ completed: false, mentionsRootCause: false, score: 0, failure: 'AI session expired' });
});

test('an unstructured final answer is distinct from an in-flight request', async ({ page }) => {
  const result = await scoreInvestigation(page, async () => {
    await page.setContent('<div class="chat__assistantBody">Redis timed out</div><button>New investigation</button>');
  }, 'redis', 1000);
  expect(result).toEqual({ completed: false, mentionsRootCause: false, score: 0, failure: 'missing summary' });
});
