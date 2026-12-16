import { expect, test, type Page } from '@playwright/test';
import { checkMap, checkPlacement } from '../../eval/surfaces';

test.use({
  launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  contextOptions: { reducedMotion: 'reduce' },
  viewport: { width: 1480, height: 950 },
});

async function mapFixture(
  page: Page,
  scenario: 'ok' | 'denied' | 'empty' | 'unplaced' | 'kube' | 'health' | 'dense' | 'paths' = 'ok',
) {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  const jobs = new Map<string, string>();
  const counts = { reads: 0, guide: 0, queries: 0 };
  const services = scenario === 'empty' ? [] : ['frontend', 'shipping'];
  if (scenario === 'paths') services.push('checkout', 'catalog', 'payment', 'cart', 'inventory');
  if (scenario === 'dense') {
    services.push(...Array.from({ length: 18 }, (_, i) => 'downstream-worker-' + i));
  }
  const rows = services.map((svc) => ({
    svc,
    instance_id: svc + '-a',
    host_id: scenario === 'unplaced' ? '' : 'machine',
    p95_us: 90000,
    first_seen: 10,
    last_seen: 20,
    requests: 100,
  }));
  if (scenario === 'ok') rows.push({ ...rows[0], instance_id: 'frontend-b' });
  if (scenario === 'kube') {
    rows.forEach((row, i) =>
      Object.assign(row, {
        cluster_uid: 'secret-cluster',
        kube_ns: 'ns',
        deployment_name: row.svc,
        node_name: 'worker-a',
        pod_uid: 'pod-' + i,
        pod_name: row.svc + '-0',
        container_name: 'main',
        replicaset_name: row.svc + '-abc',
      }),
    );
    rows.push({
      ...rows[0],
      ...{
        pod_uid: 'other',
        pod_name: 'frontend-1',
        node_name: 'worker-b',
        instance_id: 'frontend-b',
        p95_us: 300000,
      },
    });
  }
  const ndjson = (items: object[]) => ({
    contentType: 'application/x-ndjson',
    body:
      [{ isFinished: true, totalEventCount: items.length }, ...items]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
  });
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname.endsWith('/ai/q/agents/local_search')) {
      counts.guide++;
      expect(req.postDataJSON().context).toEqual({ resources: { availableDatasets: [] }, files: {} });
      const context = JSON.parse(req.postDataJSON().messages[0].content);
      if (req.postDataJSON().tools[0].id === 'suggest_map') {
        const action =
          context.view === 'placement'
            ? { label: 'Compare both nodes', mode: 'nodes' }
            : { label: 'Inspect replica', mode: 'pod' };
        return route.fulfill(
          ndjson([
            {
              role: 'assistant',
              tool_calls: [
                {
                  id: 'ideas',
                  function: {
                    name: 'suggest_map',
                    arguments: JSON.stringify({ moves: [{ ...action, ref: context.selected, instance: 0 }] }),
                  },
                },
              ],
            },
          ]),
        );
      }
      const ref = context.services.find((s: { service: string }) => s.service === 'shipping').ref;
      return route.fulfill(
        ndjson([
          {
            role: 'assistant',
            tool_calls: [
              {
                id: 'single',
                function: { name: 'navigate_map', arguments: JSON.stringify({ ref, mode: 'callers' }) },
              },
            ],
          },
        ]),
      );
    }
    if (url.pathname.endsWith('/search/query')) {
      counts.queries++;
      const q = url.searchParams.get('query') ?? '';
      if (scenario === 'paths' && q.includes('criblapm_edge_')) {
        const latency = q.includes('criblapm_edge_latency_ms');
        const edges: [string, string, number, number, number?][] = [
          ['frontend', 'shipping', 600, 0, 3],
          ['frontend', 'checkout', 120, 12, 240],
          ['frontend', 'catalog', 2200, 0],
          ['frontend', 'cart', 1400, 8, 22],
          ['checkout', 'payment', 100, 1, 56],
          ['cart', 'inventory', 80, 0, 5],
          ['catalog', 'inventory', 2000, 0, 8],
        ];
        return route.fulfill(
          ndjson(
            edges.flatMap(([parent, child, calls, errors, ms]) => {
              const sample = { _kind: 'sample', _time: 1000, parent, child };
              return latency
                ? ms
                  ? [{ ...sample, _value: ms }]
                  : []
                : [
                    { ...sample, outcome: 'ok', _value: calls - errors },
                    { ...sample, outcome: 'error', _value: errors },
                  ];
            }),
          ),
        );
      }
      if (scenario === 'health') {
        const series = url.searchParams.has('step');
        const samples = (series ? [0, 1, 2, 3] : [0]).flatMap((i) => {
          const sample = (svc: string, _value: number, outcome?: string) => ({
            _kind: 'sample',
            _time: 1000 + i * 60,
            svc,
            _value,
            outcome,
          });
          if (q.includes('criblapm_request_latency_ms')) return [sample('shipping', 45 + 5 * i)];
          if (q.includes('criblapm_requests_total'))
            return [
              sample('frontend', 1600 + i, 'ok'),
              sample('shipping', 980 + i * 15, 'ok'),
              sample('shipping', 20 + i, 'error'),
            ];
          return [];
        });
        return route.fulfill(ndjson(samples));
      }
      return route.fulfill(
        ndjson(
          q.includes('criblapm_requests_total')
            ? services.map((svc) => ({ _kind: 'sample', svc, outcome: 'ok', _time: 1000, _value: 100 }))
            : [],
        ),
      );
    }
    if (url.pathname.endsWith('/search/jobs') && req.method() === 'POST') {
      counts.queries++;
      const { query } = req.postDataJSON();
      if (query.includes('cluster_uid')) {
        counts.reads++;
        if (scenario === 'denied') return route.fulfill({ status: 403, json: { message: 'Access denied' } });
      }
      const id = String(jobs.size + 1);
      jobs.set(id, query);
      return route.fulfill({ json: { items: [{ id, status: 'completed' }] } });
    }
    if (url.pathname.endsWith('/results')) {
      const q = jobs.get(url.pathname.split('/').at(-2)!) ?? '';
      return route.fulfill(
        ndjson(
          q.includes('proc_ratio')
            ? [{ ...rows[0], cpu: 0.25, memory: 0.8 }]
            : q.includes('cluster_uid')
              ? rows
              : [],
        ),
      );
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/map?range=-15m');
  await expect(page.getByRole('tab', { name: '3D' })).toHaveAttribute('aria-selected', 'true');
  return counts;
}

