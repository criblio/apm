import { createHash } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { installPreviewBase } from '../helpers/apmApp';
import { activeAlertFor, incidentFor, issueFor, serviceCell } from '../../eval/serviceCells';
import { checkEvidence, checkHealth, checkMetric, checkServiceRow, openFaultService, openMetric, openService, servicesTable } from '../../eval/surfaces';

const trace = 'b'.repeat(32);
async function fixture(page: Page) {
  await page.addInitScript(() => {
    window.CRIBL_BASE_PATH = '/';
    window.CRIBL_API_URL = location.origin + '/api/v1';
  });
  const queries: string[] = [];
  const jobs = new Map<string,string>();
  const mode = { prior: undefined as Promise<void> | undefined, denied: false, empty: false, review: false, missing: 'none' as 'none' | 'inventory' | 'all' | 'latency-and-status' };
  const history = { denied: false, rows: [] as object[] };
  const alerts = { denied: false, rows: [] as object[] };
  const now = Math.floor(Date.now() / 1000);
  const result = (rows: object[]) => ({
    contentType: 'application/x-ndjson',
    body: [{ isFinished: true, totalEventCount: rows.length }, ...rows].map(row => JSON.stringify(row)).join('\n') + '\n',
  });
  const metrics = [
    { name: 'criblapm_requests_total', type: 'counter', activeSeriesCount: 15, samplesPerMinute: 32 },
    { name: 'rpc_duration_seconds', type: 'hist_default', activeSeriesCount: 8, samplesPerMinute: 10 },
    { name: 'memory_bytes', type: 'gauge', activeSeriesCount: 3, samplesPerMinute: 9 },
  ];
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path.endsWith('/local_search/engines')) {
      return route.fulfill({ json: { items: [{ id: 'test', metricsDatasetId: 'metrics', status: 'ready' }] } });
    }
    if (path.endsWith('/metrics/summary')) return route.fulfill({ json: { rows: metrics } });
    if (path.endsWith('/prom/api/v1/metadata')) return route.fulfill({ json: {
      status: 'success', data: {
        rpc_duration_seconds: [{ type: 'hist_default', unit: 's', help: 'Duration of a remote call' }],
        retired_metric: [{ type: 'gauge', help: 'Previously active' }],
      },
    } });
    if (path.endsWith('/prom/api/v1/series')) {
      return route.fulfill({ json: { status: 'success', data: url.searchParams.get('match[]')?.includes('requests')
        ? [{ svc: 'checkout', outcome: 'ok' }, { svc: 'storefront', outcome: 'error' }]
        : [{ service_name: 'checkout', zone: 'west' }] } });
    }
    if (path.endsWith('/search/query')) {
      const q = url.searchParams.get('query') || '';
      queries.push(q);
      if (mode.denied) return route.fulfill({ status: 403, json: { message: 'Forbidden' } });
      if (mode.empty) return route.fulfill(result([]));
      const current = url.searchParams.get('latest') === 'now';
      if (!current && mode.prior && q.includes('criblapm_requests_total')) await mode.prior;
      if (current && mode.missing === 'inventory' && q.includes('svc="inventory"')) {
        return route.fulfill(result([]));
      }
      if (current && mode.missing === 'all') return route.fulfill(result([]));
      if (mode.missing === 'latency-and-status' && /criblapm_(request_latency_ms|status_class_total)/.test(q)) {
        return route.fulfill(result([]));
      }
      const sample = (_value: number, labels: object, _time = now) => ({ _kind: 'sample', _value, _time, ...labels });
      const latency = q.includes('quantile="p99"') ? 90 : q.includes('quantile="p95"') ? 60 : 24;
      if (url.searchParams.has('step')) {
        const data = Array.from({ length: 20 }, (_,i) => {
          const t = now - 60 * (20-i);
          const v = 20 + i + 6 * Math.sin(i);
          if (q.includes('criblapm_request_latency_ms')) {
            const value = latency * (1 + Math.sin(i) / 5 + (i > 13 ? 0.2 : 0));
            return q.includes('svc="') ? [sample(value, {}, t)] :
              ['checkout', 'storefront', 'inventory'].map(svc => sample(value, { svc }, t));
          }
          if (q.includes('rpc_duration_seconds')) return [sample(0.25, { zone: 'west' }, t)];
          if (q.includes('by (outcome)')) return [sample(v, { outcome: 'ok' }, t),sample(v/5, { outcome: 'error' }, t)];
          if (q.includes('by (svc, outcome)')) return ['checkout','storefront'].map(svc => sample(v, { svc, outcome: 'ok' },t));
          return [sample(v, {}, t)];
        });
        return route.fulfill(result(data.flat()));
      }
      if (q.includes('criblapm_request_latency_ms')) return route.fulfill(result(
        q.includes('svc="') ? [sample(latency, {})] :
          ['checkout', 'storefront', 'inventory'].map((svc, i) => sample(latency * (1 - i / 4), { svc })),
      ));
      if (q.includes('criblapm_edge_calls_total')) return route.fulfill(result([
        sample(760, { parent: 'storefront', child: 'checkout', outcome: 'ok' }),
        sample(47, { parent: 'checkout', child: 'billing', outcome: 'error' }),
        sample(20, { parent: 'unrelated', child: 'elsewhere', outcome: 'ok' }),
      ]));
      if (q.includes('criblapm_requests_total') && q.includes('by (operation')) return route.fulfill(result([
        sample(800, { operation: 'POST /purchase', outcome: 'ok' }),
        ...(mode.review ? [sample(900, { operation: 'GET /metrics', outcome: 'ok' })] : []),
      ]));
      if (q.includes('criblapm_requests_total{svc="checkout"}')) return route.fulfill(result([
        sample(current ? 700 : 800, { outcome: 'ok' }), sample(current && !mode.review ? 100 : 0, { outcome: 'error' }),
      ]));
      if (q.includes('criblapm_requests_total')) return route.fulfill(result([
        sample(current ? 700 : 800, { svc: 'checkout', outcome: 'ok' }),
        sample(current ? 100 : 0, { svc: 'checkout', outcome: 'error' }),
        sample(1800, { svc: 'storefront', outcome: 'ok' }),
        sample(200, { svc: 'storefront', outcome: 'error' }),
        ...(!current || mode.missing !== 'inventory' ? [sample(1200, { svc: 'inventory', outcome: 'ok' })] : []),
        ...(!current ? [sample(3, { svc: 'low-volume', outcome: 'ok' })] : []),
      ]));
      return route.fulfill(result([]));
    }
    if (path.endsWith('/search/jobs') && req.method() === 'POST') {
      const q = String(req.postDataJSON().query);
      const id = String(jobs.size + 1);
      jobs.set(id, q);
      if (mode.denied || (history.denied && q.includes('criblapm__alert_history')) ||
          (alerts.denied && q.includes('criblapm__home_alerts'))) {
        return route.fulfill({ status: 403, json: { message: 'Forbidden' } });
      }
      return route.fulfill({ json: { items: [{ id, status: 'completed' }] } });
    }
    if (path.endsWith('/results')) {
      const q = jobs.get(path.split('/').at(-2)!) || '';
      const row = { trace_id: trace, service_name: 'checkout', name: 'POST /purchase', _time: now };
      if (mode.empty) return route.fulfill(result([]));
      if (q.includes('criblapm__alert_history')) return route.fulfill(result(history.rows));
      if (mode.missing === 'inventory' && q.includes('criblapm__home_alerts') && q.includes('inventory')) {
        return route.fulfill(result([{ alert_status: 'ok' }, { alert_status: 'firing' }]));
      }
      if (q.includes('criblapm__home_alerts')) return route.fulfill(result(alerts.rows));
      let rows: object[] = [];
      if (q.includes('code_line=attributes')) {
        rows = [{ ...row, body: 'Example declined request', severity_text: 'ERROR', severity_number: 17 }];
      } else if (q.includes('first_seen=max(_time)')) {
        rows = [{ ...row, first_seen: now, error_count: 2 }];
      } else if (q.includes('trace_id in (')) {
        rows = [{ ...row, span_id: 'b'.repeat(16), parent_span_id: 'a'.repeat(16), start_time_unix_nano: 5000, end_time_unix_nano: 9000 },
          { ...row, span_id: 'a'.repeat(16), start_time_unix_nano: 1000, end_time_unix_nano: 10000 },
          ...Array.from({ length: 23 }, (_, i) => ({
            ...row, span_id: (i + 1).toString(16).padStart(16, '0'), parent_span_id: 'a'.repeat(16),
            start_time_unix_nano: 2000 + i, end_time_unix_nano: 3000 + i,
          }))];
      } else if (q.includes('sort by status_code desc, duration_ms desc')) {
        rows = [{ ...row, name: 'GET /metrics' }, { ...row, span_id: 'b'.repeat(16), parent_span_id: 'a'.repeat(16), _time: now - 5 }];
      } else if (q.includes('trace_start_ns')) rows = [row];
      else if (q.includes('generic_metrics') && q.includes('metric_type')) {
        rows = [{ name: 'rpc_duration_seconds', metric_type: 'gauge', samples: 47, services: 1 }];
      } else if (q.includes('generic_metrics') && q.includes('bucket')) {
        rows = [{ bucket: now, val: 7 }];
      } else if (q.includes('generic_metrics') && q.includes('summarize by svc')) {
        rows = [{ svc: 'checkout' }];
      } else if (q.includes('generic_metrics')) {
        rows = [{ _metric_type: 'gauge', 'service.name': 'checkout', 'rpc.system': 'grpc' }];
      }
      return route.fulfill(result(rows));
    }
    return route.fulfill({ json: {} });
  });
  return { mode, queries, jobs, history, alerts };
}

