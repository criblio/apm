import { expect, test } from '@playwright/test';
import { serviceCell, serviceClass, serviceDelta, positiveErrorRate, percentOrMore } from '../../eval/serviceCells';
import cpu from '../../eval/scenarios/adHighCpu';
import gc from '../../eval/scenarios/adManualGc';
import cache from '../../eval/scenarios/recommendationCacheFailure';
import { additionalScenarios } from '../../eval/demoScenarios';

test('a latency restatement alone cannot satisfy the CPU diagnosis', () => {
  const expected = new RegExp(cpu.investigator!.expectedRootCausePattern, 'i');
  expect(cpu.investigator!.prompt).not.toMatch(expected);
  expect('A broad shift increased p95 and p99 for both operations').not.toMatch(expected);
  expect('The JVM showed high CPU utilization at the onset').toMatch(expected);
});

test('paused downstream services can be identified in traces rooted elsewhere', async ({ page }) => {
  const participant = gc.surfaceChecks.find(item => item.page === 'serviceTraces')!;
  const detail = gc.surfaceChecks.find(item => item.surface === 'adDetailP99Increase')!;
  await page.setContent(`
    <span>p95</span><span>1 ms <span aria-label="vs previous window: +100%">▲</span></span>
    <section aria-label="traces"><table><tbody>
      <tr><td>load-generator</td><td title="load-generator, address, frontend">3</td></tr>
    </tbody></table></section>`);
  await expect(page.locator(detail.locator)).toHaveCount(0);
  await page.locator('body > span').first().evaluate(el => { el.textContent = 'p99'; });
  await expect(page.locator(detail.locator)).toBeVisible();
  const member = page.locator(participant.locator);
  await expect(member).toHaveCount(0);
  for (const title of ['ad, frontend', 'load-generator, ad, frontend', 'frontend, ad', 'ad']) {
    await page.locator('td[title]').evaluate((el, value) => el.setAttribute('title', value), title);
    await expect(member).toBeVisible();
  }
  expect(gc.investigator!.prompt).not.toMatch(new RegExp(gc.investigator!.expectedRootCausePattern, 'i'));
});

test('a percentile label, an unrelated service or an empty series cannot pass a scenario', async ({ page }) => {
  await page.setContent(`
    <div class="wrap"><span>Error classes</span><ul>
      <li><span class="svcName">load-generator</span>ad</li>
      <li><span class="svcName">checkout</span>cart unavailable</li>
    </ul></div>
    <div role="group" aria-label="Request duration">p95 p99 <svg><path d="" stroke="blue" /></svg></div>
    <section aria-label="Metric details">
      <select><option>otel_metric_overflow</option></select>
      <table><tbody><tr><td>false</td><td>82</td></tr><tr><td>true</td><td>—</td></tr></tbody></table>
    </section>`);
  await expect(page.locator(serviceClass('ad', 'errors'))).toHaveCount(0);
  await expect(page.locator(serviceClass('cart', 'errors', 'checkout'))).toHaveCount(1);
  const chart = page.locator(cpu.surfaceChecks[2].locator);
  await expect(chart).toHaveCount(0);
  await page.locator('path').evaluate(path => path.setAttribute('d', 'M0 4L20 8'));
  await expect(chart).toBeVisible();
  const overflow = additionalScenarios.find(s => s.flag === 'cartMetricCardinalityOverflow')!.surfaceChecks[0];
  const latest = page.locator(overflow.locator);
  await expect(latest).not.toHaveText(new RegExp(overflow.pattern!));
  await latest.evaluate(cell => { cell.textContent = '7 ms'; });
  await expect(latest).toHaveText(new RegExp(overflow.pattern!));
});