test('traffic moves independently of orbit, respects reduced motion and preserves path measurements', async ({
  page,
}) => {
  const counts = await mapFixture(page, 'paths');
  const canvas = page.locator('#map-panel canvas');
  const play = page.getByRole('button', { name: 'Play traffic' });
  const pause = page.getByRole('button', { name: 'Pause traffic' });
  await expect(play).toBeVisible();
  await page.getByLabel('Find map entity').selectOption('frontend');
  await expect(page.getByRole('group', { name: 'Dependency paths' })).toContainText('higher p95');
  const panel = page.getByRole('complementary', { name: 'Selected map entity' });
  const failed = panel.getByRole('button', { name: /To checkout/ });
  await expect(failed).toContainText('120 calls · 12 errors');
  await expect(failed).toContainText(/240(\.0+)? ms p95/);
  await expect(failed.locator('i')).toHaveCSS('background-color', 'rgb(220, 38, 38)');
  await expect(panel.getByRole('button', { name: /To shipping/ }).locator('i')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /To catalog/ })).toContainText('— p95');
  const selected = page.locator('button[data-kind=service][data-active=true]');
  await expect(selected).toBeVisible();
  const pin = await selected.boundingBox();
  const reads = counts.queries;
  await play.press('Enter');
  await expect(pause).toBeVisible();
  const first = await canvas.screenshot();
  await expect.poll(async () => first.equals(await canvas.screenshot())).toBe(false);
  expect(await selected.boundingBox()).toEqual(pin);
  await pause.click();
  await expect(play).toBeVisible();
  // React applies setFlow in an effect. Let the last submitted WebGL frame
  // reach the compositor before comparing the two paused images.
  await canvas.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const paused = await canvas.screenshot();
  expect(paused.equals(await canvas.screenshot())).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await play.click();
  await page.getByRole('button', { name: 'Play orbit' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(play).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play orbit' })).toBeVisible();
  expect(counts.queries).toBe(reads);
});