function countHistory(jobs: Map<string, string>) {
  const queries = [...jobs.values()];
  return {
    raw: queries.filter(q => q.includes('logical_event_id') && q.includes('curr_error_rate')).length,
    cached: queries.filter(q => q.includes('criblapm__alert_history')).length,
    badge: queries.filter(q => q.includes('criblapm__home_alerts') && q.includes('project alert_status')).length,
  };
}

test('fault checks reuse only the 15-minute catalog and can also start from another page', async ({ page }) => {
  await fixture(page);
  await page.goto('/configuration');
  await servicesTable(page, true);
  let opens = 0;
  const reopen = async () => {
    opens++;
    await page.goto('/configuration');
  };
  await openFaultService(page, 'checkout', reopen);
  expect(opens).toBe(0);
  await openFaultService(page, 'inventory', reopen);
  expect(opens).toBe(1);
  await page.goto('/services?range=-6h');
  await expect(page.getByRole('table', { name: 'Service health' })).toBeVisible();
  await openFaultService(page, 'checkout', reopen);
  expect(opens).toBe(2);
  await expect(page.getByRole('button', { name: 'Last 15 minutes', exact: true })).toBeVisible();
});

test('service badge polls independently of saved alert history and preserves rows on failure', async ({ page }) => {
  await page.clock.install();
  const { jobs, history } = await fixture(page);
  const now = Date.now();
  const row = {
    jobName: 'criblapm__alert_history', jobId: (now - 60_000) + '.new', svc: 'checkout',
    _time: Math.floor(now / 1000) - 120, event_type: 'firing', curr_error_rate: 0.11,
  };
  history.rows = [
    { ...row, jobId: (now - 300_000) + '.old' },
    { ...row, svc: 'storefront' },
    { ...row, _time: row._time - 86400 },
    { ...row, signal_type: 'older', _time: row._time - 120 },
    { ...row, signal_type: 'newest' },
  ];
  await page.goto('/configuration');
  await servicesTable(page);
  await openService(page, 'checkout');
  const rows = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Alert history' }) }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('newest');
  await expect(rows.first()).toContainText('Error rate 11.0%');
  expect(countHistory(jobs)).toEqual({ raw: 0, cached: 1, badge: 1 });
  await page.clock.fastForward(31_000);
  await expect.poll(() => countHistory(jobs)).toEqual({ raw: 0, cached: 1, badge: 2 });
  history.denied = true;
  await page.clock.fastForward(301_000);
  await expect(page.getByText(/Showing previous results/)).toBeVisible();
  await expect(rows).toHaveCount(2);
  expect(countHistory(jobs).raw).toBe(0);
});

