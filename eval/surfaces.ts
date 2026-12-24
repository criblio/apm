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

// The shell can discard the initial URL's query string. Verify the range in
// the app before scoring a short fault against a much longer, mixed window.
export async function selectFaultWindow(app: App) {
  const range = app.getByRole('button', { name: /^Last (1 hour|15 minutes)$/ });
  await expect(range, 'Fault window picker unavailable').toBeVisible();
  if ((await range.innerText()).trim() !== 'Last 15 minutes') {
    await range.click();
    await app.getByRole('menuitem', { name: 'Last 15 minutes', exact: true }).click();
  }
  await expect(app.getByRole('button', { name: 'Last 15 minutes', exact: true }), 'Fault window did not switch to 15 minutes').toBeVisible();
}

export async function servicesTable(app: App, recent = false) {
  await navItem(app, 'Services').click();
  if (recent) {
    // A previous page can still own an identical range picker until the
    // router commits. Always wait for the destination first.
    await expect(app.getByRole('heading', { name: 'Services', exact: true, level: 1 }), 'Services catalog did not open').toBeVisible();
    await selectFaultWindow(app);
  }
  const table = app.getByRole('table', { name: 'Service health' });
  await expect(table.locator('tbody tr').first(), 'Service health table has no visible rows').toBeVisible();
  return table;
}

/** Check the live row behind the link, including the triage filter that
 * should contain it. A marker alone is insufficient evidence of a chart. */
export async function checkServiceRow(app: App, service: string) {
  const table = app.getByRole('table', { name: 'Service health' });
  const row = table.locator('tbody td:first-child a:first-child').getByText(service, { exact: true })
    .locator('xpath=ancestor::tr[1]');
  for (const metric of ['Request rate', 'p95 latency']) {
    const chart = row.getByRole('img', { name: metric + ' sparkline for ' + service, exact: true });
    await expect(chart.and(row.locator(plottedLine)), 'Service list did not plot ' + metric).toBeVisible();
  }
  const filters = app.getByRole('group', { name: 'Filter by health' });
  const labels = { changes: 'Regressions', watch: 'Other errors', quiet: 'No errors' } as const;
  // Charts can arrive before the prior window, latency and anomaly checks.
  // A service may move from Other errors to Regressions during that time.
  await expect(filters, 'Service classifications are still loading').toHaveAttribute('aria-busy', 'false');
  const group = await row.locator('[data-group]').getAttribute('data-group');
  if (group !== 'changes' && group !== 'watch' && group !== 'quiet') throw new Error('Missing health group');
  const filter = filters.getByRole('button', { name: new RegExp('^' + labels[group]) });
  try {
    await filter.click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    await expect(row).toBeVisible();
    await expect(table.locator('tbody [data-group]:not([data-group="' + group + '"])')).toHaveCount(0);
  } finally {
    await filters.getByRole('button', { name: /^All services/ }).click();
  }
}

export async function openService(app: App, service: string) {
  const table = app.getByRole('table', { name: 'Service health' });
  await app.getByLabel('Find a service').fill(service);
  // A stale service also has a last-seen chip in its link. Bind to the
  // primary service name, never a root-cause link in the same row.
  await table.locator('tbody td:first-child a:first-child').getByText(service, { exact: true }).click();
  await expect(app.getByRole('navigation', { name: 'Breadcrumb' }).getByText(service, { exact: true }), 'Service breadcrumb did not match').toBeVisible();
  await expect(app.getByRole('navigation', { name: 'Service views' }), 'Service views did not open').toBeVisible();
}

export async function openFaultService(app: App, service: string, reopen: () => Promise<void>) {
  // A stand-alone check or a late revisit may start outside the catalog.
  if (!await app.getByRole('table', { name: 'Service health' }).isVisible() ||
      !await app.getByRole('button', { name: 'Last 15 minutes', exact: true }).isVisible()) {
    await reopen();
    await servicesTable(app, true);
  }
  await openService(app, service);
  await expect(app.getByRole('button', { name: 'Last 15 minutes', exact: true }), 'Service lost the 15-minute fault window').toBeVisible();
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

export async function checkMap(app: App, service?: string, recent = false) {
  await navItem(app, 'Service Map').click();
  // A WebGL fallback is useful to a human but must not pass a 3D eval.
  await expect(app.getByRole('tab', { name: '3D', exact: true })).toHaveAttribute('aria-selected', 'true');
  if (recent) await selectFaultWindow(app);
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
  const health = await inspector.locator('[data-health]').getAttribute('data-health');
  if (!health) throw new Error('Missing service health marker');
  await expect(preview.locator('[data-health]')).toHaveAttribute('data-health', health);
  await expect(preview.locator('dd')).toHaveText(await inspector.locator('dl[data-compact] dd').allTextContents());
  await pin.press('Escape');
  await expect(preview).toHaveCount(0);
  await checkTrends('inspector', inspector);
  const other = map.locator('button[data-kind="service"]:not([data-active]):visible').first();
  if (await other.count()) {
    await other.hover();
    await expect(preview.locator('strong')).toBeVisible();
    await expect(preview.locator('strong')).not.toHaveText(selected);
    await expect(picker).toHaveValue(selected);
    await checkTrends('inspector', inspector);
    await other.press('Escape');
  }
  const guide = app.getByRole('region', { name: 'Map guide' });
  await expect(guide.getByLabel('Map question')).toBeVisible();
  await app.getByLabel('Explore service').getByText('Callers', { exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'callers');
  await expect(picker).toHaveValue(selected);
}

export async function checkPlacement(app: App, service: string) {
  const map = app.locator('#map-panel');
  const canvas = map.locator('canvas');
  const panel = map.getByLabel('Selected map entity');
  await app.getByLabel('Explore service').getByText('Placement', { exact: true }).click();
  await expect(canvas, 'Placement never rendered').toHaveAttribute('data-ready', 'placement', { timeout: 60_000 });
  await expect(panel.getByRole('heading', { name: /^(Observed pods|Instances)/ })).toBeVisible();
  const pod = panel.getByRole('button', { name: 'Inside pod', exact: true });
  const host = panel.getByRole('button', { name: 'Inside host', exact: true });
  if (await pod.isVisible()) {
    await pod.click();
    await expect(canvas).toHaveAttribute('data-ready', 'pod');
    await expect(panel.getByRole('heading', { name: /^Container and process data/ })).toBeVisible();
    await expect(panel.getByText(/Also on this host/)).toHaveCount(0);
  } else if (await host.isVisible()) {
    await host.click();
    await expect(canvas).toHaveAttribute('data-ready', 'host');
    await expect(panel.getByRole('heading', { name: /^Also on this host/ })).toBeVisible();
  }
  await expect(map.getByLabel('Find map entity')).toHaveValue(service);
  await expect(panel.getByRole('heading', { name: service, exact: true })).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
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
  });
  await probe('serviceTriage', () => checkServiceRow(app, service), !service);
  await probe('serviceDetail', async () => {
    await openService(app, service);
    await checkHealth(app);
  }, !service);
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
  const mapReady = results.at(-1)?.detected;
  if (mapReady) {
    const selected = await app.getByLabel('Find map entity').inputValue();
    await probe('servicePlacement', () => checkPlacement(app, selected));
    await probe('mapToService', async () => {
      const panel = app.getByLabel('Selected map entity');
      await panel.getByRole('link', { name: 'View service', exact: true }).click();
      await expect(app.getByRole('navigation', { name: 'Breadcrumb' }).getByText(selected, { exact: true })).toBeVisible();
      await checkHealth(app);
    });
  }
  return results;
}
