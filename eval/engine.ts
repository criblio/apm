import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import type { Page } from 'playwright-core';
import { checkEvidence, checkMap, navItem, openFaultService, openMetric, selectFaultWindow, servicesTable } from './surfaces.js';
import { errorEvidence, incidentFor } from './serviceCells.js';
import { scoreInvestigation } from './investigation.js';
import { beginFault } from '../tests/helpers/flagd.js';
import { apmFrame, openCopilotPrompt, runQuery } from '../tests/helpers/apmApp.js';
import {
  INCIDENT_APP_PRODUCER,
  incidentEventCommitQuery,
} from '../src/api/generatedEventContract.js';
import { incidentKqlChecks, incidentSurfaceChecks } from './incidentChecks.js';
import type {
  ScenarioDeclaration,
  ScenarioResult,
  SurfaceResult,
  SurfaceCheck,
  KqlCheck,
  InvestigatorResult,
} from './types.js';

interface Isolation {
  approved: Set<string>;
  faults: { service: string; start: number; end: number }[];
}

export function approvedIncident(row: Record<string, unknown>, isolation: Isolation): boolean {
  const id = String(row.incident_id);
  if (!/^inc:\d+$/.test(id)) return false;
  const opened = Number(row.opened_at) * 1000;
  return isolation.approved.has(id) || (process.env.EVAL_CLOSE_CREATED === 'true' &&
    isolation.faults.some(fault => row.svc === fault.service &&
      opened >= fault.start && opened <= fault.end));
}

async function closeOpenIncidents(isolation: Isolation): Promise<void> {
  const rows = await runQuery(
    `dataset="$vt_results" | where jobName == "criblapm__incidents_state"
     | join kind=inner (
         dataset="$vt_results" | where jobName == "criblapm__incidents_state"
         | summarize jobId=max(tostring(jobId))
       ) on jobId
     | where tostring(status) != "closed"
     | project incident_id, svc, opened_at`,
    '-1h', 'now', 50,
  );
  const seen = new Set<string>();
  let closed = 0;
  for (const row of rows) {
    const id = String(row.incident_id ?? '');
    if (seen.has(id) || !approvedIncident(row, isolation)) continue;
    seen.add(id);
    const kql = incidentEventCommitQuery(
      {
        event_id: `${id}:closed:eval-${Date.now()}`,
        producer: INCIDENT_APP_PRODUCER,
        incident_id: id,
        event_type: 'closed',
        author: 'agent',
        status: 'closed',
      },
      getCurrentDataset(),
    );
    await runQuery(kql, '-1m', 'now', 5);
    closed++;
    console.log(`  [isolation] closed lingering incident ${id}`);
  }
  // Propagation wait: the criblapm_incidents lookup still lists a
  // just-closed incident until the next fold + export cycle (~6 min).
  // Flipping the next flag immediately lets its early fires attach to
  // the old incident and reopen it — exactly the contamination this
  // isolation step exists to prevent. Only pay the wait when something
  // was actually closed.
  if (closed > 0) {
    console.log('  [isolation] waiting 7m for close to propagate to the lookup');
    await new Promise((r) => setTimeout(r, 7 * 60_000));
  }
}

/** Keep a service drill-down together even if the scenario declares other
 * pages between the catalog and its evidence. Preserve unrelated page order. */
export function groupSurfaceChecks(checks: SurfaceCheck[]) {
  type View = SurfaceCheck['page'];
  const drill: View[] = ['services', 'serviceDetail', 'serviceErrors', 'serviceTraces'];
  const order = new Set(checks.flatMap(({ page }) => drill.includes(page) ? drill : [page]));
  const groups = new Map<View, SurfaceCheck[]>();
  for (const view of order) {
    const group = checks.filter(check => check.page === view);
    if (group.length) groups.set(view, group);
  }
  return groups;
}