test('slow history reads stay single-flight across refresh clicks and timer ticks', async ({ page }) => {
  await page.clock.install();
  const { jobs } = await fixture(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/search/jobs/*/results**', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    if (jobs.get(id)?.includes('criblapm__alert_history')) await gate;
    await route.fallback();
  });
  try {
    await page.goto('/alerts');
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    await expect(refresh).toBeEnabled();
    await expect(page.getByText('Loading alert history…')).toBeVisible();
    await refresh.click();
    await page.clock.fastForward(301_000);
    await expect(refresh).toBeEnabled();
    expect(countHistory(jobs)).toMatchObject({ raw: 0, cached: 1 });
  } finally {
    release();
  }
  await expect(page.getByText(/No saved alert history/)).toBeVisible();
  await page.clock.fastForward(301_000);
  await expect.poll(() => countHistory(jobs).cached).toBe(2);
});

test('missing history never scans raw events and 30-day history is opt-in and one-shot', async ({ page }) => {
  await page.clock.install();
  const { jobs } = await fixture(page);
  await page.goto('/alerts');
  await expect(page.getByText(/No saved alert history/)).toBeVisible();
  await page.clock.fastForward(31_000);
  expect(countHistory(jobs)).toMatchObject({ raw: 0, cached: 1 });
  await page.getByRole('button', { name: 'Last 24 hours' }).click();
  await page.getByText('Last 30 days', { exact: true }).click();
  await expect(page.getByText(/0 episodes in the selected range/)).toBeVisible();
  await page.clock.fastForward(301_000);
  await expect(page.getByText(/0 episodes in the selected range/)).toBeVisible();
  expect(countHistory(jobs)).toMatchObject({ raw: 1, cached: 1 });
});

test('overview shows the newest five saved events and flags an old rollup', async ({ page }) => {
  const { history, jobs } = await fixture(page);
  const now = Date.now();
  history.rows = Array.from({ length: 6 }, (_, i) => ({
    jobName: 'criblapm__alert_history', jobId: (now - 1_800_000) + '.stale',
    _time: Math.floor(now / 1000) - 2000 + i, svc: 'checkout', event_type: 'resolved', signal_type: 'signal-' + i,
  }));
  await page.goto('/');
  await expect(page.getByText(/History may be stale/)).toBeVisible();
  await expect(page.getByText('signal-5')).toBeVisible();
  await expect(page.getByText(/^signal-/)).toHaveCount(5);
  expect(countHistory(jobs)).toMatchObject({ raw: 0, cached: 1 });
});

for (const theme of ['light', 'dark'] as const) {
  test('Overview keeps the scheduled fire when the prior quarter hour already contains errors in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { alerts } = await fixture(page);
    const now = Date.now();
    const firing = { jobId: now + '.now', svc: 'storefront', alert_id: 'auto:health:storefront', is_bad: true,
      alert_status: 'firing', signal_type: 'error_rate', curr_error_rate: 0.1, prev_error_rate: 0 };
    alerts.rows = [firing, { ...firing, jobId: (now - 300_000) + '.older', svc: 'old' },
      { ...firing, svc: 'checkout', alert_id: 'auto:health:checkout' }];
    await page.goto('/?range=-15m');
    await expect(page.locator(issueFor('storefront'))).toBeVisible();
    await expect(page.locator(issueFor('checkout'))).toHaveCount(1);
    await expect(page.locator(issueFor('old'))).toHaveCount(0);
    const link = page.getByRole('link').filter({ hasText: /storefront/ }).filter({ hasText: /firing/i }).first();
    await expect(link).toHaveAttribute('href', /storefront\?range=-15m/);
    await link.focus();
    await expect(link).toBeFocused();
    alerts.denied = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByText(/Scheduled alerts/).filter({ hasNotText: /selected window/ }).first()).toBeVisible();
    await expect(page.locator(issueFor('storefront'))).toBeVisible();
    alerts.denied = false;
    alerts.rows = [{ ...firing, jobId: (now - 1_800_000) + '.stale' }];
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByText(/Scheduled alert data is stale/).first()).toBeVisible();
    await expect(page.locator(issueFor('storefront'))).toBeVisible();
    alerts.rows = [];
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.locator(issueFor('storefront'))).toHaveCount(0);
    await expect(page.locator(issueFor('checkout'))).toBeVisible();
  });
}

test('fault eval requires exact affected services, even when another service mentions them', async ({ page }) => {
  await page.setContent(`
    <div class="wrap"><span>Detected Issues</span>
      <a><span class="svcName">load-generator</span>errors calling ad</a>
      <a><span class="svcName">ad</span>errors</a>
    </div>
    <table><tbody>
      <tr><td><span>Firing</span></td><td><a>load-generator</a></td></tr>
      <tr><td><span>Pending</span></td><td><a>ad</a></td></tr>
      <tr><td><span>Resolved</span></td><td><a>ad</a></td></tr>
      <tr><td><span>Open</span></td><td></td><td>ad failure</td><td><span>load-generator</span></td></tr>
      <tr><td><span>Identified</span></td><td></td><td>downstream</td><td><span><span>ad</span></span></td></tr>
    </tbody></table>
  `);
  await expect(page.locator(issueFor('ad'))).toHaveText('ad');
  await expect(page.locator(activeAlertFor('ad'))).toHaveText('Pendingad');
  await expect(page.locator(incidentFor('ad'))).toContainText('Identified');
});

test('service triage waits for the delayed prior window before choosing a health filter', async ({page})=>{
  await page.setViewportSize({ width: 1800, height: 1000 });
  const {mode}=await fixture(page);
  let release!:()=>void;
  mode.prior=new Promise<void>(resolve=>{release=resolve;});
  await page.goto('/services?range=-15m');
  const filters=page.getByRole('group',{name:'Filter by health'});
  const health=page.getByRole('row').filter({hasText:'checkout'}).first().locator('[data-group]');
  await expect(page.getByRole('img',{name:'p95 latency sparkline for checkout'})).toBeVisible();
  await expect(health).toHaveAttribute('data-group','watch');
  await expect(filters).toHaveAttribute('aria-busy','true');
  await filters.evaluate(el=>el.addEventListener('click',event=>{
    const label=(event.target as HTMLElement).closest('button')?.querySelector('span')?.textContent;
    if(label && label!=='All services') el.setAttribute('data-last-choice',label);
  }));
  const check=checkServiceRow(page,'checkout');
  const timer=setTimeout(release,400);
  try {
    await check;
    await expect(health).toHaveAttribute('data-group','changes');
    await expect(filters).toHaveAttribute('data-last-choice','Regressions');
    await expect(filters.getByRole('button',{name:/^All services/})).toHaveAttribute('aria-pressed','true');
  } finally { clearTimeout(timer);release(); }
});

test('eval follows scoped service evidence, accepts empty logs and verifies the plotted metric', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const { mode } = await fixture(page);
  await page.goto('/configuration');
  await servicesTable(page, true);
  await checkServiceRow(page, 'checkout');
  await openService(page, 'checkout');
  await expect(page).toHaveURL(/range=-15m/);
  await checkHealth(page);
  await checkEvidence(page, 'Dependencies');
  await checkEvidence(page, 'Traces');
  mode.empty = true;
  await checkEvidence(page, 'Logs');
  mode.empty = false;
  await checkEvidence(page, 'Errors');
  mode.denied = true;
  await expect(checkEvidence(page, 'Logs')).rejects.toThrow('failed or stale read');
  mode.denied = false;
  await page.getByRole('link', { name: /Explore metrics/ }).click();
  await checkMetric(page, 'criblapm_requests_total', 'checkout', 'outcome');
  await openMetric(page, 'criblapm_requests_total', 'storefront', 'outcome');
  await openMetric(page, 'rpc_duration_seconds', 'checkout', 'zone');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test('native metrics, histogram units, labels and URL state in ' + colorScheme, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { queries, jobs } = await fixture(page);
    await page.goto('/metrics');
    const panel = page.getByLabel('Metric details');
    await expect(panel.getByRole('table')).toBeVisible();
    await expect(panel.getByText('15 active series')).toBeVisible();
    await page.getByRole('combobox', { name: 'Service', exact: true }).selectOption('checkout');
    await page.getByLabel('Group by').selectOption('outcome');
    await expect(panel.locator('tbody tr')).toHaveCount(2);
    expect(queries.at(-1)).toContain('svc="checkout"');
    await page.getByLabel('Filter metric names').fill('rpc');
    await page.getByLabel('Filter metric names').press('Enter');
    await expect(panel.getByRole('heading', { name: 'rpc_duration_seconds' })).toBeVisible();
    await expect(panel.getByText('Duration of a remote call')).toBeVisible();
    await expect(panel.getByRole('table')).toContainText('250 ms');
    expect(queries.at(-1)).toContain('histogram_quantile(0.95');
    expect(queries.at(-1)).toContain('service_name="checkout"');
    expect([...jobs.values()].some(q => q.includes('generic_metrics'))).toBe(false);
    await page.reload();
    await expect(panel.getByRole('table')).toContainText('250 ms');
    await page.setViewportSize({ width: 680, height: 820 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('native empty and denied queries never switch sources, refresh keeps data and retry recovers', async ({ page }) => {
  const { mode, jobs } = await fixture(page);
  await page.goto('/metrics');
  const panel = page.getByLabel('Metric details');
  await expect(panel.getByRole('table')).toBeVisible();
  mode.denied = true;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(panel.getByText(/Refresh failed/)).toBeVisible();
  await expect(panel.getByRole('table')).toBeVisible();
  mode.denied = false;
  mode.empty = true;
  await panel.getByRole('button', { name: 'Retry' }).click();
  await expect(panel.getByText(/No samples in this range/)).toBeVisible();
  expect([...jobs.values()].some(q => q.includes('generic_metrics'))).toBe(false);
});

test('Services keeps a newly silent service discoverable without reporting healthy zero-error samples', async ({ page }) => {
  const { mode } = await fixture(page);
  mode.missing = 'inventory';
  await page.goto('/services?range=-15m');
  const table = page.getByRole('table', { name: 'Service health' });
  await expect(table.getByText('Silent', { exact: true })).toBeVisible({ timeout: 3000 });
  await page.getByRole('button', { name: /Regressions/ }).click();
  await expect(table.getByRole('link', { name: 'inventory', exact: true })).toBeVisible();
  await expect(page.locator(serviceCell('inventory', 'Rate'))).toContainText('-100%');
  await expect(page.locator(serviceCell('inventory', 'Errors'))).toHaveText('—');
  await expect(page.locator(serviceCell('inventory', 'p95'))).toHaveText('—');
  await expect(table.getByText('low-volume')).toHaveCount(0);
  mode.missing = 'none';
  await page.getByRole('button', { name: 'Refresh now', exact: true }).click();
  await expect(table.getByText('Silent', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /All services/ }).click();
  await expect(page.locator(serviceCell('inventory', 'Rate'))).not.toHaveText(/-100%/);
});

test('Services does not declare a fleet outage on an empty current window', async ({ page }) => {
  const { mode } = await fixture(page);
  mode.missing = 'all';
  await page.goto('/services?range=-15m');
  await expect(page.getByText(/^No service samples in this range/)).toBeVisible();
  await expect(page.getByText('Silent', { exact: true })).toHaveCount(0);
});

test('a silent service can still be opened and shows its firing alert with no current samples', async ({ page }) => {
  const { mode } = await fixture(page);
  mode.missing = 'inventory';
  await page.goto('/configuration');
  await servicesTable(page, true);
  await expect(page.locator(serviceCell('inventory', 'Rate'))).toContainText('-100%');
  await openService(page, 'inventory');
  await expect(page.getByTestId('alert-badge')).toHaveText(/firing/i);
  await expect(page.getByText(/^No request samples for this range/)).toBeVisible();
});

test('request traffic can have missing service latency and HTTP status samples', async ({ page }) => {
  const { mode } = await fixture(page);
  mode.missing = 'latency-and-status';
  await page.setViewportSize({ width: 1600, height: 960 }); // Make room for the sparkline columns.
  await page.goto('/services?range=-15m');
  await expect(page.locator(serviceCell('checkout', 'p95'))).toHaveText('—');
  await expect(page.getByRole('img', { name: 'No p95 samples for checkout' })).toBeVisible();
  await page.getByRole('link', { name: 'checkout', exact: true }).click();
  await expect(page.getByText('800 requests', { exact: false })).toBeVisible();
  await expect(page.getByText('No latency samples', { exact: true })).toBeVisible();
  await expect(page.getByText('No status samples', { exact: true })).toBeVisible();
});

test('service triage separates regressions from background and loads scoped evidence', async ({ page }) => {
  const { jobs } = await fixture(page);
  await page.goto('/services?range=-15m');
  await expect(page.locator(serviceCell('checkout', 'Errors'))).toContainText('12.50%');
  await expect(page.getByRole('table', { name: 'Service health' }).locator('tbody tr')).toHaveCount(3);
  await expect(page.locator(serviceCell('checkout', 'p95'))).toContainText('60.0 ms');
  const filter = page.getByRole('button', { name: /Regressions/ });
  await expect(filter).toContainText('1');
  await filter.press('Enter');
  await expect(page.getByRole('link', { name: 'storefront', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'checkout', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Service views' });
  await expect(page.getByRole('group', { name: 'Error rate', exact: true }).locator('svg:has(path[d])').first()).toBeVisible();
  await expect(page.getByText('800 requests', { exact: false })).toBeVisible();
  await expect(page.getByText('60.0 ms', { exact: true })).toBeVisible();
  await nav.getByRole('button', { name: 'Dependencies' }).click();
  const peers = page.getByRole('region', { name: 'dependencies' });
  await expect(peers.getByText('storefront')).toBeVisible();
  await expect(peers.getByText('billing')).toBeVisible();
  await expect(peers.getByText('unrelated')).toHaveCount(0);
  await nav.getByRole('button', { name: 'Logs' }).press('Enter');
  await expect(page.getByText('Example declined request')).toBeVisible();
  await page.getByLabel('Minimum severity').selectOption('17');
  await expect.poll(() => [...jobs.values()].some(q => q.includes('checkout') && q.includes('severity_number >= 17'))).toBe(true);
  await nav.getByRole('button', { name: 'Traces' }).click();
  await expect(page.getByText('POST /purchase', { exact: false })).toBeVisible();
  await nav.getByRole('button', { name: 'Errors' }).click();
  await expect(page.locator('a[href="/trace/' + trace + '"]')).toBeVisible();
  expect([...jobs.values()].some(q => q.includes('where svc == "checkout"') && q.includes('limit 300'))).toBe(true);
  await nav.getByRole('link', { name: /Explore metrics/ }).click();
  await expect(page.getByRole('combobox', { name: 'Service', exact: true })).toHaveValue('checkout');
  await expect(page.getByLabel('Group by')).toHaveValue('outcome');
  await expect(page).toHaveURL(/range=-15m/);
});

test('catalog includes idle metrics and the legacy source can chart a same-name gauge', async ({ page }) => {
  const { queries, jobs } = await fixture(page);
  await page.goto('/metrics?range=-15m&metric=rpc_duration_seconds');
  const panel = page.getByLabel('Metric details');
  await expect(panel.getByRole('table')).toContainText('250 ms');
  await expect(page.getByRole('button', { name: /retired_metric/ })).toBeVisible();
  const nativeReads = queries.filter(q => q.includes('rpc_duration_seconds')).length;
  await page.getByRole('button', { name: 'Search dataset' }).click();
  await expect(panel.getByText('47 samples')).toBeVisible();
  await expect(panel.getByRole('table')).toContainText('7 s');
  await expect(panel.getByRole('combobox', { name: 'Aggregation', exact: true })).toHaveValue('avg');
  await page.getByRole('combobox', { name: 'Service', exact: true }).selectOption('checkout');
  await expect.poll(() => [...jobs.values()].some(q =>
    q.includes('generic_metrics') && q.includes('bucket') && q.includes('where svc == "checkout"'))).toBe(true);
  expect(queries.filter(q => q.includes('rpc_duration_seconds'))).toHaveLength(nativeReads);
});

test('service logs remain usable without request metrics, with an explicit denied state and retry', async ({ page }) => {
  const { mode } = await fixture(page);
  await page.goto('/services?range=-15m');
  const link = page.getByRole('link', { name: 'checkout', exact: true });
  await expect(link).toBeVisible();
  mode.empty = true;
  await link.click();
  await expect(page.getByText(/No request samples for this range/)).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Service views' });
  await nav.getByRole('button', { name: 'Logs' }).click();
  const logs = page.getByRole('region', { name: 'logs' });
  await expect(logs.getByText(/No matching logs/)).toBeVisible();
  mode.empty = false;
  mode.denied = true;
  await logs.getByRole('button', { name: 'Refresh logs' }).click();
  await expect(logs.getByText(/Access denied/)).toBeVisible();
  mode.denied = false;
  await logs.getByRole('button', { name: 'Refresh logs' }).click();
  await expect(logs.getByText('Example declined request')).toBeVisible();
});

async function serverFixture(page: Page, incomplete = false) {
  await installPreviewBase(page);
  const { history, mode, jobs, queries } = await fixture(page);
  mode.review = incomplete;
  const posts: string[] = [];
  await page.route('**/kvstore/settings/app', route =>
    route.fulfill({ json: { dataset: 'otel', areInvestigations: true } }));
  await page.route('**/agents/apm/sessions**', route => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts.push(req.postDataJSON().message);
      return route.fulfill({ status: 202, json: { items: [{ sessionId: 'serviceinvestigation', state: 'working' }] } });
    }
    const detail = req.url().endsWith('/serviceinvestigation');
    if (detail && incomplete) {
      // The tool finished, but returned a monitoring scrape ID and no waterfall or metrics.
      const base = '/m/default_search/search/jobs';
      const transcript = [
        { role: 'user', content: posts[0] },
        { role: 'assistant', tool_calls: [{ id: 'sample', function: { name: 'cribl_api', arguments: JSON.stringify({
          method: 'POST', path: base, body: { query: 'dataset="otel" | project name,trace_id | limit 1', earliest: '-1h', latest: 'now' },
        }) } }] },
        { role: 'tool', tool_call_id: 'sample', content: '200\n{"items":[{"id":"one"}]}' },
        { role: 'assistant', tool_calls: [{ id: 'read', function: { name: 'cribl_api', arguments: JSON.stringify({
          method: 'GET', path: base + '/one/results?offset=0&limit=1',
        }) } }] },
        { role: 'tool', tool_call_id: 'read', content: '200\n{"isFinished":true,"totalEventCount":1}\n{"name":"GET /metrics","trace_id":"aaaaaaaaaaaaaaaa"}' },
        { role: 'assistant', content: JSON.stringify({ headline: 'Finished sampling', conclusion: 'One hour sampled.',
          evidence: [], confidence: 'low', gaps: [], nextSteps: [] }) },
      ];
      return route.fulfill({ json: { items: [{ state: 'idle', lastSettled: 1, turns: [
        { seq: 1, inboxProgress: { lastMessageSeq: 1, messageDone: true }, transcript },
      ] }] } });
    }
    const list = posts.length ? [{ sessionId: 'serviceinvestigation', createdAt: new Date().toISOString(),
      state: incomplete ? 'idle' : 'working' }] : [];
    return route.fulfill({ json: { items: detail ? [{ ...list[0], lastSettled: 1, turns: [
      { seq: 1, committedAt: new Date().toISOString(), inboxProgress: { lastMessageSeq: 1, messageDone: false },
        transcript: [{ role: 'user', content: posts[0] }] },
    ] }] : list } });
  });
  return { posts, history, jobs, queries };
}