test('eval follows a service into its 3D callers without invoking Copilot', async ({ page }) => {
  const counts = await mapFixture(page, 'health');
  await checkMap(page, 'shipping');
  await checkPlacement(page, 'shipping');
  await expect(page.locator('#map-panel canvas')).toHaveAttribute('data-ready', 'host');
  expect(counts.guide).toBe(0);
});

test('placement eval follows the selected service into its own pod', async ({ page }) => {
  const counts = await mapFixture(page, 'kube');
  await page.getByLabel('Find map entity').selectOption('frontend');
  await checkPlacement(page, 'frontend');
  await expect(page.locator('#map-panel canvas')).toHaveAttribute('data-ready', 'pod');
  expect(counts.guide).toBe(0);
});

test('3D eval rejects a request count without a plotted latency series', async ({ page }) => {
  await mapFixture(page, 'health');
  await expect(checkMap(page, 'frontend')).rejects.toThrow('3D inspector did not plot p95');
});

test('a selected service in a crowded map retains a reachable label and preview', async ({ page }) => {
  await page.setViewportSize({ width: 1170, height: 760 });
  await mapFixture(page, 'dense');
  const map = page.locator('#map-panel');
  const pin = map.locator('button[data-kind="service"][data-active]');
  await expect(map).toHaveAttribute('aria-busy', 'false');
  for (const index of [0, 4, 8, 12, 16]) {
    const name = 'downstream-worker-' + index;
    await map.getByLabel('Find map entity').selectOption(name);
    await expect(pin).toContainText(name);
    await expect(pin).toBeVisible({ timeout: 1500 });
    await expect(pin).not.toContainText('0 μs');
    await expect(map.getByLabel('Selected map entity')).toContainText('Prior window · — p95');
    await expect(map.getByLabel('Find map entity')).toHaveAttribute('title', name);
    await pin.hover();
    await expect(map.getByRole('tooltip').locator('strong')).toHaveText(name);
    await pin.press('Escape');
  }
});

test('clicking a 3D service keeps all three trends on the right even when hovering another service', async ({
  page,
}) => {
  const counts = await mapFixture(page, 'health');
  const map = page.locator('#map-panel');
  const inspector = map.getByLabel('Selected map entity');
  const preview = map.getByRole('tooltip');
  const pins = map.locator('button[data-kind=service]');
  await expect(map).toHaveAttribute('aria-busy', 'false');
  const shipping = pins.filter({ hasText: 'shipping' });
  await expect(shipping).toBeVisible();
  const reads = counts.queries;
  const box = (await shipping.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y - 30);
  await page.mouse.move(0, 0);
  await expect(preview).toHaveCount(0);
  await expect(inspector.getByRole('heading', { name: 'shipping', exact: true })).toBeVisible();
  const canvas = (await map.locator('canvas').boundingBox())!;
  expect((await inspector.boundingBox())!.x).toBeGreaterThanOrEqual(canvas.x + canvas.width);

  const checkSelection = async () => {
    await expect(inspector.getByText('2.00%', { exact: true })).toBeVisible();
    await expect(inspector.getByText('45.00 ms', { exact: true })).toBeVisible();
    for (const name of ['request rate', 'error rate', 'p95']) {
      const chart = inspector.getByRole('img', { name: 'shipping ' + name + ' sparkline', exact: true });
      await expect(chart).toBeInViewport({ ratio: 0.95 });
      await expect(chart.locator('path[fill=none]')).toHaveAttribute('d', /^M.+/);
    }
  };
  await checkSelection();
  await pins.filter({ hasText: 'frontend' }).hover();
  await expect(preview.getByText('frontend', { exact: true })).toBeVisible();
  await checkSelection();
  expect(counts.queries).toBe(reads);
  expect(counts.guide).toBe(0);
});

test('changing the selected service resets a scrolled 3D inspector to its trends', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 900 });
  await mapFixture(page, 'health');
  const inspector = page.getByLabel('Selected map entity');
  await expect(page.locator('#map-panel')).toHaveAttribute('aria-busy', 'false');
  await expect(inspector.getByRole('heading', { name: 'frontend', exact: true })).toBeVisible();
  const scroll = await inspector.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  await page.getByLabel('Find map entity').selectOption('shipping');
  await expect(inspector.getByRole('heading', { name: 'shipping', exact: true })).toBeVisible();
  expect(await inspector.evaluate((el) => el.scrollTop)).toBe(0);
});