async function navigateToPage(
  page: Page,
  pageName: string,
  serviceName: string,
  gotoApm: (page: Page, path: string) => Promise<void>,
  metric?: string,
  groupBy?: string,
): Promise<boolean> {
  // Cribl Cloud's workspace shell wraps the APM app in an iframe.
  // All nav links and content live inside the iframe; main-page
  // locators only see the workspace chrome. Route every selector
  // through `apm` so we land on real APM content.
  const apm = apmFrame(page);

  if (pageName === 'metrics') {
    if (!metric || !groupBy) return false;
    await gotoApm(page, '/');
    await openMetric(apm, metric, serviceName, groupBy);
    return true;
  } else if (pageName === 'systemArch') {
    await gotoApm(page, '/');
    await checkMap(apm, serviceName, true);
    return true;
  } else if (pageName === 'overview') {
    await gotoApm(page, '/?range=-15m');
    await apm.getByRole('heading', { name: 'Overview' }).waitFor({
      state: 'visible',
      timeout: 60_000,
    });
    await selectFaultWindow(apm);
    return true;
  } else if (pageName === 'serviceDetail' || pageName === 'serviceErrors' || pageName === 'serviceTraces') {
    const selected = apm.getByRole('navigation', { name: 'Breadcrumb' }).getByText(serviceName, { exact: true });
    const recent = apm.getByRole('button', { name: 'Last 15 minutes', exact: true });
    if (pageName === 'serviceDetail' || !await selected.isVisible() || !await recent.isVisible()) {
      await openFaultService(apm, serviceName, () => gotoApm(page, '/'));
    }
    if (pageName !== 'serviceDetail') await checkEvidence(apm, pageName === 'serviceErrors' ? 'Errors' : 'Traces');
    return true;
  } else if (pageName === 'home' || pageName === 'services') {
    await gotoApm(page, '/');
    await servicesTable(apm, true);
    return true;
  } else if (pageName === 'errors') {
    await gotoApm(page, '/');
    await page.waitForTimeout(1000);
    await navItem(apm, 'Errors').click();
    await apm.getByRole('heading', { name: 'Errors', exact: true, level: 1 }).waitFor();
    await selectFaultWindow(apm);
    return true;
  } else if (pageName === 'alerts') {
    await gotoApm(page, '/');
    await page.waitForTimeout(2000);
    const alertsLink = navItem(apm, 'Alerts');
    const visible = await alertsLink
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    if (!visible) return false;
    await alertsLink.click();
    await page.waitForTimeout(5000);
    return true;
  } else if (pageName === 'incident') {
    // Alerts → the Incidents-section row containing the scenario's
    // service → its drill-in page (P4.4 Phase 2). The "Open"/
    // "Investigating" tags only render in the Incidents table, so the
    // row locator can't land on Episodes or Currently Active.
    await gotoApm(page, '/');
    await page.waitForTimeout(2000);
    const alertsLink = navItem(apm, 'Alerts');
    const linkVisible = await alertsLink
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    if (!linkVisible) return false;
    await alertsLink.click();
    const row = apm.locator(incidentFor(serviceName)).first();
    const rowVisible = await row
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    if (!rowVisible) return false;
    await row.click();
    // Fail honestly if the drill-in never rendered: returning true
    // with the app still on the Alerts page lets fallback locators
    // (e.g. `table a:has-text(svc)`) false-pass against the Alerts
    // page's own service links.
    const summaryVisible = await apm.getByRole('heading', { name: 'Summary' }).waitFor({
      state: 'visible',
      timeout: 30_000,
    }).then(() => true).catch(() => false);
    return summaryVisible;
  }
  return false;
}