test('linked evidence stays on demand and the service investigation stays on its monitored dataset', async ({page})=>{
  const { posts, jobs } = await serverFixture(page, false);
  const query='dataset="private_input" | project body';
  const view='checkout_events';
  const digest=createHash('sha256').update(query).digest('hex');
  await page.route('**/kvstore/applications/primary/signals',route=>route.fulfill({json:{
    version:1,applicationId:'primary',dataset:'otel',links:[{type:'logs',view,digest}],
  }}));
  await page.route('**/search/dataset/views/'+view,route=>route.fulfill({json:{items:[{id:view,query}]}}));
  await page.route('**/search/jobs/*/results**',async route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-2)!;
    if(!jobs.get(id)?.startsWith('dataset="checkout_events"'))return route.fallback();
    const now=Math.floor(Date.now()/1000);
    const result={window_id:1,first_seen:now-40,last_seen:now-20,samples:22,errors:3,warnings:2,rates:0,durations:0,body:'never send'};
    return route.fulfill({contentType:'application/x-ndjson',
      body:JSON.stringify({isFinished:true,totalEventCount:1})+'\n'+JSON.stringify(result)+'\n'});
  });
  await page.goto('/services?range=-6h');
  await openService(page,'checkout');
  const section=page.getByRole('region',{name:'Additional telemetry'});
  const reads=()=>[...jobs.values()].filter(q=>q.startsWith('dataset="checkout_events"'));
  await expect(section.getByRole('link',{name:/checkout_events/})).toHaveAttribute('href',/logs\?service=checkout&range=-6h/);
  expect(reads()).toHaveLength(0);
  await section.getByRole('button',{name:'Compare linked evidence'}).click();
  await expect(section.getByText('Investigate with linked evidence')).toBeVisible();
  expect(reads()).toHaveLength(1);
  expect(reads()[0]).toContain('"checkout"');
  expect(posts).toHaveLength(0);
  await section.getByText('Investigate with linked evidence').click();
  await expect.poll(()=>posts.length).toBe(1);
  const seed=JSON.parse(posts[0]);
  expect(seed).toMatchObject({datasetId:'otel',service:'checkout',earliest:'-6h'});
  expect(seed.knownSignals.join(' ')).toContain('log records (not requests) 22, errors 3');
  expect(seed.serviceReview).toBeTruthy();
  expect(posts[0]).not.toMatch(/never send|checkout_events|private_input/);
});