test('service checks bind to the named header and exact service even when reordered', async ({ page }) => {
  await page.setContent(`<table>
    <thead><tr><th>Service</th><th>Requests</th><th>p99 <span>↓</span></th><th>p95</th><th>Errors</th></tr></thead>
    <tbody>
      <tr><td><a><span>load-generator</span></a></td><td></td><td>999 ms</td><td>99 ms</td><td>5%</td></tr>
      <tr><td><a><span>ad</span></a></td><td></td><td>21.6 ms<span aria-label="vs previous window: +43%">▲ +43%</span></td><td>7.5 ms</td><td>0.00%</td></tr>
    </tbody></table>`);
  const [p95, p99] = cpu.surfaceChecks;
  await expect(page.locator(serviceCell('ad', 'p95'))).toHaveText('7.5 ms');
  await expect(page.locator(serviceCell('ad', 'p99'))).toHaveText(/^21\.6 ms/);
  await expect(page.locator(p99.locator)).toHaveCount(1);
  await expect(page.locator(serviceDelta('ad', 'p99', 'down'))).toHaveCount(0);
  await expect(page.locator(p95.locator)).toHaveCount(0);
  await expect(page.locator(serviceCell('ad', 'Rate'))).toHaveCount(0);
});

test('CPU pressure needs two rising percentiles, even on a fast service', async ({ page }) => {
  const [p95, p99] = cpu.surfaceChecks;
  await page.setContent(`<table>
    <thead><tr><th>Service</th><th>p95</th><th>p99</th></tr></thead>
    <tbody><tr><td><a><span>ad</span></a></td>
      <td>1.8 ms <span aria-label="vs previous window: +115%">▲ +115%</span></td>
      <td>2.4 ms <span aria-label="vs previous window: +182%">▲ +182%</span></td>
    </tr></tbody></table>`);
  await expect(page.locator(p95.locator)).toBeVisible();
  await expect(page.locator(p99.locator)).toBeVisible();
  await page.locator('td:last-child span').evaluate(el => el.setAttribute('aria-label', 'vs previous window: -42%'));
  await expect(page.locator(p99.locator)).toHaveCount(0);
  await expect(page.locator(p95.locator)).toBeVisible();
});

test('a zero rate or a percentage delta never passes as errors', () => {
  for (const pattern of [positiveErrorRate, percentOrMore]) {
    expect(new RegExp(pattern).test('0.00%\n▲ +12.00%')).toBe(false);
    expect(new RegExp(pattern).test('1.02%')).toBe(true);
  }
  expect(new RegExp(positiveErrorRate).test('0.01%')).toBe(true);
  expect(new RegExp(percentOrMore).test('0.01%')).toBe(false);
});

test('cache pressure needs a change on the affected service and a measured map latency', async ({ page }) => {
  const [change] = cache.surfaceChecks;
  await page.setContent(`<table>
    <thead><tr><th>Service</th><th>Errors</th><th>Rate</th><th>p95</th></tr></thead>
    <tbody>
      <tr><td><a><span>recommendation-api</span></a></td>
        <td><span aria-label="vs previous window: +5 pp">5%</span></td><td></td><td></td></tr>
      <tr><td><a><span>recommendation</span></a></td>
        <td><span>0.00%</span></td><td><span aria-label="vs previous window: +50%">40/min</span></td>
        <td><span aria-label="vs previous window: -50%">10 ms</span></td></tr>
    </tbody></table>
    <aside aria-label="Selected map entity"><dl><dt>p95 latency</dt><dd>—</dd></dl></aside>`);
  const chip = page.locator(change.locator);
  await expect(chip).toHaveCount(0);
  const latency = page.locator(serviceCell('recommendation', 'p95')).locator('span');
  await latency.evaluate(el => el.setAttribute('aria-label', 'vs previous window: +100%'));
  await expect(chip).toHaveText('10 ms');
  await latency.evaluate(el => el.removeAttribute('aria-label'));
  await page.locator(serviceCell('recommendation', 'Errors')).locator('span').evaluate(el => {
    el.textContent = '2.00%';
    el.setAttribute('aria-label', 'vs previous window: +2.00 pp');
  });
  await expect(chip).toHaveText('2.00%');
  const map = cache.surfaceChecks.find(check => check.page === 'systemArch')!;
  const value = page.locator(map.locator);
  await expect(value).toHaveText('—');
  const measured = new RegExp(map.pattern!);
  for (const text of ['—', '0.00 ms', '0 μs', '0.15%']) expect(text).not.toMatch(measured);
  for (const text of ['600 μs', '63.91 ms', '1.08 s']) expect(text).toMatch(measured);
  expect(cache.investigator!.prompt).not.toMatch(new RegExp(cache.investigator!.expectedRootCausePattern, 'i'));
});