test('3D service previews reuse the three chart series and watch color from the other views', async ({
  page,
}) => {
  const counts = await mapFixture(page, 'health');
  const map = page.locator('#map-panel');
  const inspector = page.getByLabel('Selected map entity');
  const picker = page.getByLabel('Find map entity');
  const preview = map.getByRole('tooltip');
  await expect(map).toHaveAttribute('aria-busy', 'false');
  await expect(picker).toHaveValue('frontend');
  await expect(inspector.getByText('Insufficient samples')).toBeVisible();
  await expect(inspector.getByRole('img', { name: /p95/ })).toHaveCount(0);
  const pin = map.locator('button[data-kind=service]').filter({ hasText: 'shipping' });
  await expect(pin).toBeVisible();
  const reads = counts.queries;
  const watch = 'rgb(234, 179, 8)';
  await expect(page.getByText('Watch', { exact: true }).locator('span')).toHaveCSS('background-color', watch);
  await expect(pin.locator('i')).toHaveCSS('background-color', watch);
  // This two-service fixture leaves room for each label just below its
  // sphere. Exercise Three's raycast separately from the HTML button.
  const box = (await pin.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y - 30);
  await expect(preview.getByText('shipping')).toBeVisible();
  await expect(preview.getByRole('img')).toHaveCount(3);
  await page.mouse.down();
  await expect(preview).toHaveCount(0);
  await page.mouse.move(box.x + box.width / 2 + 15, box.y - 30);
  await page.mouse.up();
  await expect(picker).toHaveValue('frontend');
  await page.mouse.move(0, 0);
  await map.locator('canvas').press('Home');
  await pin.hover();
  await expect(preview.getByText('Errors observed')).toBeVisible();
  await expect(preview.getByText('2.00%')).toBeVisible();
  await expect(preview.getByText('45.00 ms')).toBeVisible();
  for (const name of ['request rate', 'error rate', 'p95']) {
    await expect(
      preview.getByRole('img', { name: 'shipping ' + name + ' sparkline' }).locator('path[fill=none]'),
    ).toHaveAttribute('d', /^M.+/);
  }
  await expect(picker).toHaveValue('frontend');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await page.mouse.move(0, 0);
  await pin.focus();
  await expect(pin).toHaveAttribute('aria-describedby', 'map-service-preview');
  await expect(preview.getByRole('img')).toHaveCount(3);
  await pin.press('Enter');
  await expect(preview).toHaveCount(0);
  await expect(picker).toHaveValue('shipping');
  await expect(inspector.locator('[data-health=watch] i')).toHaveCSS('background-color', watch);
  await expect(inspector.getByRole('img')).toHaveCount(3);
  await expect(page.getByText(/needing attention/)).toHaveCount(0);
  expect(counts.queries).toBe(reads);
  expect(counts.guide).toBe(0);

  for (const name of ['Graph', 'Isometric']) {
    await page.getByRole('tab', { name, exact: true }).click();
    const node = map
      .locator('svg text')
      .filter({ hasText: /^shipping$/ })
      .locator('..');
    // Both views have the same labels. Wait for the new geometry before
    // hovering the painted surface so the event can't hit the outgoing view.
    const shape = name === 'Graph' ? 'circle' : 'ellipse';
    await expect(node.locator(`${shape}[fill=none][stroke]`)).toHaveCSS('stroke', watch);
    await node.locator(`${shape}[stroke]:not([fill=none])`).hover();
    await expect(map.getByRole('img', { name: /^shipping .* sparkline$/ })).toHaveCount(3);
  }
});