test('the unedited six-hour Service Detail action requires metrics and an application waterfall', async ({ page }) => {
  const { posts, jobs, queries } = await serverFixture(page, true);
  await page.goto('/services?range=-6h');
  await openService(page, 'checkout');
  await expect(page.getByRole('row').filter({ hasText: 'POST /purchase' }).first()).toBeVisible();
  await page.getByTitle('Investigate checkout', { exact: true }).click();
  const main = page.getByRole('region', { name: 'Server investigation', exact: true });
  await expect(main.getByText(/Partial investigation/)).toBeVisible();
  expect(posts).toHaveLength(1);
  const seed = JSON.parse(posts[0]);
  expect(seed.question).toMatch(/^Investigate the current behavior of the checkout service/);
  expect(seed.serviceReview.preferredOperation).toBe('POST /purchase');
  expect(seed.serviceReview.task).toContain('all eight PromQL reads');
  expect(seed.serviceReview.task).toContain('full path');
  expect(seed.serviceReview.traceTemplate).toContain('trace_id == "{trace_id}"');
  expect(seed.serviceReview.traceTemplate).toMatch(/limit 100$/);
  expect(seed.metricPlan.current).toMatchObject({ earliest: '-6h', latest: 'now', step: 900 });
  expect(seed.metricPlan.baseline).toMatchObject({ earliest: '-43200s', latest: '-6h' });
  await expect(main.getByText(/Missing 8 of 8/)).toBeVisible();
  await expect(page.getByText('Partial', { exact: true })).toBeVisible();
  await page.locator('main > div').filter({ has: main }).screenshot({ path: test.info().outputPath('partial-review.png') });
  const before = { metrics: queries.length, jobs: jobs.size };
  await main.getByRole('button', { name: 'Load missing evidence' }).click();
  await expect(main.getByText(/Trace: Request path/)).toBeVisible();
  await expect(main.getByText(/Reached the 25-row limit/)).toBeVisible();
  expect(queries.slice(before.metrics)).toEqual([...seed.metricPlan.current.calls, ...seed.metricPlan.totals.calls, ...seed.metricPlan.baseline.calls]
    .map(({ path }: { path: string }) => new URLSearchParams(path.split('?')[1]).get('query')));
  const searches = [...jobs.values()].slice(before.jobs);
  expect(searches).toHaveLength(2);
  expect(searches[0]).toContain('name == "POST /purchase"');
  expect(searches[1]).toContain(trace);
  expect(searches[1]).toContain('case(span_id == "bbbbbbbbbbbbbbbb", 0, span_id == "aaaaaaaaaaaaaaaa", 1');
  expect(searches[1]).toContain('sort by priority asc, start_time_unix_nano asc | limit 25');
  expect(searches[1]).not.toContain('resource_attributes');
  expect(posts).toHaveLength(1);
  await expect(main.getByText('Finished sampling')).toBeVisible();
  await expect(main.getByText(/APM follow-up/)).toBeVisible();
});

