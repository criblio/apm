// Render only the local build. No host, credentials, cookies or external requests.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const dest = resolve(process.env.PREVIEW_DIR || 'dist/review');
await mkdir(dest, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 946 }, reducedMotion: 'reduce' });
  const errors = [];
  const external = [];
  page.on('request', (req) => {
    if (/^https?:/.test(req.url()) && !req.url().startsWith('http://localhost/'))
      external.push('unexpected network request');
  });
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log(e.message.slice(0, 200));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(msg.text().slice(0, 200));
  });
  await page.route('**/*', (r) => {
    if (r.request().url() === new URL('./dist/review.html?theme=dark', import.meta.url).href)
      return r.continue();
    const url = new URL(r.request().url());
    if (url.origin !== 'http://localhost') return r.abort();
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return r.fulfill({ path: fileURLToPath(new URL('./dist/' + path, import.meta.url)) });
  });
  const goto = async (search) => {
    await page.goto('http://localhost/?' + search);
    await page.locator('canvas[data-ready]').waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  async function snap(id) {
    await page.waitForTimeout(300);
    console.log(
      id,
      await page.evaluate(() => {
        const c = document.querySelector('canvas');
        return [
          c.dataset.draws,
          c.dataset.triangles,
          document.body.scrollWidth,
          document.body.scrollHeight,
          [...document.querySelectorAll('.pin')].filter((n) => !n.hidden).length,
        ];
      }),
    );
    await page.screenshot({ path: resolve(dest, id + '.png'), fullPage: true });
  }
  await goto('theme=dark');
  await snap('placement');
  assert.equal(await page.locator('.pin:visible').count(), 7);
  await page.getByText('Show hot host', { exact: true }).click();
  await page.locator('canvas[data-ready=host]').waitFor();
  await snap('host');
  assert.equal(await page.locator('.pin.resident:visible').count(), 4);
  if (!process.argv.includes('--quick')) {
    await goto('theme=light&mode=services');
    await snap('services');
    await page.getByText('Trace callers', { exact: true }).click();
    await page.locator('canvas[data-ready=callers]').waitFor();
    await snap('callers');
    assert.deepEqual(await page.locator('.pin.stage:visible').allTextContents(), [
      'Entry',
      'Stage 1',
      'Stage 2',
      'Stage 3',
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await goto('theme=dark&mode=placement');
    await snap('mobile');
    assert.equal(await page.locator('.pin:visible').count(), 7);
    await page.setViewportSize({ width: 1500, height: 946 });
    await page.goto(new URL('./dist/review.html?theme=dark', import.meta.url).href);
    const ready = (mode) => page.locator('canvas[data-ready=' + mode + ']').waitFor();
    await ready('placement');
    const slider = page.getByRole('slider');
    await slider.press('Home');
    await ready('services');
    assert.equal(await page.locator('.pin:visible').count(), 15);
    await page.getByText('Turn sideways', { exact: true }).click();
    await ready('callers');
    assert.equal(await page.locator('.pin.service:visible').count(), 4);
    await page.getByText('Show all', { exact: true }).click();
    await ready('services');
    await slider.press('End');
    await ready('host');
    await slider.press('ArrowLeft');
    assert.equal(await page.locator('canvas').getAttribute('data-depth'), '99');
    await slider.press('Home');
    await page.locator('.pin:visible').filter({ hasText: 'checkout' }).click();
    await page.locator('h1').filter({ hasText: 'checkout' }).waitFor();
    await page.getByLabel('Undo navigation').click();
    await page.locator('h1').filter({ hasText: 'payment' }).waitFor();
    const input = page.getByLabel('Map question');
    await input.fill('What changed around checkout?');
    await input.press('Enter');
    await page.getByText(/Check payment next/).waitFor();
    await page.getByText('Show hot host', { exact: true }).click();
    await ready('host');
    await page.locator('.pin.resident:visible').filter({ hasText: 'frontend-02' }).click();
    await page.locator('h1').filter({ hasText: 'frontend' }).waitFor();
    await page.getByText('Also on worker-07').waitFor();
    await page.getByLabel('Zoom in').click();
    await page.getByLabel('Zoom out').click();
    await page.getByLabel('Orbit automatically').click();
    await page.getByLabel('Pause motion').click();
    const canvas = page.locator('canvas');
    const before = await page.locator('.pin.active:visible').first().getAttribute('style');
    await canvas.press('ArrowLeft');
    assert.notEqual(await page.locator('.pin.active:visible').first().getAttribute('style'), before);
    await page.getByLabel('Reset camera').click();
    await input.fill('Show cart-cache');
    await page.getByText('Show me', { exact: true }).click();
    await ready('services');
    await page.getByText('Database peer', { exact: true }).waitFor();
    await page.getByText('Placement', { exact: true }).click();
    await page.getByText(/This peer has no observed/).waitFor();
    await canvas.evaluate((c) => c.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
    await page.getByText('3D is unavailable').waitFor();
    await page.locator('.fallback button').filter({ hasText: 'shipping' }).click();
    await page.locator('h1').filter({ hasText: 'shipping' }).waitFor();
    assert.deepEqual(external, []);
    console.log('Offline navigation, evidence, zoom, keyboard, fallback and peer checks passed.');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
