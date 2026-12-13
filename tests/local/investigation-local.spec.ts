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
    .toEqual({ completed: false, mentionsRootCause: false, score: 0 });
});