test('Investigate uses the alert episode instead of a new relative lookback', async ({ page }) => {
  const { posts, history } = await serverFixture(page);
  const now = Date.now();
  const start = Math.floor(now / 1000) - 7200;
  const row = { jobName: 'criblapm__alert_history', jobId: (now - 60_000) + '.new',
    svc: 'checkout', signal_type: 'error_rate', curr_error_rate: 0.11 };
  history.rows = [
    { ...row, _time: start + 300, event_type: 'resolved' },
    { ...row, _time: start, event_type: 'firing' },
  ];
  await page.goto('/alerts');
  await page.getByTitle('Investigate checkout', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Server investigation', exact: true })).toContainText('checkout');
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0])).toMatchObject({
    service: 'checkout', question: expect.stringContaining('error_rate'),
    earliest: String(start), latest: String(start + 301),
  });
});

test('Investigate starts one server session for the clicked service and selected range', async ({ page }) => {
  const { posts } = await serverFixture(page);
  await page.goto('/services?range=-15m');
  const table = page.getByRole('table', { name: 'Service health' });
  await table.getByTitle('Investigate checkout', { exact: true }).press('Enter');
  const main = page.getByRole('region', { name: 'Server investigation', exact: true });
  await expect(main).toContainText('-15m to now');
  expect(posts).toHaveLength(1);
  const request = JSON.parse(posts[0]);
  expect(request).toMatchObject({
    service: 'checkout', question: expect.stringContaining('checkout'), datasetId: 'otel',
    earliest: '-15m', latest: 'now', knownSignals: expect.any(Array),
  });
  expect(request.metricPlan.current).toMatchObject({ earliest: '-15m', latest: 'now' });
  expect(new URLSearchParams(request.metricPlan.current.calls[0].path.split('?')[1]).get('query')).toContain('svc="checkout"');
  expect(request.metricPlan.baseline).toMatchObject({ earliest: '-1800s', latest: '-15m' });
  expect(request.preamble).toContain("tostring(resource.attributes['service.name'])");
  await expect(main).toContainText(request.question);
  await expect(page).toHaveURL(/\/investigate\/serviceinvestigation$/);
  await page.reload();
  await expect(main).toContainText(request.question);
  await expect(main).toContainText('-15m to now');
  await expect(main.getByLabel('Follow up in this investigation')).toBeEditable();
  expect(posts).toHaveLength(1);
});
