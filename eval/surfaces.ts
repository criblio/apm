import { expect as check } from '@playwright/test';
import type { FrameLocator, Page } from 'playwright-core';
import { METRIC_REQUESTS_TOTAL } from '../src/api/metricNames.js';
import { serviceChart, plottedLine } from './serviceCells.js';
import type { SurfaceResult } from './types.js';

type App = FrameLocator | Page;
const expect = check.configure({ timeout: 30_000 });

export async function installedVersion(app: App) {
  const ready = app.getByRole('status').filter({ hasText: /^APM \d+\.\d+\.\d+ backend ready\.\s*$/ });
  const text = await ready.innerText({ timeout: 20_000 }).catch(() => '');
  return text.match(/^APM (\d+\.\d+\.\d+) /)?.[1] ?? 'unverified';
}

export function navItem(app: App, name: string) {
  const nav = app.locator('[class*="VerticalNavigation"]');
  return nav.getByRole('button', { name, exact: true })
    .or(nav.getByRole('link', { name, exact: true })).first();
}

export async function servicesTable(app: App) {
  await navItem(app, 'Services').click();
  const table = app.getByRole('table', { name: 'Service health' });
  await expect(table.locator('tbody tr').first()).toBeVisible();
  return table;
}

export async function openService(app: App, service: string) {
  const table = app.getByRole('table', { name: 'Service health' });
  await app.getByLabel('Find a service').fill(service);
  // A stale service also has a last-seen chip in its link. Bind to the
  // primary service name, never a root-cause link in the same row.
  await table.locator('tbody td:first-child a:first-child').getByText(service, { exact: true }).click();
  await expect(app.getByRole('navigation', { name: 'Breadcrumb' }).getByText(service, { exact: true })).toBeVisible();
  await expect(app.getByRole('navigation', { name: 'Service views' })).toBeVisible();
}

export async function checkHealth(app: App) {
  for (const name of ['Request rate', 'Error rate', 'Request duration'] as const) {
    await expect(app.locator(serviceChart(name)).first(), name + ' did not plot').toBeVisible();
  }
  const operations = app.getByRole('heading', { name: 'Operations', exact: true }).locator('../..');
  await expect(operations.locator('table tbody tr').first(), 'No service operations rendered').toBeVisible();
}

