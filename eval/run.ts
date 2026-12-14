#!/usr/bin/env tsx
/**
 * Eval harness CLI — run via `npm run eval`.
 *
 * Usage:
 *   npm run eval                            # full scenario matrix
 *   npm run eval -- --scenario paymentFailure  # single scenario
 *   npm run eval -- --no-investigator       # skip Investigator step
 *   npm run eval -- --surfaces             # installed UI only, no faults
 *
 * Requires the same .env vars as the Playwright tests:
 *   CRIBL_BASE_URL, CRIBL_CLIENT_ID, CRIBL_CLIENT_SECRET,
 *   CRIBL_TEST_EMAIL, CRIBL_TEST_PASSWORD, FLAGD_UI_URL
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { criblCredentialsFromEnv } from '@criblio/app-tooling/playwright';
import { chromium } from 'playwright-core';
import { inventory, preflight, planScenario, configureEvaluation } from './inventory.js';
import { additionalScenarios } from './demoScenarios.js';
import { runScenario } from './engine.js';
import { interleaveServices } from './order.js';
import { printReport } from './report.js';
import { apmFrame, gotoApm } from '../tests/helpers/apmApp.js';
import { evaluateSurfaces, installedVersion } from './surfaces.js';
import type { ScenarioDeclaration, RunResult } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

// ── Load scenarios ─────────────────────────────────────────

async function loadScenarios(
  filter?: string,
): Promise<ScenarioDeclaration[]> {
  const dir = resolve(__dirname, 'scenarios');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const all: ScenarioDeclaration[] = [...additionalScenarios];
  for (const file of files) {
    const mod = (await import(`./scenarios/${file}`)) as {
      default: ScenarioDeclaration;
    };
    all.push(mod.default);
  }
  if (filter) {
    const names = filter.split(',').map((n) => n.trim()).filter((n) => n);
    const found = all.filter((s) => names.includes(s.name));
    const missing = names.filter((n) => !all.some((s) => s.name === n));
    if (missing.length > 0) {
      console.error(
        `Scenario(s) "${missing.join(', ')}" not found. Available: ${all.map((s) => s.name).join(', ')}`,
      );
      process.exit(1);
    }
    found.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
    return found;
  }
  return interleaveServices(all);
}

// ── Main ───────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const scenarioFilter = args.includes('--scenario')
    ? args[args.indexOf('--scenario') + 1]
    : undefined;
  const skipInvestigator = args.includes('--no-investigator');
  const surfacesOnly = args.includes('--surfaces');
  if (surfacesOnly && args.length !== 1) throw new Error('Run --surfaces on its own');

  const { baseUrl } = criblCredentialsFromEnv();
  if (args.includes('--scenario') && !scenarioFilter?.trim()) throw new Error('Missing scenario name');

  // Refuse unknown CLI switches. A typo in --inventory must never start an outage.
  for (const [i, arg] of args.entries()) {
    if (i && args[i - 1] === '--scenario') continue;
    if (!['--inventory', '--surfaces', '--scenario', '--no-investigator'].includes(arg)) throw new Error(`Unknown option ${arg}`);
  }
  if (!surfacesOnly) await configureEvaluation();
  if (args.includes('--inventory')) {
    console.log(JSON.stringify(await inventory(await loadScenarios()), null, 2));
    return;
  }
  const scenarios = surfacesOnly ? [] : await loadScenarios(scenarioFilter);
  if (scenarios.some(s => s.flag) && !process.env.FLAGD_UI_URL) throw new Error('FLAGD_UI_URL is required');
  console.log(
    surfacesOnly ? '\nRead-only UI checks\n' : `\nEval harness: ${scenarios.length} scenario(s)${skipInvestigator ? ' (no Investigator)' : ''}\n`,
  );

  // Git info
  let commitSha = 'unknown';
  let packVersion = 'unknown';
  try {
    commitSha = execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT })
      .toString()
      .trim();
  } catch { /* */ }
  try {
    const pkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { version?: string };
    packVersion = pkg.version ?? 'unknown';
  } catch { /* */ }

  // Launch browser
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({
    // baseURL so the shared gotoApm helper (relative goto) works.
    baseURL: baseUrl,
    // The Services list intentionally hides both sparklines below 1150px
    // of content width. Allow for the shell and app navigation.
    viewport: { width: 1800, height: 1000 },
    storageState: resolve(
      REPO_ROOT,
      'playwright/.auth/cribl-cloud.json',
    ),
  });
  context.setDefaultTimeout(30_000);
  // Exercise the installed host proxy with the authenticated browser.
  // Only Node-side KQL uses the framework's cached client credentials.
  const isolation = {
    approved: new Set((process.env.EVAL_CLOSE_IDS ?? '').split(',').filter(Boolean)),
    faults: [] as { service: string; start: number; end: number }[],
  };
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stop.abort();
      process.exitCode = signal === 'SIGINT' ? 130 : 143;
      void browser.close();
    });
  }
  const runStart = Date.now();
  const unscored: string[] = [];
  const results: import('./types.js').ScenarioResult[] = [];
  let ui: RunResult['ui'];
  let installed: string | undefined;
  {
    const page = await context.newPage();
    try {
      await gotoApm(page, '/configuration');
      const app = apmFrame(page);
      installed = await installedVersion(app);
      console.log('  [host] Installed APM', installed);
      if (!scenarioFilter) {
        ui = await evaluateSurfaces(app);
        if (ui.some(result => !result.detected)) process.exitCode = 1;
      }
    } catch (err) {
      await browser.close();
      throw err;
    } finally {
      await page.close();
    }
  }

  for (let i = 0; i < scenarios.length && !stop.signal.aborted; i++) {
    const scenario = { ...scenarios[i] };
    console.log(
      `\n[${i + 1}/${scenarios.length}] ${scenario.name}`,
    );
    const page = await context.newPage();
    try {
      if (scenario.flag || scenario.variant) {
        const { flags, services } = await preflight();
        const plan = planScenario(scenario, flags, services, !!scenarioFilter);
        if (plan.reason) {
          unscored.push(`${scenario.name} — ${plan.reason}`);
          console.log(`  Unscored — ${plan.reason}`);
          continue;
        }
        scenario.variant = plan.variant;
      }
      // Refuse to start an outage if the host session has expired.
      await gotoApm(page);
      const reason = await scenario.observe?.();
      if (reason) {
        unscored.push(`${scenario.name} — ${reason}`);
        console.log(`  Unscored — ${reason}`);
        continue;
      }
      const result = await runScenario(scenario, page, gotoApm, {
        skipInvestigator, isolation, stop: stop.signal,
      });
      if ('unscored' in result) {
        unscored.push(`${scenario.name} — ${result.unscored}`);
        console.log(`  Unscored — ${result.unscored}`);
        continue;
      }
      results.push(result);
      if (result.surfaces.some(check => !check.detected) ||
          (result.investigator && (!result.investigator.completed || !result.investigator.mentionsRootCause))) {
        process.exitCode = 1;
      }
    } catch (err) {
      process.exitCode = 1;
      console.error(`  FATAL: ${err}`);
      results.push({
        name: scenario.name,
        surfaces: [],
        score: 0,
        durationMs: 0,
      });
      break; // Never start another outage after an isolation or cleanup error.
    } finally {
      await page.close();
    }
  }

  await browser.close();

  const meanScore =
    results.length > 0
      ? results.reduce((sum, r) => sum + r.score, 0) / results.length
      : 0;

  const runResult: RunResult = {
    runId: new Date().toISOString(),
    commitSha,
    packVersion,
    installed,
    scenarios: results,
    ui,
    unscored,
    meanScore: Math.round(meanScore * 100) / 100,
    durationMs: Date.now() - runStart,
  };

  printReport(runResult);
  if (stop.signal.aborted) console.log('Run interrupted. The report covers attempted scenarios only.');
  else if (!surfacesOnly && (!results.length || (scenarioFilter && unscored.length))) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Eval harness failed:', err);
  process.exit(1);
});