async function evaluateCheck(
  page: Page,
  check: SurfaceCheck,
): Promise<SurfaceResult> {
  const start = Date.now();
  try {
    // Scenario locators target APM content, which lives in the
    // workspace shell's iframe. Run them through `apmFrame` rather
    // than the main page.
    const loc = apmFrame(page).locator(check.locator);
    let detected = false;

    if (check.assertion === 'visible') {
      detected = await loc
        .first()
        .waitFor({ state: 'visible', timeout: check.timeoutMs })
        .then(() => true)
        .catch(() => false);
    } else if (check.assertion === 'countGt0') {
      const deadline = Date.now() + check.timeoutMs;
      while (Date.now() < deadline) {
        const count = await loc.count();
        if (count > 0) {
          detected = true;
          break;
        }
        await page.waitForTimeout(2000);
      }
    } else if (check.assertion === 'textMatches' && check.pattern) {
      const deadline = Date.now() + check.timeoutMs;
      const re = new RegExp(check.pattern, 'i');
      while (Date.now() < deadline) {
        const text = await loc
          .first()
          .innerText({ timeout: Math.max(1, deadline - Date.now()) })
          .catch(() => '');
        if (re.test(text)) {
          detected = true;
          break;
        }
        await page.waitForTimeout(2000);
      }
    }

    return { surface: check.surface, detected, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      surface: check.surface,
      detected: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function evaluateKqlCheck(check: KqlCheck, evidenceStart: number): Promise<SurfaceResult> {
  const start = Date.now();
  const pollInterval = check.pollIntervalMs ?? 15_000;
  // The same fault drives all four asynchronous projections. A missed
  // signal must not leave a fault running for the sum of all four budgets.
  // Check each projection at least once, serially, even if its budget elapsed.
  const deadline = evidenceStart + check.timeoutMs;

  try {
    do {
      const rows = await runQuery(check.query, check.earliest, check.latest, 100);

      if (check.assertion === 'rowCountGt0') {
        if (rows.length > 0) {
          return { surface: check.surface, detected: true, latencyMs: Date.now() - start };
        }
      } else if (check.assertion === 'fieldMatches' && check.field && check.pattern) {
        const re = new RegExp(check.pattern, 'i');
        const match = rows.some((r) => re.test(String(r[check.field!] ?? '')));
        if (match) {
          return { surface: check.surface, detected: true, latencyMs: Date.now() - start };
        }
      }

      if (Date.now() + pollInterval > deadline) break;
      await new Promise((r) => setTimeout(r, pollInterval));
    } while (Date.now() < deadline);

    return { surface: check.surface, detected: false, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      surface: check.surface,
      detected: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** A seven-minute sample may precede the second five-minute evaluation.
 * Only revisit initial misses once a new, matching firing is durable.
 * A failed read or navigation is a separate defect and must stay failed. */
export function lateAlertChecks(scenario: ScenarioDeclaration, results: SurfaceResult[]): SurfaceCheck[] {
  if (!scenario.expectsIncident) return [];
  const fired = 'alertHistory' + scenario.expectsIncident.label + 'Fired';
  const verified = (name: string) => results.some(result => result.surface === name && result.detected);
  if (!verified(fired)) return [];
  const candidates = [...scenario.surfaceChecks];
  const service = scenario.expectedService;
  if (verified('incidentEvents_' + service) && verified('incidentFoldRow_' + service)) {
    candidates.push(...incidentSurfaceChecks(service).filter(check => check.page === 'alerts'));
  }
  return candidates.filter(check =>
    (check.page === 'overview' || check.page === 'alerts' || check.surface === 'svcDetailAlertBadge') &&
    results.some(result => result.surface === check.surface && !result.detected && !result.error));
}

async function runInvestigator(
  page: Page,
  config: NonNullable<ScenarioDeclaration['investigator']>,
  gotoApm: (page: Page, path: string) => Promise<void>,
): Promise<InvestigatorResult> {
  try {
    await gotoApm(page, '/');
    const apm = apmFrame(page);
    await page.waitForTimeout(1000);
    await navItem(apm, 'Investigate').click();
    // Inner-frame URL changes aren't observable via page.waitForURL —
    // wait on the composer instead.

    const composer = await openCopilotPrompt(apm);
    const composerVisible = await composer
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false);

    if (!composerVisible) {
      return {
        completed: false,
        mentionsRootCause: false,
        score: 0,
        failure: 'unavailable',
      };
    }

    await composer.fill(config.prompt);
    return await scoreInvestigation(
      apm, () => composer.press('Enter'), config.expectedRootCausePattern, config.waitMs,
    );
  } catch {
    return { completed: false, mentionsRootCause: false, score: 0, failure: 'read failed' };
  }
}

export async function runScenario(
  scenario: ScenarioDeclaration,
  page: Page,
  gotoApm: (page: Page, path: string) => Promise<void>,
  options: { skipInvestigator: boolean; isolation: Isolation; stop?: AbortSignal },
): Promise<ScenarioResult | { unscored: string }> {
  const start = Date.now();
  const surfaces: SurfaceResult[] = [];
  let investigator: InvestigatorResult | undefined;

  // Incident-layer checks are appended, not hand-copied per scenario.
  const surfaceChecks = [...scenario.surfaceChecks];
  const signals = scenario.expectsIncident?.signals;
  if (signals?.length === 1 && signals[0] === 'error_rate') {
    surfaceChecks.push(...errorEvidence(scenario.expectedService));
  }
  if (scenario.expectsIncident) surfaceChecks.push(...incidentSurfaceChecks(scenario.expectedService));
  let restore: (() => Promise<void>) | undefined;
  let activatedAt = 0;
  let testedMetric: string | undefined;
  const revisit = async (check: SurfaceCheck, stage: 'after firing' | 'after recovery') => {
    const initial = surfaces.find(result => result.surface === check.surface);
    if (!initial || initial.detected || initial.error) return;
    const landed = await navigateToPage(
      page, check.page, scenario.expectedService, gotoApm, testedMetric, check.groupBy,
    ).catch(() => false);
    if (!landed) {
      initial.error = `could not reopen ${check.page} ${stage}`;
      console.log(`  [${scenario.name}] ${stage}: ${check.surface} ${initial.error}`);
      return;
    }
    const retry = await evaluateCheck(page, { ...check, timeoutMs: 15_000 });
    if (retry.detected) {
      initial.detected = true;
      initial.lateAfterMs = Date.now() - activatedAt;
    } else if (retry.error) initial.error = retry.error;
    console.log(`  [${scenario.name}] ${stage}: ${check.surface} ${retry.detected ? 'detected late' : 'still missing'}`);
  };
  const isolateIncidents = !scenario.exposure || !!scenario.expectsIncident;
  try {
    if (scenario.exposure) {
      const baseline = await scenario.exposure();
      if (baseline.reason) return { unscored: baseline.reason };
    }
    // Signal-only exercises do not need incident isolation.
    if (scenario.flag && scenario.variant && isolateIncidents) {
      await closeOpenIncidents(options.isolation);
    }
    if (page.isClosed()) throw new Error('Browser closed before fault activation');
    if (scenario.flag && scenario.variant) {
      console.log(`  [${scenario.name}] flipping ${scenario.flag}=${scenario.variant}`);
      restore = await beginFault(scenario.flag, scenario.variant);
      activatedAt = Date.now();
      console.log(`  [${scenario.name}] activation verified`);
    } else {
      console.log(`  [${scenario.name}] no flag flip — observing natural state`);
    }

    console.log(
      `  [${scenario.name}] waiting ${scenario.telemetryWaitMs / 1000}s for telemetry`,
    );
    await page.waitForTimeout(scenario.telemetryWaitMs);

    const evidence = await scenario.exposure?.(activatedAt);
    if (evidence?.reason) return { unscored: evidence.reason };
    testedMetric = evidence?.metric;

    const byPage = groupSurfaceChecks(surfaceChecks);

    const visit = async (pageName: string, checks: SurfaceCheck[]) => {
      console.log(`  [${scenario.name}] navigating to ${pageName}...`);
      const landed = await navigateToPage(
        page,
        pageName,
        scenario.expectedService,
        gotoApm,
        testedMetric,
        checks[0].groupBy,
      ).catch(err => {
        console.log(`  [${scenario.name}] ${pageName}: ${err instanceof Error ? err.message.split('\n')[0] : 'read failed'}`);
        return false;
      });
      if (!landed) {
        for (const check of checks) {
          surfaces.push({
            surface: check.surface,
            detected: false,
            latencyMs: 0,
            error: `failed to navigate to ${pageName}`,
          });
          console.log(
            `  [${scenario.name}]   ✗ ${check.surface} (navigation failed)`,
          );
        }
        return;
      }

      for (const check of checks) {
        console.log(`  [${scenario.name}] checking ${check.surface}...`);
        const result = await evaluateCheck(page, check);
        surfaces.push(result);
        const mark = result.detected ? '✓' : '✗';
        console.log(
          `  [${scenario.name}]   ${mark} ${check.surface} (${result.latencyMs}ms)`,
        );
      }
    };

    // Sample the service before the potentially long incident fold wait.
    // Defer the drill-in until the incident list has had its one recheck.
    for (const [name, checks] of byPage) {
      if (name !== 'alerts' && name !== 'incident') await visit(name, checks);
    }
    const alertChecks = byPage.get('alerts');
    if (alertChecks) await visit('alerts', alertChecks);

    // KQL checks — validate server-side state (alert status, history)
    const kqlChecks = scenario.expectsIncident
      ? [...(scenario.kqlChecks ?? []), ...incidentKqlChecks(scenario.expectedService, scenario.expectsIncident, activatedAt)]
      : scenario.kqlChecks;
    if (kqlChecks) {
      const evidenceStart = Date.now();
      for (const check of kqlChecks) {
        console.log(`  [${scenario.name}] KQL check: ${check.surface}...`);
        const result = await evaluateKqlCheck(check, evidenceStart);
        surfaces.push(result);
        const mark = result.detected ? '✓' : '✗';
        console.log(
          `  [${scenario.name}]   ${mark} ${check.surface} (${result.latencyMs}ms)`,
        );
      }
    }

    for (const check of lateAlertChecks(scenario, surfaces)) {
      await revisit(check, 'after firing');
    }

    const details = byPage.get('incident');
    if (details) {
      if (surfaces.some(s => s.surface === 'incidentListed_' + scenario.expectedService && s.detected)) {
        await visit('incident', details);
      } else {
        for (const check of details) {
          surfaces.push({ surface: check.surface, detected: false, latencyMs: 0, error: 'incident row unavailable' });
          console.log(`  [${scenario.name}]   ✗ ${check.surface} (incident row unavailable)`);
        }
      }
    }

    if (scenario.investigator && !options.skipInvestigator) {
      console.log(`  [${scenario.name}] running Investigator...`);
      investigator = await runInvestigator(
        page,
        scenario.investigator,
        gotoApm,
      );
      const mark = investigator.mentionsRootCause ? '✓' : '✗';
      console.log(
        `  [${scenario.name}]   ${mark} investigator (score=${investigator.score})${investigator.failure ? ' ' + investigator.failure : ''}`,
      );
    }
  } finally {
    if (restore) {
      await restore();
      console.log(`  [${scenario.name}] restoration verified`);
      if (isolateIncidents) options.isolation.faults.push({
        service: scenario.expectedService, start: activatedAt, end: Date.now(),
      });
    }
    // A fault can affect subsequent tests even when its evidence was
    // insufficient to score. Restore first and cool down on that path too.
    if (scenario.cooldownMs > 0 && activatedAt && !page.isClosed()) {
      console.log(`  [${scenario.name}] cooldown ${scenario.cooldownMs / 1000}s`);
      await page.waitForTimeout(scenario.cooldownMs).catch(error => {
        // Only suppress an intentional interruption after verified cleanup.
        // The caller will report this case and never advance to the next.
        if (!options.stop?.aborted || !page.isClosed()) throw error;
        console.log(`  [${scenario.name}] cooldown interrupted after restoration, preserving results`);
      });
    }
  }

  // Instant series discovery can precede the grouped histogram plot.
  // Never keep a fault enabled while waiting for the additional samples.
  if (testedMetric && activatedAt && !options.stop?.aborted && !page.isClosed()) {
    for (const check of scenario.surfaceChecks) {
      if (check.page === 'metrics') await revisit(check, 'after recovery');
    }
  }

  const surfaceScore =
    surfaces.length > 0
      ? surfaces.filter((s) => s.detected).length / surfaces.length
      : 0;
  const invScore = investigator?.score ?? 0;
  const hasInv = !!scenario.investigator && !options.skipInvestigator;
  const overallScore = hasInv
    ? surfaceScore * 0.7 + invScore * 0.3
    : surfaceScore;

  return {
    name: scenario.name,
    surfaces,
    investigator,
    score: Math.round(overallScore * 100) / 100,
    durationMs: Date.now() - start,
  };
}
