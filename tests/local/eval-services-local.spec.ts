import { expect, test } from '@playwright/test';
import { serviceCell, serviceDelta, positiveErrorRate, percentOrMore } from '../../eval/serviceCells';
import cpu from '../../eval/scenarios/adHighCpu';

test('service checks bind to the named header and exact service even when reordered', async ({ page }) => {
  await page.setContent(`<table>
    <thead><tr><th>Service</th><th>Requests</th><th>p99 <span>↓</span></th><th>p95</th><th>Errors</th></tr></thead>
    <tbody>
      <tr><td><a><span>load-generator</span></a></td><td></td><td>999 ms</td><td>99 ms</td><td>5%</td></tr>
      <tr><td><a><span>ad</span></a></td><td></td><td>21.6 ms<span aria-label="vs previous window: +43%">▲ +43%</span></td><td>7.5 ms</td><td>0.00%</td></tr>
    </tbody></table>`);
  const [p95, p99] = cpu.surfaceChecks;
  await expect(page.locator(p95.locator)).toHaveText('7.5 ms');
  await expect(page.locator(p99.locator)).toHaveText(/^21\.6 ms/);
  await expect(page.locator(serviceDelta('ad', 'p99'))).toHaveCount(1);
  await expect(page.locator(serviceDelta('ad', 'p99', 'down'))).toHaveCount(0);
  await expect(page.locator(serviceDelta('ad', 'p95'))).toHaveCount(0);
  await expect(page.locator(serviceCell('ad', 'Rate'))).toHaveCount(0);
  expect(new RegExp(p95.pattern!).test('1.5 ms')).toBe(false);
  expect(new RegExp(p99.pattern!).test('3.0 ms')).toBe(true);
});

test('a zero rate or a percentage delta never passes as errors', () => {
  for (const pattern of [positiveErrorRate, percentOrMore]) {
    expect(new RegExp(pattern).test('0.00%\n▲ +12.00%')).toBe(false);
    expect(new RegExp(pattern).test('1.02%')).toBe(true);
  }
  expect(new RegExp(positiveErrorRate).test('0.01%')).toBe(true);
  expect(new RegExp(percentOrMore).test('0.01%')).toBe(false);
});