test('3D follows the shell, requests placement on demand and retains the two other views', async ({
  page,
}) => {
  const counts = await mapFixture(page);
  const canvas = page.locator('#map-panel canvas');
  await expect(canvas).toHaveAttribute('data-ready', 'services');
  expect(counts.reads).toBe(0);
  const picker = page.getByLabel('Find map entity');
  await picker.selectOption('frontend');
  await canvas.press('ArrowRight');
  await canvas.press('Home');
  const surface = () =>
    canvas.evaluate((el) => getComputedStyle(el).getPropertyValue('--map-surface').trim());
  const light = await surface();
  expect(light).not.toBe('');
  await page.evaluate(() => window.postMessage({ type: 'CRIBL_APP_LAYOUT', theme: 'dark' }, location.origin));
  await expect(page.locator('body')).toHaveClass(/dark/);
  await expect.poll(surface).not.toBe(light);
  await page.getByText('Placement', { exact: true }).first().click();
  await expect(canvas).toHaveAttribute('data-depth', '50');
  await expect(page.getByText('25%', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Inside host' }).click();
  await expect(canvas).toHaveAttribute('data-depth', '100');
  const residents = page.locator('button[data-kind=resident]');
  await expect(residents.filter({ hasText: 'frontend-a' })).toBeVisible();
  await expect(residents.filter({ hasText: 'frontend-b' })).toBeVisible();
  await residents.filter({ hasText: 'shipping' }).click();
  await expect(picker).toHaveValue('shipping');
  await page.getByLabel('Undo navigation').click();
  await expect(picker).toHaveValue('frontend');
  await page.getByLabel('Placement depth').press('Home');
  await expect(canvas).toHaveAttribute('data-depth', '0');
  expect(counts.reads).toBe(2);
  await expect(page.getByRole('region', { name: 'Map guide' })).toBeVisible();
  expect(counts.guide).toBe(0);
  await page.getByLabel('Map question').fill('Who calls shipping?');
  await page.getByRole('button', { name: 'Ask Copilot' }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'callers');
  expect(counts.guide).toBe(1);
  await expect(picker).toHaveValue('shipping');
  await page.getByRole('tab', { name: '3D' }).press('ArrowRight');
  await expect(page).toHaveURL(/range=-15m&view=graph/);
  await page.getByRole('tab', { name: 'Graph' }).press('ArrowRight');
  await expect(page).toHaveURL(/view=isometric/);
  await page.getByRole('tab', { name: 'Isometric' }).press('Home');
  await expect(canvas).toBeVisible();
  await canvas.dispatchEvent('webglcontextlost');
  await expect(page.getByRole('tab', { name: 'Graph' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/WebGL 2 is unavailable/)).toBeVisible();
});

for (const scenario of ['denied', 'empty', 'unplaced'] as const) {
  test('map remains usable with ' + scenario + ' data', async ({ page }) => {
    await mapFixture(page, scenario);
    if (scenario === 'empty') {
      await expect(page.getByText(/No services or peers/)).toBeVisible();
      return;
    }
    await page.getByText('Placement', { exact: true }).first().click();
    await expect(
      page.getByText(scenario === 'denied' ? /Instance search failed/ : /No stable host identity/),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Inside host' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'View service' })).toHaveAttribute('href', /range=-15m/);
    await page.getByLabel('Find map entity').selectOption('shipping');
    await expect(page.getByRole('heading', { name: 'shipping' })).toBeVisible();
  });
}

test('Kubernetes placement keeps pods scoped and refreshes Copilot guidance only after opt-in', async ({
  page,
}) => {
  const counts = await mapFixture(page, 'kube');
  const canvas = page.locator('#map-panel canvas');
  const guide = page.getByRole('region', { name: 'Map guide' });
  await page.getByLabel('Find map entity').selectOption('frontend');
  await guide.getByRole('button', { name: 'Locate frontend' }).click();
  await expect(canvas).toHaveAttribute('data-depth', '50');
  await expect(page.locator('button[data-kind=pod]:visible')).toHaveCount(2);
  await expect(page.getByText('shipping-0', { exact: true })).toHaveCount(0);
  await expect(guide.getByText('Group by 2 nodes')).toBeVisible();
  expect(counts.guide).toBe(0);
  await guide.getByText('Enable AI suggestions').click();
  await expect(guide.getByText('Compare both nodes')).toBeVisible();
  await expect(page.locator('[data-kind=controller]:visible')).toHaveCount(1);
  await guide.getByText('Compare both nodes').click();
  await expect(page.locator('[data-kind=controller]:visible')).toHaveCount(2);
  await expect(guide.getByText('Inspect replica')).toBeVisible();
  expect(counts.guide).toBe(2);
  await guide.getByText('Inspect replica').click();
  await guide.getByText('Stop AI suggestions').click();
  await expect(canvas).toHaveAttribute('data-ready', 'pod');
  await expect(page.locator('button[data-kind=resident]:visible')).toHaveCount(1);
  await expect(page.getByText('Also on this host')).toHaveCount(0);
  await expect(guide.getByText('Compare 2 pods')).toBeVisible();
  await expect(page.locator('button[data-kind=resident]:visible')).toContainText('main');
  expect(counts.reads).toBe(2);
});