export async function checkEvidence(app: App, name: 'Dependencies' | 'Traces' | 'Logs' | 'Errors') {
  const button = app.getByRole('navigation', { name: 'Service views' }).getByRole('button', { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
  const panel = app.getByRole('region', { name: name.toLowerCase(), exact: true });
  await expect(panel).toBeVisible();
  // Informational banners (including "No matching logs") also have role=status.
  const busy = panel.getByRole('status').filter({ hasText: /^(Loading|Refreshing) / });
  await expect(busy, name + ' did not finish loading').toHaveCount(0, { timeout: 55_000 });
  const failure = panel.getByRole('status').or(panel.getByRole('alert'))
    .filter({ hasText: /Could not load|Access denied|Showing previous results/i });
  if (await failure.count()) throw new Error(name + ' reported a failed or stale read');
  const rows = panel.locator('table tbody tr').first();
  if (name === 'Traces') {
    // The service was selected for current traffic. Require real trace rows.
    await expect(rows).toBeVisible();
  } else if (name === 'Errors') {
    // Both independent reads must finish. Healthy services may have neither.
    for (const [title, empty] of [[/^Error classes/, /^No errors matched/], [/^Recent errors/, /^No failed spans/]]) {
      const card = panel.getByText(title).first().locator('../..');
      await expect(card.locator('li a[href*="/trace/"]').first().or(card.getByText(empty))).toBeVisible();
    }
  } else {
    const empty = name === 'Logs' ? /^No matching logs/ : /^No callers or dependencies/;
    await expect(rows.or(panel.getByText(empty)).first()).toBeVisible();
  }
}

export async function checkMetric(app: App, metric: string, service: string, group: string) {
  const catalog = app.getByLabel('Metric catalog');
  await expect(catalog.getByRole('button', { name: 'Cribl Metrics' })).toHaveAttribute('aria-pressed', 'true');
  const detail = app.getByLabel('Metric details');
  await expect(detail.getByRole('heading', { name: metric, exact: true })).toBeVisible();
  await expect(detail.getByRole('combobox', { name: 'Service', exact: true }), 'Service filter was lost').toHaveValue(service);
  await expect(detail.getByLabel('Group by'), 'Grouping was lost').toHaveValue(group);
  await expect(detail.locator('details code'), 'PromQL is missing the selected service').toContainText('=' + JSON.stringify(service));
  await expect(detail.locator('details code'), 'PromQL is missing the grouping').toContainText(group + ')');
  await expect(detail.getByRole('heading', { name: group, exact: true })).toBeVisible();
  await expect(detail.locator(plottedLine).first()).toBeVisible();
  const rows = detail.locator('tbody tr');
  const scoped = group === 'outcome' ? detail.locator('tbody tr:has(td:first-child:text-matches("^(ok|error)$"))') : rows;
  await expect(scoped.locator('td:nth-child(2)').first(), 'No numeric latest value for the grouping').toHaveText(/\d/);
  await expect(detail.getByText(/Refresh failed|Could not load|Showing previous results/i)).toHaveCount(0);
}

export async function openMetric(app: App, metric: string, service: string, group: string) {
  await navItem(app, 'Metrics').click();
  const catalog = app.getByLabel('Metric catalog');
  await catalog.getByLabel('Filter metric names').fill(metric);
  const option = catalog.getByTitle(metric, { exact: true });
  await option.click();
  // React Router commits each change asynchronously. A select's DOM
  // value is already updated before the next render can use the filter.
  await expect.poll(() => option.evaluate(el =>
    new URLSearchParams(el.ownerDocument.location.search).get('metric'))).toBe(metric);
  const detail = app.getByLabel('Metric details');
  await expect(detail.getByRole('heading', { name: metric, exact: true })).toBeVisible();
  const filter = detail.getByRole('combobox', { name: 'Service', exact: true });
  // If Services failed to load, test the catalog independently.
  if (!service) {
    await expect(filter).toBeEnabled();
    service = await filter.locator('option').nth(1).evaluate(option => (option as HTMLOptionElement).value);
  }
  await filter.selectOption(service);
  await expect(detail.locator('details code'), 'Service selection did not reach PromQL').toContainText('=' + JSON.stringify(service));
  await detail.getByLabel('Group by').selectOption(group);
  await checkMetric(app, metric, service, group);
}

export async function checkMap(app: App, service?: string) {
  await navItem(app, 'Service Map').click();
  // A WebGL fallback is useful to a human but must not pass a 3D eval.
  await expect(app.getByRole('tab', { name: '3D', exact: true })).toHaveAttribute('aria-selected', 'true');
  const canvas = app.locator('#map-panel canvas');
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-ready', 'services');
  const picker = app.getByLabel('Find map entity');
  if (service) await picker.selectOption(service);
  const selected = service ?? await picker.inputValue();
  const inspector = app.getByLabel('Selected map entity');
  await expect(inspector.getByRole('heading', { name: selected, exact: true })).toBeVisible();
  await expect(inspector.locator('dd').first()).toHaveText(/[1-9]/);
  // Counts can paint before the series arrive. A numeric total, empty SVG,
  // or a chart from another service cannot verify the installed map.
  const map = app.locator('#map-panel');
  await expect(map).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
  const pin = map.locator('button[data-kind="service"][data-active="true"]');
  const preview = map.getByRole('tooltip');
  const checkTrends = async (surface: string, panel: typeof inspector) => {
    for (const name of ['request rate', 'error rate', 'p95']) {
      const chart = panel.getByRole('img', { name: selected + ' ' + name + ' sparkline', exact: true });
      await expect(chart.and(panel.locator(plottedLine)), '3D ' + surface + ' did not plot ' + name)
        .toBeVisible({ timeout: 4_000 });
    }
  };
  await checkTrends('inspector', inspector);
  await pin.hover();
  await checkTrends('preview', preview);
  await pin.press('Escape');
  await expect(preview).toHaveCount(0);
  await checkTrends('inspector', inspector);
  const guide = app.getByRole('region', { name: 'Map guide' });
  await expect(guide.getByLabel('Map question')).toBeVisible();
  await app.getByLabel('Explore service').getByText('Callers', { exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'callers');
  await expect(picker).toHaveValue(selected);
}

/** One passive pass per full suite. Never inject a fault or count a UI
 * smoke check as evidence of a particular outage. */
export async function evaluateSurfaces(app: App): Promise<SurfaceResult[]> {
  const results: SurfaceResult[] = [];
  async function probe(surface: string, action: () => Promise<void>, blocked = false) {
    const start = Date.now();
    try {
      if (blocked) throw new Error('Service detail was unavailable');
      await action();
      results.push({ surface, detected: true, latencyMs: Date.now() - start });
    } catch (err) {
      const error = err instanceof Error ? err.message.split('\n')[0].replace(/^Error: /, '') : 'check failed';
      results.push({ surface, detected: false, latencyMs: Date.now() - start, error });
    }
    console.log('  [UI]', surface, results.at(-1)?.detected ? 'pass' : 'FAIL', Date.now() - start + 'ms');
  }
  let service = '';
  await probe('serviceHealth', async () => {
    const table = await servicesTable(app);
    await table.getByRole('button', { name: 'Rate', exact: true }).click();
    await expect(table.getByRole('columnheader', { name: 'Rate', exact: true })).toHaveAttribute('aria-sort', 'descending');
    const first = table.locator('tbody tr').first();
    service = (await first.locator('td:first-child a:first-child span').filter({ hasText: /\S/ }).first().innerText()).trim();
    await openService(app, service);
    await checkHealth(app);
  });
  const views = app.getByRole('navigation', { name: 'Service views' });
  const blocked = !service || !await views.isVisible();
  for (const tab of ['Dependencies', 'Traces', 'Logs', 'Errors'] as const) {
    await probe('service' + tab, () => checkEvidence(app, tab), blocked);
  }
  await probe('serviceToMetrics', async () => {
    await views.getByRole('link', { name: /Explore metrics/ }).click();
    await checkMetric(app, METRIC_REQUESTS_TOTAL, service, 'outcome');
  }, blocked);
  await probe('nativeMetrics', () => openMetric(app, METRIC_REQUESTS_TOTAL, service, 'outcome'));
  await probe('serviceMap3D', () => checkMap(app, service || undefined));
  return results;
}
